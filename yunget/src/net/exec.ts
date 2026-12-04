/**
 * 上传通道：把「带请求头的字节 PUT/POST」交给执行环境自己完成。
 *
 * 为什么不能一律在插件里发：插件进程跑在手机容器，而工作区文件在远端服务器上，
 * 单个分片 8–16 MiB，既不能整块塞进 `host.bash` 的输出，也不能用 `host.fs.readBinary`
 * （单次上限 512 KiB、且不支持偏移）。所以远端文件由远端 curl 直接读文件上传，
 * 插件只负责算签名、写请求头与读回结果。
 *
 * 本地文件仍走进程内 HTTP：少一次临时文件落盘。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { request } from './http';
import { readChunk } from '../core/files';
import { PluginError } from '../core/errors';

export interface UploadSource {
  path: string;
  local: boolean;
}

export interface RangeResponse {
  status: number;
  /** 响应体文本（分段上传的返回值通常很小）。 */
  body: string;
  /** 单值响应头的取值（大小写不敏感）。 */
  header(name: string): string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function tempStem(): string {
  return `/tmp/yunget-${process.pid}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

/** curl 的 `-K` 配置文件：一行一个 header，避免命令行长度与引号问题。 */
function curlConfig(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([key, value]) => {
      const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `header = "${key}: ${escaped}"`;
    })
    .join('\n');
}

interface ShellResult {
  output: string;
  exitCode: number | null;
  truncated: boolean;
}

async function shell(command: string, timeout: number): Promise<ShellResult> {
  return hostCall<ShellResult>('host.bash', { command, timeout });
}

/**
 * 发送 `[start, stop)` 区间的字节。
 *
 * 远端模式下会先把该区间落到临时文件，再让 curl 用 `--data-binary @file` 发出去；
 * 结束后连同请求头配置一并清理。
 */
export async function sendRange(
  source: UploadSource,
  input: {
    url: string;
    method: string;
    headers: Record<string, string>;
    start: number;
    stop: number;
    timeoutMs?: number;
  }
): Promise<RangeResponse> {
  const length = Math.max(0, input.stop - input.start);
  const timeoutMs = input.timeoutMs ?? 180_000;

  if (source.local) {
    const bytes = await readChunk(source.path, true, input.start, length);
    const headers: Record<string, string> = { ...input.headers };
    headers['Content-Length'] = String(bytes.length);
    const response = await request(input.url, {
      method: input.method,
      headers,
      body: bytes.length ? bytes : undefined,
      timeoutMs
    });
    return {
      status: response.status,
      body: response.body.toString('utf8'),
      header: (name) => {
        const raw = response.headers[name.toLowerCase()];
        return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
      }
    };
  }

  const stem = tempStem();
  const partFile = `${stem}.part`;
  const configFile = `${stem}.cfg`;
  const headerFile = `${stem}.hdr`;
  const bodyFile = `${stem}.body`;

  const config = curlConfig(input.headers);
  await hostCall('host.fs.write', { path: configFile, content: config });

  const slice =
    length > 0
      ? `tail -c +${input.start + 1} -- ${shellQuote(source.path)} | head -c ${length} > ${partFile}`
      : `: > ${partFile}`;
  const seconds = Math.max(30, Math.ceil(timeoutMs / 1000));
  const curl =
    `curl -sS --max-time ${seconds} -K ${configFile} -X ${input.method} ` +
    `-o ${bodyFile} -D ${headerFile} -w '%{http_code}' ` +
    (length > 0 ? `--data-binary @${partFile} ` : '') +
    shellQuote(input.url);

  const script = `${slice} && ${curl}; ec=$?; echo; echo "__EXIT:$ec"; rm -f ${configFile} ${partFile}`;
  const result = await shell(script, Math.min(300, seconds + 20));
  if (result.truncated) {
    log('上传结果输出被截断，按失败处理');
  }

  const output = result.output;
  const exitMatch = /__EXIT:(\d+)/.exec(output);
  const exitCode = exitMatch ? Number(exitMatch[1]) : result.exitCode;
  const statusMatch = /(\d{3})\s*$/.exec(output.replace(/__EXIT:\d+\s*$/, '').trim());
  const status = statusMatch ? Number(statusMatch[1]) : 0;

  if (exitCode !== 0 || !status) {
    const detail = await shell(`cat ${bodyFile} 2>/dev/null | head -c 400; rm -f ${bodyFile} ${headerFile}`, 30)
      .then((item) => item.output.trim())
      .catch(() => '');
    await shell(`rm -f ${bodyFile} ${headerFile}`, 20).catch(() => undefined);
    throw new PluginError(
      'UPLOAD_FAILED',
      `执行环境上传失败（curl 退出码 ${exitCode ?? '未知'}${status ? `，HTTP ${status}` : ''}）` +
        (detail ? `：${detail}` : '')
    );
  }

  const headersRaw = await shell(`cat ${headerFile} 2>/dev/null; rm -f ${headerFile}`, 30);
  const bodyRaw = await shell(`cat ${bodyFile} 2>/dev/null | head -c 8192; rm -f ${bodyFile}`, 30);

  const headerMap = new Map<string, string>();
  // 每个重定向/响应各有一段头，取最后一段（最终响应）。
  const blocks = headersRaw.output.split(/\r?\n\r?\n/);
  const last = blocks.filter((block) => block.trim()).pop() ?? '';
  for (const line of last.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headerMap.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }

  return {
    status,
    body: bodyRaw.output,
    header: (name) => headerMap.get(name.toLowerCase()) ?? ''
  };
}
/**
 * multipart 表单直传（115 的 OSS PostObject 用）。
 *
 * 字段值里有 policy / signature 这类长串，远端交给 curl 的 `-F` 直接读盘；
 * 本地用 Node 拼 multipart 一次发完，避免为同一条路径落两次临时文件。
 */
export async function postFormFile(
  source: UploadSource,
  url: string,
  fields: Array<[string, string]>,
  fileName: string,
  size: number,
  signal?: AbortSignal,
  fileField = 'file'
): Promise<{ status: number; body: string }> {
  if (source.local) {
    const { readChunk } = await import('../core/files');
    const bytes = await readChunk(source.path, true, 0, size, signal);
    const boundary = `----YunGet${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const parts: Buffer[] = [];
    for (const [key, value] of fields) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
          'utf8'
        )
      );
    }
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n',
        'utf8'
      )
    );
    parts.push(bytes);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
    const payload = Buffer.concat(parts);
    const response = await request(url, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        // OSS 的 success_action_status 依赖精确长度，不能交给 chunked。
        'Content-Length': String(payload.length)
      },
      body: payload,
      timeoutMs: 600_000
    });
    return { status: response.status, body: response.body.toString('utf8') };
  }

  // 远端：`-F key=value` 与 `-F file=@路径`，字段值走配置文件避免命令行过长。
  const stem = tempStem();
  const bodyFile = `${stem}.body`;
  const argsFile = `${stem}.args`;
  const fieldArgs = fields
    .map(([key, value]) => `-F "${key}=${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join('\n');
  await hostCall('host.fs.write', {
    path: argsFile,
    content: `${fieldArgs}\n-F "${fileField}=@${source.path}"\n`
  });

  const script =
    `curl -sS --max-time 600 -K ${argsFile} -o ${bodyFile} -w '%{http_code}' ${shellQuote(url)}; ec=$?; ` +
    `echo; echo "__EXIT:$ec"; rm -f ${argsFile}`;
  const result = await shell(script, 300);
  const output = result.output;
  const exitMatch = /__EXIT:(\d+)/.exec(output);
  const exitCode = exitMatch ? Number(exitMatch[1]) : result.exitCode;
  const statusMatch = /(\d{3})\s*$/.exec(output.replace(/__EXIT:\d+\s*$/, '').trim());
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const body = await shell(`cat ${bodyFile} 2>/dev/null | head -c 8192; rm -f ${bodyFile}`, 30)
    .then((item) => item.output)
    .catch(() => '');
  if (exitCode !== 0 || !status) {
    throw new PluginError('UPLOAD_FAILED', `执行环境上传失败（curl 退出码 ${exitCode ?? '未知'}）`);
  }
  return { status, body };
}
