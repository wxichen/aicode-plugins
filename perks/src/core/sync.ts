import type { PerkItem } from './types';

export interface ProviderSyncTarget {
  /** 清单中声明的提供商局部 ID。 */
  providerId: string;
  models: string[];
  apiKey?: string;
  /** 之前由插件同步过的模型，用于清理已从远程清单删除的模型。 */
  previous: string[];
}

export interface ProviderSyncPlan {
  add: string[];
  remove: string[];
  key: string;
  skipped: string[];
}

/** 模型名约束与宿主一致：非空、≤200 字符、不夹带换行或制表符。 */
export function sanitizeModelName(value: string): string {
  return value.replace(/[\n\r\t]/g, '').trim().slice(0, 200);
}

/** 整理出要写入提供商的模型列表：去重、去空、截断到宿主上限。 */
export function desiredModels(models: string[]): { list: string[]; skipped: string[] } {
  const out: string[] = [];
  for (const raw of models) {
    const model = sanitizeModelName(raw);
    if (model && !out.includes(model)) out.push(model);
  }
  return { list: out.slice(0, 499), skipped: out.slice(499) };
}

/**
 * 计算同步动作：
 * - 只增删远程清单里声明的模型；
 * - 只清理「上次由插件同步、这次已不在清单」的模型，用户手动加的模型不动；
 * - 最多写入 499 个（宿主单提供商上限 500）。
 */
export function planProviderSync(target: ProviderSyncTarget): ProviderSyncPlan {
  const { list: add, skipped } = desiredModels(target.models);
  const desired = new Set(add);
  const previous = target.previous.map(sanitizeModelName).filter(Boolean);
  const remove = previous.filter((model) => !desired.has(model));
  return { add, remove, key: (target.apiKey ?? '').trim(), skipped };
}

/** 从 API 类福利条目得到同步目标；不可导入时返回 null。 */
export function syncTargetOf(item: PerkItem, previous: string[] = []): ProviderSyncTarget | null {
  if (item.kind !== 'api' || !item.importable || !item.providerId) return null;
  return {
    providerId: item.providerId,
    models: item.models,
    apiKey: item.apiKey,
    previous
  };
}

