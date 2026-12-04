/** 统一入口：按平台分派到具体客户端，让上层 handler 不必关心差异。 */

import { QuarkClient } from './quark';
import { Pan123Client } from './pan123';
import { BaiduClient } from './baidu';
import { XunleiClient } from './xunlei';
import { Pan115Client } from './pan115';
import { C139Client } from './c139';
import { GuangYaClient } from './guangya';
import { LanzouClient } from './lanzou';
import { ILanzouClient } from './ilanzou';
import { PluginError } from '../core/errors';
import { PLATFORM_LABEL, type Platform } from '../core/link';
import type { Account, DriveItem, DownloadTarget, DriveOp, ShareOptions, ShareResult, SmsChallenge } from './types';
import { opSupport } from './capabilities';

export interface UploadResult {
  fileId?: string;
  fsId?: string;
  instant: boolean;
}

export interface PlatformClient {
  /** 校验登录态并尽量返回昵称；缺省时退回列目录判定。 */
  verify?(): Promise<{ nickname: string }>;
  /** parentId 用于进入分享内的子目录，默认根目录。 */
  resolveShare?(
    shareId: string,
    password: string,
    parentId?: string
  ): Promise<{ title: string; items: DriveItem[] }>;
  listDir(parentId: string, keyword: string): Promise<DriveItem[]>;
  downloadUrl(item: DriveItem): Promise<DownloadTarget>;
  upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<UploadResult>;

  /** 以下为写操作，按 capabilities.ts 的支持矩阵实现；未实现的方法不会出现。 */
  mkdir?(parentId: string, name: string): Promise<string>;
  rename?(itemId: string, newName: string): Promise<void>;
  move?(itemIds: string[], destParentId: string): Promise<void>;
  remove?(items: DriveItem[]): Promise<void>;
  createShare?(items: DriveItem[], options: ShareOptions): Promise<ShareResult>;
  transfer?(
    shareId: string,
    password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void>;
}

export interface ResolvedAccount {
  client: PlatformClient;
  /** 请求过程中平台可能刷新 Cookie，需要回写。 */
  credential(): string;
}

/** 账号密码登录：成功返回可直接存入的凭据。 */
export interface PasswordLogin {
  loginWithPassword(account: string, password: string): Promise<{ credential: string; nickname: string }>;
}

/** 短信验证码登录：先发码，再用返回的中间态校验。 */
export interface SmsLogin {
  sendSmsCode(phone: string): Promise<SmsChallenge>;
  loginWithSms(challenge: SmsChallenge, code: string): Promise<{ credential: string; nickname: string }>;
}

const SMS_PLATFORMS: Platform[] = ['xunlei', 'guangya'];

/** 该平台能否在插件内直接登录（否则只能粘贴 Cookie / 令牌）。 */
export function loginModes(platform: Platform): {
  cookie: boolean;
  password: boolean;
  sms: boolean;
} {
  return {
    // 所有平台都接受手工粘贴凭据，这是网页登录不可用时的兜底。
    cookie: true,
    password: platform === 'pan123',
    sms: SMS_PLATFORMS.includes(platform)
  };
}

export function createClient(platform: Platform, credential: string): ResolvedAccount {
  switch (platform) {
    case 'quark':
    case 'uc': {
      const client = new QuarkClient(platform, credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'xunlei': {
      const client = new XunleiClient(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'pan123': {
      const client = new Pan123Client(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'baidu': {
      const client = new BaiduClient(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'pan115': {
      const client = new Pan115Client(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'c139': {
      const client = new C139Client(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'guangya': {
      const client = new GuangYaClient(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'lanzou': {
      const client = new LanzouClient(credential);
      return { client, credential: () => client.updatedCredential };
    }
    case 'ilanzou': {
      const client = new ILanzouClient(credential);
      return { client, credential: () => client.updatedCredential };
    }
    default:
      throw new PluginError('PLATFORM_UNKNOWN', `不支持的平台：${String(platform)}`);
  }
}

/** 取平台的账号密码登录实现；不支持时返回 null。 */
export function passwordLoginOf(platform: Platform, credential = ''): PasswordLogin | null {
  if (platform !== 'pan123') return null;
  const client = new Pan123Client(credential);
  return {
    async loginWithPassword(account, password) {
      const result = await client.loginWithPassword(account, password);
      return { credential: result.token, nickname: result.nickname };
    }
  };
}

/** 取平台的短信登录实现；不支持时返回 null。 */
export function smsLoginOf(platform: Platform, credential = ''): SmsLogin | null {
  if (platform === 'xunlei') {
    const client = new XunleiClient(credential);
    return {
      sendSmsCode: (phone) => client.sendSmsCode(phone),
      loginWithSms: (challenge, code) => client.loginWithSms(challenge, code)
    };
  }
  if (platform === 'guangya') {
    const client = new GuangYaClient(credential);
    return {
      sendSmsCode: (phone) => client.sendSmsCode(phone),
      loginWithSms: (challenge, code) => client.loginWithSms(challenge, code)
    };
  }
  return null;
}

/**
 * 校验一份凭据是否可用，并取昵称。
 *
 * 先用平台自己的验活接口（与 YunGet 的 VerifyLoginCookie 同思路），
 * 没有实现时才退回「列一次根目录」；空目录不会让校验失败。
 */
export async function verifyCredential(
  platform: Platform,
  credential: string
): Promise<{ nickname: string }> {
  const { client } = createClient(platform, credential);
  if (client.verify) {
    return client.verify();
  }
  await client.listDir(rootParentIdFor(platform), '');
  return { nickname: '' };
}

function rootParentIdFor(platform: Platform): string {
  return platform === 'baidu' ? '/' : '0';
}

export function displayName(platform: Platform): string {
  return PLATFORM_LABEL[platform] ?? platform;
}

export function requireAccount(accounts: Account[], platform: Platform): Account {
  const account = accounts.find((item) => item.platform === platform);
  if (!account) {
    throw new PluginError('NO_ACCOUNT', `还没有登录${displayName(platform)}账号，请先在网盘设置页添加`);
  }
  return account;
}

/**
 * 写操作入口的能力检查。
 *
 * 能力表与客户端实际实现两道检查放在一处，工具层就不必逐家判断，
 * 也不会出现「能力表说支持但客户端没写」这种静默失败。
 */
export function ensureOp(platform: Platform, op: DriveOp, client: PlatformClient): void {
  const support = opSupport(platform, op);
  if (!support.supported) {
    throw new PluginError(
      'UNSUPPORTED',
      `${displayName(platform)}${support.reason ? `不支持该操作：${support.reason}` : '不支持该操作'}`
    );
  }
  if (typeof (client as unknown as Record<string, unknown>)[opOf(op)] !== 'function') {
    throw new PluginError('UNSUPPORTED', `${displayName(platform)}的${op}实现缺失`);
  }
}

/** 写操作名与客户端方法名的对应关系。 */
function opOf(op: DriveOp): string {
  return op === 'delete' ? 'remove' : op === 'share' ? 'createShare' : op;
}
