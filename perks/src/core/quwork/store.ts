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
  cachedModels?: string[];
  visionModels?: string[];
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
    const result = await hostCall<{ ok: boolean }>('host.secrets.set', { key, value });
    if (result?.ok === false) throw new Error('账号存储写入失败');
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
    cachedModels: Array.isArray(o.cachedModels) ? o.cachedModels.filter(id => typeof id === 'string') : [],
    visionModels: Array.isArray(o.visionModels) ? o.visionModels.filter(id => typeof id === 'string') : [],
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
  private writes = Promise.resolve();
  autoCheckin = true;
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
    const raw = await this.backend.get(KEY_INDEX);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed?.ids)) throw new Error('账号索引读取失败');
      activeId = parsed.activeId || parsed.ids[0] || '';
      for (const id of parsed.ids) {
        if (!id || typeof id !== 'string') throw new Error('账号索引异常');
        const text = await this.backend.get(KEY_PREFIX + id);
        const account = text ? normalizeAccount(JSON.parse(text)) : null;
        if (!account || account.id !== id) throw new Error('账号资料读取失败，已保留原索引，请重试');
        accounts.push(account);
      }
      if (activeId && !accounts.some(a => a.id === activeId)) throw new Error('当前账号索引异常');
    } else {
      const legacyRaw = await this.backend.get(KEY_LEGACY);
      if (legacyRaw) {
        const legacy = normalizeAccount(JSON.parse(legacyRaw));
        if (!legacy) throw new Error('旧账号资料读取失败');
        accounts.push(legacy);
        activeId = legacy.id;
        await this.backend.set(KEY_PREFIX + activeId, JSON.stringify(legacy));
        await this.writeIndex(accounts, activeId);
        await this.backend.remove(KEY_LEGACY);
      }
    }
    this.autoCheckin = (await this.backend.get('quwork.autoCheckin')) !== 'false';

    // 加密存储读取失败不代表口令不存在，留给下次初始化重试。
    let token = (await this.backend.get(KEY_GATEWAY)).trim();
    if (!token) {
      token = crypto.randomBytes(24).toString('hex');
      await this.backend.set(KEY_GATEWAY, token);
    }
    this.accounts = accounts;
    this.activeId = activeId;
    this.gatewayToken = token;
    this.loaded = true;
  }

  private async writeIndex(accounts: QuworkAccount[], activeId: string): Promise<void> {
    await this.backend.set(KEY_INDEX, JSON.stringify({ ids: accounts.map(a => a.id), activeId }));
  }

  private change<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(() => this.init()).then(operation);
    this.writes = result.then(() => {}, () => {});
    return result;
  }

  setAutoCheckin(enabled: boolean): Promise<void> {
    return this.change(async () => {
      await this.backend.set('quwork.autoCheckin', String(enabled));
      this.autoCheckin = enabled;
    });
  }

  async managedModels(): Promise<string[]> {
    const raw = await this.backend.get('quwork.syncedModels');
    const ids = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new Error('模型记录读取失败');
    return ids;
  }

  async saveManagedModels(ids: string[]): Promise<void> {
    await this.backend.set('quwork.syncedModels', JSON.stringify(ids));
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
    return this.change(async () => {
      const index = this.accounts.findIndex(a => a.id === account.id);
      await this.backend.set(KEY_PREFIX + account.id, JSON.stringify(account));
      if (index >= 0) {
        this.accounts[index] = account;
        return;
      }
      const accounts = [...this.accounts, account];
      const activeId = this.activeId || account.id;
      await this.writeIndex(accounts, activeId);
      this.accounts = accounts;
      this.activeId = activeId;
    });
  }

  async updateAccount(patch: Partial<QuworkAccount>, id?: string): Promise<QuworkAccount | null> {
    return this.change(async () => {
      const current = this.getAccount(id);
      if (!current) return null;
      const next = { ...current, ...patch, id: current.id };
      await this.backend.set(KEY_PREFIX + current.id, JSON.stringify(next));
      this.accounts[this.accounts.indexOf(current)] = next;
      return next;
    });
  }

  async removeAccount(id: string): Promise<void> {
    return this.change(async () => {
      if (!this.getAccount(id)) return;
      const accounts = this.accounts.filter(a => a.id !== id);
      const activeId = this.activeId === id ? accounts[0]?.id ?? '' : this.activeId;
      await this.writeIndex(accounts, activeId);
      try {
        await this.backend.remove(KEY_PREFIX + id);
      } catch (error) {
        await this.writeIndex(this.accounts, this.activeId);
        throw error;
      }
      this.accounts = accounts;
      this.activeId = activeId;
    });
  }

  /** 设置当前用于网关的账号（必须是已保存的账号）。 */
  async setActive(id: string): Promise<boolean> {
    return this.change(async () => {
      if (!this.accounts.some(a => a.id === id)) return false;
      await this.writeIndex(this.accounts, id);
      this.activeId = id;
      return true;
    });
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
