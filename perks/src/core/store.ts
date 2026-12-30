import { parseManifestText, normalizeManifest } from './model';
import type { PerkCache, PerksSettings } from './types';

export interface HttpLike {
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    timeout?: number;
  }): Promise<{ status: number; headers: Record<string, string>; body: string }>;
}

export interface FsLike {
  read(path: string): Promise<{ content: string }>;
  write(path: string, content: string): Promise<void>;
}

export interface StorageLike {
  get(key: string): Promise<{ value: string }>;
  set(key: string, value: string): Promise<{ ok: boolean }>;
}

export interface FetchDeps {
  http: HttpLike;
  fs: FsLike;
  now?: () => number;
  cachePath?: string;
  /** 单个候选地址的超时（秒）；缺省 15。 */
  timeoutSeconds?: number;
}

/** 清单 updatedAt 的毫秒时间戳；缺失或无法解析时返回 0。 */
export function manifestUpdatedAtMs(manifest: { updatedAt?: string }): number {
  const value = manifest.updatedAt;
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export const DEFAULT_SETTINGS: PerksSettings = {
  lastSyncOk: false,
  lastSyncAt: 0
};

export function normalizeSettings(raw: unknown): PerksSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const input = raw as Record<string, unknown>;
  return {
    lastSyncOk: input.lastSyncOk === true,
    lastSyncAt: typeof input.lastSyncAt === 'number' && Number.isFinite(input.lastSyncAt)
      ? input.lastSyncAt
      : 0
  };
}

export async function loadSettings(fs: FsLike, path = 'data://settings.json'): Promise<PerksSettings> {
  try {
    const result = await fs.read(path);
    return normalizeSettings(JSON.parse(result.content));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(
  fs: FsLike,
  settings: PerksSettings,
  path = 'data://settings.json'
): Promise<void> {
  await fs.write(path, JSON.stringify(normalizeSettings(settings), null, 2));
}

/** 缓存超过该时长才会主动再拉远程；一次失败也先继续用缓存/内置，下一次打开再试。 */
export const REFRESH_INTERVAL_MS = 6 * 3600 * 1000;

export function shouldRefresh(cache: PerkCache | null, now: number): boolean {
  if (!cache || !cache.fetchedAt) return true;
  return now - cache.fetchedAt >= REFRESH_INTERVAL_MS;
}

export interface PullResult {
  cache: PerkCache;
  usedUrl: string;
  warnings: string[];
}

/**
 * 拉取远程清单并落缓存：逐个候选地址尝试，全部失败时抛错，
 * 由调用方保留旧缓存并回退内置清单。
 */
export async function pullManifest(deps: FetchDeps, urls: string | string[]): Promise<PullResult> {
  const list = (Array.isArray(urls) ? urls : [urls]).filter((url) => /^https?:\/\//i.test(url));
  if (list.length === 0) throw new Error('没有可用的远程清单地址');
  // 旧缓存里的清单用于拒绝「镜像返回旧文件」：远端 updatedAt 更旧就不采用，继续试下一个候选。
  const existing = await readCache(deps.fs, deps.cachePath ?? 'data://cache.json');
  const existingUpdatedAt = existing ? manifestUpdatedAtMs(existing.manifest) : 0;
  const errors: string[] = [];
  let best: { manifest: NonNullable<ReturnType<typeof parseManifestText>['manifest']>; url: string; updatedAt: number } | null = null;
  for (const url of list) {
    try {
      const response = await deps.http.request({
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeout: deps.timeoutSeconds ?? 15
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`HTTP ${response.status}`);
      }
      const parsed = parseManifestText(response.body);
      if (!parsed.manifest) throw new Error(parsed.error || '清单格式不正确');
      const remoteUpdatedAt = manifestUpdatedAtMs(parsed.manifest);
      if (!remoteUpdatedAt || !parsed.manifest.items.length) throw new Error('清单缺少有效日期或福利条目');
      if (remoteUpdatedAt < existingUpdatedAt) {
        throw new Error(`stale manifest (updatedAt ${parsed.manifest.updatedAt})`);
      }
      if (!best || remoteUpdatedAt > best.updatedAt) {
        best = { manifest: parsed.manifest, url, updatedAt: remoteUpdatedAt };
      }
      // 比本地缓存更新：已经是最新，不用再试后面的镜像。
      if (existingUpdatedAt > 0 && remoteUpdatedAt > existingUpdatedAt) break;
      // 与缓存同版本时继续试后面的候选：有的镜像会把旧文件一直返回，后面的可能已有更新版本。
      if (existingUpdatedAt === 0) break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${url}: ${message}`);
    }
  }
  if (!best) throw new Error(errors.join('；'));
  const path = deps.cachePath ?? 'data://cache.json';
  const latest = await readCache(deps.fs, path);
  if (latest && manifestUpdatedAtMs(latest.manifest) > best.updatedAt) {
    return { cache: latest, usedUrl: latest.source, warnings: [] };
  }
  const cache: PerkCache = { manifest: best.manifest, fetchedAt: (deps.now ?? Date.now)(), source: best.url };
  await deps.fs.write(path, JSON.stringify(cache));
  return { cache, usedUrl: best.url, warnings: [] };
}

export async function readCache(fs: FsLike, path = 'data://cache.json'): Promise<PerkCache | null> {
  try {
    const result = await fs.read(path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.content);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const input = parsed as Record<string, unknown>;
    const manifest = normalizeManifest(input.manifest).manifest;
    if (!manifest || !manifestUpdatedAtMs(manifest) || !manifest.items.length) return null;
    const fetchedAt = typeof input.fetchedAt === 'number' && Number.isFinite(input.fetchedAt)
      ? input.fetchedAt
      : 0;
    const source = typeof input.source === 'string' ? input.source : '';
    return { manifest, fetchedAt, source };
  } catch {
    return null;
  }
}

/** 读取「插件同步过的模型」记录：提供商 ID → 上轮写入的模型列表。 */
export async function readSynced(
  secrets: StorageLike,
  key = 'freehub.synced'
): Promise<Record<string, string[]>> {
  try {
    const result = await secrets.get(key);
    if (!result.value) return {};
    const parsed: unknown = JSON.parse(result.value);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string[]> = {};
    for (const [id, models] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(models)) {
        out[id] = models.filter((item): item is string => typeof item === 'string');
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function writeSynced(
  secrets: StorageLike,
  value: Record<string, string[]>,
  key = 'freehub.synced'
): Promise<void> {
  await secrets.set(key, JSON.stringify(value));
}

/** 读缓存的时间戳，返回距离现在的毫秒数；没有缓存或损坏时返回 null。 */
export async function cacheAgeMs(fs: FsLike, path = 'data://cache.json', now = Date.now()): Promise<number | null> {
  const cache = await readCache(fs, path);
  if (!cache || !cache.fetchedAt) return null;
  return Math.max(0, now - cache.fetchedAt);
}
