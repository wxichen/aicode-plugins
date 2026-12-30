/** QuWork 模型目录：客户端已启用的对话模型为默认表，配合实时 /v1/models 校正可用性。 */
import { QUWORK_MODEL_BASE, quworkModelHeaders } from './constants';
import { httpRequest } from './http';

export interface QuworkModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  supportsImage: boolean;
  sort: number;
}

/** 来自客户端 qurvis-desktop-model-config.json 的对话模型表（enabled 的排前面）。 */
export const QUWORK_DEFAULT_MODELS: QuworkModel[] = [
  { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1000000, maxTokens: 384000, supportsImage: true, sort: 1 },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro 正式版', contextWindow: 1000000, maxTokens: 384000, supportsImage: false, sort: 2 },
  { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', contextWindow: 1000000, maxTokens: 128000, supportsImage: true, sort: 3 },
  { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', contextWindow: 1000000, maxTokens: 128000, supportsImage: true, sort: 4 },
  { id: 'qwen3.7-plus', name: 'Qwen3.7-Plus', contextWindow: 1000000, maxTokens: 128000, supportsImage: true, sort: 5 },
  { id: 'qwen4-max', name: 'Qwen4-Max', contextWindow: 1000000, maxTokens: 128000, supportsImage: false, sort: 7 },
  { id: 'qwen3.8-max', name: 'Qwen3.8-Max', contextWindow: 1000000, maxTokens: 128000, supportsImage: false, sort: 8 },
  { id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 1000000, maxTokens: 128000, supportsImage: true, sort: 10 },
  { id: 'MiniMax-M4', name: 'MiniMax-M4', contextWindow: 1000000, maxTokens: 32768, supportsImage: true, sort: 11 },
  { id: 'kimi-k2.6', name: 'Kimi-K2.6', contextWindow: 1000000, maxTokens: 262144, supportsImage: true, sort: 6 },
  { id: 'kimi-k2.7-code', name: 'Kimi-K2.7-Code', contextWindow: 1000000, maxTokens: 128000, supportsImage: false, sort: 6 },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1000000, maxTokens: 128000, supportsImage: false, sort: 9 },
  { id: 'MiniMax-M2.5', name: 'MiniMax-M2.5', contextWindow: 1000000, maxTokens: 32768, supportsImage: false, sort: 5 }
];

export const QUWORK_DEFAULT_MODEL = 'deepseek-flash';

export interface CatalogResult {
  models: QuworkModel[];
  live: boolean;
}

/** 拉实时 /v1/models；失败回落静态表。返回目录里的 id 集合与能力标签。 */
export async function fetchLiveCatalog(apiKey: string): Promise<{ ids: string[]; vision: Set<string> } | null> {
  try {
    const r = await httpRequest(`${QUWORK_MODEL_BASE}/models`, {
      headers: quworkModelHeaders(apiKey),
      timeoutMs: 20_000
    });
    if (r.status < 200 || r.status >= 300) return null;
    const body = JSON.parse(r.text) as { data?: unknown };
    if (!Array.isArray(body.data)) return null;
    const ids: string[] = [];
    const vision = new Set<string>();
    for (const raw of body.data) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id) continue;
      ids.push(id);
      const tags = Array.isArray(item.ability_tags) ? item.ability_tags.map((t) => String(t)) : [];
      if (tags.includes('视觉') || tags.includes('text') && tags.includes('视觉')) vision.add(id);
    }
    if (ids.length === 0) return null;
    return { ids, vision };
  } catch {
    return null;
  }
}

/**
 * 生成模型目录：以静态表为骨架（带上下文/上限/视觉能力），
 * 实时目录拿得到时只保留实时目录里有的模型，并用实时能力标签校正视觉能力。
 */
export async function loadModels(apiKey: string): Promise<CatalogResult> {
  const live = await fetchLiveCatalog(apiKey);
  if (!live) return { models: [...QUWORK_DEFAULT_MODELS], live: false };
  const liveSet = new Set(live.ids);
  const curated = QUWORK_DEFAULT_MODELS.filter((m) => liveSet.has(m.id)).map((m) => ({
    ...m,
    supportsImage: m.supportsImage || live.vision.has(m.id)
  }));
  // 静态表里一个都不在实时目录时（上游改名），退回静态表避免给出空目录
  return curated.length ? { models: curated, live: true } : { models: [...QUWORK_DEFAULT_MODELS], live: false };
}
