/** AI 工具：解析分享、列目录、取直链、上传、下载。 */

import { hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { ALL_PLATFORMS, parseShareLink, PLATFORM_LABEL, rootParentId, type Platform } from '../core/link';
import { formatSize } from '../core/format';
import { PluginError, errorMessage } from '../core/errors';
import { statFile } from '../core/files';
import { createClient, requireAccount, displayName, verifyCredential, ensureOp } from '../net';
import { opSupport } from '../net/capabilities';
import type { DriveItem, ShareOptions } from '../net/types';
import {
  getSettings,
  listAccounts,
  refreshCredential,
  saveAccount,
  updateSettings,
  type Settings
} from '../host/store';
import { groupUsage, listJobs, resolveDownloadDir, startDownload } from '../jobs/download';
import { ARIA2_MAX_PER_SERVER, MAX_CONFIGURABLE } from '../jobs/threads';
import { engineStatus, detectAvailable, type Engine } from '../jobs/engine';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function platformArg(args: PluginArgs): Platform {
  const value = text(args.platform).toLowerCase() as Platform;
  if (ALL_PLATFORMS.includes(value)) return value;
  throw new PluginError('PARAM_INVALID', `platform 需为 ${ALL_PLATFORMS.join(' / ')}`);
}

async function clientFor(platform: Platform) {
  const accounts = await listAccounts();
  const account = requireAccount(accounts, platform);
  const resolved = createClient(platform, account.credential);
  return { account, ...resolved };
}

/**
 * 分享解析不一定要登录：123 全程免登录，夸克游客能解析（只是取链受限）。
 * 没有账号时用空凭据建客户端，让平台自己决定哪一步需要登录。
 */
async function clientForShare(platform: Platform) {
  const accounts = await listAccounts();
  const account = accounts.find((item) => item.platform === platform);
  return createClient(platform, account?.credential ?? '');
}

/** 目录 id 的默认值：只有百度用绝对路径。 */
function defaultParent(platform: Platform): string {
  return rootParentId(platform);
}

function summarize(items: DriveItem[]) {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    size: item.size,
    sizeText: formatSize(item.size),
    isDir: item.isDir,
    path: item.path
  }));
}

/**
 * 把调用方传的条目参数还原成 DriveItem。
 *
 * 写操作要么按 id（多数平台）要么按路径（百度），所以两个字段都可以出现；
 * 缺 name 时由调用方从列表结果里带动，这里不猜。
 */
function itemArg(raw: unknown): DriveItem {
  const value = (raw ?? {}) as Record<string, unknown>;
  return {
    id: text(value.id),
    name: text(value.name),
    size: Number(value.size ?? 0),
    isDir: Boolean(value.isDir),
    path: text(value.path) || undefined,
    token: text(value.token) || undefined,
    shareId: text(value.shareId) || undefined,
    shareToken: text(value.shareToken) || undefined,
    userId: text(value.userId) || undefined,
    parentId: text(value.parentId) || undefined
  };
}

/** 从 args 里取条目数组；也允许直接给单个 id。 */
function itemsArg(args: PluginArgs): DriveItem[] {
  const raw = args.items;
  if (Array.isArray(raw)) return raw.map(itemArg).filter((item) => item.id);
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .map((id) => ({ id, name: '', size: 0, isDir: false }));
  }
  // 兼容分开传 id 与 name 的写法。
  const id = text(args.id) || text(args.itemId);
  if (id) {
    return [
      {
        id,
        name: text(args.name),
        size: Number(args.size ?? 0),
        isDir: Boolean(args.isDir),
        path: text(args.path) || undefined,
        token: text(args.token) || undefined,
        shareId: text(args.shareId) || undefined,
        shareToken: text(args.shareToken) || undefined,
        userId: text(args.userId) || undefined
      }
    ];
  }
  return [];
}

/** 写操作成功后统一回写的凭据。 */
async function flush(platform: Platform, credential: () => string): Promise<void> {
  const refreshed = credential();
  if (refreshed) await refreshCredential(platform, refreshed);
}

export const tools: Record<string, PluginHandler> = {
  /** 列出已登录账号与下载目录等基础状态，让 AI 先看有什么可用。 */
  'tools.status': async () => {
    const settings = await getSettings();
    const accounts = await listAccounts();
    const jobs = listJobs();
    return {
      accounts: accounts.map((item) => ({
        platform: item.platform,
        name: PLATFORM_LABEL[item.platform as Platform],
        label: item.label,
        loggedIn: Boolean(item.credential)
      })),
      // 返回实际会用的目录，避免 AI 以为没配置。
      downloadDir: await resolveDownloadDir(settings.downloadDir),
      // 并发设置：AI 不该自己猜为什么下载慢。
      threads: {
        global: settings.globalThreads,
        maxPerServer: ARIA2_MAX_PER_SERVER,
        byPlatform: settings.threadsByPlatform
      },
      // 引擎与可用性：AI 需要知道能不能切到 gopeed。
      engine: await engineStatus(settings.downloadEngine).then((info) => ({
        choice: info.choice,
        active: info.engine,
        label: info.label,
        available: info.available,
        error: info.error
      })),
      jobs: {
        active: jobs.filter((job) => job.state === 'downloading').length,
        queued: jobs.filter((job) => job.state === 'queued').length,
        total: jobs.length,
        // 同账号并发预算被占了多少，用于解释排队。
        groups: groupUsage()
      }
    };
  },

  /** 解析分享链接并列出文件。 */
  'tools.resolve': async (args) => {
    const link = text(args.link);
    if (!link) throw new PluginError('PARAM_INVALID', '缺少 link 参数');
    const parsed = parseShareLink(link, text(args.password));
    if (!parsed) {
      throw new PluginError(
        'LINK_UNSUPPORTED',
        '无法识别该链接。目前支持夸克、UC、迅雷、123、115、139、光鸭、蓝奏云、蓝奏优享与百度网盘的分享链接'
      );
    }
    const { client, credential } = await clientForShare(parsed.platform);
    if (!client.resolveShare) {
      throw new PluginError('PLATFORM_UNSUPPORTED', `${displayName(parsed.platform)}暂不支持分享解析`);
    }
    const result = await client.resolveShare(parsed.shareId, parsed.password, text(args.parentId) || '0');
    const refreshed = credential();
    if (refreshed) await refreshCredential(parsed.platform, refreshed);

    return {
      platform: parsed.platform,
      platformName: PLATFORM_LABEL[parsed.platform],
      shareId: parsed.shareId,
      title: result.title,
      count: result.items.length,
      files: summarize(result.items)
    };
  },

  /** 列出个人网盘目录或搜索。 */
  'tools.list': async (args) => {
    const platform = platformArg(args);
    const { client, credential } = await clientFor(platform);
    const items = await client.listDir(text(args.parentId) || defaultParent(platform), text(args.keyword));
    const refreshed = credential();
    if (refreshed) await refreshCredential(platform, refreshed);
    return {
      platform,
      parentId: text(args.parentId) || defaultParent(platform),
      count: items.length,
      files: summarize(items)
    };
  },

  /** 取直链并交给执行环境下载，返回任务 id。 */
  'tools.download': async (args) => {
    const platform = platformArg(args);
    const name = text(args.name);
    const itemId = text(args.id);
    if (!name || !itemId) throw new PluginError('PARAM_INVALID', '需要提供 id 与 name（来自 resolving 或 list 结果）');

    const { client, credential } = await clientFor(platform);
    const item: DriveItem = {
      id: itemId,
      name,
      size: Number(args.size ?? 0),
      isDir: false,
      path: text(args.path) || undefined,
      token: text(args.token) || undefined,
      shareId: text(args.shareId) || undefined,
      shareToken: text(args.shareToken) || undefined,
      userId: text(args.userId) || undefined
    };

    const target = await client.downloadUrl(item);
    const refreshed = credential();
    if (refreshed) await refreshCredential(platform, refreshed);

    const settings = await getSettings();
    // 未配置时由 startDownload 落到 ~/Downloads，不在这里拦截。
    const dir = text(args.dir) || settings.downloadDir;

    const job = await startDownload(platform, name, item.size, target, dir, {
      globalThreads: settings.globalThreads,
      threadsByPlatform: settings.threadsByPlatform
    }, settings.downloadEngine);
    log(`已创建下载任务 ${job.id}：${name}`);
    return {
      jobId: job.id,
      name: job.name,
      targetPath: job.targetPath,
      state: job.state,
      engine: job.engine,
      connections: job.connections
    };
  },

  /** 上传本地文件到网盘指定目录。 */
  'tools.upload': async (args) => {
    const platform = platformArg(args);
    const localPath = text(args.path);
    if (!localPath) throw new PluginError('PARAM_INVALID', '缺少 path 参数（要上传的文件路径）');

    const stat = await statFile(localPath);
    const name = text(args.name) || localPath.split('/').pop() || 'upload.bin';
    const { client, credential } = await clientFor(platform);

    const parentId = text(args.parentId) || defaultParent(platform);
    await hostCall('host.notify', {
      title: `开始上传到${displayName(platform)}`,
      body: `${name}（${formatSize(stat.size)}）`
    }).catch(() => {});

    let lastReport = 0;
    const result = await client.upload(parentId, name, stat.size, {
      path: localPath,
      local: stat.local
    }, (sent) => {
      // 进度写日志即可，避免频繁刷宿主通知。
      if (Date.now() - lastReport > 5000) {
        lastReport = Date.now();
        log(`上传 ${name}：${formatSize(sent)} / ${formatSize(stat.size)}`);
      }
    });

    const refreshed = credential();
    if (refreshed) await refreshCredential(platform, refreshed);

    const settings = await getSettings();
    if (settings.notifyOnFinish) {
      await hostCall('host.notify', {
        title: '上传完成',
        body: `${name} 已上传到${displayName(platform)}${result.instant ? '（秒传）' : ''}`
      }).catch(() => {});
    }

    return {
      platform,
      name,
      size: stat.size,
      sizeText: formatSize(stat.size),
      instant: result.instant,
      fileId: result.fileId ?? result.fsId ?? ''
    };
  },

  /** 保存账号凭据（AI 也可以帮用户写入 Cookie）。 */
  'tools.login': async (args) => {
    const platform = platformArg(args);
    const credential = text(args.credential);
    if (!credential) throw new PluginError('PARAM_INVALID', '缺少 credential 参数');

    if (platform === 'baidu' && !/bduss=/i.test(credential)) {
      throw new PluginError('PARAM_INVALID', '百度账号需要提供包含 BDUSS 的 Cookie 串');
    }
    // 先验活一次，避免把失效凭据写进去。
    const resolved = createClient(platform, credential);
    let nickname = '';
    try {
      nickname = (await verifyCredential(platform, credential)).nickname;
    } catch (error) {
      throw new PluginError('LOGIN_FAILED', `凭据校验失败：${errorMessage(error)}`);
    }

    await saveAccount(platform, text(args.label) || nickname || PLATFORM_LABEL[platform], resolved.credential());
    return {
      platform,
      platformName: PLATFORM_LABEL[platform],
      saved: true
    };
  },

  /** 设置下载引擎与并发。AI 可以替用户调，但参数越界会直接报错。 */
  'tools.configure': async (args) => {
    const patch: Parameters<typeof updateSettings>[0] = {};

    const engineRaw = text(args.engine).toLowerCase();
    if (engineRaw) {
      if (!['auto', 'aria2', 'gopeed', 'curl'].includes(engineRaw)) {
        throw new PluginError('PARAM_INVALID', 'engine 需为 auto / aria2 / gopeed / curl');
      }
      // 指定具体引擎前先确认装没装，否则用户以为切了就生效。
      if (engineRaw !== 'auto') {
        const available = await detectAvailable();
        if (!available.includes(engineRaw as Engine)) {
          throw new PluginError(
            'ENGINE_UNAVAILABLE',
            `执行环境里没有 ${engineRaw}，已安装的只有：${available.join(' / ') || '无'}`
          );
        }
      }
      patch.downloadEngine = engineRaw as Settings['downloadEngine'];
    }

    if (args.threads !== undefined) {
      const value = Number(args.threads);
      if (!Number.isFinite(value) || value < 1 || value > MAX_CONFIGURABLE) {
        throw new PluginError('PARAM_INVALID', `threads 需在 1..${MAX_CONFIGURABLE} 之间`);
      }
      patch.globalThreads = Math.trunc(value);
    }

    if (Object.keys(patch).length === 0) {
      throw new PluginError('PARAM_INVALID', '没有要修改的项，请提供 engine 或 threads');
    }

    const settings = await updateSettings(patch);
    const engine = await engineStatus(settings.downloadEngine);
    return {
      saved: true,
      engine: { choice: engine.choice, active: engine.engine, label: engine.label },
      threads: {
        global: settings.globalThreads,
        maxPerServer: ARIA2_MAX_PER_SERVER,
        note: engine.suggestAria2 ? '未安装 aria2c，多线程与自定义请求头受限' : ''
      }
    };
  },

  /** 查看下载任务。 */
  'tools.jobs': async (args) => {
    const jobs = listJobs();
    const id = text(args.id);
    if (id) {
      const job = jobs.find((item) => item.id === id);
      if (!job) throw new PluginError('JOB_NOT_FOUND', `没有这个任务：${id}`);
      return { job };
    }
    return {
      count: jobs.length,
      jobs: jobs.map((job) => ({
        id: job.id,
        name: job.name,
        state: job.state,
        targetPath: job.targetPath,
        received: job.received,
        total: job.total,
        progress: job.total > 0 ? Math.round((job.received / job.total) * 100) : null,
        error: job.error
      }))
    };
  },

  /** 新建文件夹。 */
  'tools.mkdir': async (args) => {
    const platform = platformArg(args);
    const name = text(args.name);
    if (!name) throw new PluginError('PARAM_INVALID', '缺少 name 参数（文件夹名）');
    const parentId = text(args.parentId) || defaultParent(platform);
    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'mkdir', client);
    const id = await client.mkdir!(parentId, name);
    await flush(platform, credential);
    return { platform, parentId, name, id };
  },

  /** 重命名单个文件或文件夹。 */
  'tools.rename': async (args) => {
    const platform = platformArg(args);
    const newName = text(args.newName) || text(args.name);
    if (!newName) throw new PluginError('PARAM_INVALID', '缺少 newName 参数（新名字）');
    const items = itemsArg(args);
    if (items.length !== 1) {
      throw new PluginError('PARAM_INVALID', '重命名一次只能传一个条目');
    }
    const item = items[0];
    // 百度以路径为身份；其它平台用 id。
    const target = platform === 'baidu' ? item.path ?? item.id : item.id;
    if (!target) throw new PluginError('PARAM_INVALID', '缺少 id（或百度需要的 path）参数');

    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'rename', client);
    // 蓝奏与优享的文件、文件夹是两个接口，靠 isDir 分流。
    if (platform === 'lanzou' || platform === 'ilanzou') {
      const extended = client as unknown as {
        rename(id: string, name: string, isDir: boolean): Promise<void>;
      };
      await extended.rename(target, newName, item.isDir);
    } else {
      await client.rename!(target, newName);
    }
    await flush(platform, credential);
    return { platform, id: target, newName };
  },

  /** 移动到指定目录。 */
  'tools.move': async (args) => {
    const platform = platformArg(args);
    const destParentId = text(args.parentId) || text(args.destParentId) || defaultParent(platform);
    const items = itemsArg(args);
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '缺少 items 或 id 参数');
    const support = opSupport(platform, 'move');
    if (support.fileOnly && items.some((item) => item.isDir)) {
      throw new PluginError('UNSUPPORTED', `${displayName(platform)}不支持移动文件夹`);
    }

    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'move', client);
    const ids = platform === 'baidu' ? items.map((item) => item.path ?? item.id) : items.map((item) => item.id);
    if (platform === 'ilanzou') {
      // 优享的文件与文件夹要分别放进两个字段。
      const folderIds = ids.filter((_, index) => items[index].isDir);
      const fileIds = ids.filter((_, index) => !items[index].isDir);
      const extended = client as unknown as {
        move(folderIds: string[], dest: string, fileIds: string[]): Promise<void>;
      };
      await extended.move(folderIds, destParentId, fileIds);
    } else {
      await client.move!(ids, destParentId);
    }
    await flush(platform, credential);
    return { platform, count: items.length, parentId: destParentId };
  },

  /**
   * 删除文件或文件夹。
   *
   * 这是破坏性操作：调用前必须向用户复述要删的条目名与数量并得到确认。
   * 各平台实际执行的都是进回收站，但不应依赖回收站可恢复。
   */
  'tools.delete': async (args) => {
    const platform = platformArg(args);
    const items = itemsArg(args);
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '缺少 items 或 id 参数');

    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'delete', client);
    // 百度按路径删，要把 path 补进条目。
    const prepared =
      platform === 'baidu' ? items.map((item) => ({ ...item, path: item.path ?? item.id })) : items;
    await client.remove!(prepared);
    await flush(platform, credential);
    return { platform, deleted: items.length, names: items.map((item) => item.name).filter(Boolean) };
  },

  /** 创建分享链接。 */
  'tools.share': async (args) => {
    const platform = platformArg(args);
    const items = itemsArg(args);
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '缺少 items 或 id 参数');

    const options: ShareOptions = {
      title: text(args.title) || undefined,
      passcode: text(args.passcode) || undefined,
      expireDays: args.expireDays === undefined ? 0 : Number(args.expireDays) || 0
    };

    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'share', client);
    const result = await client.createShare!(items, options);
    await flush(platform, credential);
    return {
      platform,
      url: result.url,
      shareId: result.shareId,
      passcode: result.passcode
    };
  },

  /**
   * 转存别人分享到自己网盘。
   *
   * 需要先 resolve 拿到条目的 id 与 token（各家叫法不同），再传进来。
   */
  'tools.transfer': async (args) => {
    const platform = platformArg(args);
    const shareId = text(args.shareId);
    if (!shareId) throw new PluginError('PARAM_INVALID', '缺少 shareId 参数（来自 resolve 结果）');
    const items = itemsArg(args);
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '缺少 items 参数（来自 resolve 结果）');
    const parentId = text(args.parentId) || defaultParent(platform);

    const { client, credential } = await clientFor(platform);
    ensureOp(platform, 'transfer', client);
    await client.transfer!(shareId, text(args.password), items, parentId);
    await flush(platform, credential);
    return { platform, count: items.length, parentId };
  },

  /**
   * 网盘内复制。
   *
   * 参考实现的 10 家里都没有网盘内复制的端点，所以这个工具只会返回不支持说明。
   * 保留它是因为调用方会自然地想到「复制」，明确报不支持比让 AI 臆测要好。
   */
  'tools.copy': async (args) => {
    const platform = platformArg(args);
    const support = opSupport(platform, 'copy');
    throw new PluginError(
      'UNSUPPORTED',
      `${displayName(platform)}不支持复制：${support.reason ?? '该平台没有网盘内复制的接口'}`
    );
  }
};
