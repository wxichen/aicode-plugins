import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { BROWSER_UA, MODEL_GATEWAY, asObject, parseJson } from './bohriumApi';
import { httpRequestStream, readStreamText } from './http';
import { normalizeEffort, resolveModelName } from './models';
import type { Account, ModelInfo } from './types';

export interface GatewayCallEntry {
  at: number;
  account: string;
  model: string;
  stream: boolean;
  status: number;
  ms: number;
  error: string;
}

export interface GatewayHooks {
  accounts(): Account[];
  models(): ModelInfo[];
  authToken(): string;
  ensureApiKey(accountId: string): Promise<string>;
  log(message: string, level?: 'info' | 'warn' | 'error'): void;
  onCall(entry: GatewayCallEntry): void;
  upstreamBase?: string;
  localRoutes?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_STICKY = 200;

function accountLabel(account: Account): string {
  return account.nickname || account.uid || account.id;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function errorMessageFromBody(text: string): string {
  const obj = asObject(parseJson(text));
  if (!obj) return text.replace(/\s+/g, ' ').trim().slice(0, 200);
  const err = asObject(obj.error);
  const message =
    (err ? (typeof err.message === 'string' ? err.message : '') : '') ||
    (typeof obj.message === 'string' ? obj.message : '') ||
    (typeof obj.msg === 'string' ? obj.msg : '');
  const code = err && typeof err.code === 'string' ? err.code : typeof obj.code === 'string' ? obj.code : '';
  const combined = [code, message].filter(Boolean).join(' ').trim();
  return combined || text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function shouldFailover(status: number, body: string): boolean {
  if ([401, 402, 403, 408, 409, 429].includes(status) || status >= 500) return true;
  if ([400, 404, 405, 413, 422].includes(status)) return false;
  const obj = asObject(parseJson(body));
  const err = asObject(obj?.error);
  const code = String((err?.code ?? obj?.code ?? '') || '').toLowerCase();
  return [
    'invalid_api_key',
    'account_not_opened',
    'rate_limit_exceeded',
    'insufficient_quota',
    'quota_exceeded',
    'model_quota_exhausted'
  ].includes(code);
}

function sessionKeyOf(headers: IncomingHttpHeaders, body: Record<string, unknown>): string {
  const header = headers['x-aicode-session-id'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  for (const key of ['prompt_cache_key', 'conversation_id']) {
    const value = body[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export class GatewayServer {
  private server: http.Server | null = null;
  private listening = false;
  private boundPort = 0;
  private sessions = new Map<string, string>();
  private cooldowns = new Map<string, { until: number; reason: string }>();

  constructor(
    private readonly hooks: GatewayHooks,
    private readonly port = 18980,
    private readonly host = '127.0.0.1',
    private readonly upstreamBase = hooks.upstreamBase || MODEL_GATEWAY
  ) {}

  get running(): boolean {
    return this.listening;
  }

  get baseUrl(): string {
    return `http://${this.host}:${this.boundPort || this.port}/v1`;
  }

  get rootUrl(): string {
    return `http://${this.host}:${this.boundPort || this.port}`;
  }

  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.boundPort || this.port);
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res);
      });
      server.keepAliveTimeout = 65_000;
      server.headersTimeout = 70_000;
      server.on('clientError', (_error, socket) => {
        try {
          socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        } catch {
          // ignore
        }
      });
      server.once('error', (error) => {
        this.server = null;
        this.listening = false;
        reject(error);
      });
      server.listen(this.port, this.host, () => {
        this.server = server;
        this.listening = true;
        const address = server.address();
        this.boundPort = typeof address === 'object' && address ? address.port : this.port;
        resolve(this.boundPort);
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.listening = false;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private authorized(req: IncomingMessage): boolean {
    const expected = this.hooks.authToken();
    if (!expected) return false;
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    return token === expected;
  }

  private tokenUsable(account: Account, now = Date.now()): boolean {
    if (account.disabled || !account.token) return false;
    if (account.expiresAt > 0 && account.expiresAt <= now + 15_000) return false;
    return true;
  }

  private orderCandidates(accounts: Account[], sessionKey: string): Account[] {
    const now = Date.now();
    const fresh = accounts.filter((a) => {
      const cd = this.cooldowns.get(a.id);
      return !cd || cd.until <= now;
    });
    const pool = fresh.length > 0 ? fresh : accounts;
    const ordered: Account[] = [];
    const stickyId = sessionKey ? this.sessions.get(sessionKey) : undefined;
    if (stickyId) {
      const sticky = pool.find((a) => a.id === stickyId);
      if (sticky) ordered.push(sticky);
    }
    for (const account of pool) {
      if (!ordered.includes(account)) ordered.push(account);
    }
    return ordered;
  }

  private bindSession(sessionKey: string, accountId: string): void {
    if (!sessionKey) return;
    this.sessions.delete(sessionKey);
    this.sessions.set(sessionKey, accountId);
    while (this.sessions.size > MAX_SESSION_STICKY) {
      const first = this.sessions.keys().next().value as string | undefined;
      if (!first) break;
      this.sessions.delete(first);
    }
  }

  private markError(accountId: string, reason: string, cooldownMs: number): void {
    this.cooldowns.set(accountId, { until: Date.now() + cooldownMs, reason });
  }

  private clearError(accountId: string): void {
    this.cooldowns.delete(accountId);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', `http://${this.host}:${this.boundPort || this.port}`);
      if (this.hooks.localRoutes && (await this.hooks.localRoutes(req, res, url))) return;
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/v1/health')) {
        const usable = this.hooks.accounts().filter((a) => this.tokenUsable(a) && a.apiKey);
        sendJson(res, 200, {
          ok: true,
          service: 'bohrium-gateway',
          port: this.boundPort || this.port,
          accounts: usable.length,
          models: this.hooks.models().length
        });
        return;
      }
      if (!this.authorized(req)) {
        sendJson(res, 401, {
          error: {
            message: 'Invalid API key',
            type: 'authentication_error',
            code: 'invalid_api_key'
          }
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        sendJson(res, 200, {
          object: 'list',
          data: this.hooks.models().map((m) => ({
            id: m.id,
            object: 'model',
            created: 0,
            owned_by: m.vendor || 'bohrium',
            name: m.name
          }))
        });
        return;
      }
      if (
        req.method === 'POST' &&
        (url.pathname === '/v1/chat/completions' || url.pathname === '/v1/responses')
      ) {
        await this.proxy(req, res, url.pathname);
        return;
      }
      sendJson(res, 404, {
        error: { message: `Not found: ${url.pathname}`, type: 'invalid_request_error' }
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!res.headersSent) {
        sendJson(res, 500, { error: { message, type: 'internal_error' } });
      } else {
        res.end();
      }
    }
  }

  private async proxy(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const isChat = pathname === '/v1/chat/completions';
    let raw: Buffer;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (e) {
      sendJson(res, 413, {
        error: { message: e instanceof Error ? e.message : 'request body error', type: 'invalid_request_error' }
      });
      return;
    }
    const parsed = asObject(parseJson(raw.toString('utf8')));
    if (!parsed) {
      sendJson(res, 400, { error: { message: 'request body must be a JSON object', type: 'invalid_request_error' } });
      return;
    }
    const body = parsed;
    if (isChat && !Array.isArray(body.messages)) {
      sendJson(res, 400, { error: { message: '缺少 messages', type: 'invalid_request_error' } });
      return;
    }
    const models = this.hooks.models();
    const model = resolveModelName(typeof body.model === 'string' ? body.model : '', models);
    body.model = model;
    const known = models.find((m) => m.id === model);
    if (isChat && body.thinking !== undefined && body.thinking !== null && body.reasoning_effort !== undefined) {
      // 上游拒绝同时携带 reasoning_effort 与 thinking（unsupported_provider_parameters）
      delete body.reasoning_effort;
    }
    if (isChat && body.reasoning_effort !== undefined) {
      const requested = typeof body.reasoning_effort === 'string' ? body.reasoning_effort : '';
      const effort = normalizeEffort(known, requested);
      if (effort) body.reasoning_effort = effort;
      else delete body.reasoning_effort;
    } else if (!isChat) {
      const reasoning = asObject(body.reasoning);
      if (reasoning) {
        if (typeof reasoning.effort === 'string') {
          const effort = normalizeEffort(known, reasoning.effort);
          if (effort) reasoning.effort = effort;
          else delete reasoning.effort;
        }
        if (Object.keys(reasoning).length === 0) delete body.reasoning;
      }
    }
    const wantStream = body.stream === true;
    const payload = JSON.stringify(body);
    const sessionKey = sessionKeyOf(req.headers, body);

    let accounts = this.hooks.accounts().filter((a) => this.tokenUsable(a));
    if (accounts.length === 0) {
      sendJson(res, 503, {
        error: {
          message: '没有可用的 Bohrium 账号，请先在插件页面登录或导入凭证',
          type: 'upstream_error',
          code: 'no_account'
        }
      });
      return;
    }
    if (!accounts.some((a) => a.apiKey)) {
      for (const account of accounts) {
        if (account.apiKey) continue;
        try {
          await this.hooks.ensureApiKey(account.id);
        } catch {
          // try next
        }
      }
    }
    accounts = this.hooks.accounts().filter((a) => this.tokenUsable(a) && Boolean(a.apiKey));
    if (accounts.length === 0) {
      sendJson(res, 503, {
        error: {
          message: '账号尚未配置 API Key，请在插件页面刷新账号或重新登录',
          type: 'upstream_error',
          code: 'no_api_key'
        }
      });
      return;
    }

    const candidates = this.orderCandidates(accounts, sessionKey);
    const maxAttempts = Math.min(candidates.length, 4);
    let lastStatus = 502;
    let lastBody = JSON.stringify({
      error: { message: '所有账号均请求失败', type: 'upstream_error' }
    });

    for (let i = 0; i < maxAttempts; i += 1) {
      const account = candidates[i];
      const started = Date.now();
      const url = `${this.upstreamBase}${isChat ? '/chat/completions' : '/responses'}`;
      let upstream: Awaited<ReturnType<typeof httpRequestStream>>;
      try {
        upstream = await httpRequestStream(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${account.apiKey}`,
            'Content-Type': 'application/json',
            Accept: wantStream ? 'text/event-stream' : 'application/json',
            'User-Agent': BROWSER_UA
          },
          body: payload,
          timeoutMs: 300_000
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.markError(account.id, message, 15_000);
        lastStatus = 502;
        lastBody = JSON.stringify({
          error: { message: `上游请求失败：${message}`, type: 'upstream_error', code: 'upstream_unreachable' }
        });
        this.hooks.log(`[gateway] ${accountLabel(account)} 上游请求失败：${message}`, 'warn');
        this.hooks.onCall({
          at: Date.now(),
          account: accountLabel(account),
          model,
          stream: wantStream,
          status: 502,
          ms: Date.now() - started,
          error: message
        });
        if (i + 1 < maxAttempts) continue;
        break;
      }

      const status = upstream.status;
      if (status < 200 || status >= 300) {
        let errText = '';
        try {
          errText = await readStreamText(upstream.stream, 1024 * 1024);
        } catch {
          errText = '';
        }
        const errMsg = errorMessageFromBody(errText) || `HTTP ${status}`;
        const cooldown =
          status === 429
            ? 300_000
            : status === 402
              ? 600_000
              : status === 401 || status === 403
                ? 60_000
                : 20_000;
        this.markError(account.id, errMsg, cooldown);
        this.hooks.log(`[gateway] ${accountLabel(account)} HTTP ${status} ${model}：${errMsg}`, 'warn');
        this.hooks.onCall({
          at: Date.now(),
          account: accountLabel(account),
          model,
          stream: wantStream,
          status,
          ms: Date.now() - started,
          error: errMsg
        });
        lastStatus = status;
        lastBody = errText || JSON.stringify({
          error: { message: errMsg, type: 'upstream_error', code: `http_${status}` }
        });
        if (shouldFailover(status, errText) && i + 1 < maxAttempts) continue;
        break;
      }

      this.clearError(account.id);
      if (sessionKey) this.bindSession(sessionKey, account.id);
      const contentType = String(
        upstream.headers['content-type'] ??
          (wantStream ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8')
      );

      if (wantStream) {
        res.writeHead(status, {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.flushHeaders();
        const stream = upstream.stream;
        let bytes = 0;
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = (): void => {
            if (done) return;
            done = true;
            resolve();
          };
          stream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (!res.writableEnded) res.write(chunk);
          });
          stream.on('end', () => {
            if (!res.writableEnded) res.end();
            finish();
          });
          stream.on('error', () => {
            if (!res.writableEnded) res.end();
            finish();
          });
          stream.on('close', finish);
          res.on('close', () => {
            if (!res.writableEnded) stream.destroy();
            finish();
          });
        });
        this.hooks.onCall({
          at: Date.now(),
          account: accountLabel(account),
          model,
          stream: true,
          status,
          ms: Date.now() - started,
          error: ''
        });
        this.hooks.log(`[gateway] ${model} · ${accountLabel(account)} · 流式完成 ${bytes}B`);
        return;
      }

      let text = '';
      try {
        text = await readStreamText(upstream.stream, 64 * 1024 * 1024);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.markError(account.id, message, 15_000);
        lastStatus = 502;
        lastBody = JSON.stringify({
          error: { message: `读取上游响应失败：${message}`, type: 'upstream_error' }
        });
        this.hooks.onCall({
          at: Date.now(),
          account: accountLabel(account),
          model,
          stream: false,
          status: 502,
          ms: Date.now() - started,
          error: message
        });
        if (i + 1 < maxAttempts) continue;
        break;
      }
      if (!res.headersSent) {
        res.writeHead(status, {
          'Content-Type': contentType,
          'Content-Length': Buffer.byteLength(text)
        });
        res.end(text);
      }
      this.hooks.onCall({
        at: Date.now(),
        account: accountLabel(account),
        model,
        stream: false,
        status,
        ms: Date.now() - started,
        error: ''
      });
      this.hooks.log(`[gateway] ${model} · ${accountLabel(account)} · 完成 ${text.length}B`);
      return;
    }

    if (!res.headersSent) {
      res.writeHead(lastStatus >= 400 ? lastStatus : 502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(lastBody)
      });
      res.end(lastBody);
    }
  }
}
