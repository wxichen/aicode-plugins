/**
 * AWS SigV4 签名与 S3 分段上传。
 *
 * 只在 123 网盘拿不到服务端预签名 `UploadId` 时使用：这时要用 AccessKey
 * 自己签，region 固定 `123pan`、寻址方式为 path-style。
 */

import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { request, type Headers } from './http';
import { xmlError, xmlValue } from '../core/format';
import { sendRange } from './exec';
import { PluginError } from '../core/errors';

const MIN_PART_SIZE = 8 * 1024 * 1024;

function sha256Hex(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** 按 RFC 3986 编码：保留 `-_.~`，其余（含 `/`）都编码。 */
function encodeSegment(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeKey(key: string): string {
  return key.split('/').map(encodeSegment).join('/');
}

function stampNow(): { stamp: string; date: string } {
  const now = new Date();
  const stamp =
    `${now.getUTCFullYear()}` +
    `${String(now.getUTCMonth() + 1).padStart(2, '0')}` +
    `${String(now.getUTCDate()).padStart(2, '0')}T` +
    `${String(now.getUTCHours()).padStart(2, '0')}` +
    `${String(now.getUTCMinutes()).padStart(2, '0')}` +
    `${String(now.getUTCSeconds()).padStart(2, '0')}Z`;
  return { stamp, date: stamp.slice(0, 8) };
}

/** SigV4 要对分片内容本身求摘要，本地与远端各走一条读取路径。 */
async function sha256FileRange(
  source: { path: string; local: boolean },
  start: number,
  stop: number
): Promise<string> {
  if (source.local) {
    // 分片可能有 8 MiB 以上，用流式哈希避免整片驻留内存。
    return new Promise<string>((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = createReadStream(source.path, { start, end: stop - 1 });
      stream.on('data', (chunk) => hash.update(chunk as Buffer));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }
  const { hostCall } = await import('@jieapi/plugin-sdk');
  const quoted = `'${source.path.replace(/'/g, `'\\''`)}'`;
  const result = await hostCall<{ output: string; exitCode: number | null }>('host.bash', {
    command: `tail -c +${start + 1} -- ${quoted} | head -c ${stop - start} | sha256sum | cut -d' ' -f1`,
    timeout: 300
  });
  const value = result.output.trim().split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new PluginError('HASH_FAILED', '远端计算分片摘要失败');
  }
  return value.toLowerCase();
}

export interface S3Options {
  endpoint: string;
  bucket: string;
  objectKey: string;
  accessKey: string;
  secretKey: string;
  securityToken: string;
  region: string;
}

/** 生成一次请求的签名头；query 用 `[key, value]` 数组以保留重复键与空值。 */
export function signRequest(
  options: S3Options,
  input: {
    method: string;
    path: string;
    query?: Array<[string, string]>;
    payloadHash: string;
    contentType?: string;
  }
): Headers {
  const { stamp, date } = stampNow();
  const origin = new URL(options.endpoint).origin;
  const host = new URL(origin).host;
  const query = (input.query ?? [])
    .map(([key, value]) => [encodeSegment(key), encodeSegment(value)] as [string, string])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  const canonicalQuery = query.map(([key, value]) => `${key}=${value}`).join('&');

  const headers: Array<[string, string]> = [['host', host]];
  if (options.securityToken) headers.push(['x-amz-security-token', options.securityToken]);
  headers.push(['x-amz-content-sha256', input.payloadHash]);
  headers.push(['x-amz-date', stamp]);
  if (input.contentType) headers.push(['content-type', input.contentType]);
  headers.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const headerNames = headers.map(([key]) => key).join(';');
  const canonicalHeaders = headers.map(([key, value]) => `${key}:${value}\n`).join('');
  const canonical = `${input.method}\n${input.path}\n${canonicalQuery}\n${canonicalHeaders}\n${headerNames}\n${input.payloadHash}`;

  const scope = `${date}/${options.region}/s3/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${sha256Hex(canonical)}`;
  let signingKey = hmac(`AWS4${options.secretKey}`, date);
  signingKey = hmac(signingKey, options.region);
  signingKey = hmac(signingKey, 's3');
  signingKey = hmac(signingKey, 'aws4_request');
  const signature = hmac(signingKey, toSign).toString('hex');

  const result: Headers = {
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': stamp,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${options.accessKey}/${scope}, ` +
      `SignedHeaders=${headerNames}, Signature=${signature}`
  };
  if (options.securityToken) result['x-amz-security-token'] = options.securityToken;
  if (input.contentType) result['Content-Type'] = input.contentType;
  return result;
}

/** S3 分段上传：分片 → 合并，sign 回调让每个请求按当时的载荷重签。 */
export async function s3Multipart(
  options: S3Options,
  source: { path: string; local: boolean; size: number; mime: string },
  onProgress?: (sent: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const origin = new URL(options.endpoint).origin;
  const basePath = `/${options.bucket}/${encodeKey(options.objectKey)}`;
  const partSize = Math.max(MIN_PART_SIZE, Math.ceil(source.size / 9000));

  const send = async (
    method: string,
    path: string,
    query: Array<[string, string]>,
    payload: Buffer,
    contentType?: string,
    timeoutMs = 180_000
  ) => {
    const headers = signRequest(options, {
      method,
      path,
      query,
      payloadHash: sha256Hex(payload),
      contentType
    });
    return request(origin + path + (query.length ? `?${query.map(([k, v]) => `${encodeSegment(k)}=${encodeSegment(v)}`).join('&')}` : ''), {
      method,
      headers,
      body: payload.length ? payload : undefined,
      timeoutMs,
      signal
    });
  };

  if (source.size <= partSize) {
    const headers = signRequest(options, {
      method: 'PUT',
      path: basePath,
      query: [],
      payloadHash: await sha256FileRange(source, 0, source.size),
      contentType: source.mime
    });
    const response = await sendRange(source, {
      url: origin + basePath,
      method: 'PUT',
      headers,
      start: 0,
      stop: source.size
    });
    if (response.status < 200 || response.status >= 300 || xmlError(response.body)) {
      throw new PluginError('UPLOAD_FAILED', `网盘上传服务返回错误（HTTP ${response.status}）`);
    }
    onProgress?.(source.size);
    return;
  }

  const initiated = await send('POST', basePath, [['uploads', '']], Buffer.alloc(0), 'application/xml');
  if (initiated.status < 200 || initiated.status >= 300 || xmlError(initiated.body.toString('utf8'))) {
    throw new PluginError('UPLOAD_FAILED', `网盘无法创建分段上传（HTTP ${initiated.status}）`);
  }
  const uploadId = xmlValue(initiated.body.toString('utf8'), 'UploadId');
  if (!uploadId) throw new PluginError('UPLOAD_FAILED', '网盘未创建分段上传任务');

  const etags: string[] = [];
  let sent = 0;
  const count = Math.ceil(source.size / partSize);
  for (let index = 0; index < count; index += 1) {
    if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
    const start = index * partSize;
    const stop = Math.min(source.size, start + partSize);
    const query: Array<[string, string]> = [
      ['partNumber', String(index + 1)],
      ['uploadId', uploadId]
    ];
    const headers = signRequest(options, {
      method: 'PUT',
      path: basePath,
      query,
      payloadHash: await sha256FileRange(source, start, stop),
      contentType: source.mime
    });
    const queryString = query
      .map(([key, value]) => `${encodeSegment(key)}=${encodeSegment(value)}`)
      .join('&');
    const response = await sendRange(source, {
      url: `${origin}${basePath}?${queryString}`,
      method: 'PUT',
      headers,
      start,
      stop
    });
    if (response.status < 200 || response.status >= 300) {
      throw new PluginError('UPLOAD_FAILED', `文件上传失败（HTTP ${response.status}）`);
    }
    const value = response.header('etag');
    if (!value) throw new PluginError('UPLOAD_FAILED', '网盘未确认上传分段');
    etags.push(value);
    sent = stop;
    onProgress?.(sent);
  }

  const xml =
    '<CompleteMultipartUpload>' +
    etags
      .map((etag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`)
      .join('') +
    '</CompleteMultipartUpload>';
  const completed = await send('POST', basePath, [['uploadId', uploadId]], Buffer.from(xml, 'utf8'), 'application/xml');
  const text = completed.body.toString('utf8');
  if (completed.status < 200 || completed.status >= 300 || xmlError(text)) {
    throw new PluginError('UPLOAD_FAILED', `合并上传分段失败（HTTP ${completed.status}）`);
  }
}
