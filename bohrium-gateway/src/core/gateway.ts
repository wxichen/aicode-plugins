import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { URL } from 'node:url';
import {
  BROWSER_UA,
  SIGMA_LLM_BASE,
  SIGMA_TAG,
  asObject,
  executionHeader,
  parseJson
} from './bohriumApi';
import { httpRequestStream, readStreamText } from './http';
import { normalizeEffort, resolveModelName } from './models';
import { ResponsesStream, chatToResponses, responsesToChat } from './responses';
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
  log(message: string, level?: 'info' | 'warn' | 'error'): void;
  onCall(entry: GatewayCallEntry): void;
  /** 测试可覆盖上游基址（不带上 /chat/completions）；生产用默认 Sigma LLM 基址。 */
  upstreamBase?: string;
  localRoutes?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_STICKY = 200;
const MAX_RETRY_ATTEMPTS = 4;

const DEFAULT_SYSTEM = 'You are a helpful assistant.';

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

function upstreamCode(obj: Record<string, unknown> | null): string {
  if (!obj) return '';
  const err = asObject(obj.error);
  const raw = err?.code ?? obj.code ?? '';
  return typeof raw === 'string' || typeof raw === 'number' ? String(raw).toLowerCase() : '';
}

function shouldFailover(status: number, body: string): boolean {
  if ([401, 402, 403, 408, 409, 429].includes(status) || status >= 500) return true;
  if ([400, 404, 405, 413, 422].includes(status)) return false;
  const obj = asObject(parseJson(body));
  return [
    'invalid_api_key',
    'unauthenticated',
    'account_not_opened',
    'rate_limit_exceeded',
    'insufficient_quota',
    'quota_exceeded',
    'model_quota_exhausted'
  ].includes(upstreamCode(obj));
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

/** Sigma LLM 要求首条消息是 system（国内版两种都接受，统一注入更稳）。 */
function ensureSystemFirst(messages: unknown[]): unknown[] {
  const first = asObject(messages[0]);
  const role = first ? String(first.role ?? '') : '';
  if (role === 'system' || role === 'developer') return messages;
  return [{ role: 'system', content: DEFAULT_SYSTEM }, ...messages];
}

function lastUserQuestion(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = asObject(messages[i]);
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .map((p) => {
          const o = asObject(p);
          return o && typeof o.text === 'string' ? o.text : '';
        })
        .join(' ')
        .trim();
    }
  }
  return '';
}

/** 单条 Chat SSE data 是否带「实质增量」（角色帧/空帧不算，可继续换号）。 */
function substantiveDelta(data: string): boolean {
  const obj = asObject(parseJson(data));
  if (!obj) return false;
  if (obj.usage !== undefined && obj.usage !== null) return true;
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  for (const raw of choices) {
    const ch = asObject(raw);
    if (!ch) continue;
    const delta = asObject(ch.delta);
    if (!delta) continue;
    const content = typeof delta.content === 'string' ? delta.content : '';
    const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
    const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    if (content || reasoning || calls.length > 0) return true;
  }
  return false;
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
    private readonly upstreamBase = hooks.upstreamBase || SIGMA_LLM_BASE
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

  private upstreamUrl(isChat: boolean): string {
    const endpoint = isChat ? '/chat/completions' : '/responses';
    const base = this.upstreamBase.replace(/\/+$/, '');
    return `${base}${endpoint}?tag=${encodeURIComponent(SIGMA_TAG)}`;
  }

  private upstreamHeaders(account: Account, question: string, accept: string): Record<string, string> {
    return {
      Authorization: `Bearer ${account.token}`,
      'X-Bohrium-Platform': 'web',
      'x-scix-execution': executionHeader(question),
      'Content-Type': 'application/json',
      Accept: accept,
      'User-Agent': BROWSER_UA
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', `http://${this.host}:${this.boundPort || this.port}`);
      if (this.hooks.localRoutes && (await this.hooks.localRoutes(req, res, url))) return;
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/v1/health')) {
        const usable = this.hooks.accounts().filter((a) => this.tokenUsable(a));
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
    const models = this.hooks.models();
    const requestedRaw = typeof parsed.model === 'string' ? parsed.model : '';
    const model = resolveModelName(requestedRaw, models);
    const known = models.find((m) => m.id === model);
    const wantStream = parsed.stream === true;
    const sessionKey = sessionKeyOf(req.headers, parsed);

    // Responses 请求先按 Responses → Chat 转换；上游只有 chat 端点。
    let body: Record<string, unknown>;
    if (isChat) {
      if (!Array.isArray(parsed.messages)) {
        sendJson(res, 400, { error: { message: '缺少 messages', type: 'invalid_request_error' } });
        return;
      }
      body = { ...parsed };
    } else {
      const converted = responsesToChat(parsed, model);
      body = converted.chat;
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    body.model = model;
    body.messages = ensureSystemFirst(Array.isArray(body.messages) ? body.messages : []);
    if (isChat && body.thinking !== undefined && body.thinking !== null && body.reasoning_effort !== undefined) {
      // 上游拒绝同时携带 reasoning_effort 与 thinking（unsupported_provider_parameters）
      delete body.reasoning_effort;
    }
    if (body.reasoning_effort !== undefined) {
      const requested = typeof body.reasoning_effort === 'string' ? body.reasoning_effort : '';
      const effort = normalizeEffort(known, requested);
      if (effort) body.reasoning_effort = effort;
      else delete body.reasoning_effort;
    }
    // 无论客户端是否要流式，都向上游要 SSE：非流式时在本地聚合完再回 JSON。
    body.stream = true;
    body.stream_options = { include_usage: true };
    const payload = JSON.stringify(body);
    const question = lastUserQuestion(Array.isArray(body.messages) ? body.messages : []);

    const accounts = this.hooks.accounts().filter((a) => this.tokenUsable(a));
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

    const candidates = this.orderCandidates(accounts, sessionKey);
    const maxAttempts = Math.min(candidates.length, MAX_RETRY_ATTEMPTS);
    let lastStatus = 502;
    let lastBody = JSON.stringify({
      error: { message: '所有账号均请求失败', type: 'upstream_error' }
    });

    for (let i = 0; i < maxAttempts; i += 1) {
      const account = candidates[i];
      const started = Date.now();
      const url = this.upstreamUrl(true);
      let upstream: Awaited<ReturnType<typeof httpRequestStream>>;
      try {
        upstream = await httpRequestStream(url, {
          method: 'POST',
          headers: this.upstreamHeaders(account, question, 'application/json, text/event-stream'),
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

      const delivered = await this.relayUpstream(upstream, res, {
        isChat,
        wantStream,
        model,
        account,
        started,
        sessionKey
      });
      if (delivered) return;

      // 上游返回 SSE 但还没给客户端写任何字节就失败（错误帧/异常帧）：可换号
      lastStatus = 502;
      lastBody = JSON.stringify({
        error: { message: '上游流异常结束', type: 'upstream_error', code: 'upstream_stream_error' }
      });
      this.markError(account.id, '上游流异常结束', 15_000);
      if (i + 1 < maxAttempts) continue;
      break;
    }

    if (!res.headersSent) {
      res.writeHead(lastStatus >= 400 ? lastStatus : 502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(lastBody)
      });
      res.end(lastBody);
    } else if (!res.writableEnded) {
      res.end();
    }
  }

  /**
   * 把上游 SSE 转发给客户端。
   * 返回 true 表示已经向客户端提交了响应（含错误帧）；false 表示未提交、可换号。
   */
  private async relayUpstream(
    upstream: Awaited<ReturnType<typeof httpRequestStream>>,
    res: ServerResponse,
    ctx: {
      isChat: boolean;
      wantStream: boolean;
      model: string;
      account: Account;
      started: number;
      sessionKey: string;
    }
  ): Promise<boolean> {
    const { isChat, wantStream, model, account, started, sessionKey } = ctx;
    const stream = upstream.stream;
    let committed = false;
    let lineBuf = '';
    let sawDone = false;
    let sawError = false;
    let errorText = '';
    const chatChunks: string[] = [];
    let responseId = `resp_${Date.now().toString(36)}`;
    const responsesStream = wantStream && !isChat
      ? new ResponsesStream(responseId, model, (event, data) => {
          if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        })
      : null;

    const commit = (): void => {
      if (committed) return;
      committed = true;
      this.clearError(account.id);
      if (sessionKey) this.bindSession(sessionKey, account.id);
      if (wantStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.flushHeaders?.();
        responsesStream?.start();
      }
    };

    const handleData = (data: string): void => {
      if (data === '[DONE]') {
        sawDone = true;
        return;
      }
      const obj = asObject(parseJson(data));
      if (obj && (obj.error !== undefined || (obj.code !== undefined && obj.code !== 0 && obj.choices === undefined))) {
        sawError = true;
        errorText = data;
        return;
      }
      chatChunks.push(data);
      if (wantStream) {
        if (!committed) {
          if (!substantiveDelta(data)) {
            // 角色帧/空帧不提交，保留换号窗口
            return;
          }
          commit();
        }
        if (isChat) {
          if (!res.writableEnded) res.write(`data: ${data}\n\n`);
        } else {
          const chunk = asObject(parseJson(data));
          if (chunk && responsesStream) responsesStream.feed(chunk);
        }
      } else {
        // 非流式：保留全部 chunk，在流结束后统一合并
      }
    };

    const done = await new Promise<{ error?: string }>((resolve) => {
      let settled = false;
      const finish = (error?: string): void => {
        if (settled) return;
        settled = true;
        unbind();
        resolve({ error });
      };
      const onData = (chunk: Buffer): void => {
        lineBuf += chunk.toString('utf8');
        let idx = lineBuf.indexOf('\n');
        while (idx >= 0) {
          let line = lineBuf.slice(0, idx);
          lineBuf = lineBuf.slice(idx + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line.startsWith('data:')) {
            handleData(line.slice(5).trim());
          }
          idx = lineBuf.indexOf('\n');
        }
      };
      const onEnd = (): void => finish();
      const onError = (e: Error): void => finish(e.message);
      const onResClose = (): void => {
        if (!res.writableEnded) stream.destroy();
        finish('client closed');
      };
      const unbind = (): void => {
        stream.off('data', onData);
        stream.off('end', onEnd);
        stream.off('error', onError);
        res.off('close', onResClose);
      };
      stream.on('data', onData);
      stream.on('end', onEnd);
      stream.on('error', onError);
      res.on('close', onResClose);
    });

    this.hooks.onCall({
      at: Date.now(),
      account: accountLabel(account),
      model,
      stream: wantStream,
      status: 200,
      ms: Date.now() - started,
      error: sawError ? errorMessageFromBody(errorText) : done.error && done.error !== 'client closed' ? done.error : ''
    });

    if (sawError || (!sawDone && done.error && done.error !== 'client closed')) {
      // 还没提交：允许换号
      if (!committed) {
        this.hooks.log(
          `[gateway] ${accountLabel(account)} ${model} 流异常：${sawError ? errorMessageFromBody(errorText) : done.error}`,
          'warn'
        );
        return false;
      }
      if (wantStream) {
        if (isChat) {
          const err = JSON.stringify({
            error: { message: sawError ? errorMessageFromBody(errorText) : done.error || '上游流异常', type: 'upstream_error' }
          });
          if (!res.writableEnded) {
            res.write(`data: ${err}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }
        } else if (!res.writableEnded) {
          res.write(
            `event: response.failed\ndata: ${JSON.stringify({
              response: { id: responseId, status: 'failed', error: { message: sawError ? errorMessageFromBody(errorText) : done.error } }
            })}\n\n`
          );
          res.end();
        }
      } else if (!res.writableEnded) {
        sendJson(res, 502, { error: { message: '上游流异常结束', type: 'upstream_error' } });
      }
      return true;
    }

    if (wantStream) {
      if (!committed) {
        // 上游成功但没有实质增量：补一个最小空流 + 结束标记
        commit();
      }
      if (isChat) {
        if (!res.writableEnded) res.write('data: [DONE]\n\n');
      } else if (responsesStream) {
        responsesStream.finish();
      }
      if (!res.writableEnded) res.end();
      this.hooks.log(`[gateway] ${model} · ${accountLabel(account)} · 流式完成`);
      return true;
    }

    // 非流式 Chat：把上游 SSE 聚合回 JSON
    const merged = mergeChatChunks(chatChunks, model);
    if (!res.writableEnded) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      if (isChat) {
        res.end(JSON.stringify(merged.chat));
      } else {
        res.end(JSON.stringify(chatToResponses(merged.chat, model, responseId)));
      }
    }
    this.hooks.log(`[gateway] ${model} · ${accountLabel(account)} · 完成`);
    return true;
  }
}

function mergeChatChunks(payloads: string[], fallbackModel: string): {
  chat: Record<string, unknown>;
} {
  let id = '';
  let model = fallbackModel;
  let finishReason: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let content = '';
  let reasoning = '';
  const toolCalls = new Map<number, { id: string; name: string; args: string }>();

  for (const raw of payloads) {
    const data = raw.trim();
    if (!data || data === '[DONE]') continue;
    const obj = asObject(parseJson(data));
    if (!obj) continue;
    if (!id && typeof obj.id === 'string') id = obj.id;
    if (typeof obj.model === 'string' && obj.model) model = obj.model;
    const usage = asObject(obj.usage);
    if (usage) {
      inputTokens = Number(usage.prompt_tokens) || inputTokens;
      outputTokens = Number(usage.completion_tokens) || outputTokens;
    }
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    for (const rawChoice of choices) {
      const choice = asObject(rawChoice);
      if (!choice) continue;
      const delta = asObject(choice.delta) ?? asObject(choice.message);
      if (!delta) continue;
      if (typeof delta.content === 'string') content += delta.content;
      if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
      const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (const rawCall of calls) {
        const call = asObject(rawCall);
        if (!call) continue;
        const index = Number(call.index) || 0;
        const current = toolCalls.get(index) ?? { id: '', name: '', args: '' };
        if (typeof call.id === 'string' && call.id) current.id = call.id;
        const fn = asObject(call.function);
        if (fn) {
          if (typeof fn.name === 'string' && fn.name) current.name = fn.name;
          if (typeof fn.arguments === 'string') current.args += fn.arguments;
        }
        toolCalls.set(index, current);
      }
      if (typeof choice.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason;
    }
  }

  const message: Record<string, unknown> = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size > 0) {
    message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        type: 'function',
        function: { name: call.name, arguments: call.args || '{}' }
      }));
  }
  return {
    chat: {
      id: id || `chatcmpl_${Date.now().toString(36)}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message, finish_reason: finishReason || 'stop' }],
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens
      }
    }
  };
}
