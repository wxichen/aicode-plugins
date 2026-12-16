import crypto from 'node:crypto';
import { hostCall } from '@jieapi/plugin-sdk';
import { DEFAULT_SETTINGS, MODELS_SOURCE, type Account, type Settings } from './types';

export interface SecretBackend {
  get(key: string): Promise<string>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const hostSecrets: SecretBackend = {
  async get(key) {
    const result = await hostCall<{ value: string }>('host.secrets.get', { key });
    return result.value ?? '';
  },
  async set(key, value) {
    await hostCall('host.secrets.set', { key, value });
  },
  async delete(key) {
    await hostCall('host.secrets.delete', { key });
  }
};

const KEY_SETTINGS = 'bohrium-settings';
const KEY_INDEX = 'bohrium-index';
const PREFIX_ACCOUNT = 'bohrium-a-';

function accountKey(id: string): string {
  return PREFIX_ACCOUNT + id;
}

function normalizeModels(raw: unknown): Settings['models'] {
  if (!Array.isArray(raw)) return [];
  const out: Settings['models'] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id : '';
    if (!id) continue;
    out.push({
      id,
      name: typeof obj.name === 'string' ? obj.name : id,
      ctx: typeof obj.ctx === 'number' ? obj.ctx : 0,
      maxOut: typeof obj.maxOut === 'number' ? obj.maxOut : 0,
      vision: obj.vision === true,
      reasoning: obj.reasoning === true,
      efforts: Array.isArray(obj.efforts) ? obj.efforts.filter((x): x is string => typeof x === 'string') : [],
      defaultEffort: typeof obj.defaultEffort === 'string' ? obj.defaultEffort : undefined,
      isDefault: obj.isDefault === true,
      sortOrder: typeof obj.sortOrder === 'number' ? obj.sortOrder : undefined,
      protocols: Array.isArray(obj.protocols) ? obj.protocols.filter((x): x is string => typeof x === 'string') : [],
      vendor: typeof obj.vendor === 'string' ? obj.vendor : ''
    });
  }
  return out;
}

function normalizeSettings(raw: unknown): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, models: [] };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  const source = typeof obj.modelsSource === 'string' ? obj.modelsSource : '';
  return {
    gatewayToken: typeof obj.gatewayToken === 'string' ? obj.gatewayToken : '',
    autoDailyEnabled: typeof obj.autoDailyEnabled === 'boolean' ? obj.autoDailyEnabled : base.autoDailyEnabled,
    autoDailyTime: typeof obj.autoDailyTime === 'string' && /^\d{2}:\d{2}$/.test(obj.autoDailyTime) ? obj.autoDailyTime : base.autoDailyTime,
    models: normalizeModels(obj.models),
    modelsAt: source === MODELS_SOURCE && typeof obj.modelsAt === 'number' ? obj.modelsAt : 0,
    modelsSource: source
  };
}

function normalizeAccount(raw: unknown): Account | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const token = typeof obj.token === 'string' ? obj.token : '';
  if (!id || !token) return null;
  return {
    id,
    uid: typeof obj.uid === 'string' ? obj.uid : '',
    orgId: typeof obj.orgId === 'string' ? obj.orgId : '',
    nickname: typeof obj.nickname === 'string' ? obj.nickname : '',
    token,
    expiresAt: typeof obj.expiresAt === 'number' ? obj.expiresAt : 0,
    apiKey: typeof obj.apiKey === 'string' ? obj.apiKey : '',
    apiKeyId: typeof obj.apiKeyId === 'string' ? obj.apiKeyId : '',
    addedAt: typeof obj.addedAt === 'number' ? obj.addedAt : Date.now(),
    disabled: obj.disabled === true,
    photon: typeof obj.photon === 'number' ? obj.photon : undefined,
    claimState: obj.claimState as Account['claimState'],
    claimNote: typeof obj.claimNote === 'string' ? obj.claimNote : undefined,
    dailyDate: typeof obj.dailyDate === 'string' ? obj.dailyDate : undefined,
    dailyDone: typeof obj.dailyDone === 'number' ? obj.dailyDone : undefined,
    dailyTotal: typeof obj.dailyTotal === 'number' ? obj.dailyTotal : undefined,
    noviceOpen: typeof obj.noviceOpen === 'boolean' ? obj.noviceOpen : undefined,
    noviceDone: typeof obj.noviceDone === 'number' ? obj.noviceDone : undefined,
    noviceTotal: typeof obj.noviceTotal === 'number' ? obj.noviceTotal : undefined,
    lastStatusAt: typeof obj.lastStatusAt === 'number' ? obj.lastStatusAt : undefined,
    lastTaskAt: typeof obj.lastTaskAt === 'number' ? obj.lastTaskAt : undefined,
    lastTaskSummary: typeof obj.lastTaskSummary === 'string' ? obj.lastTaskSummary : undefined,
    lastTaskLines: Array.isArray(obj.lastTaskLines) ? obj.lastTaskLines.filter((x): x is string => typeof x === 'string') : undefined,
    lastAutoDate: typeof obj.lastAutoDate === 'string' ? obj.lastAutoDate : undefined,
    lastError: typeof obj.lastError === 'string' ? obj.lastError : undefined
  };
}

export class Store {
  private readonly backend: SecretBackend;
  private settings: Settings = { ...DEFAULT_SETTINGS, models: [] };
  private accounts: Account[] = [];
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(backend: SecretBackend = hostSecrets) {
    this.backend = backend;
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = this.loadInternal().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  private async loadInternal(): Promise<void> {
    const rawSettings = await this.backend.get(KEY_SETTINGS);
    let parsed: unknown = null;
    try {
      parsed = rawSettings ? JSON.parse(rawSettings) : null;
    } catch {
      parsed = null;
    }
    this.settings = normalizeSettings(parsed);
    if (this.settings.modelsSource !== MODELS_SOURCE) {
      // 旧版（API Key 网关目录）缓存与当前 Sigma 目录不是同一套模型 id，直接作废
      this.settings.models = [];
      this.settings.modelsAt = 0;
    }

    const rawIndex = await this.backend.get(KEY_INDEX);
    let ids: string[] = [];
    try {
      const parsedIndex: unknown = rawIndex ? JSON.parse(rawIndex) : [];
      if (Array.isArray(parsedIndex)) ids = parsedIndex.filter((x): x is string => typeof x === 'string');
    } catch {
      ids = [];
    }

    const loadedAccounts: Account[] = [];
    for (const id of ids) {
      try {
        const text = await this.backend.get(accountKey(id));
        if (!text) continue;
        const account = normalizeAccount(JSON.parse(text));
        if (account) loadedAccounts.push(account);
      } catch {
        // 单条损坏不影响其它账号
      }
    }
    this.accounts = loadedAccounts;
    this.loaded = true;

    let dirty = false;
    if (!this.settings.gatewayToken) {
      this.settings.gatewayToken = crypto.randomBytes(24).toString('hex');
      dirty = true;
    }
    if (this.settings.modelsSource !== MODELS_SOURCE) {
      this.settings.modelsSource = MODELS_SOURCE;
      this.settings.models = [];
      this.settings.modelsAt = 0;
      dirty = true;
    }
    if (!parsed) dirty = true;
    if (dirty) await this.writeSettings();
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.chain.then(task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async writeSettings(): Promise<void> {
    const snapshot = JSON.stringify(this.settings);
    await this.enqueue(() => this.backend.set(KEY_SETTINGS, snapshot));
  }

  getSettings(): Settings {
    return this.settings;
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch };
    await this.writeSettings();
    return this.settings;
  }

  getAccounts(): Account[] {
    return this.accounts;
  }

  getAccount(id: string): Account | undefined {
    return this.accounts.find((a) => a.id === id);
  }

  async upsertAccount(account: Account): Promise<void> {
    const index = this.accounts.findIndex((a) => a.id === account.id);
    if (index >= 0) this.accounts[index] = account;
    else this.accounts.push(account);
    const snapshot = JSON.stringify(account);
    const id = account.id;
    await this.enqueue(async () => {
      await this.backend.set(accountKey(id), snapshot);
      await this.backend.set(KEY_INDEX, JSON.stringify(this.accounts.map((a) => a.id)));
    });
  }

  async mutateAccount(id: string, mutator: (account: Account) => Account): Promise<Account | undefined> {
    const current = this.getAccount(id);
    if (!current) return undefined;
    const next = mutator({ ...current });
    await this.upsertAccount(next);
    return next;
  }

  async removeAccount(id: string): Promise<void> {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    await this.enqueue(async () => {
      await this.backend.delete(accountKey(id));
      await this.backend.set(KEY_INDEX, JSON.stringify(this.accounts.map((a) => a.id)));
    });
  }
}
