/**
 * HLS（m3u8）下载。
 *
 * 分三步：拉 playlist → 逐段下载 ts → 合并。
 * 合并优先用 ffmpeg（能转成标准 mp4）；没有 ffmpeg 时直接字节拼接，
 * 得到的是可被多数播放器识别的 TS 流，不重新封装。
 */

import { request, parseJson } from '../net/http';
import { PluginError } from '../core/errors';

export interface HlsVariant {
  /** 带宽，用于挑最高清。 */
  bandwidth: number;
  resolution: string;
  uri: string;
}

export interface HlsPlaylist {
  /** 子播放列表（master playlist 才会有）。 */
  variants: HlsVariant[];
  /** 媒体分片地址（media playlist 才有）。 */
  segments: string[];
  /** 加密方式，非空表示需要解密（本期不支持，明确报错）。 */
  encryption: string;
  /** 是否为 master playlist。 */
  isMaster: boolean;
}

function absolute(base: string, uri: string): string {
  try {
    return new URL(uri, base).toString();
  } catch {
    return uri;
  }
}

/**
 * 解析 m3u8。
 *
 * master playlist 里是 `#EXT-X-STREAM-INF` + 下一行的子播放列表地址；
 * media playlist 里是 `#EXTINF` + 下一行的分片地址。
 */
export function parsePlaylist(content: string, baseUrl: string): HlsPlaylist {
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  const variants: HlsVariant[] = [];
  const segments: string[] = [];
  let encryption = '';
  let pendingVariant: { bandwidth: number; resolution: string } | null = null;

  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith('#EXT-X-KEY')) {
      // METHOD=NONE 是未加密，其余一律视为加密。
      const method = /METHOD=([^,\s]+)/i.exec(line)?.[1] ?? '';
      if (method && method.toUpperCase() !== 'NONE') {
        encryption = method.toUpperCase();
      }
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const bandwidth = Number(/BANDWIDTH=(\d+)/i.exec(line)?.[1] ?? 0);
      const resolution = /RESOLUTION=([\dx]+)/i.exec(line)?.[1] ?? '';
      pendingVariant = { bandwidth, resolution };
      continue;
    }

    if (line.startsWith('#')) continue;

    if (pendingVariant) {
      variants.push({ ...pendingVariant, uri: absolute(baseUrl, line) });
      pendingVariant = null;
      continue;
    }
    segments.push(absolute(baseUrl, line));
  }

  return {
    variants,
    segments,
    encryption,
    isMaster: variants.length > 0
  };
}

/** 拉取播放列表；master 时再往下取一层媒体列表。 */
export async function fetchPlaylist(
  url: string,
  headers: Record<string, string>
): Promise<HlsPlaylist> {
  const response = await request(url, { headers, maxRedirects: 3 });
  if (response.status < 200 || response.status >= 300) {
    throw new PluginError('HLS_FAILED', `读取播放列表失败（HTTP ${response.status}）`);
  }
  const playlist = parsePlaylist(response.body.toString('utf8'), url);

  if (playlist.isMaster) {
    // 挑带宽最高的一档。
    const best = playlist.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (!best) throw new PluginError('HLS_FAILED', '播放列表里没有可用的清晰度');
    return fetchPlaylist(best.uri, headers);
  }

  if (playlist.encryption) {
    throw new PluginError(
      'HLS_ENCRYPTED',
      `该视频使用 ${playlist.encryption} 加密，暂不支持下载`
    );
  }
  if (playlist.segments.length === 0) {
    throw new PluginError('HLS_FAILED', '播放列表里没有分片');
  }
  return playlist;
}

export interface HlsPlan {
  /** 分片清单文件，一行一个地址，交给 shell 循环下载。 */
  listPath: string;
  segmentCount: number;
  /** 合并命令用到的临时目录。 */
  workDir: string;
  /** 有 ffmpeg 时用它转封装，否则直接拼字节。 */
  mergeCommand: string;
}

/**
 * 生成下载 HLS 的 shell 脚本。
 *
 * 分片串行拉取：HLS 分片通常很小，并发带来的复杂度（序号对不齐、失败重试）
 * 不如稳定重要；整体耗时主要取决于服务端而不是并发数。
 */
export function buildHlsCommand(
  segments: string[],
  workDir: string,
  outputPath: string,
  headers: Record<string, string>,
  hasFfmpeg: boolean
): string {
  const headerArgs = Object.entries(headers)
    .filter(([key]) => !/^content-length$/i.test(key))
    .map(([key, value]) => `-H ${shellQuote(`${key}: ${value}`)}`)
    .join(' ');

  const list = segments.map((segment) => shellQuote(segment)).join('\n');
  const listFile = `${workDir}/segments.txt`;
  const concatFile = `${workDir}/concat.txt`;

  // 用 printf 写清单，避免依赖外部编辑器；片段名用序号保证顺序。
  const writeList = `printf '%s\\n' ${list.split('\n').join(' ')} > ${shellQuote(listFile)}`;

  const downloadLoop =
    `i=0; while IFS= read -r seg; do ` +
    `i=$((i+1)); f=$(printf '%s/seg_%05d.ts' ${shellQuote(workDir)} "$i"); ` +
    `curl -sS -L --fail --retry 3 --retry-delay 1 ${headerArgs} -o "$f" "$seg" || exit 1; ` +
    `printf "file '%s'\\n" "$f" >> ${shellQuote(concatFile)}; ` +
    `done < ${shellQuote(listFile)}`;

  const merge = hasFfmpeg
    ? `ffmpeg -y -loglevel error -f concat -safe 0 -i ${shellQuote(concatFile)} -c copy ${shellQuote(outputPath)}`
    : // 没有 ffmpeg：按序号顺序拼接 ts 字节流，多数播放器能直接播。
      // 用 glob 取文件而不是解析 concat 清单，避免依赖 `<( )`（sh 不支持）。
      `: > ${shellQuote(outputPath)}; i=0; ` +
      `while [ $i -lt $count ]; do i=$((i+1)); ` +
      `f=$(printf '%s/seg_%05d.ts' ${shellQuote(workDir)} "$i"); ` +
      `[ -f "$f" ] || exit 1; cat "$f" >> ${shellQuote(outputPath)}; done`;

  const count = segments.length;
  return (
    `set -e; count=${count}; mkdir -p ${shellQuote(workDir)}; rm -f ${shellQuote(concatFile)}; ` +
    `${writeList}; ${downloadLoop}; ${merge}; ` +
    `rm -rf ${shellQuote(workDir)}`
  );
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** 探测 ffmpeg：有它才能把 ts 重新封装成 mp4。 */
export async function hasFfmpeg(): Promise<boolean> {
  const result = await hostCallProbe('command -v ffmpeg >/dev/null 2>&1 && echo yes');
  return result === 'yes';
}

async function hostCallProbe(command: string): Promise<string> {
  const { hostCall } = await import('@jieapi/plugin-sdk');
  const result = await hostCall<{ output: string; exitCode: number | null }>('host.bash', {
    command,
    timeout: 10
  }).catch(() => ({ output: '', exitCode: null }));
  return result.exitCode === 0 ? result.output.trim() : '';
}

void parseJson;
