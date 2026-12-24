/**
 * 页面桥接层：把宿主 aicode.* 能力收拢为页面用的函数，串起远程清单、缓存与提供商同步。
 * 远程地址由插件内置常量提供，用户无需配置；失败时静默回退到缓存或内置清单。
 */
import { builtinManifest } from '../core/builtin';
import { loadMirrorBases, manifestCandidates, MIRROR_TIMEOUT_SECONDS } from '../core/mirrors';
import {
  loadSettings,
  pullManifest,
  readCache,
  readSynced,
  saveSettings,
  shouldRefresh,
  writeSynced
} from '../core/store';
import { planProviderSync, sanitizeModelName, syncTargetOf } from '../core/sync';
import { diffNewPerks, readNotifiedIds, writeNotifiedIds } from '../core/notify';
import type { PerkCache, PerkItem, PerksManifest, PerksSettings } from '../core/types';
import {
  CACHE_PATH,
  PROVIDER_BASE_URL,
  PROVIDER_FORMAT,
  PROVIDER_NAME,
  SETTINGS_PATH,
  SYNCED_SECRET_KEY
} from '../core/types';

export interface LoadedState {
  manifest: PerksManifest;
  fetchedAt: number;
  source: 'remote' | 'cache' | 'builtin';
  /** 是否刚从远程成功同步过（用于「已同步」标记）。 */
  justSynced: boolean;
  settings: PerksSettings;
  /** 本次自动刷新新增的福利标题。 */
  added?: string[];
}

const httpLike = {
  request: (options: Parameters<typeof aicode.http.request>[0]) => aicode.http.request(options)
};

const fsLike = {
  read: (path: string) => aicode.fs.read(path),
  write: (path: string, content: string) => aicode.fs.write(path, content)
};

/** 读取插件设置（data://settings.json），损坏或不存在时返回默认。 */
export async function loadPluginSettings(): Promise<PerksSettings> {
  return loadSettings(fsLike, SETTINGS_PATH);
}

export async function persistSettings(settings: PerksSettings): Promise<void> {
  await saveSettings(fsLike, settings, SETTINGS_PATH);
}

export async function loadCache(): Promise<PerkCache | null> {
  return readCache(fsLike, CACHE_PATH);
}

export interface RefreshOutcome {
  ok: boolean;
  state: LoadedState;
  /** 本次刷新新增的福利标题（用于页面内 toast）。 */
  added: string[];
}


/** 新增福利的 toast 文案；没有新增返回空串。 */
export function addedPerkToast(titles: string[]): string {
  if (titles.length === 0) return '';
  const shown = titles.slice(0, 3).join('、');
  const more = titles.length > 3 ? `等 ${titles.length} 个` : '';
  return `新增福利：${shown}${more}`;
}

/**
 * 用内置远程地址拉一次清单。成功返回新清单；失败时保留旧缓存并回退内置清单，
 * 不把错误显示给用户（远程地址由插件维护，不是用户需要处理的问题）。
 */
export async function refreshRemote(cache: PerkCache | null, settings: PerksSettings): Promise<RefreshOutcome> {
  try {
    // 先从 git.hiwiki.org 的镜像测速列表选最快镜像，失败自动回退静态候选。
    const mirrorBases = await loadMirrorBases(httpLike);
    const result = await pullManifest(
      { http: httpLike, fs: fsLike, cachePath: CACHE_PATH, timeoutSeconds: MIRROR_TIMEOUT_SECONDS },
      manifestCandidates(mirrorBases)
    );
    const beforeIds = cache ? cache.manifest.items.map((item) => item.id) : [];
    const notifiedIds = await readNotifiedIds(fsLike);
    const diff = diffNewPerks(result.cache.manifest, beforeIds, notifiedIds);
    const added = diff.titles;
    if (added.length > 0 || beforeIds.length === 0) {
      await writeNotifiedIds(fsLike, diff.ids).catch(() => {});
    }
    const nextSettings: PerksSettings = {
      lastSyncOk: true,
      lastSyncAt: result.cache.fetchedAt
    };
    await persistSettings(nextSettings).catch(() => {});
    return {
      ok: true,
      added,
      state: {
        manifest: result.cache.manifest,
        fetchedAt: result.cache.fetchedAt,
        source: 'remote',
        justSynced: true,
        settings: nextSettings
      }
    };
  } catch {
    const nextSettings: PerksSettings = {
      lastSyncOk: false,
      lastSyncAt: settings.lastSyncAt
    };
    await persistSettings(nextSettings).catch(() => {});
    return {
      ok: false,
      added: [],
      state: {
        manifest: cache?.manifest ?? builtinManifest,
        fetchedAt: cache?.fetchedAt ?? 0,
        source: cache ? 'cache' : 'builtin',
        justSynced: false,
        settings: nextSettings
      }
    };
  }
}

/**
 * 页面打开时调用：先看缓存，超过刷新间隔或没有缓存时尝试拉远程；
 * 拉取失败不影响展示，用缓存或内置清单。
 */
export async function loadInitialState(): Promise<LoadedState> {
  const [settings, cache] = await Promise.all([loadPluginSettings(), loadCache()]);
  if (!shouldRefresh(cache, Date.now())) {
    return {
      manifest: cache?.manifest ?? builtinManifest,
      fetchedAt: cache?.fetchedAt ?? 0,
      source: cache ? 'cache' : 'builtin',
      justSynced: false,
      settings
    };
  }
  const outcome = await refreshRemote(cache, settings);
  return { ...outcome.state, added: outcome.added };
}

export interface ImportOutcome {
  ok: boolean;
  message: string;
  added: number;
  removed: number;
  models: string[];
}

/**
 * 把 API 类福利同步到本插件在 plugin.json 声明的提供商：
 * 追加清单里的模型、写入 Key，并清理上轮插件同步过但现在已删除的模型。
 * 用户手动加的模型不动；同步记录存加密存储。
 */
export async function importToProvider(item: PerkItem, providerId: string): Promise<ImportOutcome> {
  const target = syncTargetOf(item);
  if (!target) {
    return { ok: false, message: '该福利不支持一键导入', added: 0, removed: 0, models: [] };
  }
  if (!aicode.providers || typeof aicode.providers.addModel !== 'function'
    || typeof aicode.providers.setApiKey !== 'function') {
    return {
      ok: false,
      message: '导入失败：当前 AiCode 版本不支持插件写入提供商，请升级 AiCode 后重试',
      added: 0,
      removed: 0,
      models: []
    };
  }
  try {
    // 新版宿主不再从清单自动注册插件提供商，写入前先登记；旧宿主没有 register，忽略即可。
    const registrar = (aicode.providers as unknown as { register?: (id: string, options: Record<string, unknown>) => Promise<unknown> }).register;
    if (typeof registrar === 'function') {
      await registrar.call(aicode.providers, providerId, {
        name: PROVIDER_NAME,
        format: PROVIDER_FORMAT,
        baseUrl: PROVIDER_BASE_URL
      });
    }
    const synced = await readSynced(aicode.secrets, SYNCED_SECRET_KEY);
    const previous = synced[target.providerId] ?? [];
    const plan = planProviderSync({ ...target, providerId, previous });
    let models: string[] = [];
    for (const model of plan.add) {
      const result = await aicode.providers.addModel(providerId, model);
      models = result.models;
    }
    for (const model of plan.remove) {
      const result = await aicode.providers.deleteModel(providerId, model);
      models = result.models;
    }
    if (plan.key) {
      await aicode.providers.setApiKey(providerId, plan.key);
    }
    synced[target.providerId] = plan.add;
    // 同步记录只是用于清理旧模型，加密存储写入失败不应把已经成功的导入报成失败。
    await writeSynced(aicode.secrets, synced, SYNCED_SECRET_KEY).catch(() => {});
    const parts = [plan.add.length > 0 ? `已同步 ${plan.add.length} 个模型` : '模型已是最新'];
    if (plan.remove.length > 0) parts.push(`移除 ${plan.remove.length} 个旧模型`);
    if (plan.key) parts.push('已写入 Key');
    if (plan.skipped.length > 0) parts.push(`超出上限跳过 ${plan.skipped.length} 个`);
    const message = parts.join('，');
    return { ok: true, message, added: plan.add.length, removed: plan.remove.length, models };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
    const suffix = code && code !== 'INTERNAL' ? `（${code}）` : '';
    return { ok: false, message: `导入失败：${detail}${suffix}`, added: 0, removed: 0, models: [] };
  }
}

/** 读取该提供商当前配置的模型；用于展示已导入状态。 */
export async function currentProviderModels(providerId: string): Promise<string[]> {
  try {
    const result = await aicode.providers.listModels(providerId);
    return result.models;
  } catch {
    return [];
  }
}

export { sanitizeModelName };
