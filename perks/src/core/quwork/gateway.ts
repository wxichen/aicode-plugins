/**
 * 本地 OpenAI 兼容网关：把 AiCode 的模型请求转发到 QuWork 模型平面。
 *
 * AiCode 的 OpenAI 适配器发不了 QuWork 要求的 `User-Agent: pi/1.5.0 ...`
 * （模型平面不带这个 UA 会回 405 HTML），所以用它做一层本机中转：
 *   AiCode → http://127.0.0.1:18981/v1 → https://llm.quwork.cn/v1
 * 转发时补 UA、X-QurWork-* 头，并按 QuWork 客户端形态补请求体字段
 * （stream 恒为 true、stream_options、deepseek 的 thinking）。
 * 非流式请求在本地聚合 SSE 后回 JSON。
 */
import http from 'node:http';
import { URL } from 'node:url';
import { QUWORK_MODEL_BASE, quworkModelHeaders } from './constants';
import { httpRequestStream } from './http';
import { isDeepseekModel, shapeRequestBody } from './shape';
import type { QuworkModel } from './models';

export interface GatewayAccount {
  apiKey: string;
}

export interface GatewayHooks {
  account(): GatewayAccount | null;
  models(): QuworkModel[];
  /** 本地网关的访问口令（AiCode 写入提供商 API Key）。 */
  authToken(): string;
  log(message: string, level?: 'info' | 'warn' | 'error'): void;
  onLocalUnauthorized?(): void;
  onStopped?(): void;
  /** 上游返回 401 时让账号层去刷新 Key（旁路，不阻塞当前响应）。 */
  onUnauthorized?(): void;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function errorPayload(message: string, type = 'invalid_request_error', code = ''): Record<string, unknown> {
  return { error: { message, type, code, param: '' } };
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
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

function upstreamErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const err = parsed.error as Record<string, unknown> | undefined;
    if (err && typeof err.message === 'string') return err.message;
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // 非 JSON，按文本截断
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** 流式 chunk 是否已经带实质增量（角色帧/空帧不提交，保留换号与报错窗口）。 */
function hasSubstantiveDelta(data: string): boolean {
  try {
    const obj = JSON.parse(data) as Record<string, unknown>;
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    for (const raw of choices) {
      const choice = raw as Record<string, unknown>;
      const delta = (choice.delta ?? choice.message) as Record<string, unknown> | undefined;
      if (!delta) continue;
      if (typeof delta.content === 'string' && delta.content) return true;
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) return true;
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** 把流式 chunk 聚合成非流式 chat.completion。 */
export function mergeStreamToCompletion(chunks: string[], fallbackModel: string): Record<string, unknown> {
  let id = '';
  let model = fallbackModel;
  let finishReason: string | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let content = '';
  let reasoning = '';
  const toolCalls = new Map<number, { id: string; name: string; args: string }>();

  for (const raw of chunks) {
    const data = raw.trim();
    if (!data || data === '[DONE]') continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(data) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!id && typeof obj.id === 'string') id = obj.id;
    if (typeof obj.model === 'string' && obj.model) model = obj.model;
    const usage = obj.usage as Record<string, unknown> | undefined;
    if (usage) {
      promptTokens = Number(usage.prompt_tokens) || promptTokens;
      completionTokens = Number(usage.completion_tokens) || completionTokens;
    }
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    for (const rawChoice of choices) {
      const choice = rawChoice as Record<string, unknown>;
      const delta = (choice.delta ?? choice.message) as Record<string, unknown> | undefined;
      if (delta) {
        if (typeof delta.content === 'string') content += delta.content;
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
        const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const rawCall of calls) {
          const call = rawCall as Record<string, unknown>;
          const index = Number(call.index) || 0;
          const current = toolCalls.get(index) ?? { id: '', name: '', args: '' };
          if (typeof call.id === 'string' && call.id) current.id = call.id;
          const fn = call.function as Record<string, unknown> | undefined;
          if (fn) {
            if (typeof fn.name === 'string' && fn.name) current.name = fn.name;
            if (typeof fn.arguments === 'string') current.args += fn.arguments;
          }
          toolCalls.set(index, current);
        }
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
    id: id || `chatcmpl_${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finishReason || 'stop' }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens
    }
  };
}

export class QuworkGateway {
  private server: http.Server | null = null;
  private boundPort = 0;
  private readonly stopping = new WeakSet<http.Server>();
  private readonly upstreamBase: string;

  constructor(
    private readonly hooks: GatewayHooks,
    private readonly port: number,
    private readonly host = '127.0.0.1',
    upstreamBase = QUWORK_MODEL_BASE
  ) {
    this.upstreamBase = upstreamBase.replace(/\/+$/, '');
  }

  get running(): boolean {
    return this.server?.listening === true;
  }

  get baseUrl(): string {
    return `http://${this.host}:${this.boundPort || this.port}/v1`;
  }

  start(): Promise<number> {
    if (this.running) return Promise.resolve(this.boundPort || this.port);
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          this.hooks.log(`[quwork-gateway] 处理请求失败：${message}`, 'error');
          if (!res.headersSent) sendJson(res, 500, errorPayload(message, 'server_error'));
          else if (!res.writableEnded) res.end();
        });
      });
      server.keepAliveTimeout = 65_000;
      server.headersTimeout = 70_000;
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.off('error', reject);
        server.on('error', (error) => this.hooks.log(`[quwork-gateway] 监听异常：${error.message}`, 'warn'));
        server.on('close', () => {
          if (this.server === server) this.server = null;
          if (!this.stopping.has(server)) this.hooks.onStopped?.();
        });
        this.server = server;
        const address = server.address();
        this.boundPort = typeof address === 'object' && address ? address.port : this.port;
        resolve(this.boundPort);
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    this.stopping.add(server);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private authorized(req: http.IncomingMessage): boolean {
    const expected = this.hooks.authToken();
    if (!expected) return false;
    const header = req.headers.authorization ?? '';
    const token = /^Bearer +([^\s]+)$/i.exec(header.trim())?.[1];
    return token === expected;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${this.host}:${this.boundPort || this.port}`);
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/v1/health')) {
      const account = this.hooks.account();
      sendJson(res, 200, {
        ok: true,
        service: 'quwork-gateway',
        port: this.boundPort || this.port,
        loggedIn: Boolean(account?.apiKey),
        models: this.hooks.models().length
      });
      return;
    }
    if (!this.authorized(req)) {
      this.hooks.onLocalUnauthorized?.();
      sendJson(res, 401, errorPayload(
        'QuWork 本地网关鉴权失败，请重新打开「免费模型福利 → QuWork」同步口令后重试。若仍失败，请检查提供商的多 Key 模式和自定义鉴权头。',
        'authentication_error', 'invalid_api_key'
      ));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      sendJson(res, 200, {
        object: 'list',
        data: this.hooks.models().map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'quwork', name: m.name }))
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      await this.proxyChat(req, res);
      return;
    }
    sendJson(res, 404, errorPayload(`Not found: ${url.pathname}`, 'invalid_request_error', 'not_found'));
  }

  private async proxyChat(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const account = this.hooks.account();
    if (!account?.apiKey) {
      sendJson(res, 503, errorPayload('还未登录 QuWork 账号，请先在福利页登录', 'server_error', 'not_logged_in'));
      return;
    }
    let raw: Buffer;
    try {
      raw = await readBody(req);
    } catch (error) {
      sendJson(res, 413, errorPayload(error instanceof Error ? error.message : '请求体读取失败'));
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    } catch {
      sendJson(res, 400, errorPayload('请求体不是合法 JSON'));
      return;
    }
    if (!Array.isArray(parsed.messages)) {
      sendJson(res, 400, errorPayload('缺少 messages'));
      return;
    }
    const wantStream = parsed.stream === true;
    const body = shapeRequestBody(parsed);
    const payload = JSON.stringify(body);

    const upstream = await httpRequestStream(`${this.upstreamBase}/chat/completions`, {
      method: 'POST',
      headers: { ...quworkModelHeaders(account.apiKey), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: payload,
      timeoutMs: 300_000
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.hooks.log(`[quwork-gateway] 上游请求失败：${message}`, 'warn');
      sendJson(res, 502, errorPayload(`上游请求失败：${message}`, 'upstream_error', 'upstream_unreachable'));
      return null;
    });
    if (!upstream) return;

    if (upstream.status === 401) this.hooks.onUnauthorized?.();

    if (upstream.status < 200 || upstream.status >= 300) {
      const text = await readStream(upstream.stream, 512 * 1024);
      const message = upstreamErrorMessage(text) || `HTTP ${upstream.status}`;
      this.hooks.log(`[quwork-gateway] 上游 HTTP ${upstream.status}：${message}`, 'warn');
      sendJson(res, upstream.status, errorPayload(message, 'upstream_error', `http_${upstream.status}`));
      return;
    }

    this.hooks.log(`[quwork-gateway] ${String(body.model ?? '')} · ${wantStream ? '流式' : '非流式'}`);
    let committed = false;
    let lineBuf = '';
    const chunks: string[] = [];
    let sawError = '';
    let sawContent = false;
    let done = false;
    let finished = false;
    let broken = false;

    const commit = (): void => {
      if (committed || !wantStream) return;
      committed = true;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.flushHeaders?.();
    };

    const onData = (chunk: string): void => {
      lineBuf += chunk;
      let idx = lineBuf.indexOf('\n');
      while (idx >= 0) {
        let line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data === '[DONE]') done = true;
          else if (data && !done && !sawError) {
            const obj = safeJson(data);
            if (!obj) sawError = '上游流数据格式不正确';
            else if (obj.error !== undefined) sawError = data;
            else {
              if (Array.isArray(obj.choices) && obj.choices.some(c => c?.finish_reason)) finished = true;
              sawContent ||= hasSubstantiveDelta(data);
              if (!wantStream) chunks.push(data);
              else if (sawContent) {
                commit();
                if (!res.writableEnded) res.write(`data: ${data}\n\n`);
              }
            }
          }
        }
        idx = lineBuf.indexOf('\n');
      }
    };

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        upstream.stream.off('data', onData);
        upstream.stream.off('end', finish);
        upstream.stream.off('error', onError);
        upstream.stream.off('close', finish);
        res.off('close', onResClose);
        resolve();
      };
      const onError = (): void => {
        broken = true;
        finish();
      };
      const onResClose = (): void => {
        if (!res.writableEnded) upstream.stream.destroy();
        finish();
      };
      upstream.stream.setEncoding('utf8');
      upstream.stream.on('data', onData);
      upstream.stream.on('end', finish);
      upstream.stream.on('error', onError);
      upstream.stream.on('close', finish);
      res.on('close', onResClose);
      if (res.destroyed) onResClose();
    });

    if (res.destroyed || res.writableEnded) return;
    if (lineBuf && !broken) onData('\n');
    if (!sawError && !sawContent) sawError = '上游没有返回有效内容';
    if (!sawError && !done && (broken || !upstream.stream.complete || !finished)) sawError = '上游响应中断，回复可能不完整';
    if (sawError && !committed) {
      const message = upstreamErrorMessage(sawError);
      this.hooks.log(`[quwork-gateway] 上游流错误：${message}`, 'warn');
      sendJson(res, 502, errorPayload(message, 'upstream_error', 'upstream_stream_error'));
      return;
    }
    if (!wantStream) {
      const completion = mergeStreamToCompletion(chunks, String(body.model ?? ''));
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(completion));
      }
      return;
    }
    if (!committed) commit();
    if (sawError && !res.writableEnded) {
      res.end(`data: ${JSON.stringify(errorPayload(upstreamErrorMessage(sawError), 'upstream_error', 'upstream_stream_error'))}\n\n`);
      return;
    }
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readStream(stream: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

export { isDeepseekModel };
