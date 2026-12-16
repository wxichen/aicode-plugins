import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { URL } from 'node:url';
import {
  BROWSER_UA,
  PLATFORM_BASE,
  asNumber,
  asObject,
  asString,
  extractTokenFromLogin,
  makeLoginDevice,
  parseJson
} from './bohriumApi';
import { httpRequest } from './http';
import { renderLoginErrorPage, renderLoginPage } from './loginPage';

export const CAPTCHA_APP_ID = 194611140;
const PASSWORD_KEY = Buffer.from('pxQ$|2ydTBu<5@+P', 'utf8');
const SESSION_TTL_MS = 20 * 60_000;
const SEND_INTERVAL_MS = 60_000;
const MAX_BODY_BYTES = 64 * 1024;

export type LoginSessionStatus = 'pending' | 'code_sent' | 'logged_in' | 'error';

export interface LoginAccountInfo {
  id: string;
  nickname: string;
  uid: string;
}

export interface LoginSession {
  id: string;
  createdAt: number;
  expiresAt: number;
  status: LoginSessionStatus;
  message: string;
  tokenKey: string;
  lastSendAt: number;
  phone?: string;
  email?: string;
  account?: LoginAccountInfo;
  error?: string;
}

export interface PublicLoginSession {
  status: string;
  message: string;
  account?: LoginAccountInfo;
  error?: string;
}

export interface LoginPortalHost {
  rootUrl(): string;
  acceptLoginToken(token: string): Promise<LoginAccountInfo>;
  log(message: string, level?: 'info' | 'warn' | 'error'): void;
}

interface PlatformResponse {
  status: number;
  text: string;
  json: unknown;
  headers: Record<string, unknown>;
}

async function platformPost(path: string, body: unknown): Promise<PlatformResponse> {
  const r = await httpRequest(`${PLATFORM_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
      'User-Agent': BROWSER_UA,
      Origin: PLATFORM_BASE,
      Referer: `${PLATFORM_BASE}/login`
    },
    body: JSON.stringify(body ?? {}),
    timeoutMs: 30_000
  });
  return {
    status: r.status,
    text: r.text,
    json: parseJson(r.text),
    headers: r.headers as unknown as Record<string, unknown>
  };
}

export function apiErrorText(json: unknown, fallback: string): string {
  const obj = asObject(json);
  if (!obj) return fallback;
  const err = asObject(obj.error);
  const msg =
    asString(err?.msg) ||
    asString(err?.message) ||
    asString(err?.title) ||
    asString(obj.message) ||
    asString(obj.msg);
  if (msg) return msg;
  const code = obj.code;
  if (code !== undefined && code !== null && String(code) !== '0') return `code=${asString(code)}`;
  return fallback;
}

export function normalizePhone(raw: string): string {
  let s = raw.trim().replace(/[\s-]/g, '');
  if (!s) throw new Error('请输入手机号');
  if (!s.startsWith('+')) {
    if (/^\d{11}$/.test(s)) s = `+86${s}`;
    else if (/^86\d{11}$/.test(s)) s = `+${s}`;
    else s = `+86${s}`;
  }
  if (!/^\+\d{6,16}$/.test(s)) throw new Error('手机号格式不正确');
  return s;
}

/** 前端登录密码加密：AES-128-CBC(key=iv="pxQ$|2ydTBu<5@+P") 后做两层 base64。 */
export function encryptLoginPassword(password: string): string {
  const cipher = crypto.createCipheriv('aes-128-cbc', PASSWORD_KEY, PASSWORD_KEY);
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const first = encrypted.toString('base64');
  return Buffer.from(first, 'ascii').toString('base64');
}

function maskPhone(phone: string): string {
  return phone.length > 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '***';
}

function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 1 ? `${email[0]}***${email.slice(at)}` : '***';
}

function tokenFromLoginResponse(json: unknown, headers: Record<string, unknown>): string {
  const obj = asObject(json);
  const data = asObject(obj?.data);
  return (
    extractTokenFromLogin(data, headers) ||
    extractTokenFromLogin(obj, headers) ||
    extractTokenFromLogin(null, headers)
  );
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  const body = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      const parsed = asObject(parseJson(text));
      if (!parsed) reject(new Error('请求格式错误'));
      else resolve(parsed);
    });
    req.on('error', reject);
  });
}

export class LoginPortal {
  private readonly host: LoginPortalHost;
  private readonly sessions = new Map<string, LoginSession>();

  constructor(host: LoginPortalHost) {
    this.host = host;
  }

  private prune(now = Date.now()): void {
    for (const [id, session] of this.sessions) {
      if (now > session.expiresAt + 5 * 60_000) this.sessions.delete(id);
    }
  }

  private activeSession(id: string): LoginSession | undefined {
    this.prune();
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (Date.now() > session.expiresAt) return undefined;
    return session;
  }

  createSession(): { id: string; url: string; expiresAt: number } {
    const root = this.host.rootUrl();
    const id = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    const session: LoginSession = {
      id,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
      status: 'pending',
      message: '等待在浏览器中登录',
      tokenKey: '',
      lastSendAt: 0
    };
    this.sessions.set(id, session);
    return { id, url: `${root}/login?s=${id}`, expiresAt: session.expiresAt };
  }

  poll(id: string): PublicLoginSession {
    const session = this.activeSession(id);
    if (!session) {
      return { status: 'missing', message: '登录会话不存在或已过期，请重新发起' };
    }
    return {
      status: session.status,
      message: session.message,
      account: session.account,
      error: session.error
    };
  }

  /** 由 Gateway 的本地 HTTP 服务调用；返回 true 表示已处理该请求。 */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (req.method === 'GET' && url.pathname === '/login') {
      const id = url.searchParams.get('s') ?? '';
      const session = this.activeSession(id);
      if (!session) {
        sendHtml(res, 404, renderLoginErrorPage('登录会话不存在或已过期，请返回 AiCode 插件页面重新发起。'));
        return true;
      }
      sendHtml(res, 200, renderLoginPage(id));
      return true;
    }
    const match = /^\/api\/auth\/([0-9a-f]{16,64})\/(captcha|phone\/send|phone\/login|email\/send|email\/login|password\/login)$/.exec(
      url.pathname
    );
    if (!match) return false;
    const [, id, action] = match;
    const session = this.activeSession(id);
    if (!session) {
      sendJson(res, 404, { ok: false, error: '登录会话不存在或已过期，请重新发起登录' });
      return true;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return true;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : '请求格式错误' });
      return true;
    }
    try {
      let result: unknown;
      if (action === 'captcha') result = await this.handleCaptcha();
      else if (action === 'phone/send') result = await this.handlePhoneSend(session, body);
      else if (action === 'phone/login') result = await this.handlePhoneLogin(session, body);
      else if (action === 'email/send') result = await this.handleEmailSend(session, body);
      else if (action === 'email/login') result = await this.handleEmailLogin(session, body);
      else result = await this.handlePasswordLogin(session, body);
      sendJson(res, 200, result);
    } catch (e) {
      sendJson(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  private async handleCaptcha(): Promise<{ ok: boolean; appId?: number; aidEncrypted?: string; error?: string }> {
    const r = await platformPost('/api/captcha/encrypt_appid', { captchaAppId: CAPTCHA_APP_ID });
    const obj = asObject(r.json);
    const data = asObject(obj?.data);
    const aidEncrypted = asString(data?.signAppIdStr);
    if (!obj || asNumber(obj.code) !== 0 || !aidEncrypted) {
      return { ok: false, error: apiErrorText(r.json, '获取验证码配置失败') };
    }
    return { ok: true, appId: CAPTCHA_APP_ID, aidEncrypted };
  }

  private async handlePhoneSend(
    session: LoginSession,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (Date.now() - session.lastSendAt < SEND_INTERVAL_MS) {
      return { ok: false, error: '发送过于频繁，请稍后再试' };
    }
    const phone = normalizePhone(asString(body.phone));
    const ticket = asString(body.ticket);
    const randstr = asString(body.randstr) || asString(body.randStr);
    if (!ticket) return { ok: false, error: '请先完成安全验证' };
    const r = await platformPost('/api/account/code/send_by_phone_v3', {
      phone,
      channel: 'scix-desktop',
      sceneType: 2,
      tokenKey: session.tokenKey || '',
      Version: 'v2',
      captchaSceneId: '1cg9xwt4',
      businessLine: 'bohrium',
      ticket,
      randStr: randstr,
      captchaAppId: CAPTCHA_APP_ID
    });
    const obj = asObject(r.json);
    if (!obj || asNumber(obj.code) !== 0) {
      return { ok: false, error: apiErrorText(r.json, '发送验证码失败') };
    }
    const tokenKey = asString(asObject(obj.data)?.tokenKey);
    if (tokenKey) session.tokenKey = tokenKey;
    session.lastSendAt = Date.now();
    session.phone = phone;
    session.status = 'code_sent';
    session.message = '验证码已发送';
    session.error = undefined;
    this.host.log(`[login] 已向 ${maskPhone(phone)} 发送手机验证码`);
    return { ok: true, message: '验证码已发送，请查收短信' };
  }

  private async handlePhoneLogin(
    session: LoginSession,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; nickname?: string; uid?: string; message?: string; error?: string }> {
    const phone = normalizePhone(asString(body.phone) || session.phone || '');
    const code = asString(body.code).replace(/\D/g, '');
    if (code.length < 4) return { ok: false, error: '请输入短信验证码' };
    const r = await platformPost('/api/account/v2/login/phone_code', {
      phone,
      channel: 'scix-desktop',
      phoneCode: code,
      sceneType: 2,
      autoRegist: true,
      device: makeLoginDevice(),
      refer: {},
      isOversea: false,
      tokenKey: session.tokenKey || '',
      businessLine: 'bohrium',
      bizCode: ''
    });
    return this.finishLogin(session, r, `手机号 ${maskPhone(phone)}`);
  }

  private async handleEmailSend(
    session: LoginSession,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (Date.now() - session.lastSendAt < SEND_INTERVAL_MS) {
      return { ok: false, error: '发送过于频繁，请稍后再试' };
    }
    const email = asString(body.email).trim();
    if (!email || !email.includes('@')) return { ok: false, error: '请输入正确的邮箱' };
    const ticket = asString(body.ticket);
    const randstr = asString(body.randstr) || asString(body.randStr);
    if (!ticket) return { ok: false, error: '请先完成安全验证' };
    const r = await platformPost('/api/account/code/send_by_email_v3', {
      email,
      channel: 'scix-desktop',
      sceneType: 2,
      tokenKey: session.tokenKey || '',
      businessLine: 'bohrium',
      isOversea: false,
      ticket,
      randStr: randstr,
      captchaAppId: CAPTCHA_APP_ID
    });
    const obj = asObject(r.json);
    if (!obj || asNumber(obj.code) !== 0) {
      return { ok: false, error: apiErrorText(r.json, '发送验证码失败') };
    }
    const tokenKey = asString(asObject(obj.data)?.tokenKey);
    if (tokenKey) session.tokenKey = tokenKey;
    session.lastSendAt = Date.now();
    session.email = email;
    session.status = 'code_sent';
    session.message = '验证码已发送';
    session.error = undefined;
    this.host.log(`[login] 已向 ${maskEmail(email)} 发送邮箱验证码`);
    return { ok: true, message: '邮箱验证码已发送' };
  }

  private async handleEmailLogin(
    session: LoginSession,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; nickname?: string; uid?: string; message?: string; error?: string }> {
    const email = asString(body.email).trim();
    const code = asString(body.code).trim();
    if (!email || !email.includes('@')) return { ok: false, error: '请输入正确的邮箱' };
    if (!code) return { ok: false, error: '请输入邮箱验证码' };
    const r = await platformPost('/api/account/v2/login/email_code', {
      email,
      code,
      device: makeLoginDevice(),
      channel: 'scix-desktop',
      sceneType: 2,
      autoRegist: true,
      isOversea: false,
      businessLine: 'bohrium',
      tokenKey: session.tokenKey || '',
      refer: {},
      bizCode: ''
    });
    return this.finishLogin(session, r, `邮箱 ${maskEmail(email)}`);
  }

  private async handlePasswordLogin(
    session: LoginSession,
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; nickname?: string; uid?: string; message?: string; error?: string }> {
    let account = asString(body.account).trim();
    const password = asString(body.password);
    const ticket = asString(body.ticket);
    const randstr = asString(body.randstr) || asString(body.randStr);
    if (!account) return { ok: false, error: '请输入账号' };
    if (!password) return { ok: false, error: '请输入密码' };
    if (!ticket) return { ok: false, error: '请先完成安全验证' };
    if (!account.includes('@') && /^[\d\s+-]+$/.test(account)) {
      try {
        account = normalizePhone(account);
      } catch {
        // 非手机号的纯数字账号保持原样
      }
    }
    const r = await platformPost('/api/account/v3/login', {
      account,
      password: encryptLoginPassword(password),
      channel: 'scix-desktop',
      sceneType: 2,
      device: makeLoginDevice(),
      ext: 'eyJlbmNyeXB0X3R5cGUiOiJhZXMifQ==',
      businessLine: 'bohrium',
      refer: {},
      ticket,
      randStr: randstr,
      captchaAppId: CAPTCHA_APP_ID,
      bizCode: ''
    });
    return this.finishLogin(session, r, `账号 ${account.includes('@') ? maskEmail(account) : maskPhone(account)}`);
  }

  private async finishLogin(
    session: LoginSession,
    result: PlatformResponse,
    label: string
  ): Promise<{ ok: boolean; nickname?: string; uid?: string; message?: string; error?: string }> {
    const obj = asObject(result.json);
    if (!obj || asNumber(obj.code) !== 0) {
      const error = apiErrorText(result.json, `登录失败（HTTP ${result.status}）`);
      session.status = 'error';
      session.error = error;
      session.message = error;
      return { ok: false, error };
    }
    const token = tokenFromLoginResponse(result.json, result.headers);
    if (!token) {
      const error = '登录成功但未返回凭证，请尝试其他登录方式';
      session.status = 'error';
      session.error = error;
      session.message = error;
      return { ok: false, error };
    }
    try {
      const account = await this.host.acceptLoginToken(token);
      session.status = 'logged_in';
      session.account = account;
      session.message = `登录成功：${account.nickname || account.uid}`;
      session.error = undefined;
      this.host.log(`${label} 登录成功${account.nickname ? `：${account.nickname}` : ''}`);
      return {
        ok: true,
        nickname: account.nickname,
        uid: account.uid,
        message: '登录成功，请返回 AiCode 插件页面'
      };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      session.status = 'error';
      session.error = error;
      session.message = error;
      return { ok: false, error };
    }
  }
}
