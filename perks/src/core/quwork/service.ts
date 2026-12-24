/**
 * QuWork 编排层：登录（发码 + 验证码）、自动绑定邀请码、取模型 API Key、
 * 刷新积分、启动本地网关并把网关地址/口令写入 AiCode 提供商。
 */
import { hostCall } from '@jieapi/plugin-sdk';
import {
  activateInvite,
  fetchAccountPoints,
  fetchModelKey,
  loginWithCode,
  refreshPlatformToken,
  sendVerifyCode
} from './api';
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
  phone: string;
  uid: string;
  apiKeyMasked: string;
  inviteCode: string;
  inviteBound: boolean;
  inviteMessage: string;
  points: { total: string; permanent: string; limited: string } | null;
  expireAt: number;
}

export interface QuworkState {
  running: boolean;
  baseUrl: string;
  error: string;
  providerReady: boolean;
  providerError: string;
  account: PublicAccount;
  models: QuworkModel[];
  inviteTarget: string;
  defaults: { model: string; models: QuworkModel[] };
}

export type LogFn = (message: string, level?: 'info' | 'warn' | 'error') => void;

export interface QuworkServiceOptions {
  store?: QuworkStore;
  log?: LogFn;
  inviteCode?: string;
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '*'.repeat(key.length);
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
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
  private providerConfigSignature = '';
  private loadPromise: Promise<void> | null = null;
  private refreshTried = new Set<string>();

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

  async init(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.initInternal().catch((error) => {
        this.loadPromise = null;
        throw error;
      });
    }
    return this.loadPromise;
  }

  private async initInternal(): Promise<void> {
    await this.store.init();
    await this.ensureGateway();
    await this.syncProvider();
    const account = this.store.getAccount();
    if (account?.apiKey && Date.now() - this.modelsAt > 6 * 60 * 60 * 1000) {
      void this.refreshModels().catch(() => {});
    }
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
    const token = this.store.getGatewayToken();
    const signature = `${QUWORK_GATEWAY_BASE_URL}|${token}`;
    if (this.providerReady && this.providerConfigSignature === signature) return;
    try {
      const callHost = hostCall as unknown as (method: string, params: Record<string, unknown>) => Promise<unknown>;
      await callHost('host.providers.register', {
        providerId: QUWORK_PROVIDER_ID,
        name: QUWORK_PROVIDER_NAME,
        format: 'openai',
        baseUrl: QUWORK_GATEWAY_BASE_URL
      });
      await callHost('host.providers.setApiKey', { providerId: QUWORK_PROVIDER_ID, apiKey: token });
      this.providerReady = true;
      this.providerError = '';
      this.providerConfigSignature = signature;
      this.log(`已注册 QuWork 提供商（${QUWORK_GATEWAY_BASE_URL}）`);
    } catch (error) {
      this.providerReady = false;
      this.providerError = error instanceof Error ? error.message : String(error);
    }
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

  /** 登录：登录即注册；成功后自动取模型 API Key 并绑定邀请码。 */
  async login(phone: string, code: string): Promise<{ ok: boolean; message: string }> {
    await this.init();
    const deviceIdentifier = this.store.getAccount()?.deviceIdentifier || QuworkStore.deviceIdentifier();
    const loginResult = await loginWithCode(phone, code, deviceIdentifier);
    if (!loginResult.ok || !loginResult.data) return { ok: false, message: loginResult.message };
    const login = loginResult.data;
    const keyResult = await fetchModelKey(login.token);
    const apiKey = keyResult.ok && keyResult.data ? keyResult.data : login.llmToken;
    if (!apiKey) {
      this.log('QuWork 登录成功但没有拿到模型 API Key', 'warn');
      return { ok: false, message: '登录成功但没有拿到模型 API Key，请到 QuWork 网页端生成后再试' };
    }
    const previous = this.store.getAccount();
    const fresh = QuworkStore.accountFromLogin(login, deviceIdentifier, apiKey);
    const inviteBinding = await this.bindInvite(login.token, fresh.deviceIdentifier);
    fresh.inviteCode = inviteBinding.code;
    fresh.inviteBound = inviteBinding.bound;
    fresh.inviteMessage = inviteBinding.message;
    // 同账号再次登录时保留已绑邀请码的结果
    if (previous && previous.inviteBound && previous.uid === fresh.uid) {
      fresh.inviteCode = previous.inviteCode;
      fresh.inviteBound = true;
      fresh.inviteMessage = previous.inviteMessage;
    }
    await this.store.saveAccount(fresh);
    await this.refreshPoints();
    await this.syncProvider();
    await this.refreshModels();
    this.log(`QuWork 登录成功${phoneSuffix(fresh.phone)}`);
    return {
      ok: true,
      message: fresh.inviteBound ? '登录成功，已绑定邀请码' : `登录成功（${fresh.inviteMessage || '邀请码未绑定'}）`
    };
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

  async refreshPoints(): Promise<PublicAccount | null> {
    const account = this.store.getAccount();
    if (!account) return null;
    const result = await fetchAccountPoints(account.token);
    if (!result.ok || !result.data) return this.publicAccount();
    await this.store.updateAccount({ points: result.data, pointsAt: Date.now() });
    return this.publicAccount();
  }

  private async refreshAfterUnauthorized(): Promise<void> {
    const account = this.store.getAccount();
    if (!account) return;
    if (this.refreshTried.has(account.id)) return;
    this.refreshTried.add(account.id);
    const key = await fetchModelKey(account.token);
    if (key.ok && key.data) await this.store.updateAccount({ apiKey: key.data });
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

  async logout(): Promise<void> {
    await this.store.clearAccount();
    this.models = [...QUWORK_DEFAULT_MODELS];
    this.refreshTried.clear();
  }

  async refreshPlatformToken(): Promise<boolean> {
    const account = this.store.getAccount();
    if (!account) return false;
    const fresh = await refreshPlatformToken(account.token);
    if (!fresh.ok || !fresh.token) return false;
    await this.store.updateAccount({ token: fresh.token, expire: fresh.expire });
    return true;
  }

  async sendCode(phone: string): Promise<{ ok: boolean; message: string }> {
    return sendVerifyCode(phone);
  }

  async publicAccount(): Promise<PublicAccount | null> {
    const account = this.store.getAccount();
    return account ? this.toPublic(account) : null;
  }

  private toPublic(account: QuworkAccount): PublicAccount {
    return {
      loggedIn: true,
      phone: account.phone,
      uid: account.uid,
      apiKeyMasked: maskKey(account.apiKey),
      inviteCode: account.inviteCode,
      inviteBound: account.inviteBound,
      inviteMessage: account.inviteMessage,
      points: account.points
        ? { total: account.points.total, permanent: account.points.permanent, limited: account.points.limited }
        : null,
      expireAt: account.expire
    };
  }

  async state(): Promise<QuworkState> {
    await this.init();
    await this.ensureGateway();
    await this.syncProvider();
    const account = this.store.getAccount();
    return {
      running: this.gateway.running,
      baseUrl: QUWORK_GATEWAY_BASE_URL,
      error: this.gatewayError,
      providerReady: this.providerReady,
      providerError: this.providerError,
      account: account ? this.toPublic(account) : {
        loggedIn: false,
        phone: '',
        uid: '',
        apiKeyMasked: '',
        inviteCode: '',
        inviteBound: false,
        inviteMessage: '',
        points: null,
        expireAt: 0
      },
      models: this.models,
      inviteTarget: this.inviteTarget,
      defaults: { model: this.models[0]?.id ?? '', models: this.models }
    };
  }
}

function phoneSuffix(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length < 4) return '';
  return `（${trimmed.slice(0, 3)}****${trimmed.slice(-4)}）`;
}
