/**
 * 下载任务管理。
 *
 * 下载不经过插件进程：链接与请求头交给执行环境里的 curl 直接取字节，
 * 这样本地容器与远端 SSH 服务器都能落到正确位置，也避免大文件穿一次中转。
 * 插件只负责起任务、按 `.part` 体积算进度、结束后改名。
 */

import { hostCall, emit, log } from '@jieapi/plugin-sdk';
import { PluginError } from '../core/errors';
import { sleep } from '../core/format';
import type { DownloadTarget } from '../net/types';
import { PLATFORM_LABEL, type Platform } from '../core/link';
import { engineLabel, probeEngine } from './engine';

export type JobState = 'queued' | 'downloading' | 'done' | 'failed' | 'cancelled';

export interface DownloadJob {
  id: string;
  name: string;
  platform: string;
  /** 展示用名称，由 publicJob 补上。 */
  platformName?: string;
  url: string;
  targetPath: string;
  tempPath: string;
  state: JobState;
  total: number;
  received: number;
  speed: number;
  error: string;
  createdAt: number;
  finishedAt: number;
  tabId: string;
  headers: Record<string, string>;
  /** 本次任务实际使用的引擎，展示用。 */
  engine?: string;
  /** 是否为 HLS 任务。 */
  hls?: boolean;
}

const jobs = new Map<string, DownloadJob>();

/**
 * 没设置下载目录时的兜底。
 *
 * 只走宿主的 fs 接口，因为它的路径语义跟随执行环境：
 * 本地模式下是容器内路径，SSH 模式下是远端服务器路径。
 * 用 `host.bash` 取 `$HOME` 会拿到手机容器的主目录，与工作区不在同一台机器上。
 *
 * 优先 `~/Downloads`；`~` 由宿主展开，这里只负责拼相对段。
 */
export async function resolveDownloadDir(configured: string): Promise<string> {
  const value = configured.trim();
  if (value) return value;
  // 已存在的下载目录优先用；都不存在就用约定名，由下载流程创建。
  for (const candidate of ['~/Downloads', '~/downloads']) {
    try {
      const stat = await hostCall<{ exists: boolean; isDir: boolean }>('host.fs.stat', { path: candidate });
      if (stat.exists && stat.isDir) return candidate;
    } catch {
      // 探测失败继续看下一个。
    }
  }
  return '~/Downloads';
}
/** 已完成任务只保留最近若干条，避免任务列表无限增长。 */
const MAX_FINISHED = 40;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * 给 shell 用的路径参数。
 *
 * 不能直接用 shellQuote：`~` 在单引号里不会展开，curl 会把它当成字面的
 * 目录名，结果就是写不进去、只剩一个请求头配置文件。
 * 这里把开头的 `~` 换成 `$HOME`（双引号内会展开），其余字符仍按单引号安全处理。
 */
function shellPath(value: string): string {
  if (value === '~') return '"$HOME"';
  if (value.startsWith('~/')) {
    return '"$HOME"' + shellQuote(value.slice(1).replace(/^\//, '/'));
  }
  return shellQuote(value);
}

function jobId(): string {
  return `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function publicJob(job: DownloadJob): DownloadJob {
  // 请求头含 Cookie、直链含签名，两者都不回传给页面。
  const { headers, url, ...rest } = job;
  void headers;
  void url;
  return { ...rest, platformName: PLATFORM_LABEL[job.platform as Platform] ?? job.platform } as DownloadJob;
}

export function listJobs(): DownloadJob[] {
  return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicJob);
}

function prune(): void {
  const finished = [...jobs.values()]
    .filter((job) => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled')
    .sort((a, b) => b.createdAt - a.createdAt);
  for (const job of finished.slice(MAX_FINISHED)) jobs.delete(job.id);
}

async function ensureDir(path: string): Promise<void> {
  const dir = path.slice(0, path.lastIndexOf('/')) || '/';
  try {
    await hostCall('host.fs.mkdir', { path: dir });
  } catch (error) {
    // 目录已存在时宿主会报错，这不算失败。
    log(`创建目录 ${dir} 失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * 起一个下载任务。
 *
 * @param target 取链结果；`headers` 会逐条变成 curl 的 `-H`。
 * @param dir 目标目录；文件最终落到 `<dir>/<name>`。
 */
export async function startDownload(
  platform: string,
  name: string,
  size: number,
  target: DownloadTarget,
  dir: string
): Promise<DownloadJob> {
  const targetDir = await resolveDownloadDir(dir);
  const id = jobId();
  const safeName = name.replace(/[/\\]/g, '_') || `download_${Date.now()}`;
  const targetPath = `${targetDir.replace(/\/+$/, '')}/${safeName}`;
  const tempPath = `${targetPath}.part`;

  const job: DownloadJob = {
    id,
    name: safeName,
    platform,
    url: target.url,
    targetPath,
    tempPath,
    state: 'queued',
    total: size,
    received: 0,
    speed: 0,
    error: '',
    createdAt: Date.now(),
    finishedAt: 0,
    tabId: '',
    headers: target.headers
  };
  jobs.set(id, job);
  emit('jobs.changed', { id, state: job.state });

  await ensureDir(targetPath);

  // 请求头（含账号 Cookie）写进配置文件交给 curl -K：
  // 百度等平台的 Cookie 很长，直接拼进命令行会顶到 4000 字符上限。
  const configPath = `${tempPath}.curl`;
  const headerLines = Object.entries(target.headers)
    .filter(([key]) => !/^content-length$/i.test(key))
    .map(([key, value]) => `header = "${key}: ${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join('\n');
  await hostCall('host.fs.write', { path: configPath, content: headerLines });

  // --fail 让 4xx/5xx 变成非零退出码；-C - 支持断点续传。
  // 33/36 表示断点位置超出文件长度（服务端文件变了），删掉残留整份重下。
  // 每一处 curl 的退出码都必须检查，否则失败会被后面的 mv 掩盖成成功。
  const tempArg = shellPath(tempPath);
  const targetArg = shellPath(targetPath);
  const configArg = shellPath(configPath);
  const urlArg = shellQuote(target.url);

  // aria2c 能一条命令完成分片并发与断点续传；失败或不可用时回退 curl。
  const probe = await probeEngine().catch(() => null);
  if (probe?.engine === 'aria2') {
    job.engine = engineLabel('aria2');
    // aria2 的 `--header` 每项一个请求头（curl 的 -K 格式它读不懂）。
    const ariaHeaders = Object.entries(target.headers)
      .filter(([key]) => !/^content-length$/i.test(key))
      .map(([key, value]) => `--header ${shellQuote(`${key}: ${value}`)}`)
      .join(' ');
    const ariaCommand =
      `set -e; ` +
      // 单任务 16 连接、分片 16 路；--continue=true 复用已有 .part。
      `aria2c -q --allow-overwrite=true --auto-file-renaming=false --continue=true ` +
      `--max-connection-per-server=16 --split=16 --min-split-size=1M ` +
      `${ariaHeaders} ` +
      `--dir=${shellQuote(targetDir)} --out=${shellQuote(safeName)} ${urlArg} || { ` +
      // aria2 失败时退回 curl；它写到 .part，回退分支要自己 mv 到目标名，
      // 否则后面的检查会找不到目标文件、把成功的下载判成失败。
      `code=$?; rm -f ${tempArg}; ` +
      `curl -L --fail --retry 2 --retry-delay 1 -K ${configArg} -o ${tempArg} ${urlArg}; ` +
      `[ -s ${tempArg} ] || { rm -f ${tempArg} ${configArg}; exit 1; }; ` +
      `mv -f ${tempArg} ${targetArg}; ` +
      `}; ` +
      `[ -s ${targetArg} ] || { rm -f ${configArg}; echo "下载结果为空"; exit 1; }; rm -f ${configArg}`;

    const started = await hostCall<{ tabId: string }>('host.terminal.run', {
      command: ariaCommand,
      title: `下载 ${safeName}`
    });
    job.tabId = started.tabId;
    job.state = 'downloading';
    void monitor(job);
    prune();
    return publicJob(job);
  }
  job.engine = engineLabel(probe?.engine ?? 'curl');
  const command =
    `set -e; ` +
    `curl -L --fail --retry 2 --retry-delay 1 -C - -K ${configArg} -o ${tempArg} ${urlArg} || { ` +
    `code=$?; ` +
    `if [ "$code" -eq 33 ] || [ "$code" -eq 36 ]; then ` +
    `rm -f ${tempArg}; ` +
    `curl -L --fail --retry 2 --retry-delay 1 -K ${configArg} -o ${tempArg} ${urlArg}; ` +
    `else ` +
    `rm -f ${tempArg} ${configArg}; exit "$code"; ` +
    `fi; }; ` +
    `[ -s ${tempArg} ] || { rm -f ${tempArg} ${configArg}; echo "下载结果为空"; exit 1; }; ` +
    `mv -f ${tempArg} ${targetArg}; ` +
    `rm -f ${configArg}`;

  const started = await hostCall<{ tabId: string }>('host.terminal.run', {
    command,
    title: `下载 ${safeName}`
  });
  job.tabId = started.tabId;
  job.state = 'downloading';

  void monitor(job);
  prune();
  return publicJob(job);
}

/** 按 `.part` 体积推进度，按终端状态判定结束。 */
async function monitor(job: DownloadJob): Promise<void> {
  let offset = 0;
  let lastSize = 0;
  let lastAt = Date.now();

  for (;;) {
    await sleep(1000);
    if (job.state === 'cancelled') return;

    try {
      const stat = await hostCall<{ exists: boolean; size: number }>('host.fs.stat', {
        path: job.tempPath
      });
      if (stat.exists) {
        job.received = stat.size;
        const now = Date.now();
        const delta = stat.size - lastSize;
        const elapsed = (now - lastAt) / 1000;
        if (elapsed > 0.5) {
          // 用指数平滑，避免单次采样抖动让速度数字乱跳。
          const instant = delta / elapsed;
          job.speed = job.speed ? job.speed * 0.6 + instant * 0.4 : instant;
          lastSize = stat.size;
          lastAt = now;
        }
        if (job.total <= 0) job.total = stat.size;
      }
    } catch {
      // stat 失败通常意味着文件还没创建，继续等。
    }

    const poll = await hostCall<{
      output: string;
      offset: number;
      state: 'running' | 'finished' | 'cancelled';
      exitCode?: number | null;
    }>('host.terminal.poll', { tabId: job.tabId, offset });
    offset = poll.offset;

    if (poll.state === 'running') {
      emit('jobs.changed', { id: job.id, state: job.state, received: job.received });
      continue;
    }

    if (poll.state === 'cancelled') {
      job.state = 'cancelled';
      job.finishedAt = Date.now();
      job.speed = 0;
      emit('jobs.changed', { id: job.id, state: job.state });
      return;
    }

    if (poll.exitCode === 0) {
      const stat = await hostCall<{ exists: boolean; size: number }>('host.fs.stat', {
        path: job.targetPath
      }).catch(() => ({ exists: false, size: 0 }));
      // 退出码为 0 不代表文件到位：脚本被中断或 mv 未执行时也会是 0，
      // 必须以「目标文件存在且非空」为准，否则会把失败显示成已完成。
      if (stat.exists && stat.size > 0) {
        job.state = 'done';
        job.received = stat.size;
        job.total = stat.size;
        job.speed = 0;
      } else {
        job.state = 'failed';
        job.error = '下载命令已结束，但目标文件不存在或为空';
        job.speed = 0;
      }
      job.finishedAt = Date.now();
    } else {
      job.state = 'failed';
      job.error = poll.output.trim().split('\n').slice(-3).join(' ').slice(0, 400) || '下载失败';
      job.speed = 0;
      job.finishedAt = Date.now();
    }
    emit('jobs.changed', { id: job.id, state: job.state });
    return;
  }
}

export async function cancelJob(id: string): Promise<DownloadJob> {
  const job = jobs.get(id);
  if (!job) throw new PluginError('JOB_NOT_FOUND', `没有这个下载任务：${id}`);
  if (job.state !== 'downloading' && job.state !== 'queued') return publicJob(job);
  job.state = 'cancelled';
  job.finishedAt = Date.now();
  try {
    if (job.tabId) await hostCall('host.terminal.stop', { tabId: job.tabId });
  } catch {
    // 进程可能已经自行结束。
  }
  emit('jobs.changed', { id, state: job.state });
  return publicJob(job);
}

export async function clearFinished(): Promise<number> {
  let removed = 0;
  for (const [id, job] of jobs) {
    if (job.state === 'done' || job.state === 'failed' || job.state === 'cancelled') {
      jobs.delete(id);
      removed += 1;
    }
  }
  emit('jobs.changed', { id: '', state: 'cleared' });
  return removed;
}

export function jobSummary(): Record<string, number> {
  const summary = { total: 0, downloading: 0, done: 0, failed: 0 };
  for (const job of jobs.values()) {
    summary.total += 1;
    if (job.state === 'downloading' || job.state === 'queued') summary.downloading += 1;
    else if (job.state === 'done') summary.done += 1;
    else if (job.state === 'failed' || job.state === 'cancelled') summary.failed += 1;
  }
  return summary;
}
