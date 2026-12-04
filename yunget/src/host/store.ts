/**
 * 账号与设置持久化。
 *
 * Cookie / 令牌走宿主的 `host.secrets`（Android Keystore 加密），
 * 只把平台、备注与时间写进 `data://` 明文配置，避免密钥落盘。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import type { Platform } from '../core/link';
import type { Account } from '../net/types';

const CONFIG_PATH = 'data://config.json';
const SECRET_PREFIX = 'account.';

export interface Settings {
  /** 下载落地目录（容器内或远端均可，按宿主的 fs 语义）。 */
  downloadDir: string;
  /** 上传完成后是否通知。 */
  notifyOnFinish: boolean;
  /** 全局下载并发，作为各平台的基准值。 */
  globalThreads: number;
  /** 按平台覆盖并发；键不存在表示跟随全局值。 */
  threadsByPlatform: Partial<Record<Platform, number>>;
  /** 下载引擎选择：auto / aria2 / gopeed / curl。 */
  downloadEngine: 'auto' | 'aria2' | 'gopeed' | 'curl';
}

export const DEFAULT_SETTINGS: Settings = {
  downloadDir: '',
  notifyOnFinish: true,
  globalThreads: 16,
  threadsByPlatform: {},
  downloadEngine: 'auto'
};

interface StoredAccount extends Omit<Account, 'credential'> {}

interface ConfigFile {
  settings: Settings;
  accounts: StoredAccount[];
}

let config: ConfigFile = { settings: { ...DEFAULT_SETTINGS }, accounts: [] };
let loaded = false;

export async function loadConfig(): Promise<ConfigFile> {
  if (loaded) return config;
  try {
    const file = await hostCall<{ content: string }>('host.fs.read', { path: CONFIG_PATH });
    const parsed = JSON.parse(file.content) as Partial<ConfigFile>;
    config = {
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : []
    };
    // 老配置文件里没有这两个字段；上面已用默认值补齐，但嵌套对象要防 undefined。
    if (!config.settings.threadsByPlatform || typeof config.settings.threadsByPlatform !== 'object') {
      config.settings.threadsByPlatform = {};
    }
  } catch {
    // 首次运行还没有配置文件，用默认值即可。
    config = { settings: { ...DEFAULT_SETTINGS }, accounts: [] };
  }
  loaded = true;
  return config;
}

async function saveConfig(): Promise<void> {
  await hostCall('host.fs.write', {
    path: CONFIG_PATH,
    content: JSON.stringify(config, null, 2)
  });
}

export async function getSettings(): Promise<Settings> {
  const current = await loadConfig();
  return current.settings;
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadConfig();
  config.settings = { ...current.settings, ...patch };
  await saveConfig();
  return config.settings;
}

export async function listAccounts(): Promise<Account[]> {
  const current = await loadConfig();
  const accounts: Account[] = [];
  for (const stored of current.accounts) {
    const key = `${SECRET_PREFIX}${stored.platform}`;
    let credential = '';
    try {
      const secret = await hostCall<{ value?: string }>('host.secrets.get', { key });
      credential = secret?.value ?? '';
    } catch {
      credential = '';
    }
    accounts.push({ ...stored, credential });
  }
  return accounts;
}

export async function saveAccount(
  platform: Platform,
  label: string,
  credential: string
): Promise<void> {
  const current = await loadConfig();
  const key = `${SECRET_PREFIX}${platform}`;
  await hostCall('host.secrets.set', { key, value: credential });
  const existing = current.accounts.find((item) => item.platform === platform);
  if (existing) {
    existing.label = label;
    existing.createdAt = existing.createdAt || Date.now();
  } else {
    current.accounts.push({ platform, label, createdAt: Date.now() });
  }
  await saveConfig();
  log(`已保存 ${platform} 账号（凭据长度 ${credential.length}）`);
}

/** 平台刷新 Cookie 时回写，失败不阻断主流程。 */
export async function refreshCredential(platform: Platform, credential: string): Promise<void> {
  if (!credential) return;
  try {
    await hostCall('host.secrets.set', { key: `${SECRET_PREFIX}${platform}`, value: credential });
  } catch (error) {
    log(`回写 ${platform} 凭据失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function removeAccount(platform: Platform): Promise<void> {
  const current = await loadConfig();
  config.accounts = current.accounts.filter((item) => item.platform !== platform);
  await saveConfig();
  try {
    await hostCall('host.secrets.delete', { key: `${SECRET_PREFIX}${platform}` });
  } catch {
    // 键不存在时宿主会报错，视为已删除。
  }
}
