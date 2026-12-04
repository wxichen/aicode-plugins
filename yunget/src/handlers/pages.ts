/** 设置页与文件浏览页调用的 handler。 */

import { hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { ALL_PLATFORMS, PLATFORM_LABEL, parseShareLink, rootParentId, type Platform } from '../core/link';
import { formatSize } from '../core/format';
import { PluginError, errorMessage } from '../core/errors';
import { createClient, displayName, ensureOp, loginModes, passwordLoginOf, smsLoginOf, verifyCredential } from '../net';
import { opSupport } from '../net/capabilities';
import type { DriveItem } from '../net/types';
import {
  getSettings,
  listAccounts,
  removeAccount,
  saveAccount,
  updateSettings,
  type Settings
} from '../host/store';
import {
  cancelJob,
  clearFinished,
  jobSummary,
  listJobs,
  resolveDownloadDir,
  startDownload
} from '../jobs/download';
import { engineStatus } from '../jobs/engine';
import { ARIA2_MAX_PER_SERVER, GOPEED_MAX_CONNECTIONS, MAX_CONFIGURABLE, maxConfigurableFor, safeCapOf, threadWarning } from '../jobs/threads';
import type { SmsChallenge } from '../net/types';

/** 短信登录的中间态：令牌只留在插件进程里，不经过页面。 */
const smsChallenges = new Map<Platform, SmsChallenge>();

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const PLATFORMS: Platform[] = ALL_PLATFORMS;

function platformOf(args: PluginArgs): Platform {
  const value = text(args.platform).toLowerCase() as Platform;
  if (!PLATFORMS.includes(value)) {
    throw new PluginError('PARAM_INVALID', `platform 需为 ${PLATFORMS.join(' / ')}`);
  }
  return value;
}

function defaultParent(platform: Platform): string {
  return rootParentId(platform);
}

function viewItem(item: DriveItem) {
  return {
    id: item.id,
    name: item.name,
    size: item.size,
    sizeText: formatSize(item.size),
    isDir: item.isDir,
    path: item.path ?? '',
    token: item.token ?? '',
    shareId: item.shareId ?? '',
    shareToken: item.shareToken ?? '',
    userId: item.userId ?? ''
  };
}

async function clientOf(platform: Platform) {
  const accounts = await listAccounts();
  const account = accounts.find((item) => item.platform === platform);
  if (!account?.credential) {
    throw new PluginError('NO_ACCOUNT', `还未登录${displayName(platform)}`);
  }
  return createClient(platform, account.credential);
}

/** 页面传上来的条目：页面只持有 id/name/isDir，其余凭证要原样带回。 */
function itemOf(args: PluginArgs): DriveItem {
  return {
    id: text(args.id),
    name: text(args.name),
    size: Number(args.size ?? 0),
    isDir: Boolean(args.isDir),
    path: text(args.path) || undefined,
    token: text(args.token) || undefined,
    shareId: text(args.shareId) || undefined,
    shareToken: text(args.shareToken) || undefined,
    userId: text(args.userId) || undefined
  };
}

export const pages: Record<string, PluginHandler> = {
  /** 页面首屏：账号、设置、任务概览。 */
  'ui.status': async () => {
    const accounts = await listAccounts();
    const settings = await getSettings();
    return {
      platforms: PLATFORMS.map((platform) => {
        const account = accounts.find((item) => item.platform === platform);
        return {
          platform,
          name: PLATFORM_LABEL[platform],
          loggedIn: Boolean(account?.credential),
          label: account?.label ?? '',
          modes: loginModes(platform)
        };
      }),
      settings: { ...settings, effectiveDownloadDir: await resolveDownloadDir(settings.downloadDir) },
      jobs: jobSummary(),
      engine: await engineStatus(settings.downloadEngine),
      // 并发的上限与提示文案交给背端算，页面不再重复一份数值。
      threads: {
        global: settings.globalThreads,
        byPlatform: settings.threadsByPlatform,
        maxConfigurable: MAX_CONFIGURABLE,
        maxPerServer: ARIA2_MAX_PER_SERVER,
        maxGopeed: GOPEED_MAX_CONNECTIONS,
        // 当前引擎实际能用多少，页面据此提示与校验。
        maxForEngine: maxConfigurableFor(settings.downloadEngine === 'auto' ? 'aria2' : settings.downloadEngine),
        warning: threadWarning(
          settings.globalThreads,
          settings.downloadEngine === 'auto' ? 'aria2' : settings.downloadEngine
        ),
        safeCaps: Object.fromEntries(PLATFORMS.map((platform) => [platform, safeCapOf(platform)]))
      }
    };
  },

  'ui.saveSettings': async (args) => {
    const patch: Parameters<typeof updateSettings>[0] = {};
    if (args.downloadDir !== undefined) patch.downloadDir = text(args.downloadDir);
    if (args.notifyOnFinish !== undefined) patch.notifyOnFinish = Boolean(args.notifyOnFinish);
    if (args.globalThreads !== undefined) {
      const value = Number(args.globalThreads);
      // 越界的值直接拒，不要静默截断——用户会以为设置生效了。
      if (!Number.isFinite(value) || value < 1 || value > MAX_CONFIGURABLE) {
        throw new PluginError('PARAM_INVALID', `线程数需在 1..${MAX_CONFIGURABLE} 之间`);
      }
      patch.globalThreads = Math.trunc(value);
    }
    if (args.threadsByPlatform !== undefined) {
      const raw = args.threadsByPlatform;
      if (typeof raw !== 'object' || raw === null) {
        throw new PluginError('PARAM_INVALID', 'threadsByPlatform 需要是对象');
      }
      const next: Partial<Record<Platform, number>> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const platform = key as Platform;
        if (!PLATFORMS.includes(platform)) continue;
        const num = Number(value);
        // 0 表示清除覆盖，回到跟随全局值。
        if (num === 0) continue;
        if (!Number.isFinite(num) || num < 1 || num > MAX_CONFIGURABLE) {
          throw new PluginError('PARAM_INVALID', `${key} 的线程数需在 1..${MAX_CONFIGURABLE} 之间`);
        }
        next[platform] = Math.trunc(num);
      }
      patch.threadsByPlatform = next;
    }
    if (args.downloadEngine !== undefined) {
      const value = text(args.downloadEngine);
      if (!['auto', 'aria2', 'gopeed', 'curl'].includes(value)) {
        throw new PluginError('PARAM_INVALID', 'downloadEngine 需为 auto / aria2 / gopeed / curl');
      }
      patch.downloadEngine = value as Settings['downloadEngine'];
    }
    const settings = await updateSettings(patch);
    return { settings };
  },

  /** 保存账号前先真的请求一次目录，校验凭据可用。 */
  'ui.saveAccount': async (args) => {
    const platform = platformOf(args);
    const credential = text(args.credential);
    if (!credential) throw new PluginError('PARAM_INVALID', '请填写 Cookie 或令牌');
    const resolved = createClient(platform, credential);
    let nickname = '';
    try {
      nickname = (await verifyCredential(platform, credential)).nickname;
    } catch (error) {
      throw new PluginError('LOGIN_FAILED', errorMessage(error));
    }
    // 昵称比「夸克」这种默认标签更有辨识度。
    await saveAccount(platform, text(args.label) || nickname || PLATFORM_LABEL[platform], resolved.credential());
    return { ok: true, nickname };
  },

  /** 账号密码登录（目前只有 123 网盘支持），成功后直接存 token。 */
  'ui.passwordLogin': async (args) => {
    const platform = platformOf(args);
    const impl = passwordLoginOf(platform);
    if (!impl) throw new PluginError('UNSUPPORTED', `${displayName(platform)}不支持账号密码登录`);
    const account = text(args.account);
    const password = typeof args.password === 'string' ? args.password : '';
    if (!account || !password) throw new PluginError('PARAM_INVALID', '请填写账号和密码');
    const result = await impl.loginWithPassword(account, password);
    await saveAccount(platform, text(args.label) || result.nickname || PLATFORM_LABEL[platform], result.credential);
    return { ok: true, nickname: result.nickname };
  },

  /** 发短信验证码：返回中间态提示，令牌留在进程里。 */
  'ui.sendSmsCode': async (args) => {
    const platform = platformOf(args);
    const impl = smsLoginOf(platform);
    if (!impl) throw new PluginError('UNSUPPORTED', `${displayName(platform)}不支持短信验证码登录`);
    const challenge = await impl.sendSmsCode(text(args.phone));
    smsChallenges.set(platform, challenge);
    return { message: challenge.message, phone: challenge.phone };
  },

  /** 校验短信验证码并保存凭据。 */
  'ui.verifySmsCode': async (args) => {
    const platform = platformOf(args);
    const impl = smsLoginOf(platform);
    if (!impl) throw new PluginError('UNSUPPORTED', `${displayName(platform)}不支持短信验证码登录`);
    const challenge = smsChallenges.get(platform);
    if (!challenge) throw new PluginError('NO_CHALLENGE', '请先发送验证码');
    if (Date.now() - challenge.createdAt > 10 * 60 * 1000) {
      smsChallenges.delete(platform);
      throw new PluginError('CHALLENGE_EXPIRED', '验证码已超时，请重新发送');
    }
    const result = await impl.loginWithSms(challenge, text(args.code));
    smsChallenges.delete(platform);
    await saveAccount(platform, text(args.label) || result.nickname || PLATFORM_LABEL[platform], result.credential);
    return { ok: true, nickname: result.nickname };
  },

  'ui.removeAccount': async (args) => {
    const platform = platformOf(args);
    await removeAccount(platform);
    return { ok: true };
  },

  /** 文件浏览：个人网盘目录。 */
  'ui.list': async (args) => {
    const platform = platformOf(args);
    const parentId = text(args.parentId) || defaultParent(platform);
    const resolved = await clientOf(platform);
    const items = await resolved.client.listDir(parentId, text(args.keyword));
    return {
      platform,
      parentId,
      files: items.map(viewItem)
    };
  },

  /** 分享链接浏览：解析后返回列表，供页面点选下载。 */
  'ui.resolve': async (args) => {
    const link = text(args.link);
    const parsed = parseShareLink(link, text(args.password));
    if (!parsed) throw new PluginError('LINK_UNSUPPORTED', '无法识别该链接');
    // 与 AI 工具一致：没有账号时用空凭据解析，123 与夸克游客态都能列文件。
    const accounts = await listAccounts();
    const account = accounts.find((item) => item.platform === parsed.platform);
    const resolved = createClient(parsed.platform, account?.credential ?? '');
    if (!resolved.client.resolveShare) {
      throw new PluginError('PLATFORM_UNSUPPORTED', `${displayName(parsed.platform)}暂不支持分享解析`);
    }
    const result = await resolved.client.resolveShare(
      parsed.shareId,
      parsed.password,
      text(args.parentId) || '0'
    );
    return {
      platform: parsed.platform,
      platformName: PLATFORM_LABEL[parsed.platform],
      shareId: parsed.shareId,
      password: parsed.password,
      title: result.title,
      files: result.items.map(viewItem)
    };
  },

  'ui.download': async (args) => {
    const platform = platformOf(args);
    const itemId = text(args.id);
    const name = text(args.name);
    if (!itemId || !name) throw new PluginError('PARAM_INVALID', '缺少 id 或 name');
    const resolved = await clientOf(platform);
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
    const target = await resolved.client.downloadUrl(item);
    const settings = await getSettings();
    // 未配置时由 startDownload 落到 ~/Downloads。
    const dir = text(args.dir) || settings.downloadDir;
    const job = await startDownload(platform, name, item.size, target, dir, {
      globalThreads: settings.globalThreads,
      threadsByPlatform: settings.threadsByPlatform
    }, settings.downloadEngine);
    return { job };
  },

  'ui.upload': async (args) => {
    const platform = platformOf(args);
    const localPath = text(args.path);
    if (!localPath) throw new PluginError('PARAM_INVALID', '缺少文件路径');
    const { statFile } = await import('../core/files');
    const stat = await statFile(localPath);
    const name = text(args.name) || localPath.split('/').pop() || 'upload.bin';
    const resolved = await clientOf(platform);
    const result = await resolved.client.upload(
      text(args.parentId) || defaultParent(platform),
      name,
      stat.size,
      { path: localPath, local: stat.local }
    );
    log(`页面上传完成：${name}`);
    return { name, size: stat.size, sizeText: formatSize(stat.size), instant: result.instant };
  },

  'ui.jobs': async () => ({ jobs: listJobs() }),

  /** 页面：新建文件夹。与 AI 工具走同一套客户端方法。 */
  'ui.mkdir': async (args) => {
    const platform = platformOf(args);
    const name = text(args.name);
    if (!name) throw new PluginError('PARAM_INVALID', '请填写文件夹名');
    const parentId = text(args.parentId) || defaultParent(platform);
    const resolved = await clientOf(platform);
    ensureOp(platform, 'mkdir', resolved.client);
    const id = await resolved.client.mkdir!(parentId, name);
    return { id, name, parentId };
  },

  /** 页面：重命名单个条目。 */
  'ui.rename': async (args) => {
    const platform = platformOf(args);
    const newName = text(args.newName);
    if (!newName) throw new PluginError('PARAM_INVALID', '请填写新名字');
    const item = itemOf(args);
    // 百度以路径为身份，其余平台用 id。
    const target = platform === 'baidu' ? item.path ?? item.id : item.id;
    if (!target) throw new PluginError('PARAM_INVALID', '缺少条目 id');

    const resolved = await clientOf(platform);
    ensureOp(platform, 'rename', resolved.client);
    // 蓝奏与优享的文件、文件夹是两个接口，靠 isDir 分流。
    if (platform === 'lanzou' || platform === 'ilanzou') {
      const extended = resolved.client as unknown as {
        rename(id: string, name: string, isDir: boolean): Promise<void>;
      };
      await extended.rename(target, newName, item.isDir);
    } else {
      await resolved.client.rename!(target, newName);
    }
    return { id: target, newName };
  },

  /**
   * 页面：删除。
   *
   * 破坏性操作：页面上必须已经让用户确认过（弹框），这里不再重复确认。
   */
  'ui.delete': async (args) => {
    const platform = platformOf(args);
    const raw = Array.isArray(args.items) ? args.items : [args];
    const items = raw
      .map((entry) => itemOf((entry ?? {}) as PluginArgs))
      .filter((item) => item.id || item.path);
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要删除的条目');

    const resolved = await clientOf(platform);
    ensureOp(platform, 'delete', resolved.client);
    const prepared =
      platform === 'baidu' ? items.map((item) => ({ ...item, path: item.path ?? item.id })) : items;
    await resolved.client.remove!(prepared);
    return { deleted: items.length, names: items.map((item) => item.name).filter(Boolean) };
  },

  /**
   * 页面：当前平台能用手动写操作。
   *
   * 页面靠它决定按钮显不显示，避免点了才报「不支持」。
   */
  'ui.ops': async (args) => {
    const platform = platformOf(args);
    return {
      mkdir: opSupport(platform, 'mkdir').supported,
      rename: opSupport(platform, 'rename').supported,
      delete: opSupport(platform, 'delete').supported,
      move: opSupport(platform, 'move').supported,
      share: opSupport(platform, 'share').supported,
      transfer: opSupport(platform, 'transfer').supported
    };
  },

  /**
   * 判断一段文本里有没有受支持的分享链接，供页面剪贴板提示使用。
   *
   * 只做本地匹配，不发任何请求：用户可能只是复制了一段含链接的文字，
   * 自动解析会白跑一次平台请求。
   */
  'ui.detectLink': async (args) => {
    const text = typeof args.text === 'string' ? args.text : '';
    if (!text.trim()) return { matched: false };
    const parsed = parseShareLink(text);
    if (!parsed) return { matched: false };
    return {
      matched: true,
      platform: parsed.platform,
      platformName: PLATFORM_LABEL[parsed.platform],
      shareId: parsed.shareId,
      password: parsed.password,
      url: parsed.raw
    };
  },

  'ui.cancelJob': async (args) => {
    const job = await cancelJob(text(args.id));
    return { job };
  },

  'ui.clearJobs': async () => ({ removed: await clearFinished() }),

  /** 让用户从容器/服务器上直接挑文件时用：列出目录。 */
  'ui.browse': async (args) => {
    const path = text(args.path) || '.';
    try {
      const listing = await hostCall<{ entries: Array<{ name: string; isDir: boolean; size: number }> }>(
        'host.fs.list',
        { path }
      );
      return {
        path,
        entries: listing.entries.map((entry) => ({
          name: entry.name,
          isDir: entry.isDir,
          size: entry.size,
          sizeText: formatSize(entry.size)
        }))
      };
    } catch (error) {
      throw new PluginError('LIST_FAILED', errorMessage(error));
    }
  }
};
