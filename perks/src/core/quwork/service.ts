/**
 * QuWork 编排层：登录（发码 + 验证码）、绑定邀请码、微信绑定、取模型 API Key、
 * 刷新积分、多账号管理，以及启动本地网关并写入 AiCode 提供商。
 */
import { hostCall } from '@jieapi/plugin-sdk';
import {
  activateInvite,
  bindWechat,
  claimDailyReward,
  exchangeWechatCode,
  fetchAccountPoints,
  fetchDailyRewardStatus,
  fetchModelKey,
  loginWithCode,
  parseWechatCallback,
  refreshPlatformToken,
  sendVerifyCode,
  wechatAuthorizeUrl
} from './api';
import crypto from 'node:crypto';
import {
  QUWORK_DEFAULT_INVITE_CODE,
  QUWORK_GATEWAY_BASE_URL,
  QUWORK_GATEWAY_HOST,
  QUWORK_GATEWAY_PORT,
  QUWORK_PROVIDER_ID,
  QUWORK_PROVIDER_NAME
} from './constants';
import { QuworkGateway, type GatewayHooks } from './gateway';
import { loadModels, QUWORK_DEFAULT_MODELS, type QuworkModel } from './models';
import { QuworkStore, type QuworkAccount } from './store';

export interface PublicAccount {
  loggedIn: boolean;
  id: string;
  phone: string;
  uid: string;
  active: boolean;
  apiKeyMasked: string;
  inviteCode: string;
  inviteBound: boolean;
  inviteMessage: string;
  wechatBound: boolean;
  points: { total: string; permanent: string; limited: string } | null;
  expireAt: number;
  /** 今日是否已签到。 */
  checkedInToday: boolean;
  consecutiveDays: number;
  checkinMessage: string;
}

export interface QuworkState {
  running: boolean;
  baseUrl: string;
  error: string;
  providerReady: boolean;
  providerError: string;
  /** 当前网关使用的账号。 */
  account: PublicAccount;
  /** 已保存的全部账号。 */
  accounts: PublicAccount[];
  models: QuworkModel[];
  inviteTarget: string;
  defaults: { model: string; models: QuworkModel[] };
  /** 每日自动签到开关（北京时间每天 0 点后自动签）。 */
  autoCheckin: boolean;
}

export type LogFn = (message: string, level?: 'info' | 'warn' | 'error') => void;

export interface QuworkServiceOptions {
  store?: QuworkStore;
  log?: LogFn;
  inviteCode?: string;
}

const EMPTY_ACCOUNT: PublicAccount = {
  loggedIn: false,
  id: '',
  phone: '',
  uid: '',
  active: false,
  apiKeyMasked: '',
  inviteCode: '',
  inviteBound: false,
  inviteMessage: '',
  wechatBound: false,
  points: null,
  expireAt: 0,
  checkedInToday: false,
  consecutiveDays: 0,
  checkinMessage: ''
};

/** 北京日期的 YYYY-MM-DD。 */
export function beijingDate(now = Date.now()): string {
  const shifted = new Date(now + 8 * 3600 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '*'.repeat(key.length);
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

function phoneSuffix(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length < 4) return '';
  return `（${trimmed.slice(0, 3)}****${trimmed.slice(-4)}）`;
}

function providerErrorCode(error: unknown): string {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  if (code === '-32601') return 'METHOD_UNKNOWN';
  if (/^(METHOD_UNKNOWN|PROVIDER_NOT_FOUND|PROVIDER_LIMIT|PROVIDER_DISABLED|PLUGIN_INACTIVE|PARAM_INVALID|PARAM_MISSING|TOO_LARGE|STORAGE_FAILED|SERVICE_UNAVAILABLE|BINARY_UNSUPPORTED|INTERNAL)$/.test(code)) return code;
  // 部分宿主把插件异常统一封装为 HOST_ERROR，原文仅用于识别，不能直接展示。
  const message = error instanceof Error ? error.message : '';
  if (/^unknown host method: (?:host\.)?providers\.(register|setApiKey)$/i.test(message)) return 'METHOD_UNKNOWN';
  if (/^provider not (registered|declared) by this plugin:/.test(message)) return 'PROVIDER_NOT_FOUND';
  if (message.startsWith('plugin is not active:')) return 'PLUGIN_INACTIVE';
  return 'HOST_ERROR';
}

export class QuworkService {
  readonly store: QuworkStore;
  readonly gateway: QuworkGateway;
  private readonly log: LogFn;
  private readonly inviteTarget: string;
  private models: QuworkModel[] = [...QUWORK_DEFAULT_MODELS];
  private modelsAt = 0;
  private gatewayError = '';
  private gatewayStart: Promise<void> | null = null;
  private providerReady = false;
  private providerError = '';
  private loadPromise: Promise<void> | null = null;
  private refreshTried = new Set<string>();
  private wechatStates = new Map<string, { accountId: string; at: number }>();
  private autoCheckin = true;
  private checkinTimer: ReturnType<typeof setInterval> | null = null;
  private checkinBusy = false;

  constructor(options: QuworkServiceOptions = {}) {
    this.store = options.store ?? new QuworkStore();
    this.log = options.log ?? (() => {});
    this.inviteTarget = String(options.inviteCode ?? QUWORK_DEFAULT_INVITE_CODE).trim();
    const hooks: GatewayHooks = {
      account: () => {
        const account = this.store.getAccount();
        return account ? { apiKey: account.apiKey } : null;
      },
      models: () => this.models,
      authToken: () => this.store.getGatewayToken(),
      log: (message, level) => this.log(message, level),
      onUnauthorized: () => {
        void this.refreshAfterUnauthorized().catch(() => {});
      }
    };
    this.gateway = new QuworkGateway(hooks, QUWORK_GATEWAY_PORT, QUWORK_GATEWAY_HOST);
  }

  get inviteCode(): string {
    return this.inviteTarget;
  }

  async init(resyncProvider = false): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.initInternal().catch((error) => {
        this.loadPromise = null;
        throw error;
      });
      return this.loadPromise;
    }
    await this.loadPromise;
    // 宿主可能独立重建提供商，不能用插件内的口令缓存判断宿主仍持有同一口令。
    if (resyncProvider || !this.providerReady || !this.gateway.running) {
      await this.ensureGateway();
      await this.syncProvider();
    }
  }

  private async initInternal(): Promise<void> {
    await this.store.init();
    await this.ensureGateway();
    await this.syncProvider();
    const account = this.store.getAccount();
    if (account?.apiKey && Date.now() - this.modelsAt > 6 * 60 * 60 * 1000) {
      void this.refreshModels().catch(() => {});
    }
    void this.autoCheckinAll().catch(() => {});
    this.ensureCheckinTimer();
  }

  /** 每天定时检查一次（签到按北京时间每天 0 点后重置）。 */
  private ensureCheckinTimer(): void {
    if (this.checkinTimer) return;
    this.checkinTimer = setInterval(() => {
      void this.autoCheckinAll().catch(() => {});
    }, 30 * 60 * 1000);
    this.checkinTimer.unref?.();
  }

  /** 开关每日自动签到。 */
  async setAutoCheckin(enabled: boolean): Promise<boolean> {
    this.autoCheckin = enabled;
    if (enabled) await this.autoCheckinAll();
    return this.autoCheckin;
  }

  getAutoCheckin(): boolean {
    return this.autoCheckin;
  }

  /**
   * 每日自动签到：遍历所有账号，未绑微信的跳过（上游要求先绑微信），
   * 当天已签的跳过。失败只记日志与账号消息，不抛错。
   */
  async autoCheckinAll(): Promise<{ attempted: number; checked: number }> {
    if (!this.autoCheckin || this.checkinBusy) return { attempted: 0, checked: 0 };
    this.checkinBusy = true;
    try {
      const today = beijingDate();
      let attempted = 0;
      let checked = 0;
      for (const account of this.store.getAccounts()) {
        if (!account.token) continue;
        if (!account.wechatBound) continue;
        if (account.lastCheckinDate === today) continue;
        attempted += 1;
        const result = await this.checkin(account.id);
        if (result.ok) checked += 1;
      }
      return { attempted, checked };
    } finally {
      this.checkinBusy = false;
    }
  }

  /** 查签到状态并写入账号。 */
  async refreshDaily(accountId?: string): Promise<QuworkAccount | null> {
    const account = this.store.getAccount(accountId);
    if (!account) return null;
    const result = await fetchDailyRewardStatus(account.token);
    if (!result.ok || !result.data) return account;
    return this.store.updateAccount({ daily: result.data, dailyAt: Date.now() }, account.id);
  }

  /** 签到（手动或自动）。未绑微信会被上游拒；失败原因写入账号。 */
  async checkin(accountId?: string): Promise<{ ok: boolean; message: string; granted: number }> {
    const account = this.store.getAccount(accountId);
    if (!account) return { ok: false, message: '没有登录账号', granted: 0 };
    const result = await claimDailyReward(account.token);
    if (!result.ok || !result.data) {
      const message = /微信/.test(result.message) ? '请先绑定微信后再签到' : result.message;
      await this.store.updateAccount({ checkinMessage: message }, account.id);
      return { ok: false, message, granted: 0 };
    }
    const today = beijingDate();
    const points = await this.refreshPoints(account.id);
    await this.store.updateAccount(
      { lastCheckinDate: today, checkinMessage: `签到成功，+${result.data.granted} 积分` },
      account.id
    );
    await this.refreshDaily(account.id);
    const total = points?.points?.total ?? '';
    const message = result.data.granted > 0
      ? `签到成功，+${result.data.granted} 积分${total ? `（余额 ${total}）` : ''}`
      : `已签到，当前余额 ${total || '0'}`;
    this.log(`QuWork 签到成功${phoneSuffix(account.phone)}：${message}`);
    return { ok: true, message, granted: result.data.granted };
  }

  private async ensureGateway(): Promise<void> {
    if (this.gateway.running) return;
    if (this.gatewayStart) return this.gatewayStart;
    this.gatewayStart = this.gateway
      .start()
      .then(() => {
        this.gatewayError = '';
        this.log(`QuWork 本地网关已监听 ${QUWORK_GATEWAY_BASE_URL}`);
      })
      .catch((error: unknown) => {
        this.gatewayError = error instanceof Error ? error.message : String(error);
        this.log(`QuWork 本地网关启动失败：${this.gatewayError}`, 'warn');
      })
      .finally(() => {
        this.gatewayStart = null;
      });
    return this.gatewayStart;
  }

  private async syncProvider(): Promise<void> {
    this.providerReady = false;
    if (!this.gateway.running) {
      this.providerError = '本地网关未启动，未写入提供商口令';
      return;
    }
    try {
      await hostCall('host.providers.register', {
        providerId: QUWORK_PROVIDER_ID,
        name: QUWORK_PROVIDER_NAME,
        format: 'openai',
        baseUrl: QUWORK_GATEWAY_BASE_URL
      });
    } catch (error) {
      const code = providerErrorCode(error);
      // 由清单自动注册提供商的宿主仅支持维护已有条目。
      if (code !== 'METHOD_UNKNOWN') {
        this.providerError = `QuWork 提供商注册失败（${code}）`;
        this.log(this.providerError, 'warn');
        return;
      }
    }
    try {
      const result = await hostCall('host.providers.setApiKey', {
        providerId: QUWORK_PROVIDER_ID,
        apiKey: this.store.getGatewayToken()
      });
      if (result?.hasKey === true) {
        this.providerReady = true;
        this.providerError = '';
        this.log(`已同步 QuWork 提供商（${QUWORK_GATEWAY_BASE_URL}）`);
        return;
      }
      this.providerError = result?.hasKey === false
        ? 'QuWork 口令写入后，AiCode 报告无可用口令（hasKey=false）'
        : 'AiCode 未确认 QuWork 口令写入结果（缺少 hasKey）';
    } catch (error) {
      const code = providerErrorCode(error);
      const hint = code === 'METHOD_UNKNOWN' ? '，请更新 AiCode' : code === 'PROVIDER_NOT_FOUND' ? '，请检查插件提供商是否已启用' : '';
      this.providerError = `QuWork 口令写入失败（${code}）${hint}`;
    }
    this.log(this.providerError, 'warn');
  }

  private async syncModelsToProvider(): Promise<void> {
    const models = this.models;
    let existing: string[] = [];
    try {
      const result = await hostCall<{ models?: string[] }>('host.providers.listModels', { providerId: QUWORK_PROVIDER_ID });
      existing = result.models ?? [];
    } catch {
      existing = [];
    }
    for (const model of models) {
      const params: Record<string, unknown> = {
        providerId: QUWORK_PROVIDER_ID,
        model: model.id,
        displayName: model.name,
        contextTokens: Math.min(model.contextWindow || 128000, 10_000_000),
        supportsTools: true,
        supportsVision: model.supportsImage,
        supportsReasoning: true,
        supportsCustomTemperature: true
      };
      if (model.maxTokens > 0) params.outputTokens = Math.min(model.maxTokens, 100_000_000);
      try {
        await hostCall('host.providers.addModel', params);
      } catch (error) {
        this.log(`同步模型 ${model.id} 失败：${error instanceof Error ? error.message : String(error)}`, 'warn');
      }
    }
    const wanted = new Set(models.map((m) => m.id));
    for (const id of existing) {
      if (wanted.has(id)) continue;
      try {
        await hostCall('host.providers.deleteModel', { providerId: QUWORK_PROVIDER_ID, model: id });
      } catch {
        // 清理失败不影响本次同步
      }
    }
  }

  /**
   * 登录（登录即注册）。已存在同 uid 的账号会被更新；否则新增并设为当前账号。
   * 登录后尝试绑定邀请码：若上游要求先绑微信，把原文提示带回界面。
   */
  async login(phone: string, code: string): Promise<{ ok: boolean; message: string; accountId?: string }> {
    await this.init();
    const existing = this.store.getAccounts().find((a) => a.phone === phone.trim());
    const deviceIdentifier = existing?.deviceIdentifier || QuworkStore.deviceIdentifier();
    const loginResult = await loginWithCode(phone, code, deviceIdentifier);
    if (!loginResult.ok || !loginResult.data) return { ok: false, message: loginResult.message };
    const login = loginResult.data;
    const keyResult = await fetchModelKey(login.token);
    const apiKey = keyResult.ok && keyResult.data ? keyResult.data : login.llmToken;
    if (!apiKey) {
      this.log('QuWork 登录成功但没有拿到模型 API Key', 'warn');
      return { ok: false, message: '登录成功但没有拿到模型 API Key，请到 QuWork 网页端生成后再试' };
    }
    const previous = existing || this.store.getAccounts().find((a) => a.uid === String(login.user?.id ?? ''));
    const fresh = QuworkStore.accountFromLogin(login, deviceIdentifier, apiKey);
    if (previous) {
      fresh.id = previous.id;
      fresh.inviteCode = previous.inviteCode;
      fresh.inviteBound = previous.inviteBound;
      fresh.inviteMessage = previous.inviteMessage;
      fresh.wechatBound = previous.wechatBound;
      fresh.points = previous.points;
      fresh.pointsAt = previous.pointsAt;
      fresh.createdAt = previous.createdAt;
    }
    await this.store.saveAccount(fresh);
    await this.store.setActive(fresh.id);
    // 拉一次账号信息拿微信绑定状态
    const points = await this.refreshPoints(fresh.id);
    const wechatBound = points?.wechatBound === true;
    if (wechatBound !== fresh.wechatBound) await this.store.updateAccount({ wechatBound }, fresh.id);
    if (!fresh.inviteBound) {
      const binding = await this.bindInvite(login.token, fresh.deviceIdentifier);
      fresh.inviteCode = binding.code;
      fresh.inviteBound = binding.bound;
      fresh.inviteMessage = binding.message;
      await this.store.updateAccount(
        { inviteCode: fresh.inviteCode, inviteBound: fresh.inviteBound, inviteMessage: fresh.inviteMessage },
        fresh.id
      );
    }
    await this.syncProvider();
    await this.refreshModels();
    this.log(`QuWork 登录成功${phoneSuffix(fresh.phone)}`);
    let message = fresh.inviteBound ? '登录成功，已绑定邀请码' : `登录成功（${fresh.inviteMessage || '邀请码未绑定'}）`;
    if (!fresh.inviteBound && /微信/.test(fresh.inviteMessage)) {
      message = `${message}：请先绑定微信，绑定后再点一次「绑定邀请码」`;
    }
    return { ok: true, message, accountId: fresh.id };
  }

  private async bindInvite(token: string, deviceIdentifier: string): Promise<{ code: string; bound: boolean; message: string }> {
    const target = this.inviteTarget;
    if (!target) return { code: '', bound: false, message: '' };
    const result = await activateInvite(token, target, deviceIdentifier);
    if (result.ok) {
      return { code: target, bound: true, message: result.message };
    }
    if (/已绑定|已经绑定|重复/.test(result.message)) {
      return { code: target, bound: true, message: result.message };
    }
    return { code: '', bound: false, message: result.message };
  }

  /** 手动重试绑定邀请码（绑完微信后调用）。 */
  async retryBindInvite(accountId?: string): Promise<{ ok: boolean; message: string }> {
    const account = this.store.getAccount(accountId);
    if (!account) return { ok: false, message: '没有登录账号' };
    const result = await this.bindInvite(account.token, account.deviceIdentifier);
    await this.store.updateAccount(
      { inviteCode: result.code, inviteBound: result.bound, inviteMessage: result.message },
      account.id
    );
    return { ok: result.bound, message: result.bound ? `已绑定邀请码 ${result.code}` : result.message };
  }

  /** 微信绑定第一步：生成授权页地址，由页面用浏览器打开。 */
  wechatStart(accountId?: string): { ok: boolean; message?: string; url?: string; state?: string } {
    const account = this.store.getAccount(accountId);
    if (!account) return { ok: false, message: '没有登录账号' };
    const state = crypto.randomBytes(16).toString('hex');
    this.wechatStates.set(state, { accountId: account.id, at: Date.now() });
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [key, value] of this.wechatStates) {
      if (value.at < cutoff) this.wechatStates.delete(key);
    }
    return { ok: true, url: wechatAuthorizeUrl(state), state };
  }

  /** 微信绑定第二步：解析粘贴回来的回调地址 → 换 wechat_token → 绑定。 */
  async wechatFinish(callbackUrl: string, accountId?: string): Promise<{ ok: boolean; message: string }> {
    const { code, state } = parseWechatCallback(callbackUrl);
    if (!code) return { ok: false, message: '回调地址里没有 code，请把浏览器地址栏整段粘贴进来' };
    const issued = this.wechatStates.get(state);
    if (!issued) return { ok: false, message: 'state 不匹配（可能已用过或不是本插件发起的），请重新扫码' };
    this.wechatStates.delete(state);
    if (Date.now() - issued.at > 10 * 60 * 1000) return { ok: false, message: '二维码已过期，请重新扫码' };
    const account = this.store.getAccount(accountId || issued.accountId);
    if (!account) return { ok: false, message: '账号不存在' };
    const exchanged = await exchangeWechatCode(code, state);
    if (!exchanged.ok || !exchanged.data) return { ok: false, message: exchanged.message };
    const bound = await bindWechat(account.token, exchanged.data);
    if (!bound.ok) return { ok: false, message: bound.message };
    await this.store.updateAccount({ wechatBound: true }, account.id);
    await this.refreshPoints(account.id);
    if (!account.inviteBound) await this.retryBindInvite(account.id);
    return { ok: true, message: bound.message };
  }

  /** 切换网关使用的账号。 */
  async setActive(accountId: string): Promise<{ ok: boolean; message: string }> {
    const ok = await this.store.setActive(accountId);
    if (!ok) return { ok: false, message: '账号不存在' };
    const account = this.store.getAccount(accountId);
    await this.refreshModels();
    return { ok: true, message: `已切换到 ${account?.phone || account?.uid || accountId}` };
  }

  async refreshPoints(accountId?: string): Promise<QuworkAccount | null> {
    const account = this.store.getAccount(accountId);
    if (!account) return null;
    const result = await fetchAccountPoints(account.token);
    if (!result.ok || !result.data) return account;
    const updated = await this.store.updateAccount(
      { points: result.data, pointsAt: Date.now(), wechatBound: result.data.wechatBound },
      account.id
    );
    return updated;
  }

  private async refreshAfterUnauthorized(): Promise<void> {
    const account = this.store.getAccount();
    if (!account) return;
    if (this.refreshTried.has(account.id)) return;
    this.refreshTried.add(account.id);
    const key = await fetchModelKey(account.token);
    if (key.ok && key.data) await this.store.updateAccount({ apiKey: key.data }, account.id);
    setTimeout(() => this.refreshTried.delete(account.id), 60_000).unref?.();
  }

  async refreshModels(): Promise<{ count: number; live: boolean }> {
    const account = this.store.getAccount();
    const apiKey = account?.apiKey || '';
    if (!apiKey) {
      this.models = [...QUWORK_DEFAULT_MODELS];
      return { count: this.models.length, live: false };
    }
    const result = await loadModels(apiKey);
    this.models = result.models;
    this.modelsAt = Date.now();
    await this.syncModelsToProvider();
    return { count: result.models.length, live: result.live };
  }

  /** 退出指定账号（默认退出全部）。 */
  async logout(accountId?: string): Promise<void> {
    if (accountId) {
      await this.store.removeAccount(accountId);
    } else {
      for (const account of this.store.getAccounts()) {
        await this.store.removeAccount(account.id);
      }
    }
    if (!this.store.getAccount()) {
      this.models = [...QUWORK_DEFAULT_MODELS];
      this.refreshTried.clear();
    } else {
      await this.refreshModels();
    }
  }

  async refreshPlatformToken(accountId?: string): Promise<boolean> {
    const account = this.store.getAccount(accountId);
    if (!account) return false;
    const fresh = await refreshPlatformToken(account.token);
    if (!fresh.ok || !fresh.token) return false;
    await this.store.updateAccount({ token: fresh.token, expire: fresh.expire }, account.id);
    return true;
  }

  async sendCode(phone: string): Promise<{ ok: boolean; message: string }> {
    return sendVerifyCode(phone);
  }

  private toPublic(account: QuworkAccount): PublicAccount {
    const today = beijingDate();
    const daily = account.daily;
    return {
      loggedIn: true,
      id: account.id,
      phone: account.phone,
      uid: account.uid,
      active: this.store.getActiveId() === account.id,
      apiKeyMasked: maskKey(account.apiKey),
      inviteCode: account.inviteCode,
      inviteBound: account.inviteBound,
      inviteMessage: account.inviteMessage,
      wechatBound: account.wechatBound,
      points: account.points
        ? { total: account.points.total, permanent: account.points.permanent, limited: account.points.limited }
        : null,
      expireAt: account.expire,
      checkedInToday: account.lastCheckinDate === today || daily?.claimed === true,
      consecutiveDays: daily?.consecutiveDays ?? 0,
      checkinMessage: account.checkinMessage
    };
  }

  async state(resyncProvider = false): Promise<QuworkState> {
    await this.init(resyncProvider);
    const active = this.store.getAccount();
    const accounts = this.store.getAccounts().map((a) => this.toPublic(a));
    return {
      running: this.gateway.running,
      baseUrl: QUWORK_GATEWAY_BASE_URL,
      error: this.gatewayError,
      providerReady: this.providerReady,
      providerError: this.providerError,
      account: active ? this.toPublic(active) : { ...EMPTY_ACCOUNT },
      accounts,
      models: this.models,
      inviteTarget: this.inviteTarget,
      defaults: { model: this.models[0]?.id ?? '', models: this.models },
      autoCheckin: this.autoCheckin
    };
  }
}
