/**
 * QuWork 账号存储：走宿主加密存储（host.secrets），
 * 记录手机号账号、平台 token（到期/续期）、模型平面 API Key、邀请码绑定结果。
 */
import crypto from 'node:crypto';
import { hostCall } from '@jieapi/plugin-sdk';
import type { AccountPoints, LoginData } from './api';

export interface QuworkAccount {
  id: string;
  phone: string;
  uid: string;
  /** 平台 token：查积分、绑邀请码、续期。 */
  token: string;
  /** 平台 token 过期时间（秒）；0 表示未知。 */
  expire: number;
  /** 模型平面 API Key：对话请求的 Bearer。 */
  apiKey: string;
  /** 邀请码绑定用的设备标识（随机 32 字节 hex，持久保存）。 */
  deviceIdentifier: string;
  /** 已绑定的邀请码；空串表示尚未绑定。 */
  inviteCode: string;
  inviteBound: boolean;
  inviteMessage: string;
  points: AccountPoints | null;
  pointsAt: number;
  createdAt: number;
  lastError: string;
}

export interface SecretBackend {
  get(key: string): Promise<string>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const KEY_ACCOUNT = 'quwork.account';
const KEY_GATEWAY = 'quwork.gateway';

const hostSecrets: SecretBackend = {
  async get(key) {
    const result = await hostCall<{ value: string }>('host.secrets.get', { key });
    return result.value ?? '';
  },
  async set(key, value) {
    await hostCall('host.secrets.set', { key, value });
  },
  async remove(key) {
    await hostCall('host.secrets.delete', { key });
  }
};

function normalizeAccount(raw: unknown): QuworkAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id : '';
  const token = typeof o.token === 'string' ? o.token : '';
  if (!id || !token) return null;
  const points = o.points && typeof o.points === 'object'
    ? {
        total: String((o.points as Record<string, unknown>).total ?? '0'),
        permanent: String((o.points as Record<string, unknown>).permanent ?? '0'),
        limited: String((o.points as Record<string, unknown>).limited ?? '0'),
        credit: String((o.points as Record<string, unknown>).credit ?? '0')
      }
    : null;
  return {
    id,
    phone: typeof o.phone === 'string' ? o.phone : '',
    uid: typeof o.uid === 'string' ? o.uid : '',
    token,
    expire: typeof o.expire === 'number' ? o.expire : 0,
    apiKey: typeof o.apiKey === 'string' ? o.apiKey : '',
    deviceIdentifier: typeof o.deviceIdentifier === 'string' ? o.deviceIdentifier : '',
    inviteCode: typeof o.inviteCode === 'string' ? o.inviteCode : '',
    inviteBound: o.inviteBound === true,
    inviteMessage: typeof o.inviteMessage === 'string' ? o.inviteMessage : '',
    points,
    pointsAt: typeof o.pointsAt === 'number' ? o.pointsAt : 0,
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    lastError: typeof o.lastError === 'string' ? o.lastError : ''
  };
}

export class QuworkStore {
  private readonly backend: SecretBackend;
  private account: QuworkAccount | null = null;
  private gatewayToken = '';
  private loaded = false;
  private loadPromise: Promise<void> | null = null;

  constructor(backend: SecretBackend = hostSecrets) {
    this.backend = backend;
  }

  init(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = this.loadInternal().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  private async loadInternal(): Promise<void> {
    try {
      const raw = await this.backend.get(KEY_ACCOUNT);
      if (raw) this.account = normalizeAccount(JSON.parse(raw));
    } catch {
      this.account = null;
    }
    let token = '';
    try {
      token = (await this.backend.get(KEY_GATEWAY)).trim();
    } catch {
      token = '';
    }
    if (!token) {
      token = crypto.randomBytes(24).toString('hex');
      await this.backend.set(KEY_GATEWAY, token);
    }
    this.gatewayToken = token;
    this.loaded = true;
  }

  getGatewayToken(): string {
    return this.gatewayToken;
  }

  getAccount(): QuworkAccount | null {
    return this.account;
  }

  async saveAccount(account: QuworkAccount): Promise<void> {
    this.account = account;
    await this.backend.set(KEY_ACCOUNT, JSON.stringify(account));
  }

  async updateAccount(patch: Partial<QuworkAccount>): Promise<QuworkAccount | null> {
    if (!this.account) return null;
    const next = { ...this.account, ...patch };
    await this.saveAccount(next);
    return next;
  }

  async clearAccount(): Promise<void> {
    this.account = null;
    await this.backend.remove(KEY_ACCOUNT);
  }

  static deviceIdentifier(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /** 登录结果落库：刷新 token / Key，保留已绑邀请码状态。 */
  static accountFromLogin(login: LoginData, deviceIdentifier: string, apiKey: string): QuworkAccount {
    const user = login.user ?? {};
    const phone = typeof user.phone === 'string' && user.phone ? user.phone : '';
    const uid = user.id !== undefined && user.id !== null ? String(user.id) : '';
    return {
      id: uid || deviceIdentifier,
      phone,
      uid,
      token: login.token,
      expire: login.expire,
      apiKey,
      deviceIdentifier,
      inviteCode: '',
      inviteBound: false,
      inviteMessage: '',
      points: null,
      pointsAt: 0,
      createdAt: Date.now(),
      lastError: ''
    };
  }
}
