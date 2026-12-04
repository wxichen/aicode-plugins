/**
 * 轻量 HTTP 客户端：只用 node:http(s)，不假设容器里 fetch/undici 的版本。
 *
 * 网盘接口普遍需要「跟随 302」「读 Set-Cookie 刷新签名」「按 Range 取分片」，
 * 这三件事内置模块都能直接做，比第三方库更可控。
 */

import { request as requestOf } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { URL } from 'node:url';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

export type Headers = Record<string, string>;

export interface HttpOptions {
  method?: string;
  headers?: Headers;
  body?: string | Buffer;
  timeoutMs?: number;
  /** 最多跟随的重定向次数，默认 0。 */
  maxRedirects?: number;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  setCookies: string[];
  body: Buffer;
}

const DEFAULT_TIMEOUT = 30_000;
const MAX_BODY = 64 * 1024 * 1024;

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const raw = headers[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

function decodeBody(buffer: Buffer, encoding: string): Buffer {
  switch (encoding.toLowerCase()) {
    case 'gzip':
      return gunzipSync(buffer);
    case 'deflate':
      return inflateSync(buffer);
    case 'br':
      return brotliDecompressSync(buffer);
    default:
      return buffer;
  }
}

function parseSetCookies(raw: string[] | string | undefined): string[] {
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

interface RawResponse {
  response: IncomingMessage;
  body: Buffer;
}

function send(
  target: URL,
  method: string,
  headers: Headers,
  body: string | Buffer | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = (target.protocol === 'http:' ? requestOf : httpsRequest)(
      target,
      { method, headers },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          // 防止错误页或无限流把进程撑爆；正常 JSON 与分片都远小于该上限。
          if (size > MAX_BODY) {
            req.destroy(new Error('响应体过大'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            const raw = Buffer.concat(chunks);
            const decoded = decodeBody(raw, headerValue(response.headers, 'content-encoding'));
            finish(null, { response, body: decoded });
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
        response.on('error', (error) => finish(error));
      }
    );

    let settled = false;
    const finish = (error: Error | null, value?: RawResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value!);
    };
    const onAbort = () => req.destroy(new Error('请求已取消'));
    const timer = setTimeout(() => {
      req.destroy(new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）：${target.toString()}`));
    }, timeoutMs);

    if (signal) {
      if (signal.aborted) {
        req.destroy(new Error('请求已取消'));
        return;
      }
      signal.addEventListener('abort', onAbort);
    }
    req.on('error', (error) => finish(error));
    if (body === undefined) req.end();
    else req.end(body);
  });
}

export async function request(url: string, options: HttpOptions = {}): Promise<HttpResponse> {
  let target = new URL(url);
  let method = (options.method ?? 'GET').toUpperCase();
  let body = options.body;
  const headers: Headers = { ...(options.headers ?? {}) };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const maxRedirects = options.maxRedirects ?? 0;

  for (let hop = 0; ; hop += 1) {
    const { response, body: responseBody } = await send(
      target,
      method,
      headers,
      body,
      timeoutMs,
      options.signal
    );
    const status = response.statusCode ?? 0;
    const location = headerValue(response.headers, 'location');

    if (maxRedirects > 0 && hop < maxRedirects && location && [301, 302, 303, 307, 308].includes(status)) {
      const next = new URL(location, target);
      if (status === 303 || (status === 302 && method === 'POST')) {
        method = 'GET';
        body = undefined;
        for (const key of Object.keys(headers)) {
          if (/^(content-type|content-length)$/i.test(key)) delete headers[key];
        }
      }
      // 跨域重定向会落到 CDN 上，账号 Cookie 与签名头不能带过去。
      if (next.host !== target.host) {
        for (const key of Object.keys(headers)) {
          if (/^(cookie|authorization)$/i.test(key)) delete headers[key];
        }
      }
      target = next;
      continue;
    }

    return {
      status,
      headers: response.headers,
      setCookies: parseSetCookies(response.headers['set-cookie']),
      body: responseBody
    };
  }
}

export function header(response: HttpResponse, name: string): string {
  return headerValue(response.headers, name);
}

/** JSON 解析；失败时把响应前 300 字节带进错误，便于判断是登录失效还是风控页。 */
export function parseJson<T = any>(response: HttpResponse, label: string): T {
  const text = response.body.toString('utf8');
  try {
    return JSON.parse(text) as T;
  } catch {
    const preview = text.slice(0, 300).replace(/\s+/g, ' ');
    throw new Error(`${label}返回了非 JSON 内容（HTTP ${response.status}）：${preview}`);
  }
}

/** 把 Set-Cookie 合并进原 Cookie 串：同名覆盖、顺序保持。 */
export function mergeCookies(base: string, setCookies: string[]): string {
  const order: string[] = [];
  const values = new Map<string, string>();
  const add = (key: string, value: string) => {
    const k = key.trim();
    if (!k) return;
    if (!values.has(k)) order.push(k);
    values.set(k, value.trim());
  };
  for (const part of base.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) add(part.slice(0, eq), part.slice(eq + 1));
  }
  for (const cookie of setCookies) {
    const first = cookie.split(';')[0] ?? '';
    const eq = first.indexOf('=');
    if (eq > 0) add(first.slice(0, eq), first.slice(eq + 1));
  }
  return order.map((key) => `${key}=${values.get(key)}`).join('; ');
}

export function replaceCookie(cookie: string, key: string, value: string): string {
  const parts = cookie
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item && !item.startsWith(`${key}=`));
  parts.push(`${key}=${value}`);
  return parts.join('; ');
}

export function readCookie(cookie: string, key: string): string {
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim().toLowerCase() === key.toLowerCase()) {
      return part.slice(eq + 1).trim();
    }
  }
  return '';
}
