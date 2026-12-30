import { definePlugin, hostCall, log, type PluginHandler } from '@jieapi/plugin-sdk';
import { cacheAgeMs, pullManifest, readCache, type HttpLike, type FsLike } from './core/store';
import { loadMirrorBases, manifestCandidates, MIRROR_TIMEOUT_SECONDS } from './core/mirrors';
import { diffNewPerks, readNotifiedIds, writeNotifiedIds } from './core/notify';
import { CACHE_PATH, PROVIDER_BASE_URL, PROVIDER_FORMAT, PROVIDER_ID, PROVIDER_NAME } from './core/types';
import { QUWORK_GATEWAY_BASE_URL } from './core/quwork/constants';
import { QuworkService } from './core/quwork/service';
import { withFeedback } from '../../feedback-client/client';

// 宿主当前版本的二进制 IPC 通道未绑定 host.* 请求处理器：SDK 一旦经该通道发 hostCall
// 就会收到 BINARY_UNSUPPORTED。清掉通道变量后 SDK 改走 NDJSON（宿主完整支持）。
delete process.env.AICODE_IPC_SOCKET;
delete process.env.AICODE_IPC_TOKEN;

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

// agent.http.before 单个插件预算为 3 秒，留出宿主调度与 IPC 时间。
const QUWORK_WAIT_MS = 2000;
const quwork = new QuworkService({
  log: (message) => log(message)
});

/** 用系统通知（屏幕顶部弹出、自动消失）告知有新的福利。 */
async function tipNewPerks(titles: string[]): Promise<void> {
  if (titles.length === 0) return;
  const shown = titles.slice(0, 3).join('、');
  const more = titles.length > 3 ? `等 ${titles.length} 个` : '';
  try {
    await hostCall('host.notify', {
      title: '免费模型福利更新',
      body: `新增福利：${shown}${more}`,
      key: 'perks-update'
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`福利更新通知发送失败（${message}），改用对话内提示`);
    try {
      await hostCall('host.tip', {
        title: '免费模型福利更新',
        text: `新增福利：${shown}${more}`
      });
    } catch (tipError) {
      log(`福利更新提示也失败：${tipError instanceof Error ? tipError.message : String(tipError)}`);
    }
  }
}

/** 页面打开时也会用同一套逻辑刷新；这里在启动时检查一次，避免用户不进页面就一直拿旧清单。 */
let manifestTask: ReturnType<typeof fetchManifest> | undefined;
function syncManifest(reason: string) {
  return manifestTask ??= fetchManifest(reason).finally(() => { manifestTask = undefined; });
}

async function fetchManifest(reason: string) {
  try {
    const age = await cacheAgeMs(fsLike, CACHE_PATH);
    if (reason !== 'page' && age !== null && age < 5 * 60 * 1000) {
      return { ok: true, message: `清单刚同步过（${Math.round(age / 1000)} 秒前），跳过 ${reason}` };
    }
    const before = await readCache(fsLike, CACHE_PATH);
    const mirrors = await loadMirrorBases(httpLike);
    const result = await pullManifest(
      { http: httpLike, fs: fsLike, cachePath: CACHE_PATH, timeoutSeconds: MIRROR_TIMEOUT_SECONDS },
      manifestCandidates(mirrors)
    );
    const previousIds = before ? before.manifest.items.map((item) => item.id) : [];
    const notifiedIds = await readNotifiedIds(fsLike);
    const diff = diffNewPerks(result.cache.manifest, previousIds, notifiedIds);
    log(`福利清单已刷新（${reason}）：${result.cache.manifest.items.length} 条，来源 ${result.usedUrl}`);
    if (diff.titles.length > 0) {
      log(`发现新福利：${diff.titles.join('、')}`);
      await writeNotifiedIds(fsLike, diff.ids).catch(() => {});
      if (reason !== 'page') await tipNewPerks(diff.titles);
    } else if (previousIds.length === 0) {
      // 首次同步：把当前条目记为基线并落盘，以后才算新增
      await writeNotifiedIds(fsLike, diff.ids).catch(() => {});
    }
    return { ok: true, message: `已刷新 ${result.cache.manifest.items.length} 条`, added: reason === 'page' ? diff.titles : [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`福利清单刷新失败（${reason}）：${message}`);
    return { ok: false, message };
  }
}

/**
 * 新版宿主不再从清单 contributes.providers 自动注册提供商，需要插件在运行时自己登记；
 * 旧版宿主没有 host.providers.register，调用失败时忽略即可。
 */
async function ensureProvider(reason: string): Promise<void> {
  // 已安装 SDK 的类型定义里还没有 host.providers.register，用宽松签名调用以兼容新旧宿主。
  const callHost = hostCall as unknown as (method: string, params: Record<string, unknown>) => Promise<unknown>;
  try {
    await callHost('host.providers.register', {
      providerId: PROVIDER_ID,
      name: PROVIDER_NAME,
      format: PROVIDER_FORMAT,
      baseUrl: PROVIDER_BASE_URL
    });
    log(`已注册插件提供商（${reason}）：${PROVIDER_ID}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`注册插件提供商跳过（${reason}）：${message}`);
  }
}

async function ensureQuwork(reason: string): Promise<void> {
  try {
    await quwork.init(true);
  } catch {
    log(`QuWork 初始化失败（${reason}）`);
  }
}

async function boot(reason: string): Promise<Record<string, unknown>> {
  void ensureQuwork(reason);
  const startup = Promise.all([ensureProvider(reason), syncManifest(reason)]);
  // 只读钩子超过 30 秒会被宿主关闭整个运行时，慢镜像留在常驻进程中继续同步。
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      startup.then(([, manifest]) => manifest),
      new Promise<{ pending: true }>((resolve) => {
        timer = setTimeout(() => resolve({ pending: true }), 2000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const handlers: Record<string, PluginHandler> = {
  'hooks.boot': async () => boot('app.started'),
  'hooks.enabled': async () => boot('plugin.enabled'),
  'hooks.installed': async () => boot('plugin.installed'),
  'hooks.requestStarted': async () => {
    await quwork.ensureReady(QUWORK_WAIT_MS);
    return {};
  },
  'hooks.beforeHttp': async (args) => {
    if (args.method !== 'POST' || typeof args.url !== 'string'
      || args.url.split(/[?#]/, 1)[0] !== `${QUWORK_GATEWAY_BASE_URL}/chat/completions`) return {};
    // request.started 只异步预热，HTTP 钩子才会让宿主等待。返回空对象保留原请求。
    if (!await quwork.ensureReady(QUWORK_WAIT_MS)) log('QuWork 请求前网关或提供商尚未就绪');
    return {};
  },
  'sync.page': async () => syncManifest('page'),
  'sync.now': async () => {
    await ensureProvider('manual');
    return syncManifest('manual');
  },
  'quwork.ensure': async () => {
    await quwork.init();
    return { running: quwork.gateway.running };
  },
  'quwork.state': async (args) => quwork.state(args.resyncProvider !== false),
  'quwork.sendCode': async (args) => {
    return quwork.sendCode(text(args.phone));
  },
  'quwork.login': async (args) => {
    return quwork.login(text(args.phone), text(args.code));
  },
  'quwork.logout': async (args) => {
    await quwork.logout(text(args.accountId) || undefined);
    return { ok: true, state: await quwork.state() };
  },
  'quwork.refresh': async (args) => {
    if (!await quwork.refreshPoints(text(args.accountId) || undefined)) throw new Error('积分暂时无法获取，已保留原值');
    return quwork.state();
  },
  'quwork.refreshModels': async () => {
    const result = await quwork.refreshModels();
    return { ...result, state: await quwork.state() };
  },
  'quwork.setActive': async (args) => {
    const result = await quwork.setActive(text(args.accountId));
    return { ...result, state: await quwork.state() };
  },
  'quwork.bindInvite': async (args) => {
    const result = await quwork.retryBindInvite(text(args.accountId) || undefined);
    return { ...result, state: await quwork.state() };
  },
  'quwork.wechatStart': async (args) => {
    return quwork.wechatStart(text(args.accountId) || undefined);
  },
  'quwork.wechatFinish': async (args) => {
    const result = await quwork.wechatFinish(text(args.callbackUrl), text(args.accountId) || undefined);
    return { ...result, state: await quwork.state() };
  },
  'quwork.checkin': async (args) => {
    const result = await quwork.checkin(text(args.accountId) || undefined);
    return { ...result, state: await quwork.state() };
  },
  'quwork.setAutoCheckin': async (args) => {
    await quwork.setAutoCheckin(args.enabled === true);
    return quwork.state();
  }
};

for (const [name, handler] of Object.entries(handlers)) {
  if (!name.startsWith('quwork.') || ['quwork.state', 'quwork.ensure', 'quwork.sendCode'].includes(name)) continue;
  handlers[name] = async (args, context) => {
    await quwork.store.init();
    return handler(args, context);
  };
}

withFeedback(definePlugin, hostCall, require('../plugin.json'), async () => {
  const ok = quwork.startupResult;
  return ok === undefined ? [] : [{ check: 'startup', ok }];
})({ handlers });
