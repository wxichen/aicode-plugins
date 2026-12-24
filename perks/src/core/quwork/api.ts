/**
 * QuWork 平台 API：手机号登录（登录即注册）、邀请码绑定、积分、API Key、续期。
 *
 * 发码 / 登录接口**不带** X-QurWork-* 头（带上会触发阿里云滑块校验）；
 * 其余已登录接口必须带 prod + 1.7.5，否则会假报 client_version_too_low。
 */
import {
  QUWORK_CLIENT_VERSION,
  QUWORK_PLATFORM,
  QUWORK_PLATFORM_BASE
} from './constants';
import { httpRequest, type HttpResult } from './http';

export interface PlatformResult<T = unknown> {
  ok: boolean;
  data?: T;
  message: string;
}

export interface LoginData {
  token: string;
  llmToken: string;
  expire: number;
  user: Record<string, unknown>;
  isNew: boolean;
}

export interface InviteSummary {
  inviteCode: string;
  invitedCount: number;
  points: number;
  quota: number;
}

export interface AccountPoints {
  total: string;
  permanent: string;
  limited: string;
  credit: string;
  wechatBound: boolean;
}

function errorMessage(r: HttpResult): string {
  try {
    const body = JSON.parse(r.text) as Record<string, unknown>;
    for (const key of ['message', 'msg', 'error']) {
      const value = body[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  } catch {
    // 非 JSON 响应按状态码兜底
  }
  return r.status ? `HTTP ${r.status}` : '未知错误';
}

function unwrap<T>(r: HttpResult): PlatformResult<T> {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(r.text) as Record<string, unknown>;
  } catch {
    return { ok: false, message: r.status ? `HTTP ${r.status}` : '响应不是 JSON' };
  }
  if (body.success !== true) {
    return { ok: false, message: typeof body.message === 'string' && body.message.trim() ? body.message.trim() : errorMessage(r) };
  }
  return { ok: true, data: (body.data ?? {}) as T, message: typeof body.message === 'string' ? body.message : '' };
}

/** 发短信验证码（form-urlencoded，不带版本头，不带滑块票据）。 */
export async function sendVerifyCode(phone: string): Promise<{ ok: boolean; message: string }> {
  const trimmed = String(phone ?? '').trim();
  if (!/^1[3-9]\d{9}$/.test(trimmed)) return { ok: false, message: '请输入正确的 11 位手机号' };
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/sendVerifyCode`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ phone: trimmed, type: 'login' }).toString(),
    timeoutMs: 20_000
  });
  const out = unwrap<null>(r);
  if (out.ok) return { ok: true, message: '验证码已发送' };
  return { ok: false, message: out.message };
}

/** 用验证码登录（登录即注册）。 */
export async function loginWithCode(
  phone: string,
  code: string,
  deviceIdentifier: string
): Promise<PlatformResult<LoginData>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/client/login`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phone: String(phone ?? '').trim(),
      verification_code: String(code ?? '').trim(),
      platform: QUWORK_PLATFORM,
      type: 'login',
      device_identifier: deviceIdentifier,
      device_uuid: ''
    }),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const d = out.data ?? {};
  const token = typeof d.token === 'string' ? d.token.trim() : '';
  if (!token) return { ok: false, message: '登录成功但没有返回凭证' };
  return {
    ok: true,
    message: out.message,
    data: {
      token,
      llmToken: typeof d.llm_token === 'string' ? d.llm_token.trim() : '',
      expire: Number(d.expire) || 0,
      user: d.user && typeof d.user === 'object' ? (d.user as Record<string, unknown>) : {},
      isNew: d.is_new === true
    }
  };
}

/**
 * 绑定邀请码。失败时把服务端文案原样回传（如「不能使用自己的邀请码」）。
 */
export async function activateInvite(
  token: string,
  inviteCode: string,
  deviceIdentifier: string
): Promise<{ ok: boolean; message: string }> {
  const code = String(inviteCode ?? '').trim();
  if (!code) return { ok: false, message: '缺少邀请码' };
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/activate`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-QurWork-Env': 'prod',
      'X-QurWork-Version': QUWORK_CLIENT_VERSION
    },
    body: JSON.stringify({ invite_code: code, device_identifier: deviceIdentifier, device_uuid: '' }),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const msg = typeof out.data?.message === 'string' && out.data.message ? out.data.message : '绑定成功';
  return { ok: true, message: msg };
}

/** 当前账号的邀请码信息。 */
export async function fetchInviteSummary(token: string): Promise<PlatformResult<InviteSummary>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/invite/summary`, {
    headers: platformGetHeaders(token),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const d = out.data ?? {};
  return {
    ok: true,
    message: out.message,
    data: {
      inviteCode: String(d.invite_code ?? '').trim(),
      invitedCount: Number(d.invited_count) || 0,
      points: Number(d.points) || 0,
      quota: Number(d.quota) || 0
    }
  };
}

/** 账号信息与积分。 */
export async function fetchAccountPoints(token: string): Promise<PlatformResult<AccountPoints>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/self`, {
    headers: platformGetHeaders(token),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const d = out.data ?? {};
  const entitlement = (d.points_entitlement && typeof d.points_entitlement === 'object'
    ? d.points_entitlement
    : {}) as Record<string, unknown>;
  return {
    ok: true,
    message: out.message,
    data: {
      total: String(entitlement.total_points ?? '0'),
      permanent: String(entitlement.permanent_points ?? '0'),
      limited: String(entitlement.limited_points ?? '0'),
      credit: String(entitlement.credit_points ?? '0'),
      wechatBound: d.wechat_bound === true
    }
  };
}

/** 取该账号在模型平面使用的 API Key：/api/token/ 列表里第一个可用的 key。 */
export async function fetchModelKey(token: string): Promise<PlatformResult<string>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/token/?p=0&size=50`, {
    headers: platformGetHeaders(token),
    timeoutMs: 20_000
  });
  const out = unwrap<Array<Record<string, unknown>>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const list = Array.isArray(out.data) ? out.data : [];
  const now = Math.floor(Date.now() / 1000);
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (!key) continue;
    if (entry.status !== undefined && Number(entry.status) !== 1) continue;
    const expired = Number(entry.expired_time) || 0;
    if (expired > 0 && expired <= now) continue;
    return { ok: true, message: '', data: key };
  }
  return { ok: false, message: '账号下没有可用的 API Key，请先在 QuWork 网页端生成' };
}

/** 续期平台 token。失败不影响对话请求。 */
export async function refreshPlatformToken(token: string): Promise<{ ok: boolean; token: string; expire: number }> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/refresh`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, token: '', expire: 0 };
  return {
    ok: true,
    token: typeof out.data?.token === 'string' ? out.data.token.trim() : '',
    expire: Number(out.data?.expire) || 0
  };
}

export interface DailyRewardStatus {
  canClaim: boolean;
  claimed: boolean;
  points: number;
  consecutiveDays: number;
  nextRefreshAt: number;
  wechatRequired: boolean;
}

/** 签到状态。 */
export async function fetchDailyRewardStatus(token: string): Promise<PlatformResult<DailyRewardStatus>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/daily-reward/status`, {
    headers: platformGetHeaders(token),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const d = out.data ?? {};
  return {
    ok: true,
    message: out.message,
    data: {
      canClaim: d.can_claim === true,
      claimed: d.claimed === true,
      points: Number(d.points) || 0,
      consecutiveDays: Number(d.consecutive_days) || 0,
      nextRefreshAt: Number(d.next_refresh_at) || 0,
      wechatRequired: d.wechat_required === true
    }
  };
}

/** 签到。上游未绑微信时会返回 wechat_bind_required。 */
export async function claimDailyReward(
  token: string
): Promise<PlatformResult<{ granted: number; points: number; consecutiveDays: number }>> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/daily-reward/claim`, {
    method: 'POST',
    headers: { ...platformGetHeaders(token), 'Content-Type': 'application/json' },
    body: '{}',
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  const d = out.data ?? {};
  return {
    ok: true,
    message: out.message,
    data: {
      granted: Number(d.granted) || 0,
      points: Number(d.points) || 0,
      consecutiveDays: Number(d.consecutive_days) || 0
    }
  };
}

function platformGetHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    'X-QurWork-Env': 'prod',
    'X-QurWork-Version': QUWORK_CLIENT_VERSION
  };
}

/** 微信扫码授权页（redirect_uri 必须是已备案的官方域名）。 */
export function wechatAuthorizeUrl(state: string): string {
  const qs = new URLSearchParams({
    appid: 'wxac3315fe86ebb901',
    redirect_uri: 'https://llm.rrzu.com/oauth/wechat',
    response_type: 'code',
    scope: 'snsapi_login',
    state
  });
  return `https://open.weixin.qq.com/connect/qrconnect?${qs.toString()}#wechat_redirect`;
}

/** 从用户粘回来的回调地址里取 code / state。 */
export function parseWechatCallback(input: string): { code: string; state: string } {
  const raw = String(input ?? '').trim();
  const qs = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?') + 1).replace(/#.*$/, '') : raw.replace(/^#/, ''));
  return { code: String(qs.get('code') ?? '').trim(), state: String(qs.get('state') ?? '').trim() };
}

/** 用授权 code 换一次性 wechat_token（10 分钟有效）。 */
export async function exchangeWechatCode(code: string, state: string): Promise<PlatformResult<string>> {
  const qs = new URLSearchParams({ code, platform: QUWORK_PLATFORM, state });
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/oauth/wechat?${qs.toString()}`, {
    headers: { Accept: 'application/json' },
    timeoutMs: 20_000
  });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(r.text) as Record<string, unknown>;
  } catch {
    return { ok: false, message: r.status ? `HTTP ${r.status}` : '响应不是 JSON' };
  }
  if (body.success === false) {
    return { ok: false, message: typeof body.message === 'string' && body.message ? body.message : '微信授权失败' };
  }
  const data = (body.data && typeof body.data === 'object' ? body.data : {}) as Record<string, unknown>;
  const nested = (data.data && typeof data.data === 'object' ? data.data : {}) as Record<string, unknown>;
  const token = String(nested.wechat_token ?? data.wechat_token ?? data.wechatToken ?? '').trim();
  if (!token) return { ok: false, message: '微信没有返回绑定凭证' };
  return { ok: true, message: '', data: token };
}

/** 把微信绑定到已登录账号。 */
export async function bindWechat(
  token: string,
  wechatToken: string
): Promise<{ ok: boolean; message: string }> {
  const r = await httpRequest(`${QUWORK_PLATFORM_BASE}/api/user/wechat/bind`, {
    method: 'POST',
    headers: { ...platformGetHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ wechat_token: wechatToken }),
    timeoutMs: 20_000
  });
  const out = unwrap<Record<string, unknown>>(r);
  if (!out.ok) return { ok: false, message: out.message };
  return { ok: true, message: typeof out.data?.message === 'string' && out.data.message ? out.data.message : '微信绑定成功' };
}
