/**
 * 插件自己的加密密钥库（宿主 `host.secrets.*`，值由 Android Keystore 加密）。
 *
 * 页面与 AI 工具共用这一份逻辑：键名校验和大小上限只写一次，避免两边行为不一致。
 */

import { hostCall } from '@jieapi/plugin-sdk';

/** 键名限制为可见 ASCII，避免产生不可读的列表或与宿主其它键冲突。 */
const SECRET_KEY = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_VALUE_BYTES = 64 * 1024;

export interface SecretItem {
  key: string;
  value: string;
}

function assertKey(key: string): string {
  const trimmed = key.trim();
  if (!SECRET_KEY.test(trimmed)) {
    throw new Error('键名只允许字母、数字、点、下划线与连字符，最长 64');
  }
  return trimmed;
}

export async function listSecrets(reveal: boolean): Promise<SecretItem[]> {
  const { keys } = await hostCall<{ keys: string[] }>('host.secrets.list');
  const items: SecretItem[] = [];
  for (const key of keys) {
    const { value } = await hostCall<{ value: string }>('host.secrets.get', { key });
    // 只读一次：reveal 给明文，否则只把末尾几位带出函数，完整值不留引用。
    items.push({ key, value: reveal ? value : maskSecret(value) });
  }
  return items.sort((a, b) => a.key.localeCompare(b.key));
}

export function maskSecret(value: string): string {
  if (!value) return '';
  // 固定 24 个 *：不透出真实长度，避免靠长度推断不同密钥是否相同
  const tail = value.length > 4 ? value.slice(-4) : '';
  return '*'.repeat(24) + tail;
}

export async function saveSecret(key: string, value: string): Promise<SecretItem[]> {
  const safeKey = assertKey(key);
  if (!value) throw new Error('请填写密钥内容');
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) throw new Error('值超过 64 KiB 上限');
  await hostCall('host.secrets.set', { key: safeKey, value });
  return listSecrets(false);
}

export async function deleteSecret(key: string): Promise<SecretItem[]> {
  const safeKey = assertKey(key);
  await hostCall('host.secrets.delete', { key: safeKey });
  return listSecrets(false);
}
