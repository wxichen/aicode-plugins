/** 设置页与文件浏览页调用的 handler。 */

import { hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { ALL_PLATFORMS, PLATFORM_LABEL, parseShareLink, rootParentId, type Platform } from '../core/link';
import { formatSize } from '../core/format';
import { PluginError, errorMessage } from '../core/errors';
import { createClient, displayName, loginModes, passwordLoginOf, smsLoginOf, verifyCredential } from '../net';
import type { DriveItem } from '../net/types';
import {
  getSettings,
  listAccounts,
  removeAccount,
  saveAccount,
  updateSettings
} from '../host/store';
import {
  cancelJob,
  clearFinished,
  jobSummary,
  listJobs,
  resolveDownloadDir,
  startDownload
} from '../jobs/download';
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
      jobs: jobSummary()
    };
  },

  'ui.saveSettings': async (args) => {
    const patch: Parameters<typeof updateSettings>[0] = {};
    if (args.downloadDir !== undefined) patch.downloadDir = text(args.downloadDir);
    if (args.notifyOnFinish !== undefined) patch.notifyOnFinish = Boolean(args.notifyOnFinish);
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
    const job = await startDownload(platform, name, item.size, target, dir);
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
