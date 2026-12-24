/**
 * 新增福利提示去重：记录「已经提醒过的福利 id」，
 * 后台同步与页面刷新都读写同一份 data://notified.json。
 * 这样同一条福利只提醒一次，即使清单缓存被清掉也不会重复弹。
 */
import type { PerksManifest } from './types';

export interface NotifiedState {
  /** 已经提醒过的福利 id。 */
  ids: string[];
}

export interface NotifyFs {
  read(path: string): Promise<{ content: string }>;
  write(path: string, content: string): Promise<void>;
}

export const NOTIFIED_PATH = 'data://notified.json';
const MAX_IDS = 500;

export async function readNotifiedIds(fs: NotifyFs, path = NOTIFIED_PATH): Promise<string[]> {
  try {
    const result = await fs.read(path);
    const parsed = JSON.parse(result.content) as { ids?: unknown };
    if (!Array.isArray(parsed.ids)) return [];
    return parsed.ids.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-MAX_IDS);
  } catch {
    return [];
  }
}

export async function writeNotifiedIds(fs: NotifyFs, ids: string[], path = NOTIFIED_PATH): Promise<void> {
  const unique = [...new Set(ids)].slice(-MAX_IDS);
  await fs.write(path, JSON.stringify({ ids: unique }));
}

/**
 * 计算这次真正要提醒的新增福利。
 * - 首次同步（known 为空且之前没提醒过任何东西）不算新增；
 * - 已经在 notifiedIds 里的（提醒过）不算新增；
 * - 返回的 known 是合并后的全量 id（当前清单 id ∪ 已提醒 id），供调用方落盘。
 */
export function diffNewPerks(
  manifest: PerksManifest,
  previousIds: string[],
  notifiedIds: string[]
): { titles: string[]; ids: string[]; freshIds: string[] } {
  const manifestIds = manifest.items.map((item) => item.id);
  const known = new Set<string>([...previousIds, ...notifiedIds]);
  // 从没同步过清单（没 previousIds）且从没提醒过：基线条目，不提醒
  const baseline = previousIds.length === 0 && notifiedIds.length === 0;
  const freshIds = baseline ? [] : manifestIds.filter((id) => !known.has(id));
  const titles = manifest.items.filter((item) => freshIds.includes(item.id)).map((item) => item.title);
  const ids = [...new Set([...notifiedIds, ...manifestIds])].slice(-MAX_IDS);
  return { titles, ids, freshIds };
}
