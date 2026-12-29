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
import { engineLabel, resolveEngine, type EngineChoice } from './engine';
import { ARIA2_MAX_PER_SERVER, DEFAULT_THREADS, resolveThreads, safeCapOf, type ThreadSettings } from './threads';
import { admit, canAddTask, groupBudget, type RunningTask } from './backpressure';
import { parseAria2Received } from './aria2-progress';

export type JobState =
  | 'preparing'
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'cancelling'
  | 'done'
  | 'failed'
  | 'cancelled';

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
  /** 本次任务实际使用的连接数，展示用。 */
  connections?: number;
  /** 连接数是怎么定下来的，便于解释「为什么是这个数」。 */
  connectionSource?: string;
  /** 是否为 HLS 任务。 */
  hls?: boolean;
  /** 背压分组：同一账号归一组，用于共享并发预算。 */
  group?: string;
  /** 排队原因，仅在 state=queued 时有意义。 */
  queuedReason?: string;
  /** 取消已发给终端，等待终端确认后才进入 cancelled。 */
  cancelRequested?: boolean;
}

const jobs = new Map<string, DownloadJob>();

/**
 * 排队任务的启动参数。
 *
 * 排队的任务并没有真正开始，需要把参数存下来，等预算释放后再启动。
 * 存内存而不落盘：进程重启后排队任务本来就不应该自动续跑（用户没看到它开始过）。
 */
interface PendingStart {
  platform: string;
  name: string;
  size: number;
  target: DownloadTarget;
  dir: string;
  threads: ThreadSettings;
  engineChoice: EngineChoice;
}
const pending = new Map<string, PendingStart>();

/** 目标文件同名时最多尝试的候选名数量，避免外部竞争造成无限重试。 */
const MAX_NAME_ATTEMPTS = 100;

function splitName(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, extension: '' };
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

function candidateName(name: string, attempt: number): string {
  if (attempt === 0) return name;
  const { stem, extension } = splitName(name);
  return `${stem} (${attempt + 1})${extension}`;
}

async function reserveTarget(dir: string, name: string): Promise<{ name: string; path: string }> {
  for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
    const candidate = candidateName(name, attempt);
    const path = `${dir.replace(/\/+$/, '')}/${candidate}`;
    const stat = await hostCall<{ exists: boolean; isDir: boolean }>('host.fs.stat', { path });
    if (!stat.exists) return { name: candidate, path };
  }
  throw new PluginError('TARGET_EXISTS', `下载目录中已有太多同名文件：${name}`);
}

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

/** 正在占用并发预算的任务。 */
function runningTasks(): RunningTask[] {
  return [...jobs.values()]
    .filter((job) => job.state === 'downloading' && job.group)
    .map((job) => ({
      jobId: job.id,
      group: job.group!,
      connections: job.connections ?? 1
    }));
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
 * @param threads 并发设置；省略时用默认值。
 * @param engineChoice 引擎选择；省略时自动挑。
 * @param reuseJobId 复用已有任务（排队任务被拉起时用），保证用户看到的 id 不变。
 */
export async function startDownload(
  platform: string,
  name: string,
  size: number,
  target: DownloadTarget,
  dir: string,
  threads: ThreadSettings = { globalThreads: DEFAULT_THREADS },
  engineChoice: EngineChoice = 'auto',
  reuseJobId?: string
): Promise<DownloadJob> {
  const targetDir = await resolveDownloadDir(dir);
  const id = reuseJobId ?? jobId();
  const requestedName = name.replace(/[/\\]/g, '_') || `download_${Date.now()}`;

  // 复用时沿用原任务的时间与目标名；新任务先为最终路径选一个不冲突的名字。
  const existing = reuseJobId ? jobs.get(reuseJobId) : undefined;
  const reserved = existing
    ? { name: existing.name, path: existing.targetPath }
    : await reserveTarget(targetDir, requestedName);
  const safeName = reserved.name;
  const targetPath = reserved.path;
  // 临时文件按任务独占，不能和旧下载或另一个同名任务共用。
  const tempPath = `${targetDir.replace(/\/+$/, '')}/.yunget-${id}.part`;

  const job: DownloadJob = {
    id,
    name: safeName,
    platform,
    url: target.url,
    targetPath,
    tempPath,
    state: 'preparing',
    total: size,
    received: 0,
    speed: 0,
    error: '',
    // 复用排队任务时保留原创建时间，否则排序会把它当成新任务插到最前。
    createdAt: existing?.createdAt ?? Date.now(),
    finishedAt: 0,
    tabId: '',
    headers: target.headers,
    // 同平台的下载共享一个并发预算，避免多任务叠加触发风控。
    group: platform
  };
  jobs.set(id, job);
  emit('jobs.changed', { id, state: job.state });

  // 选引擎：用户指定优先，但 gopeed 不支持请求头，需要头的单会让给 aria2/curl。
  const resolved = await resolveEngine({ choice: engineChoice, headers: target.headers }).catch(
    () => null
  );
  if (!resolved) {
    throw new PluginError('NO_ENGINE', '执行环境里没有可用的下载工具（aria2c / gopeed / curl）');
  }
  if (resolved.skipped) log(resolved.skipped);

  const plan = resolveThreads({
    platform: platform as Platform,
    settings: threads,
    url: target.url,
    engine: resolved.engine
  });

  // 背压：同一平台的所有活动任务共享一份并发预算。
  const running = runningTasks().filter((task) => task.jobId !== id);
  if (!canAddTask(running, job.group!)) {
    // 不要把任务丢掉：排队等前面的完成，而非直接报错。
    job.state = 'queued';
    job.queuedReason = `${platform} 同时下载的任务已达上限，排队等待`;
    pending.set(id, { platform, name, size, target, dir, threads, engineChoice });
    log(`任务 ${id} 排队：${job.queuedReason}`);
    return publicJob(job);
  }
  const budget = groupBudget(safeCapOf(platform as Platform), ARIA2_MAX_PER_SERVER);
  const admission = admit({ desired: plan.connections, budget, running, group: job.group! });
  if (admission.granted === 0) {
    // 预算不足时排队，而不是降低并发硬跑。
    job.state = 'queued';
    job.queuedReason = admission.reason;
    pending.set(id, { platform, name, size, target, dir, threads, engineChoice });
    log(`任务 ${id} 排队：${admission.reason}`);
    return publicJob(job);
  }
  const connections = admission.granted;

  await ensureDir(targetPath);
  job.state = 'preparing';
  emit('jobs.changed', { id: job.id, state: job.state });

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
  const configArg = shellPath(configPath);
  const urlArg = shellQuote(target.url);

  // 命令要交给宿主执行，而宿主对单条命令有长度上限。
  // 中文文件名每个字符 3 字节，一条 curl 命令里同一个长路径要出现四次，
  // 再加上带签名的直链，很容易超限（实测报 `command too long`）。
  // 所以把实际逻辑写进脚本文件，命令行只留 `sh <脚本路径>`。
  const scriptPath = `${targetDir.replace(/\/+$/, '')}/.yunget-${id}.sh`;

  if (resolved.engine === 'aria2') {
    job.engine = engineLabel('aria2');
    // 并发已经由背压准入算好，这里直接用。
    job.connections = connections;
    job.connectionSource = plan.source;
    // aria2 的 `--header` 每项一个请求头（curl 的 -K 格式它读不懂）。
    const ariaHeaders = Object.entries(target.headers)
      .filter(([key]) => !/^content-length$/i.test(key))
      .map(([key, value]) => `--header ${shellQuote(`${key}: ${value}`)}`)
      .join(' ');
    // 脚本里用变量代替重复的长路径，脚本自身也可能很长，但不走命令行。
    const script =
      `set -e\n` +
      `T=${tempArg}\n` +
      `C=${configArg}\n` +
      `U=${urlArg}\n` +
      `# 单任务 X 连接、分片 X 路；--continue=true 复用已有 .part。\n` +
      `# --dir 必须走 shellPath：单引号里的 ~ 不会被展开，文件会落到名为 ~ 的字面目录。\n` +
      `# --out 直接用 .part 名，monitor 才能靠它的体积推进度。\n` +
      `# file-allocation 必须是 none：默认预分配会把 .part 一开始就撑到全尺寸，\n` +
      `# 监控读到的永远是 100%，界面看起来像秒下。\n` +
      `# --summary-interval=1 让 aria2 每秒吐一行进度，monitor 从里面取真实已下载字节。\n` +
      `aria2c --allow-overwrite=true --auto-file-renaming=false --continue=true ` +
      `--file-allocation=none --summary-interval=1 ` +
      `--max-connection-per-server=${connections} --split=${connections} --min-split-size=1M ` +
      `${ariaHeaders} ` +
      `--dir=${shellPath(targetDir)} --out=${shellQuote(`.yunget-${id}.part`)} "$U" || {\n` +
      `  # aria2 失败时退回 curl；它写到 .part，回退分支要自己 mv 到目标名，\n` +
      `  # 否则后面的检查会找不到目标文件、把成功的下载判成失败。\n` +
      `  rm -f "$T" "$T.aria2"\n` +
      `  curl -L --fail --retry 2 --retry-delay 1 -K "$C" -o "$T" "$U"\n` +
      `  [ -s "$T" ] || { rm -f "$T" "$C"; exit 1; }\n` +
      `}\n` +
      `# 最终路径由插件通过 host.fs.rename 原子提交，避免覆盖外部已有文件。\n` +
      `rm -f "$T.aria2"\n` +
      `[ -s "$T" ] || { rm -f "$C"; echo "下载结果为空"; exit 1; }\n` +
      `rm -f "$C" "$0"\n`;

    await runScript(job, scriptPath, script);
    const stateAfterStart = currentJobState(job);
    if (stateAfterStart !== 'cancelled') void monitor(job);
    prune();
    return publicJob(job);
  }

  if (resolved.engine === 'gopeed') {
    job.engine = engineLabel('gopeed');
    // gopeed 分支的并发也用准入结果，它已受平台安全上限与背压约束。
    job.connections = connections;
    job.connectionSource = plan.source;
    // gopeed 自己决定输出文件名（取 URL 最后一段），所以先下到临时目录再改名。
    // 它没有 -o 参数，也没法指定请求头——能走到这里说明这单不需要头。
    const stageDir = `${targetDir.replace(/\/+$/, '')}/.yunget-gopeed-${id}`;
    const script =
      `set -e\n` +
      `T=${tempArg}\n` +
      `C=${configArg}\n` +
      `S=${shellPath(stageDir)}\n` +
      `U=${urlArg}\n` +
      `mkdir -p "$S"\n` +
      `# 重要：gopeed 即使在 404/连接拒绝/500 时退出码也是 0，\n` +
      `# 只看退出码会把失败当成功。必须以下完的文件为准。\n` +
      `gopeed -C ${connections} -D "$S" "$U" >/dev/null 2>&1 || true\n` +
      `F=$(find "$S" -type f -size +0c | head -n 1)\n` +
      `if [ -n "$F" ]; then\n` +
      `  mv -f "$F" "$T"\n` +
      `else\n` +
      `  # 没拿到任何字节：换 curl 再试一次（仅当这单不需要请求头）。\n` +
      `  rm -rf "$S"\n` +
      `  curl -L --fail --retry 2 --retry-delay 1 -o "$T" "$U"\n` +
      `  [ -s "$T" ] || { rm -rf "$T" "$C"; echo "下载结果为空"; exit 1; }\n` +
      `fi\n` +
      `rm -rf "$S"\n` +
      `[ -s "$T" ] || { rm -f "$C"; echo "下载结果为空"; exit 1; }\n` +
      `rm -f "$C" "$0"\n`;

    await runScript(job, scriptPath, script);
    const stateAfterStart = currentJobState(job);
    if (stateAfterStart !== 'cancelled') void monitor(job);
    prune();
    return publicJob(job);
  }

  job.engine = engineLabel('curl');
  // curl 分支不并发，明确记下 1 条，避免界面把「设置值」误当生效值。
  job.connections = 1;
  job.connectionSource = 'curl-single';
  const script =
    `set -e\n` +
    `T=${tempArg}\n` +
    `C=${configArg}\n` +
    `U=${urlArg}\n` +
    `curl -L --fail --retry 2 --retry-delay 1 -C - -K "$C" -o "$T" "$U" || {\n` +
    `  code=$?\n` +
    `  if [ "$code" -eq 33 ] || [ "$code" -eq 36 ]; then\n` +
    `    rm -f "$T"\n` +
    `    curl -L --fail --retry 2 --retry-delay 1 -K "$C" -o "$T" "$U"\n` +
    `  else\n` +
    `    rm -f "$T" "$C"; exit "$code"\n` +
    `  fi\n` +
    `}\n` +
    `[ -s "$T" ] || { rm -f "$T" "$C"; echo "下载结果为空"; exit 1; }\n` +
    `rm -f "$C" "$0"\n`;

  await runScript(job, scriptPath, script);
  void monitor(job);
  prune();
  return publicJob(job);
}

/**
 * 把脚本写到执行环境再执行。
 *
 * 命令行只保留 `sh <脚本路径>`，长度与文件名、直链长度无关。
 * 脚本自己负责清理（末尾 `rm -f "$0"`）。
 */
async function runScript(job: DownloadJob, scriptPath: string, script: string): Promise<void> {
  const initialState = currentJobState(job);
  if (initialState === 'cancelled') return;
  await hostCall('host.fs.write', { path: scriptPath, content: script });
  const stateAfterWrite = currentJobState(job);
  if (stateAfterWrite === 'cancelled') return;
  const started = await hostCall<{ tabId: string }>('host.terminal.run', {
    command: `sh ${shellPath(scriptPath)}`,
    title: `下载 ${job.name}`
  });
  job.tabId = started.tabId;
  job.state = 'downloading';
}

/**
 * 有任务结束时，把腾出的并发预算让给同组排队的任务。
 *
 * 按创建时间先到先得，一次只试一个：启动会重新走一遍准入，
 * 若预算仍不够，后面更小的任务也不应该插队（那会让行为不可预测）。
 */
async function pumpQueue(group: string | undefined): Promise<void> {
  if (!group) return;
  const waiting = [...jobs.values()]
    .filter((job) => job.state === 'queued' && job.group === group && pending.has(job.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  if (waiting.length === 0) return;

  const next = waiting[0];
  const saved = pending.get(next.id);
  if (!saved) return;

  pending.delete(next.id);
  try {
    // 复用同一个 jobId：用户在列表里看到的是同一个任务从「排队」变成「下载中」，
    // 而不是旧任务消失、多出一个新任务。
    await startDownload(
      saved.platform,
      saved.name,
      saved.size,
      saved.target,
      saved.dir,
      saved.threads,
      saved.engineChoice,
      next.id
    );
  } catch (error) {
    // 重试失败不要静默把任务弄丢，留一条记录让用户知道。
    log(`排队任务重新启动失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function currentJobState(job: DownloadJob): JobState {
  return job.state;
}

function isFileExistsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /FILE_EXISTS|already exists|目标已存在/i.test(message);
}

async function commitDownload(job: DownloadJob, size: number): Promise<void> {
  if (job.total > 0 && size !== job.total) {
    throw new Error(`下载完成但文件长度不符：收到 ${size} 字节，应为 ${job.total} 字节`);
  }

  let target = { name: job.name, path: job.targetPath };
  for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
    try {
      await hostCall('host.fs.rename', { from: job.tempPath, to: target.path });
      job.name = target.name;
      job.targetPath = target.path;
      job.received = size;
      job.total = size;
      return;
    } catch (error) {
      if (!isFileExistsError(error)) throw error;
      target = await reserveTarget(job.targetPath.slice(0, job.targetPath.lastIndexOf('/')), job.name);
    }
  }
  throw new Error(`下载目录中已有太多同名文件：${job.name}`);
}

/** 按临时文件体积推进度，按终端状态判定结束。 */
async function monitor(job: DownloadJob): Promise<void> {
  let offset = 0;
  let lastSize = 0;
  let lastAt = Date.now();
  let pendingOutput = '';
  // aria2 的进度行并非每秒都落在本次 poll 的增量里，已经拿到过的值必须留住；
  // 否则会回退到 stat.size，而稀疏文件的 st_size 可能直接是全长。
  let aria2Seen: number | null = null;

  for (;;) {
    await sleep(1000);
    if (job.state === 'cancelled') return;

    const parsed = parseAria2Received(pendingOutput);
    if (parsed !== null) aria2Seen = parsed;

    try {
      const stat = await hostCall<{ exists: boolean; size: number }>('host.fs.stat', {
        path: job.tempPath
      });
      if (stat.exists) {
        // aria2 的 .part 在 none 模式下写的是稀疏文件，stat.size 只反映已写到
        // 最远偏移，不可信；只有 curl 分支才用它。
        job.received = aria2Seen ?? stat.size;
        const now = Date.now();
        const delta = job.received - lastSize;
        const elapsed = (now - lastAt) / 1000;
        if (elapsed > 0.5) {
          // 用指数平滑，避免单次采样抖动让速度数字乱跳。
          const instant = delta / elapsed;
          job.speed = job.speed ? job.speed * 0.6 + instant * 0.4 : instant;
          lastSize = job.received;
          lastAt = now;
        }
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
      pendingOutput = poll.output;
      emit('jobs.changed', { id: job.id, state: job.state, received: job.received });
      continue;
    }
    pendingOutput = poll.output;

    if (poll.state === 'cancelled' || job.cancelRequested) {
      job.state = 'cancelled';
      job.finishedAt = Date.now();
      job.speed = 0;
      emit('jobs.changed', { id: job.id, state: job.state });
      void pumpQueue(job.group);
      return;
    }

    if (poll.exitCode === 0) {
      job.state = 'verifying';
      emit('jobs.changed', { id: job.id, state: job.state });
      const stat = await hostCall<{ exists: boolean; size: number }>('host.fs.stat', {
        path: job.tempPath
      }).catch(() => ({ exists: false, size: 0 }));
      // 退出码为 0 只是命令结束；先核对临时产物，再通过不覆盖的原子重命名提交。
      if (!stat.exists || stat.size <= 0) {
        job.state = 'failed';
        job.error = '下载命令已结束，但本次产物不存在或为空';
        job.speed = 0;
      } else {
        try {
          await commitDownload(job, stat.size);
          job.state = 'done';
          job.speed = 0;
        } catch (error) {
          job.state = 'failed';
          job.error = error instanceof Error ? error.message : String(error);
          job.speed = 0;
        }
      }
      job.finishedAt = Date.now();
    } else {
      job.state = 'failed';
      job.error = poll.output.trim().split('\n').slice(-3).join(' ').slice(0, 400) || '下载失败';
      job.speed = 0;
      job.finishedAt = Date.now();
    }
    emit('jobs.changed', { id: job.id, state: job.state });
    // 任务结束，把腾出的并发预算让给排队的同组任务。
    void pumpQueue(job.group);
    return;
  }
}

export async function cancelJob(id: string): Promise<DownloadJob> {
  const job = jobs.get(id);
  if (!job) throw new PluginError('JOB_NOT_FOUND', `没有这个下载任务：${id}`);
  if (job.state === 'queued') {
    pending.delete(id);
    job.state = 'cancelled';
    job.finishedAt = Date.now();
    emit('jobs.changed', { id, state: job.state });
    void pumpQueue(job.group);
    return publicJob(job);
  }
  if (job.state !== 'preparing' && job.state !== 'downloading' && job.state !== 'cancelling') {
    return publicJob(job);
  }
  if (!job.tabId) {
    job.state = 'cancelled';
    job.finishedAt = Date.now();
    emit('jobs.changed', { id, state: job.state });
    return publicJob(job);
  }
  job.cancelRequested = true;
  job.state = 'cancelling';
  emit('jobs.changed', { id, state: job.state });
  try {
    await hostCall('host.terminal.stop', { tabId: job.tabId });
  } catch {
    // 进程可能已经自行结束，monitor 会以最终 poll 结果收口。
  }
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
  const summary = { total: 0, downloading: 0, queued: 0, done: 0, failed: 0 };
  for (const job of jobs.values()) {
    summary.total += 1;
    // 排队与实际下载分开统计：背压下排队是正常态，不该当成在跑。
    if (job.state === 'downloading') summary.downloading += 1;
    else if (job.state === 'queued') summary.queued += 1;
    else if (job.state === 'done') summary.done += 1;
    else if (job.state === 'failed' || job.state === 'cancelled') summary.failed += 1;
  }
  return summary;
}

/** 当前正在占用并发预算的分组，供页面与 AI 解释为什么排队。 */
export function groupUsage(): Array<{ group: string; connections: number; tasks: number }> {
  const map = new Map<string, { connections: number; tasks: number }>();
  for (const job of jobs.values()) {
    if (job.state !== 'downloading' || !job.group) continue;
    const entry = map.get(job.group) ?? { connections: 0, tasks: 0 };
    entry.connections += job.connections ?? 1;
    entry.tasks += 1;
    map.set(job.group, entry);
  }
  return [...map.entries()].map(([group, value]) => ({ group, ...value }));
}
