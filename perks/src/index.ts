import { definePlugin, hostCall, log, type PluginHandler } from '@jieapi/plugin-sdk';
import { cacheAgeMs, pullManifest, type HttpLike, type FsLike } from './core/store';
import { loadMirrorBases, manifestCandidates, MIRROR_TIMEOUT_SECONDS } from './core/mirrors';
import { CACHE_PATH } from './core/types';

/**
 * 进程侧桥：host.fs.* 与 host.http.request 都通过 hostCall 调宿主。
 * 写 data://cache.json 后页面打开时直接读到新清单。
 */
const httpLike: HttpLike = {
  request: (options) => hostCall('host.http.request', options)
};

const fsLike: FsLike = {
  read: async (path) => hostCall('host.fs.read', { path }),
  write: async (path, content) => {
    await hostCall('host.fs.write', { path, content });
  }
};

/** 页面打开时也会用同一套逻辑刷新；这里在启动时检查一次，避免用户不进页面就一直拿旧清单。 */
async function syncManifest(reason: string): Promise<{ ok: boolean; message: string }> {
  try {
    const age = await cacheAgeMs(fsLike, CACHE_PATH);
    if (age !== null && age < 5 * 60 * 1000) {
      return { ok: true, message: `清单刚同步过（${Math.round(age / 1000)} 秒前），跳过 ${reason}` };
    }
    const mirrors = await loadMirrorBases(httpLike);
    const result = await pullManifest(
      { http: httpLike, fs: fsLike, cachePath: CACHE_PATH, timeoutSeconds: MIRROR_TIMEOUT_SECONDS },
      manifestCandidates(mirrors)
    );
    log(`福利清单已刷新（${reason}）：${result.cache.manifest.items.length} 条，来源 ${result.usedUrl}`);
    return { ok: true, message: `已刷新 ${result.cache.manifest.items.length} 条` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`福利清单刷新失败（${reason}）：${message}`);
    return { ok: false, message };
  }
}

const handlers: Record<string, PluginHandler> = {
  'hooks.boot': async () => syncManifest('app.started'),
  'hooks.enabled': async () => syncManifest('plugin.enabled'),
  'hooks.installed': async () => syncManifest('plugin.installed'),
  'sync.now': async () => syncManifest('manual')
};

definePlugin({ handlers });
