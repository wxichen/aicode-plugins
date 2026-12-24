/**
 * QuWork 账号存储：走宿主加密存储（host.secrets），支持多账号。
 * 索引键存账号 id 列表，每个账号一个键；主账号（网关当前使用）记在索引里。
 */
import crypto from 'node:crypto';
import { hostCall } from '@jieapi/plugin-sdk';
import type { AccountPoints, DailyRewardStatus, LoginData } from './api';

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
  /** 微信是否已绑定（绑微信才补 800 积分，也才能绑邀请码）。 */
  wechatBound: boolean;
  points: AccountPoints | null;
  pointsAt: number;
  createdAt: number;
  lastError: string;
  /** 签到状态快照。 */
  daily: DailyRewardStatus | null;
  dailyAt: number;
  /** 最近一次自动签到成功的北京日期（YYYY-MM-DD）。 */
  lastCheckinDate: string;
  /** 最近一次签到提示（失败原因等）。 */
  checkinMessage: string;
}

export interface SecretBackend {
  get(key: string): Promise<string>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const KEY_INDEX = 'quwork.accounts';
const KEY_LEGACY = 'quwork.account';
const KEY_PREFIX = 'quwork.account.';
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

function normalizePoints(raw: unknown): AccountPoints | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  return {
    total: String(p.total ?? '0'),
    permanent: String(p.permanent ?? '0'),
    limited: String(p.limited ?? '0'),
    credit: String(p.credit ?? '0'),
    wechatBound: p.wechatBound === true
  };
}

function normalizeDaily(raw: unknown): DailyRewardStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  return {
    canClaim: d.canClaim === true,
    claimed: d.claimed === true,
    points: Number(d.points) || 0,
    consecutiveDays: Number(d.consecutiveDays) || 0,
    nextRefreshAt: Number(d.nextRefreshAt) || 0,
    wechatRequired: d.wechatRequired === true
  };
}

function normalizeAccount(raw: unknown): QuworkAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' ? o.id : '';
  const token = typeof o.token === 'string' ? o.token : '';
  if (!id || !token) return null;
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
    wechatBound: o.wechatBound === true,
    points: normalizePoints(o.points),
    pointsAt: typeof o.pointsAt === 'number' ? o.pointsAt : 0,
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    lastError: typeof o.lastError === 'string' ? o.lastError : '',
    daily: normalizeDaily(o.daily),
    dailyAt: typeof o.dailyAt === 'number' ? o.dailyAt : 0,
    lastCheckinDate: typeof o.lastCheckinDate === 'string' ? o.lastCheckinDate : '',
    checkinMessage: typeof o.checkinMessage === 'string' ? o.checkinMessage : ''
  };
}

export class QuworkStore {
  private readonly backend: SecretBackend;
  private accounts: QuworkAccount[] = [];
  /** 网关当前使用的账号 id；为空时取第一个可用账号。 */
  private activeId = '';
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
    const accounts: QuworkAccount[] = [];
    let activeId = '';
    try {
      const raw = await this.backend.get(KEY_INDEX);
      if (raw) {
        const parsed = JSON.parse(raw) as { ids?: unknown; activeId?: unknown };
        const ids = Array.isArray(parsed.ids) ? parsed.ids.filter((x): x is string => typeof x === 'string') : [];
        activeId = typeof parsed.activeId === 'string' ? parsed.activeId : '';
        for (const id of ids) {
          try {
            const text = await this.backend.get(KEY_PREFIX + id);
            const account = text ? normalizeAccount(JSON.parse(text)) : null;
            if (account) accounts.push(account);
          } catch {
            // 单条损坏不影响其它账号
          }
        }
      }
    } catch {
      // 索引损坏按空处理
    }
    // 兼容旧的单账号存储：读出来后迁到新结构
    if (accounts.length === 0) {
      try {
        const legacyRaw = await this.backend.get(KEY_LEGACY);
        const legacy = legacyRaw ? normalizeAccount(JSON.parse(legacyRaw)) : null;
        if (legacy) {
          accounts.push(legacy);
          activeId = legacy.id;
          await this.backend.remove(KEY_LEGACY);
        }
      } catch {
        // 旧数据损坏忽略
      }
    }
    this.accounts = accounts;
    this.activeId = activeId && accounts.some((a) => a.id === activeId) ? activeId : accounts[0]?.id ?? '';
    if (accounts.length > 0) await this.writeIndex();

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

  private async writeIndex(): Promise<void> {
    await this.backend.set(
      KEY_INDEX,
      JSON.stringify({ ids: this.accounts.map((a) => a.id), activeId: this.activeId })
    );
  }

  getGatewayToken(): string {
    return this.gatewayToken;
  }

  getAccounts(): QuworkAccount[] {
    return this.accounts;
  }

  getAccount(id?: string): QuworkAccount | null {
    if (id) return this.accounts.find((a) => a.id === id) ?? null;
    if (this.activeId) return this.accounts.find((a) => a.id === this.activeId) ?? null;
    return this.accounts[0] ?? null;
  }

  getActiveId(): string {
    return this.activeId;
  }

  /** 保存账号（按 id 覆盖或新增）。 */
  async saveAccount(account: QuworkAccount): Promise<void> {
    const index = this.accounts.findIndex((a) => a.id === account.id);
    if (index >= 0) this.accounts[index] = account;
    else this.accounts.push(account);
    if (!this.activeId) this.activeId = account.id;
    await this.backend.set(KEY_PREFIX + account.id, JSON.stringify(account));
    await this.writeIndex();
  }

  async updateAccount(patch: Partial<QuworkAccount>, id?: string): Promise<QuworkAccount | null> {
    const current = this.getAccount(id);
    if (!current) return null;
    const next = { ...current, ...patch, id: current.id };
    await this.saveAccount(next);
    return next;
  }

  async removeAccount(id: string): Promise<void> {
    const target = this.accounts.find((a) => a.id === id);
    if (!target) return;
    this.accounts = this.accounts.filter((a) => a.id !== id);
    await this.backend.remove(KEY_PREFIX + id);
    if (this.activeId === id) this.activeId = this.accounts[0]?.id ?? '';
    await this.writeIndex();
  }

  /** 设置当前用于网关的账号（必须是已保存的账号）。 */
  async setActive(id: string): Promise<boolean> {
    if (!this.accounts.some((a) => a.id === id)) return false;
    this.activeId = id;
    await this.writeIndex();
    return true;
  }

  static deviceIdentifier(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /** 登录结果 → 账号记录（同一 uid 重复登录会被覆盖为同一条）。 */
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
      wechatBound: false,
      points: null,
      pointsAt: 0,
      createdAt: Date.now(),
      lastError: '',
      daily: null,
      dailyAt: 0,
      lastCheckinDate: '',
      checkinMessage: ''
    };
  }
}
