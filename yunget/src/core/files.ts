/**
 * 上传需要的文件信息与哈希。
 *
 * 插件进程跑在手机容器里，而工作区文件可能在远端服务器（SSH 模式），
 * 所以先按本地路径直读；读不到再退回 `host.bash` 在远端算。
 * 分片上传本身不经过这里：`net/exec.ts` 让执行环境直接读文件发送。
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { hostCall, log } from '@jieapi/plugin-sdk';
import { PluginError } from './errors';

export interface FileStat {
  size: number;
  /** 本地可直读；远端只能通过 shell 读取。 */
  local: boolean;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function statFile(path: string): Promise<FileStat> {
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new PluginError('NOT_A_FILE', `不是普通文件：${path}`);
    return { size: info.size, local: true };
  } catch (error) {
    if (error instanceof PluginError) throw error;
  }
  // 本地不存在，说明是远端路径：用 shell 问一次大小。
  const result = await hostCall<{ output: string; exitCode: number | null }>('host.bash', {
    command: `stat -c %s -- ${shellQuote(path)}`,
    timeout: 20
  });
  const size = Number.parseInt(result.output.trim(), 10);
  if (!Number.isFinite(size)) {
    throw new PluginError('FILE_NOT_FOUND', `读不到文件：${path}`);
  }
  return { size, local: false };
}

function runShell(command: string, timeout = 60): Promise<string> {
  return hostCall<{ output: string; exitCode: number | null; truncated: boolean }>('host.bash', {
    command,
    timeout
  }).then((result) => {
    if (result.truncated) {
      throw new PluginError('SHELL_TRUNCATED', '命令输出被截断');
    }
    if (result.exitCode !== 0) {
      throw new PluginError('SHELL_FAILED', `远端命令失败（${result.exitCode}）：${result.output.slice(0, 200)}`);
    }
    return result.output;
  });
}

/**
 * 读取 `[offset, offset+length)` 字节。
 *
 * 远端路径按 base64 取回，输出超限时把长度折半重试；
 * 只用于百度的分块摘要与 S3 的分片校验值这类小片段。
 */
export async function readChunk(
  path: string,
  local: boolean,
  offset: number,
  length: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (signal?.aborted) throw new PluginError('CANCELLED', '已取消');
  const want = Math.max(0, Math.min(length, Number.MAX_SAFE_INTEGER - offset));
  if (want === 0) return Buffer.alloc(0);

  if (local) {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const stream = createReadStream(path, { start: offset, end: offset + want - 1 });
      stream.on('data', (chunk) => chunks.push(chunk as Buffer));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', (error) => reject(error));
    });
  }

  let size = want;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const command = `tail -c +${offset + 1} -- ${shellQuote(path)} | head -c ${size} | base64 -w0`;
    const result = await hostCall<{ output: string; exitCode: number | null; truncated: boolean }>(
      'host.bash',
      { command, timeout: 120 }
    );
    if (result.exitCode !== 0) {
      throw new PluginError('READ_FAILED', `读取远端文件失败：${result.output.slice(0, 200)}`);
    }
    if (result.truncated) {
      // 输出上限未知，折半直到不截断。
      size = Math.floor(size / 2);
      if (size < 1024) throw new PluginError('READ_FAILED', '远端命令输出上限过小，无法读取文件');
      continue;
    }
    const buffer = Buffer.from(result.output.trim(), 'base64');
    if (buffer.length === 0 && size > 0) {
      throw new PluginError('READ_FAILED', '远端返回空内容');
    }
    return buffer.length > want ? buffer.subarray(0, want) : buffer;
  }
  throw new PluginError('READ_FAILED', '读取远端文件失败：输出持续被截断');
}

async function hashLocal(path: string): Promise<{ md5: string; sha1: string }> {
  return new Promise((resolve, reject) => {
    const md5 = createHash('md5');
    const sha1 = createHash('sha1');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => {
      md5.update(chunk as Buffer);
      sha1.update(chunk as Buffer);
    });
    stream.on('end', () => resolve({ md5: md5.digest('hex'), sha1: sha1.digest('hex') }));
    stream.on('error', reject);
  });
}

/** 整文件 MD5 与 SHA-1（小写 hex）。夸克/UC 上传需要两者，123 只需要 md5。 */
export async function hashFile(
  path: string,
  local: boolean
): Promise<{ md5: string; sha1: string }> {
  if (local) return hashLocal(path);
  const output = await runShell(
    `md5sum -- ${shellQuote(path)}; sha1sum -- ${shellQuote(path)}`,
    300
  );
  const values = output
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((item) => /^[0-9a-f]{32,40}$/i.test(item ?? ''));
  if (values.length < 2) {
    throw new PluginError('HASH_FAILED', `远端缺少 md5sum/sha1sum：${output.slice(0, 200)}`);
  }
  return { md5: values[0].toLowerCase(), sha1: values[1].toLowerCase() };
}

/**
 * 百度要求的三种摘要：4 MiB 分块 MD5、整文件 MD5、前 256 KiB MD5。
 * 本地用流式一次性算完，远端用 shell 循环，避免把整文件搬回来。
 */
export async function baiduDigests(
  path: string,
  local: boolean,
  size: number,
  blockSize = 4 * 1024 * 1024
): Promise<{ blocks: string[]; contentMd5: string; sliceMd5: string }> {
  const count = Math.max(1, Math.ceil(size / blockSize));

  if (!local) {
    const script =
      `f=${shellQuote(path)}; bs=${blockSize}; n=${count}; i=0; ` +
      'while [ $i -lt $n ]; do ' +
      'tail -c +$((i*bs+1)) "$f" | head -c $bs | md5sum | cut -d" " -f1; ' +
      'i=$((i+1)); done';
    const blockOutput = await runShell(script, 300);
    const blocks = blockOutput
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^[0-9a-f]{32}$/i.test(line))
      .map((line) => line.toLowerCase());
    if (blocks.length !== count) {
      throw new PluginError('HASH_FAILED', `远端分块摘要不完整（${blocks.length}/${count}）`);
    }
    const whole = await runShell(
      `md5sum -- ${shellQuote(path)}; head -c ${Math.min(size, 256 * 1024)} -- ${shellQuote(path)} | md5sum`,
      300
    );
    const values = whole
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[0])
      .filter((item) => /^[0-9a-f]{32}$/i.test(item ?? ''));
    if (values.length < 2) {
      throw new PluginError('HASH_FAILED', '远端整文件摘要缺失');
    }
    return { blocks, contentMd5: values[0].toLowerCase(), sliceMd5: values[1].toLowerCase() };
  }

  const blocks: string[] = [];
  const content = createHash('md5');
  const slice = createHash('md5');
  let consumed = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path);
    let pending = Buffer.alloc(0);
    stream.on('data', (chunk) => {
      const buffer = chunk as Buffer;
      content.update(buffer);
      if (consumed < 256 * 1024) {
        const need = 256 * 1024 - consumed;
        slice.update(buffer.subarray(0, Math.min(need, buffer.length)));
      }
      consumed += buffer.length;
      pending = pending.length ? Buffer.concat([pending, buffer]) : Buffer.from(buffer);
      while (pending.length >= blockSize) {
        blocks.push(createHash('md5').update(pending.subarray(0, blockSize)).digest('hex'));
        pending = pending.subarray(blockSize);
      }
    });
    stream.on('end', () => {
      if (pending.length > 0) {
        blocks.push(createHash('md5').update(pending).digest('hex'));
      }
      resolve();
    });
    stream.on('error', reject);
  });
  if (blocks.length !== count) {
    // 空文件等边界情况按实际算出的块返回，不阻断上传。
    log(`百度分块摘要数量与预期不一致：${blocks.length}/${count}`);
  }
  return { blocks, contentMd5: content.digest('hex'), sliceMd5: slice.digest('hex') };
}
