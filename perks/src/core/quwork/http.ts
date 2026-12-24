import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { URL } from 'node:url';

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

export interface HttpStreamResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32 });
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function decode(body: Buffer, headers: http.IncomingHttpHeaders): Buffer {
  const encoding = String(headers['content-encoding'] ?? '').toLowerCase();
  try {
    if (encoding.includes('gzip')) return zlib.gunzipSync(body);
    if (encoding.includes('deflate')) return zlib.inflateSync(body);
    if (encoding.includes('br')) return zlib.brotliDecompressSync(body);
  } catch {
    return body;
  }
  return body;
}

function makeHeaders(options: HttpOptions, body: Buffer | undefined): Record<string, string | number> {
  const headers: Record<string, string | number> = { ...(options.headers ?? {}) };
  const has = (name: string): boolean => Object.keys(headers).some((k) => k.toLowerCase() === name);
  if (!has('accept-encoding')) headers['Accept-Encoding'] = 'identity';
  if (body && !has('content-length')) headers['Content-Length'] = body.length;
  return headers;
}

export function httpRequest(url: string, options: HttpOptions = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const body = options.body === undefined
      ? undefined
      : Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body, 'utf8');
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const req = mod.request(
      parsed,
      {
        method: options.method ?? 'GET',
        headers: makeHeaders(options, body),
        agent: isHttps ? httpsAgent : httpAgent
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy(new Error(`response exceeds ${maxBytes} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const decoded = decode(Buffer.concat(chunks), res.headers);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: decoded.toString('utf8') });
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`request timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

export function httpRequestStream(url: string, options: HttpOptions = {}): Promise<HttpStreamResult> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const body = options.body === undefined
      ? undefined
      : Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body, 'utf8');
    const req = mod.request(
      parsed,
      {
        method: options.method ?? 'GET',
        headers: makeHeaders(options, body),
        agent: isHttps ? httpsAgent : httpAgent
      },
      (res) => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, stream: res });
      }
    );
    req.setTimeout(options.timeoutMs ?? 300_000, () => req.destroy(new Error('upstream timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
