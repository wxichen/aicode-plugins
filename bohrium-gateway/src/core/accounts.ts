import crypto from 'node:crypto';
import {
  asNumber,
  asObject,
  asString,
  checkLoginStatus,
  createLoginQr,
  ensureApiKey,
  makeLoginDevice,
  parseJson,
  portalOverview,
  type LoginStatusResult
} from './bohriumApi';
import {
  identityBizUserId,
  identityOrgId,
  identityUid,
  isExpiredToken,
  isValidBohriumToken,
  tokenExpiresAt
} from './jwt';
import { info, warn } from './log';
import type { Store } from './store';
import type { Account, PublicAccount } from './types';

export interface ImportedAccount {
  token: string;
  apiKey?: string;
  apiKeyId?: string;
  uid?: string;
  nickname?: string;
  orgId?: string;
  expiresAt?: number;
}

function findTokenInRecord(obj: Record<string, unknown>): string {
  for (const key of ['accessToken', 'access_token', 'token', 'brmToken', 'brm-token']) {
    const value = asString(obj[key]);
    if (isValidBohriumToken(value)) return value;
  }
  for (const nestedKey of ['auth', 'tokens', 'state']) {
    const nested = asObject(obj[nestedKey]);
    if (!nested) continue;
    for (const key of ['accessToken', 'access_token', 'token', 'brmToken', 'brm-token']) {
      const value = asString(nested[key]);
      if (isValidBohriumToken(value)) return value;
    }
  }
  return '';
}

function extractApiKey(obj: Record<string, unknown>): { apiKey: string; apiKeyId: string } {
  const auth = asObject(obj.auth);
  const apiKey =
    asString(obj.apiKey) ||
    asString(obj.api_key) ||
    asString(obj.accessKey) ||
    asString(auth?.apiKey) ||
    asString(auth?.accessKey);
  const apiKeyId =
    asString(obj.apiKeyId) ||
    asString(obj.api_key_id) ||
    asString(auth?.apiKeyId);
  return { apiKey, apiKeyId };
}

function extractFromRecord(obj: Record<string, unknown>): ImportedAccount | null {
  const token = findTokenInRecord(obj);
  if (!token) return null;
  const auth = asObject(obj.auth);
  const account = asObject(obj.account);
  const { apiKey, apiKeyId } = extractApiKey(obj);
  const uid =
    asString(obj.uid) ||
    asString(obj.userId) ||
    asString(account?.uid) ||
    asString(account?.userId) ||
    asString(auth?.uid);
  const nickname =
    asString(obj.nickname) ||
    asString(account?.nickname) ||
    asString(obj.name);
  const orgId =
    asString(obj.enterprise) ||
    asString(obj.enterpriseId) ||
    asString(obj.orgId) ||
    asString(account?.enterpriseId) ||
    asString(account?.orgId) ||
    asString(auth?.enterpriseId);
  const rawExpires = asNumber(obj.expiresAt) || asNumber(auth?.expiresAt);
  const expiresAt = rawExpires > 0 && rawExpires < 1e12 ? rawExpires * 1000 : rawExpires;
  const result: ImportedAccount = { token };
  if (apiKey) result.apiKey = apiKey;
  if (apiKeyId) result.apiKeyId = apiKeyId;
  if (uid) result.uid = uid;
  if (nickname) result.nickname = nickname;
  if (orgId) result.orgId = orgId;
  if (expiresAt > 0) result.expiresAt = expiresAt;
  return result;
}

function collectImported(value: unknown, out: ImportedAccount[], depth = 0): void {
  if (depth > 4) return;
  if (Array.isArray(value)) {
    for (const item of value) collectImported(item, out, depth + 1);
    return;
  }
  const obj = asObject(value);
  if (!obj) return;
  const direct = extractFromRecord(obj);
  if (direct) {
    out.push(direct);
    return;
  }
  if (Array.isArray(obj.accounts)) {
    collectImported(obj.accounts, out, depth + 1);
    return;
  }
  for (const key of Object.keys(obj)) {
    const child = asObject(obj[key]);
    if (child && extractFromRecord(child)) collectImported(child, out, depth + 1);
  }
}

/** 解析粘贴的原始 Token、旧版 App 导出 JSON 或数组 JSON。 */
export function parseImportAccounts(input: string): ImportedAccount[] {
  const text = input.trim();
  if (!text) return [];
  const collected: ImportedAccount[] = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    const parsed = parseJson(text);
    if (parsed) collectImported(parsed, collected);
  }
  if (collected.length === 0 && isValidBohriumToken(text)) {
    collected.push({ token: text });
  }
  if (collected.length === 0) {
    for (const piece of text.split(/\s+/)) {
      if (isValidBohriumToken(piece)) collected.push({ token: piece });
    }
  }
  const seen = new Set<string>();
  return collected.filter((item) => {
    if (seen.has(item.token)) return false;
    seen.add(item.token);
    return true;
  });
}

export function accountIdFor(uid: string, token: string): string {
  const cleanUid = uid.replace(/[^A-Za-z0-9]/g, '');
  if (cleanUid) return `u${cleanUid.slice(0, 40)}`;
  const hash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  return `t${hash}`;
}

export function daysLeft(account: Account, now = Date.now()): number {
  if (!account.expiresAt) return 0;
  return Math.max(0, Math.ceil((account.expiresAt - now) / 86_400_000));
}

export function isAccountExpired(account: Account, now = Date.now()): boolean {
  return account.expiresAt > 0 && account.expiresAt <= now;
}

export function isAccountUsable(account: Account, now = Date.now()): boolean {
  return !account.disabled && Boolean(account.token) && !isAccountExpired(account, now);
}

function displayName(account: Account): string {
  return account.nickname || account.uid || account.id;
}

export function publicAccount(account: Account): PublicAccount {
  const now = Date.now();
  return {
    id: account.id,
    uid: account.uid,
    orgId: account.orgId,
    nickname: account.nickname,
    disabled: account.disabled,
    expiresAt: account.expiresAt,
    daysLeft: daysLeft(account, now),
    expired: isAccountExpired(account, now),
    hasApiKey: Boolean(account.apiKey),
    addedAt: account.addedAt,
    photon: account.photon,
    claimState: account.claimState,
    claimNote: account.claimNote,
    dailyDate: account.dailyDate,
    dailyDone: account.dailyDone,
    dailyTotal: account.dailyTotal,
    noviceOpen: account.noviceOpen,
    noviceDone: account.noviceDone,
    noviceTotal: account.noviceTotal,
    lastStatusAt: account.lastStatusAt,
    lastTaskAt: account.lastTaskAt,
    lastTaskSummary: account.lastTaskSummary,
    lastTaskLines: account.lastTaskLines,
    lastAutoDate: account.lastAutoDate,
    lastError: account.lastError
  };
}

export interface AcceptTokenResult {
  account: Account;
  isNew: boolean;
}

export async function acceptToken(
  store: Store,
  rawToken: string,
  extra: Partial<ImportedAccount> = {}
): Promise<AcceptTokenResult> {
  const token = rawToken.trim();
  if (!isValidBohriumToken(token)) throw new Error('登录凭证无效（不是 Bohrium JWT）');
  if (isExpiredToken(token)) throw new Error('登录凭证已过期，请重新登录');

  let uid = identityUid(token) || extra.uid || '';
  let orgId = identityOrgId(token) || extra.orgId || '';
  let nickname = extra.nickname || identityBizUserId(token) || '';
  let photon: number | undefined;
  const overview = await portalOverview(token).catch(() => null);
  if (overview) {
    if (!uid) uid = overview.userId;
    if (!orgId) orgId = overview.orgId;
    if (overview.nickname) nickname = overview.nickname;
    photon = overview.photon;
  }
  const id = accountIdFor(uid, token);
  const existing = store.getAccount(id) || store.getAccounts().find((a) => uid && a.uid === uid);
  const now = Date.now();
  const merged: Account = {
    id,
    uid,
    orgId,
    nickname,
    token,
    expiresAt: tokenExpiresAt(token) || extra.expiresAt || 0,
    apiKey: extra.apiKey || existing?.apiKey || '',
    apiKeyId: extra.apiKeyId || existing?.apiKeyId || '',
    addedAt: existing?.addedAt ?? now,
    disabled: existing?.disabled ?? false,
    photon: photon ?? existing?.photon,
    claimState: existing?.claimState,
    claimNote: existing?.claimNote,
    dailyDate: existing?.dailyDate,
    dailyDone: existing?.dailyDone,
    dailyTotal: existing?.dailyTotal,
    noviceOpen: existing?.noviceOpen,
    noviceDone: existing?.noviceDone,
    noviceTotal: existing?.noviceTotal,
    lastStatusAt: existing?.lastStatusAt,
    lastTaskAt: existing?.lastTaskAt,
    lastTaskSummary: existing?.lastTaskSummary,
    lastTaskLines: existing?.lastTaskLines,
    lastAutoDate: existing?.lastAutoDate,
    lastError: undefined
  };
  if (!merged.apiKey) {
    const kr = await ensureApiKey(token);
    if (kr.ok) {
      merged.apiKey = kr.key;
      merged.apiKeyId = kr.id;
    } else {
      merged.lastError = `API Key 创建失败：${kr.why}`;
      warn(`${displayName(merged)} ${merged.lastError}`);
    }
  }
  await store.upsertAccount(merged);
  info(`${displayName(merged)} 凭证已保存${merged.apiKey ? '，已配置 API Key' : ''}`);
  return { account: merged, isNew: !existing };
}

export interface LoginPollResult {
  status: string;
  message?: string;
  account?: PublicAccount;
}

export async function createQr(): Promise<{ sceneId: string; qrCode: string } | null> {
  return createLoginQr();
}

export async function pollQr(store: Store, sceneId: string): Promise<LoginPollResult> {
  const result: LoginStatusResult | null = await checkLoginStatus(sceneId, makeLoginDevice(), 'scix-desktop');
  if (!result) return { status: 'error', message: '查询登录状态失败，请检查网络' };
  if (result.status === 'waiting') return { status: 'waiting' };
  if (result.status === 'expired') return { status: 'expired', message: '二维码已过期，请刷新' };
  if (result.status === 'binding') {
    return { status: 'binding', message: '该微信尚未绑定 Bohrium 手机号，暂不支持在插件内绑定，请改用导入 Token' };
  }
  if (result.status === 'logged_in') {
    if (!result.token) {
      warn(`扫码登录成功但未解析到凭证，keys=${Object.keys(result.data ?? {}).join(',')}`);
      return { status: 'error', message: '登录成功但未返回凭证，请改用导入 Token' };
    }
    try {
      const accepted = await acceptToken(store, result.token);
      return { status: 'logged_in', account: publicAccount(accepted.account) };
    } catch (e) {
      return { status: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }
  return { status: result.status || 'unknown' };
}

export async function refreshProfile(store: Store, accountId: string): Promise<Account | null> {
  const account = store.getAccount(accountId);
  if (!account) return null;
  const overview = await portalOverview(account.token).catch(() => null);
  if (!overview) return account;
  const updated = await store.mutateAccount(accountId, (a) => ({
    ...a,
    uid: a.uid || overview.userId,
    orgId: a.orgId || overview.orgId,
    nickname: overview.nickname || a.nickname,
    photon: overview.photon
  }));
  return updated ?? account;
}

export async function ensureAccountApiKey(store: Store, accountId: string): Promise<string> {
  const account = store.getAccount(accountId);
  if (!account) return '';
  if (account.apiKey) return account.apiKey;
  const result = await ensureApiKey(account.token);
  if (!result.ok) {
    warn(`${displayName(account)} 补建 API Key 失败：${result.why}`);
    await store.mutateAccount(accountId, (a) => ({ ...a, lastError: `API Key 创建失败：${result.why}` }));
    return '';
  }
  await store.mutateAccount(accountId, (a) => ({ ...a, apiKey: result.key, apiKeyId: result.id }));
  return result.key;
}
