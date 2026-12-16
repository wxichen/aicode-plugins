import { hostCall } from '@jieapi/plugin-sdk';
import {
  BROWSER_UA,
  SIGMA_MODELS_URL,
  asArray,
  asNumber,
  asObject,
  asString,
  parseJson
} from './bohriumApi';
import { httpRequest } from './http';
import { info, warn } from './log';
import type { Store } from './store';
import { MODELS_SOURCE } from './types';
import type { Account, ModelInfo } from './types';

export const PROVIDER_ID = 'bohrium';

const EFFORT_RANK: Record<string, number> = {
  minimal: 0,
  low: 1,
  medium: 2,
  mid: 2,
  high: 3,
  xhigh: 4,
  'extra-high': 4,
  max: 5,
  maximum: 5
};

const OFF_EFFORTS = new Set(['none', 'off', 'disabled', 'false', '0']);

/** 解析 Sigma LLM 目录（网页登录态直调模型路径）。 */
function normalizeModel(raw: unknown): ModelInfo | null {
  const obj = asObject(raw);
  if (!obj) return null;
  const id = asString(obj.id).trim();
  if (!id) return null;
  const protocols = asArray(obj.protocols).map((x) => asString(x)).filter(Boolean);
  if (protocols.length > 0 && !protocols.includes('chat')) return null;
  const lifecycle = asString(obj.lifecycle).toLowerCase();
  if (lifecycle && lifecycle !== 'active') return null;
  // Sigma 条目带 `api` 字段：仅 chat_completions 可用于对话
  const api = asString(obj.api).trim().toLowerCase();
  if (api && api !== 'chat_completions' && api !== 'chat') return null;
  if (obj.hidden === true) return null;
  const presentation = asObject(obj.presentation);
  if (presentation && presentation.visible === false) return null;

  const gateway = asObject(obj.gateway);
  const limits = asObject(gateway?.limits);
  const modalities = asObject(gateway?.modalities);
  const inputModalities = asArray(modalities?.input).map((x) => asString(x));
  const legacyInput = asArray(obj.input).map((x) => asString(x));
  const reasoningObj = asObject(gateway?.reasoning);
  const effortObj = asObject(reasoningObj?.effort);
  const efforts = asArray(effortObj?.levels).map((x) => asString(x)).filter(Boolean);
  if (efforts.length === 0) {
    for (const x of asArray(obj.reasoning_efforts)) {
      const value = asString(x);
      if (value) efforts.push(value);
    }
  }
  const defaultEffort = asString(obj.reasoning_effort).trim();
  const ctx =
    asNumber(limits?.context_window_tokens) ||
    asNumber(obj.context_length) ||
    asNumber(obj.max_input_tokens) ||
    asNumber(obj.context_window);
  const maxOut =
    asNumber(limits?.max_output_tokens) ||
    asNumber(obj.max_tokens) ||
    asNumber(obj.max_output_tokens);
  const vision =
    obj.supports_image_in === true ||
    inputModalities.includes('image') ||
    legacyInput.includes('image');
  const reasoning =
    obj.supports_reasoning === true || reasoningObj?.supported === true || efforts.length > 0;
  const name =
    asString(presentation?.name) || asString(obj.display_name) || asString(obj.name) || id;
  return {
    id,
    name,
    ctx,
    maxOut,
    vision,
    reasoning,
    efforts,
    defaultEffort: defaultEffort || undefined,
    isDefault: presentation?.default === true,
    sortOrder: typeof presentation?.sortOrder === 'number' ? presentation.sortOrder : undefined,
    protocols,
    vendor: asString(obj.owned_by)
  };
}

export function parseModelList(payload: unknown): ModelInfo[] {
  let arr: unknown[] = [];
  if (Array.isArray(payload)) {
    arr = payload;
  } else {
    const obj = asObject(payload);
    if (!obj) return [];
    if (Array.isArray(obj.data)) arr = obj.data;
    else {
      const data = asObject(obj.data);
      if (data && Array.isArray(data.models)) arr = data.models;
    }
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const item of arr) {
    const model = normalizeModel(item);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return sortModels(models);
}

/** 官方 presentation.sortOrder 升序；无 sortOrder 的保持原顺序排在后面。 */
function sortModels(models: ModelInfo[]): ModelInfo[] {
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => {
      const ao = a.model.sortOrder;
      const bo = b.model.sortOrder;
      if (ao !== undefined && bo !== undefined && ao !== bo) return ao - bo;
      if (ao !== undefined && bo === undefined) return -1;
      if (ao === undefined && bo !== undefined) return 1;
      return a.index - b.index;
    })
    .map((item) => item.model);
}

export function defaultModel(models: ModelInfo[]): string {
  return models.find((m) => m.isDefault)?.id || models[0]?.id || 'dsflash-high';
}

export function resolveModelName(raw: string, models: ModelInfo[]): string {
  let name = raw.trim();
  for (const prefix of ['cn:', 'global:']) {
    if (name.toLowerCase().startsWith(prefix)) {
      name = name.slice(prefix.length).trim();
      break;
    }
  }
  if (!name || name === 'auto') return defaultModel(models);
  return name;
}

/** 将客户端请求的思考档位归一为模型支持的档位；返回 null 表示不发送该字段。 */
export function normalizeEffort(model: ModelInfo | undefined, requested: string | undefined): string | null {
  const want = requested?.trim().toLowerCase() ?? '';
  if (!want) return null;
  if (!model) {
    return OFF_EFFORTS.has(want) ? null : want;
  }
  if (model.efforts.length === 0) {
    if (OFF_EFFORTS.has(want)) return null;
    return model.reasoning ? want : null;
  }
  if (OFF_EFFORTS.has(want)) {
    return model.efforts.find((e) => e.toLowerCase() === 'none') ?? null;
  }
  const hit = model.efforts.find((e) => e.toLowerCase() === want);
  if (hit) return hit;
  const target = EFFORT_RANK[want];
  if (target === undefined) return null;
  const ranked = model.efforts
    .map((effort) => ({ effort, rank: EFFORT_RANK[effort.toLowerCase()] }))
    .filter((item) => item.rank !== undefined)
    .sort((a, b) => a.rank - b.rank);
  if (ranked.length === 0) return model.efforts[0] ?? null;
  const notHigher = ranked.filter((item) => item.rank <= target);
  if (notHigher.length > 0) return notHigher[notHigher.length - 1].effort;
  return ranked[0].effort;
}

export interface ModelsFetchResult {
  models: ModelInfo[];
  usedAccountId: string;
}

export async function fetchModelsFromUpstream(accounts: Account[]): Promise<ModelsFetchResult> {
  const candidates = accounts.filter((a) => !a.disabled && a.token);
  if (candidates.length === 0) throw new Error('没有可用的 Bohrium 登录账号');
  let lastError = '';
  for (const account of candidates) {
    try {
      const r = await httpRequest(SIGMA_MODELS_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${account.token}`,
          Accept: 'application/json',
          'X-Bohrium-Platform': 'web',
          'User-Agent': BROWSER_UA
        },
        timeoutMs: 30_000
      });
      if (r.status < 200 || r.status >= 300) {
        lastError = `HTTP ${r.status}`;
        continue;
      }
      const parsed = parseModelList(parseJson(r.text));
      if (parsed.length === 0) {
        lastError = '目录为空';
        continue;
      }
      return { models: parsed, usedAccountId: account.id };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`模型目录拉取失败：${lastError || '未知原因'}`);
}

export async function ensureProviderRegistered(baseUrl: string): Promise<void> {
  try {
    await hostCall('host.providers.register', {
      providerId: PROVIDER_ID,
      name: 'Bohrium 网关',
      format: 'openai',
      baseUrl,
      options: { useResponseApi: false, useResponseWebSocket: false }
    });
  } catch (e) {
    // 旧宿主按清单 contributes.providers 自动建提供商，没有 register 方法；
    // 宿主穿透层可能把 PluginHostException 的 code 统一为 HOST_ERROR，只能看 message。
    const code = (e as { code?: string })?.code;
    const message = e instanceof Error ? e.message : String(e);
    if (code === 'METHOD_UNKNOWN' || /unknown host method/i.test(message)) return;
    throw e;
  }
}

export async function ensureProviderAuth(token: string, baseUrl: string): Promise<void> {
  await ensureProviderRegistered(baseUrl);
  await hostCall('host.providers.setApiKey', { providerId: PROVIDER_ID, apiKey: token });
}

export interface SyncModelsResult {
  added: number;
  removed: number;
  total: number;
  selectedModel: string;
}

interface HostProviderModels {
  models?: string[];
  selectedModel?: string;
}

/** 宿主 `host.providers.addModel` 支持的模型元数据（新版宿主合并写入，旧版只读 contextTokens）。 */
interface ProviderModelMetadata {
  displayName?: string;
  contextTokens?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  supportsTools?: boolean;
  supportsVision?: boolean;
  supportsReasoning?: boolean;
  supportsCustomTemperature?: boolean;
  supportsImageOutput?: boolean;
  reasoningLevels?: string[] | null;
  reasoningCanDisable?: boolean;
  reasoningDefaultLevel?: string | null;
}

export async function syncModelsToHost(models: ModelInfo[]): Promise<SyncModelsResult> {
  if (models.length === 0) return { added: 0, removed: 0, total: 0, selectedModel: '' };
  const before = await hostCall<HostProviderModels>('host.providers.listModels', { providerId: PROVIDER_ID });
  const existing = new Set(before.models ?? []);
  const wanted = new Set(models.map((m) => m.id));
  let added = 0;
  let removed = 0;
  for (const model of models) {
    // 宿主会用模型 id 去查 models.dev 目录；Sigma 模型名（dsflash-high 等）匹配不到，必须由插件写入完整元数据。
    const params: ProviderModelMetadata & { providerId: string; model: string } = {
      providerId: PROVIDER_ID,
      model: model.id,
      displayName: model.name || model.id,
      supportsTools: true,
      supportsVision: model.vision,
      supportsReasoning: model.reasoning || model.efforts.length > 0,
      supportsCustomTemperature: true,
      supportsImageOutput: false
    };
    if (model.ctx > 0) {
      params.contextTokens = Math.min(model.ctx, 10_000_000);
      params.inputTokens = Math.min(model.ctx, 10_000_000);
    }
    if (model.maxOut > 0) params.outputTokens = Math.min(model.maxOut, 100_000_000);
    if (params.supportsReasoning) {
      params.reasoningLevels = model.efforts.length > 0 ? [...model.efforts] : null;
      params.reasoningDefaultLevel = model.defaultEffort ?? null;
      params.reasoningCanDisable = false;
    }
    await hostCall('host.providers.addModel', { ...params });
    if (!existing.has(model.id)) added += 1;
  }
  const stale = [...existing].filter((id) => !wanted.has(id));
  for (const id of stale) {
    try {
      await hostCall('host.providers.deleteModel', { providerId: PROVIDER_ID, model: id });
      removed += 1;
    } catch (e) {
      warn(`删除旧模型 ${id} 失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const after = await hostCall<HostProviderModels>('host.providers.listModels', { providerId: PROVIDER_ID });
  return { added, removed, total: after.models?.length ?? models.length, selectedModel: after.selectedModel ?? '' };
}

export async function refreshModels(store: Store): Promise<{ count: number; sync: SyncModelsResult }> {
  const fetched = await fetchModelsFromUpstream(store.getAccounts());
  await store.saveSettings({ models: fetched.models, modelsAt: Date.now(), modelsSource: MODELS_SOURCE });
  const sync = await syncModelsToHost(fetched.models);
  info(`模型目录已更新：${fetched.models.length} 个对话模型（使用 ${fetched.usedAccountId}）`);
  return { count: fetched.models.length, sync };
}

export async function syncCachedModels(store: Store): Promise<SyncModelsResult | null> {
  const models = store.getSettings().models;
  if (!models || models.length === 0) return null;
  return syncModelsToHost(models);
}
