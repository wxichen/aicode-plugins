/** AI 工具：解析分享、列目录、取直链、上传、下载。 */

import { hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { ALL_PLATFORMS, parseShareLink, PLATFORM_LABEL, rootParentId, type Platform } from '../core/link';
import { formatSize } from '../core/format';
import { PluginError, errorMessage } from '../core/errors';
import { statFile } from '../core/files';
import { createClient, requireAccount, displayName, verifyCredential } from '../net';
import type { DriveItem } from '../net/types';
import {
  getSettings,
  listAccounts,
  refreshCredential,
  saveAccount
} from '../host/store';
import { listJobs, resolveDownloadDir, startDownload } from '../jobs/download';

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
      jobs: {
        active: jobs.filter((job) => job.state === 'downloading').length,
        total: jobs.length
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

    const job = await startDownload(platform, name, item.size, target, dir);
    log(`已创建下载任务 ${job.id}：${name}`);
    return {
      jobId: job.id,
      name: job.name,
      targetPath: job.targetPath,
      state: job.state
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
  }
};
