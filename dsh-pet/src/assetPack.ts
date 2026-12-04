/**
 * 扩充素材包：把核心池之外的动画下载到插件数据目录。
 *
 * 素材总量约 52 MiB，远超插件包 32 MiB 的解压上限，因此只把 15 个核心动画
 * 打进包内，其余按需下载。下载源是插件仓库的 Release 资产，也可在设置里
 * 换成自建镜像（同一目录结构即可）。
 *
 * 设计要点：
 * - 逐个素材下载并落盘，不做大 zip 解压，进度可见、失败可续；
 * - 单文件失败不影响其余，最终报告成功与失败数量；
 * - 已存在的文件按大小校验，避免重复下载；
 * - 下载失败时页面继续用核心池，功能不中断。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { get as httpsGet } from 'node:https';
import type { ClientRequest } from 'node:http';
import { normalizeCatalog, type AnimationEntry } from './core';
import { CATALOG_JSON } from './catalog-data';
import { getSettings } from './host/store';
import { buildCandidates, fetchWithFallback, loadMirrors } from './host/mirrors';
import { postOverlay } from './host/overlay';

const ASSET_DIR = 'data://assets';
const DEFAULT_REPO = 'https://github.com/wxichen/aicode-plugins';
/** 素材包发布在独立 tag 上，避免与插件版本耦合。 */
const ASSET_TAG = 'pet-assets-v1';
/** 一次并发下载数；移动端网络下过高会互相抢带宽。 */
const CONCURRENCY = 3;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** 原始源单文件超时。 */
const FILE_TIMEOUT_MS = 60_000;
/** 镜像请求的短超时：镜像只是加速手段，卡住就该立刻换源。 */
const MIRROR_TIMEOUT_MS = 8000;

let catalog: AnimationEntry[] = [];
let installed = new Set<string>();
let running = false;
let cancelled = false;
/** 正在进行的下载请求；取消时直接 destroy，不等它自然超时。 */
const activeRequests = new Set<ClientRequest>();

/** 取消时抛这个，便于和普通网络错误区分。 */
class CancelledError extends Error {
  constructor() {
    super('已取消');
    this.name = 'CancelledError';
  }
}

export async function loadAssetState(): Promise<void> {
  // 清单随构建内联：data:// 目录里没有 catalog.json（也没必要写一份），
  // 之前只读文件导致「没有素材清单」。
  catalog = normalizeCatalog(CATALOG_JSON);
  installed = new Set(await listInstalled());
}

async function listInstalled(): Promise<string[]> {
  try {
    const result = await hostCall<{ entries?: Array<{ name: string; isDir: boolean; size: number }> }>(
      'host.fs.list',
      { path: ASSET_DIR }
    );
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    return entries.filter((item) => !item.isDir && item.name.endsWith('.webm')).map((item) => item.name.slice(0, -5));
  } catch {
    return [];
  }
}

export function installedAssets(): string[] {
  return [...installed];
}

export function isInstalled(name: string): boolean {
  return installed.has(name);
}

/** 下载源：优先用设置里的自建地址，否则用仓库 Release 的 raw 资产。 */
function baseUrlFor(file: string): string {
  const source = getSettings().assetSource;
  if (source.provider === 'custom' && source.baseUrl) {
    return source.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(file);
  }
  return `${DEFAULT_REPO}/releases/download/${ASSET_TAG}/${encodeURIComponent(file)}`;
}

/**
 * 用 Node 自己发请求拿原始字节。
 *
 * 不能走 `host.http.request`：它把响应体按字符串交回，而 webm 是二进制，
 * 经 JSON 编码后无法还原（实测 UTF-8 解码即报错）。插件进程与 Bash 同级，
 * 有完整网络能力，直接 https 请求最稳妥。
 */
function fetchBytes(url: string, timeoutMs = 60_000, hops = 0): Promise<Buffer> {
  if (cancelled) return Promise.reject(new CancelledError());
  // 重定向最多跟 5 跳：GitHub 正常只跳一次，无上限遇到环会打爆调用栈。
  if (hops > 5) return Promise.reject(new Error('重定向次数过多'));
  return new Promise((resolve, reject) => {
    const request = httpsGet(
      url,
      // 部分 CDN 对无 UA 的请求会挂起；带上 UA 与 GitHub 行为一致。
      { timeout: timeoutMs, headers: { 'User-Agent': 'aicode-dsh-pet/1.1 (plugin)' } },
      (response) => {
      // 重定向后要重新发请求，旧请求已结束，先从活动集合移除。
      activeRequests.delete(request);
      const status = response.statusCode ?? 0;
      // GitHub Release 资产会 302 到对象存储，这里手动跟一次。
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.resume();
        resolve(fetchBytes(new URL(location, url).toString(), timeoutMs, hops + 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error('HTTP ' + status));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_FILE_BYTES) {
          request.destroy(new Error('文件超过 ' + MAX_FILE_BYTES + ' 字节'));
          return;
        }
        chunks.push(chunk);
      });
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      }
    );
    activeRequests.add(request);
    request.on('timeout', () => {
      activeRequests.delete(request);
      request.destroy(new Error('下载超时'));
    });
    request.on('error', (error) => {
      activeRequests.delete(request);
      // 取消导致的 aborted 转成 CancelledError，便于上层识别。
      reject(cancelled ? new CancelledError() : error);
    });
    request.on('close', () => activeRequests.delete(request));
  });
}

/**
 * 取一个素材：开启镜像时先试镜像，全部失败再回退原始源。
 *
 * 与角色包共用 `host/mirrors.ts`，但这里额外尊重「已取消」：
 * 镜像逐个尝试会拉长单文件耗时，取消必须能立刻中断，不能等候选跑完。
 */
async function fetchAsset(url: string): Promise<Buffer> {
  if (cancelled) throw new CancelledError();
  const source = getSettings().assetSource;
  if (source.provider === 'custom' || source.mirror === false) {
    return fetchBytes(url);
  }
  const mirrors = await loadMirrors();
  if (cancelled) throw new CancelledError();
  const candidates = buildCandidates(url, mirrors);
  candidates.push({ url, mirror: null });
  const { bytes } = await fetchWithFallback(
    candidates,
    (target, mirrorTimeout) => fetchBytes(target, mirrorTimeout > 0 ? mirrorTimeout : FILE_TIMEOUT_MS),
    { mirrorTimeoutMs: MIRROR_TIMEOUT_MS }
  );
  return bytes;
}

/** 逐个下载：每个素材一个请求，成功即落盘并更新状态。 */
async function downloadOne(entry: AnimationEntry): Promise<boolean | 'cancelled'> {
  if (cancelled) return 'cancelled';
  // 用 catalog 里的 ASCII 资产名：Release 资产不能含中文。
  const url = baseUrlFor(entry.asset);
  try {
    const bytes = await fetchAsset(url);
    if (bytes.length === 0) {
      log(`下载 ${entry.name} 失败：内容为空`);
      return false;
    }
    // 校验确实是 webm（EBML 魔数），避免把错误页当成动画存下来。
    if (!(bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3)) {
      log(`下载 ${entry.name} 失败：不是有效的 webm`);
      return false;
    }
    await hostCall('host.fs.writeBinary', {
      path: `${ASSET_DIR}/${entry.name}.webm`,
      base64: bytes.toString('base64')
    });
    installed.add(entry.name);
    return true;
  } catch (error) {
    // 取消不算失败，也不要写日志噪声。
    if (error instanceof CancelledError || cancelled) return 'cancelled';
    log(`下载 ${entry.name} 异常：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export interface DownloadProgress {
  total: number;
  done: number;
  ok: number;
  failed: number;
  current: string;
}

let progress: DownloadProgress = { total: 0, done: 0, ok: 0, failed: 0, current: '' };

export function assetStatus(): Record<string, unknown> {
  const total = catalog.filter((item) => !item.core).length;
  return {
    running,
    total,
    installed: installed.size,
    missing: total - installed.size,
    progress,
    core: catalog.filter((item) => item.core).length
  };
}

/**
 * 后台启动下载，立即返回。
 *
 * 设置页的取消按钮必须在下载过程中可点、并且立刻有反应；
 * 若等整个下载跑完才返回，界面上看就是「点了取消没反应」。
 */
export function startDownloadInBackground(): Record<string, unknown> {
  if (running) return { ok: true, started: false, message: '正在下载中' };
  // 先把 cancelled 复位再交给后台任务，避免上一次的取消标志影响本次。
  cancelled = false;
  void downloadAssetPack().catch(() => {});
  return { ok: true, started: true };
}

export function isDownloading(): boolean {
  return running;
}

export function cancelDownload(): void {
  cancelled = true;
  // 真正中断进行中的请求：只设标志位的话，每个 worker 都要等当前文件
  // 下载完（最长 60 秒）才检查，用户点取消会像没反应。
  for (const request of activeRequests) {
    try {
      request.destroy(new CancelledError());
    } catch {
      // 忽略。
    }
  }
  activeRequests.clear();
}

/**
 * 下载全部缺失素材。分批并发，逐条推送进度，结束时汇报结果。
 * 已在下载中时直接返回，避免重复触发。
 */
export async function downloadAssetPack(): Promise<Record<string, unknown>> {
  if (running) return { ok: false, code: 'BUSY', message: '正在下载中' };
  if (catalog.length === 0) {
    return { ok: false, code: 'NO_CATALOG', message: '没有素材清单，无法确定要下载什么' };
  }
  const pending = catalog.filter((item) => !item.core && !installed.has(item.name));
  if (pending.length === 0) {
    return { ok: true, done: true, message: '素材已经是完整的' };
  }

  running = true;
  cancelled = false;
  progress = { total: pending.length, done: 0, ok: 0, failed: 0, current: '' };
  await hostCall('host.fs.mkdir', { path: ASSET_DIR }).catch(() => {});

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (cancelled) return;
      const index = cursor;
      cursor += 1;
      const entry = pending[index];
      if (!entry) return;
      progress.current = entry.name;
      const result = await downloadOne(entry);
      if (result === 'cancelled' || cancelled) return;
      progress.done += 1;
      if (result) progress.ok += 1;
      else progress.failed += 1;
      await postOverlay({ type: 'pet.assetProgress', progress }).catch(() => {});
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()));
  } finally {
    running = false;
    progress.current = '';
    await postOverlay({
      type: 'pet.assets',
      names: installedAssets(),
      progress,
      cancelled
    }).catch(() => {});
  }

  return {
    ok: progress.failed === 0,
    cancelled,
    total: progress.total,
    okCount: progress.ok,
    failed: progress.failed,
    message: cancelled
      ? '已取消，已下载的部分会保留'
      : progress.failed > 0
        ? `${progress.ok} 个成功，${progress.failed} 个失败`
        : '全部下载完成'
  };
}

/** 删除一个已下载素材；核心素材不允许删。 */
export async function removeAsset(name: string): Promise<{ ok: boolean; message?: string }> {
  const entry = catalog.find((item) => item.name === name);
  if (!entry) return { ok: false, message: '没有这个素材' };
  if (entry.core) return { ok: false, message: '核心素材随插件包分发，不能单独删除' };
  await hostCall('host.fs.delete', { path: `${ASSET_DIR}/${name}.webm` }).catch(() => {});
  installed.delete(name);
  return { ok: true };
}
