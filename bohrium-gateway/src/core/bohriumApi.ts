import crypto from 'node:crypto';
import { httpRequest, httpRequestStream } from './http';
import { warn } from './log';

export const WWW_BASE = 'https://www.bohrium.com';
export const PLATFORM_BASE = 'https://platform.bohrium.com';
export const PORTAL_BASE = 'https://coding-plan.dp.tech';
export const PLATFORM_GATEWAY = 'https://platform-gateway.dp.tech';
export const MODEL_GATEWAY = 'https://open.bohrium.com/openapi/model-gateway/v1';
export const SB_CLOUD = 'https://sb-cloud.dp.tech';
export const AGENT_BASE = 'https://agent.bohrium.com';

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const API_KEY_NAME = 'BohriumGateway';
const PAYMENT_METHOD = 'photon_only';

export interface ApiResponse {
  status: number;
  text: string;
  json: unknown;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function jsonHeaders(extra: Record<string, string>, withBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': BROWSER_UA,
    ...extra
  };
  if (withBody && !headers['Content-Type']) headers['Content-Type'] = 'application/json; charset=utf-8';
  return headers;
}

export function bohriumApi(url: string, token: string, method = 'GET', body?: unknown): Promise<ApiResponse> {
  const isGet = method.toUpperCase() === 'GET';
  const payload = isGet ? undefined : JSON.stringify(body ?? {});
  return httpRequest(url, {
    method,
    headers: jsonHeaders(
      {
        Authorization: `Bearer ${token}`,
        Cookie: `brmToken=${token}`,
        'X-Bohrium-Platform': 'web',
        Origin: WWW_BASE,
        Referer: `${WWW_BASE}/`
      },
      !isGet
    ),
    body: payload,
    timeoutMs: 30_000
  }).then((r) => ({ status: r.status, text: r.text, json: parseJson(r.text) }));
}

export async function portalApi(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown
): Promise<ApiResponse> {
  const isGet = method.toUpperCase() === 'GET';
  const url = `${PORTAL_BASE}${path}`;
  try {
    const r = await httpRequest(url, {
      method,
      headers: jsonHeaders(
        {
          'X-Bohrium-Token': token
        },
        !isGet
      ),
      body: isGet ? undefined : JSON.stringify(body ?? {}),
      timeoutMs: 30_000
    });
    return { status: r.status, text: r.text, json: parseJson(r.text) };
  } catch (e) {
    warn(`门户接口 ${method} ${path} 失败：${e instanceof Error ? e.message : String(e)}`);
    return { status: -1, text: '', json: null };
  }
}

export interface PortalOverview {
  photon: number;
  balanceCny: number;
  nickname: string;
  userId: string;
  orgId: string;
}

export async function portalOverview(token: string): Promise<PortalOverview | null> {
  if (!token) return null;
  const r = await portalApi(token, '/portal-api/overview');
  const root = asObject(r.json);
  const balances = asObject(root?.balances);
  if (r.status < 200 || r.status >= 300 || !root || !balances) return null;
  return {
    photon: asNumber(balances.photon),
    balanceCny: asNumber(balances.balance_cny),
    nickname: asString(root.nickname),
    userId: asString(root.user_id),
    orgId: asString(root.org_id)
  };
}

export interface ApiKeyResult {
  ok: boolean;
  id: string;
  key: string;
  why: string;
}

function errorMessageFrom(json: unknown, fallback: string): string {
  const obj = asObject(json);
  if (!obj) return fallback;
  const err = obj.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  const errObj = asObject(err);
  if (errObj) {
    const msg = asString(errObj.message) || asString(errObj.msg);
    if (msg) return msg;
  }
  const msg = asString(obj.message) || asString(obj.msg);
  return msg || fallback;
}

/** 创建或复用官方模型网关 API Key（名称为 BohriumGateway）。 */
export async function ensureApiKey(token: string): Promise<ApiKeyResult> {
  if (!token) return { ok: false, id: '', key: '', why: '登录态为空' };
  try {
    const list = await portalApi(token, '/portal-api/api-keys');
    if (list.status >= 200 && list.status < 300) {
      const arr = asArray(asObject(list.json)?.data);
      for (const item of arr) {
        const keyObj = asObject(item);
        if (!keyObj) continue;
        if (asString(keyObj.name) !== API_KEY_NAME) continue;
        const id = asString(keyObj.id);
        if (!id) continue;
        const reveal = await portalApi(token, `/portal-api/api-keys/${encodeURIComponent(id)}/reveal`, 'POST', {});
        const rObj = asObject(reveal.json);
        const key = asString(rObj?.key) || asString(asObject(rObj?.data)?.key);
        if (key) return { ok: true, id, key, why: '' };
      }
    }

    const cfg = await portalApi(token, '/portal-config');
    const cfgObj = asObject(cfg.json);
    const agreements = asArray(cfgObj?.payg_agreements)
      .map((item) => asObject(item))
      .filter((item): item is Record<string, unknown> => Boolean(item))
      .map((item) => ({ key: asString(item.key), version: asString(item.version) }))
      .filter((item) => item.key);

    const created = await portalApi(token, '/portal-api/api-keys', 'POST', {
      name: API_KEY_NAME,
      payment_method: PAYMENT_METHOD,
      agreements
    });
    const cObj = asObject(created.json);
    const key = asString(cObj?.key) || asString(asObject(cObj?.data)?.key);
    const id = asString(cObj?.id) || asString(asObject(cObj?.data)?.id);
    if (key && id) return { ok: true, id, key, why: '' };
    return {
      ok: false,
      id: '',
      key: '',
      why: `创建 API Key 失败：${errorMessageFrom(created.json, created.text.slice(0, 160) || `HTTP ${created.status}`)}`
    };
  } catch (e) {
    return { ok: false, id: '', key: '', why: e instanceof Error ? e.message : String(e) };
  }
}

export async function photonBalance(token: string): Promise<number | null> {
  if (!token) return null;
  const r = await bohriumApi(`${WWW_BASE}/bohrapi/v1/account/user/integral`, token);
  const obj = asObject(r.json);
  if (r.status < 200 || r.status >= 300 || !obj || asNumber(obj.code) !== 0) return null;
  const data = asObject(obj.data);
  if (!data) return null;
  const balance = asNumber(data.balance);
  return Number.isFinite(balance) ? balance : null;
}

export async function integralPage(
  token: string,
  page: number,
  pageSize: number
): Promise<{ items: Record<string, unknown>[]; total: number } | null> {
  const r = await bohriumApi(`${WWW_BASE}/bohrapi/v1/account/user/integral_page`, token, 'POST', {
    page,
    pageSize
  });
  const obj = asObject(r.json);
  if (r.status < 200 || r.status >= 300 || !obj || asNumber(obj.code) !== 0) return null;
  const data = asObject(obj.data);
  if (!data) return null;
  const items = asArray(data.items)
    .map((x) => asObject(x))
    .filter((x): x is Record<string, unknown> => Boolean(x));
  const total = asNumber(data.total) || asNumber(data.totalCount);
  return { items, total };
}

export async function sbCloudPost(token: string, url: string, body: unknown): Promise<ApiResponse | null> {
  if (!token) return null;
  try {
    const r = await httpRequest(url, {
      method: 'POST',
      headers: jsonHeaders(
        {
          Authorization: `Bearer ${token}`,
          'X-Bohrium-Platform': 'web',
          Origin: WWW_BASE,
          Referer: `${WWW_BASE}/`
        },
        true
      ),
      body: JSON.stringify(body ?? {}),
      timeoutMs: 30_000
    });
    return { status: r.status, text: r.text, json: parseJson(r.text) };
  } catch (e) {
    warn(`POST ${url} 异常：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export async function cloudRequest(
  method: string,
  url: string,
  token: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {}
): Promise<ApiResponse | null> {
  if (!token) return null;
  const upper = method.toUpperCase();
  try {
    const headers = jsonHeaders(
      {
        Authorization: `Bearer ${token}`,
        ...extraHeaders
      },
      upper !== 'GET'
    );
    const payload = upper === 'GET' ? undefined : JSON.stringify(body ?? {});
    const r = await httpRequest(url, {
      method: upper,
      headers,
      body: payload,
      timeoutMs: 45_000
    });
    return { status: r.status, text: r.text, json: parseJson(r.text) };
  } catch (e) {
    warn(`${upper} ${url} 异常：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function nsnHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Language': 'zh-cn',
    'X-Bohrium-Platform': 'web',
    Uexid: crypto.randomUUID(),
    Uexidchannel: 'pc',
    Origin: WWW_BASE,
    Referer: `${WWW_BASE}/`,
    'User-Agent': BROWSER_UA
  };
}

export async function nsnRequest(
  method: string,
  url: string,
  token: string,
  body?: unknown
): Promise<string | null> {
  if (!token) return null;
  const upper = method.toUpperCase();
  try {
    const r = await httpRequest(url, {
      method: upper,
      headers: nsnHeaders(token),
      body: upper === 'GET' ? undefined : JSON.stringify(body ?? {}),
      timeoutMs: 45_000
    });
    return r.text;
  } catch (e) {
    warn(`${upper} ${url} 异常：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export async function nsnPut(url: string, token: string, body?: unknown): Promise<string | null> {
  if (!token) return null;
  try {
    const r = await httpRequest(url, {
      method: 'PUT',
      headers: nsnHeaders(token),
      body: JSON.stringify(body ?? {}),
      timeoutMs: 30_000
    });
    return r.text;
  } catch (e) {
    warn(`PUT ${url} 异常：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function unescapeJsonString(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(`"${raw}"`);
    if (typeof parsed === 'string') return parsed;
  } catch {
    // 回落到手动替换
  }
  return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/** 读取科学导航回答 SSE 至 finish，返回收集到的正文片段。 */
export async function collectNsnAnswer(token: string, sessionId: string): Promise<string> {
  if (!token || !sessionId) return '';
  const url = `${WWW_BASE}/bohrapi/v1/sigma-search/api/v3/sse/ai_search/v1/${encodeURIComponent(sessionId)}/stream`;
  let collected = '';
  let response: Awaited<ReturnType<typeof httpRequestStream>>;
  try {
    response = await httpRequestStream(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
        'X-Bohrium-Platform': 'web',
        'User-Agent': BROWSER_UA
      },
      timeoutMs: 90_000
    });
  } catch (e) {
    warn(`读回答流失败：${e instanceof Error ? e.message : String(e)}`);
    return '';
  }
  if (response.status < 200 || response.status >= 300) {
    response.stream.resume();
    return '';
  }

  const stream = response.stream;
  await new Promise<void>((resolve) => {
    let settled = false;
    let pendingLine = '';
    let dataAcc = '';
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.destroy();
      resolve();
    };
    const timer = setTimeout(finish, 90_000);

    const processLine = (line: string): void => {
      if (line.startsWith('data:')) {
        dataAcc += line.slice(5).trim();
      } else if (line === '' && dataAcc) {
        const seg = dataAcc;
        dataAcc = '';
        const match = /"content"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/s.exec(seg);
        if (match && !seg.includes('"role":"user"')) {
          collected += unescapeJsonString(match[1]);
        }
        if (seg.includes('"event":{"type":"finish"') || seg.includes('"type":"finish"')) {
          finish();
        }
      }
    };

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      pendingLine += chunk.toString('utf8');
      let idx = pendingLine.indexOf('\n');
      while (idx >= 0) {
        let line = pendingLine.slice(0, idx);
        pendingLine = pendingLine.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        processLine(line);
        if (settled) return;
        idx = pendingLine.indexOf('\n');
      }
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', finish);
  });
  return collected;
}

export async function createLoginQr(): Promise<{ sceneId: string; qrCode: string } | null> {
  try {
    const r = await httpRequest(`${PLATFORM_BASE}/api/account/wechat/login_qrcode`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
      timeoutMs: 20_000
    });
    const obj = asObject(parseJson(r.text));
    if (!obj || asNumber(obj.code) !== 0) return null;
    const data = asObject(obj.data);
    if (!data) return null;
    const sceneId = asString(data.sceneId);
    const qrCode = asString(data.qrCode);
    if (!sceneId || !qrCode) return null;
    return { sceneId, qrCode };
  } catch (e) {
    warn(`获取登录二维码失败：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export interface LoginStatusResult {
  status: string;
  token?: string;
  rawText: string;
  data?: Record<string, unknown>;
}

export function extractTokenFromLogin(data: Record<string, unknown> | null, headers?: Record<string, unknown>): string {
  if (data) {
    for (const key of ['token', 'accessToken', 'access_token', 'brmToken', 'brm-token']) {
      const value = asString(data[key]);
      if (value && value.split('.').length === 3) return value;
    }
    const nested = asObject(data.data);
    if (nested) {
      for (const key of ['token', 'accessToken', 'access_token']) {
        const value = asString(nested[key]);
        if (value && value.split('.').length === 3) return value;
      }
    }
  }
  const cookies = headers?.['set-cookie'];
  const list = Array.isArray(cookies) ? cookies.map(String) : typeof cookies === 'string' ? [cookies] : [];
  for (const cookie of list) {
    for (const part of cookie.split(';')) {
      const kv = part.trim();
      for (const name of ['brmToken=', 'sso-brmToken=', 'brm-token=']) {
        if (!kv.startsWith(name)) continue;
        let value = kv.slice(name.length);
        try {
          value = decodeURIComponent(value);
        } catch {
          // keep raw
        }
        if (value.split('.').length === 3) return value;
      }
    }
  }
  return '';
}

export async function checkLoginStatus(
  sceneId: string,
  device: string,
  channel = 'scix-desktop'
): Promise<LoginStatusResult | null> {
  const params = new URLSearchParams({ sceneId, device, channel });
  try {
    const r = await httpRequest(
      `${PLATFORM_BASE}/api/account/wechat/qr_code/check_login_status?${params.toString()}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
        timeoutMs: 20_000
      }
    );
    const obj = asObject(parseJson(r.text));
    if (!obj) return { status: 'error', rawText: r.text.slice(0, 300) };
    if (asNumber(obj.code) !== 0) {
      return { status: 'error', rawText: asString(obj.error) || r.text.slice(0, 300) };
    }
    const data = asObject(obj.data);
    const status = asString(data?.status) || 'unknown';
    const token = extractTokenFromLogin(data, r.headers as Record<string, unknown>);
    return { status, token: token || undefined, rawText: r.text.slice(0, 500), data: data ?? undefined };
  } catch (e) {
    warn(`查询扫码状态失败：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export function makeLoginDevice(): string {
  const payload = {
    userAgent: BROWSER_UA,
    screenInfo: { with: 1920, height: 1080 },
    memory: 8
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}
