import type { PerkCache, PerkItem, PerkKind, PerkLink, PerkModelGroup, PerksManifest } from './types';

const KIND_VALUES: PerkKind[] = ['web', 'api', 'magpie', 'gateway'];
const MAX_ITEMS = 200;

/** 把任意输入收敛为字符串；非字符串或超长时截断。 */
function str(value: unknown, max = 2000): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function strList(value: unknown, maxItems = 64, maxLen = 200): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    const text = str(raw, maxLen);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseLink(value: unknown): PerkLink | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const label = str(item.label, 80);
  const url = str(item.url, 2048);
  if (!label || !isHttpUrl(url)) return null;
  return { label, url };
}

function parseGroups(value: unknown): PerkModelGroup[] {
  if (!Array.isArray(value)) return [];
  const groups: PerkModelGroup[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const name = str(item.name, 60) || '模型';
    const models = strList(item.models, 64, 200);
    if (models.length === 0) continue;
    groups.push({ name, models });
  }
  return groups;
}

/** 合法 http/https 地址；拒绝 javascript:、file: 等。 */
export function isHttpUrl(value: string): boolean {
  if (!value || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 校验并规范化一条福利。字段缺失或类型不对时丢弃该项而不是整份清单失败，
 * 远程偶尔写错一条不影响其它条目展示。
 */
export function normalizeItem(raw: unknown): PerkItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = str(item.id, 80);
  if (!id) return null;
  const kind: PerkKind = KIND_VALUES.includes(item.kind as PerkKind) ? (item.kind as PerkKind) : 'web';
  const title = str(item.title, 120);
  if (!title) return null;
  const expireAt = str(item.expireAt, 64);
  const urgentHoursRaw = typeof item.urgentHours === 'number' ? item.urgentHours : 24;
  const urgentHours = Number.isFinite(urgentHoursRaw) ? Math.min(24 * 30, Math.max(1, urgentHoursRaw)) : 24;
  const modelGroups = parseGroups(item.modelGroups);
  const flatModels = modelGroups.length > 0
    ? Array.from(new Set(modelGroups.flatMap((group) => group.models)))
    : strList(item.models, 128, 200);
  const links = Array.isArray(item.links)
    ? item.links.map(parseLink).filter((link): link is PerkLink => link !== null)
    : [];
  const providerId = str(item.providerId, 80);
  const apiKey = str(item.apiKey, 4096);
  return {
    id,
    kind,
    title,
    vendor: str(item.vendor, 80),
    summary: str(item.summary, 300),
    expireAt: expireAt || undefined,
    urgentHours,
    modelGroups,
    models: flatModels,
    steps: strList(item.steps, 32, 300),
    links,
    providerId: providerId || undefined,
    apiKey: apiKey || undefined,
    importable: item.importable === true && !!providerId,
    inviteCode: str(item.inviteCode, 40) || undefined,
    note: str(item.note, 500) || undefined
  };
}

export interface NormalizeResult {
  manifest: PerksManifest | null;
  error: string;
}

/** 解析远程 JSON 或内置清单；失败返回 error，调用方保留旧缓存。 */
export function normalizeManifest(raw: unknown): NormalizeResult {
  if (!raw || typeof raw !== 'object') {
    return { manifest: null, error: '清单不是 JSON 对象' };
  }
  const input = raw as Record<string, unknown>;
  if (input.schema !== 1) {
    return { manifest: null, error: '不支持的清单版本（schema 需为 1）' };
  }
  if (!Array.isArray(input.items)) {
    return { manifest: null, error: '清单缺少 items 数组' };
  }
  const items: PerkItem[] = [];
  const seen = new Set<string>();
  for (const entry of input.items) {
    const item = normalizeItem(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return {
    manifest: {
      schema: 1,
      updatedAt: str(input.updatedAt, 64) || new Date().toISOString(),
      items
    },
    error: ''
  };
}

export function parseManifestText(text: string): NormalizeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { manifest: null, error: '清单不是合法 JSON' };
  }
  return normalizeManifest(parsed);
}

export type PerkStatus = 'active' | 'urgent' | 'expired' | 'unknown';

export interface PerkTime {
  status: PerkStatus;
  /** 毫秒时间戳；无 expireAt 为 0。 */
  expireAt: number;
  /** 剩余毫秒；已过期或未知为 0。 */
  remainingMs: number;
  /** 是否在提醒窗口内（剩余 <= urgentHours）。 */
  urgent: boolean;
}

/**
 * 计算福利的时效状态。时间比较统一用绝对时间戳，展示时再按北京时间格式化，
 * 与设备所在时区无关。
 */
export function computeTime(item: Pick<PerkItem, 'expireAt' | 'urgentHours'>, now: number): PerkTime {
  const expireAt = item.expireAt ? Date.parse(item.expireAt) : 0;
  if (!Number.isFinite(expireAt) || expireAt <= 0) {
    return { status: 'unknown', expireAt: 0, remainingMs: 0, urgent: false };
  }
  const remainingMs = expireAt - now;
  if (remainingMs <= 0) {
    return { status: 'expired', expireAt, remainingMs: 0, urgent: false };
  }
  const urgent = remainingMs <= item.urgentHours * 3600 * 1000;
  return { status: urgent ? 'urgent' : 'active', expireAt, remainingMs, urgent };
}

function pad2(value: number): string {
  return value < 10 ? '0' + value : String(value);
}

/** 按北京时间（UTC+8）格式化绝对时间戳，如 `12-22 02:00`。 */
export function formatBeijing(ms: number, withYear = false): string {
  const date = new Date(ms + 8 * 3600 * 1000);
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hour = pad2(date.getUTCHours());
  const minute = pad2(date.getUTCMinutes());
  if (withYear) return `${date.getUTCFullYear()}-${month}-${day} ${hour}:${minute}`;
  return `${month}-${day} ${hour}:${minute}`;
}

/** 北京时间当天序号，用于判断「今日 / 明日」。 */
export function beijingDayIndex(ms: number): number {
  return Math.floor((ms + 8 * 3600 * 1000) / 86400000);
}

/** 剩余时长的简短中文描述；已过期或未知返回空串。 */
export function formatRemaining(remainingMs: number): string {
  if (remainingMs <= 0) return '';
  const totalMinutes = Math.ceil(remainingMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  return `${Math.max(1, minutes)} 分钟`;
}

/**
 * 到期徽标文案：
 * - 无截止时间：`长期`；
 * - 超过 24h：`剩余 X 天 Y 小时`；
 * - 24h 内：`今日 HH:mm 截止` / `明日 HH:mm 截止`（北京时间）；
 * - 已过期：`已结束`。
 */
export function badgeText(time: PerkTime, now: number): string {
  if (time.status === 'unknown') return '长期';
  if (time.status === 'expired') return '已结束';
  if (time.status === 'urgent') {
    const hhmm = formatBeijing(time.expireAt).slice(-5);
    const dayDiff = beijingDayIndex(time.expireAt) - beijingDayIndex(now);
    return `${dayDiff <= 0 ? '今日' : '明日'} ${hhmm} 截止`;
  }
  return `剩余 ${formatRemaining(time.remainingMs)}`;
}

/** 写入缓存前的有效性检查；读取损坏缓存时按无缓存处理。 */
export function parseCache(text: string): PerkCache | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const input = parsed as Record<string, unknown>;
  const manifest = normalizeManifest(input.manifest).manifest;
  if (!manifest) return null;
  const fetchedAt = typeof input.fetchedAt === 'number' && Number.isFinite(input.fetchedAt)
    ? input.fetchedAt
    : 0;
  return { manifest, fetchedAt, source: str(input.source, 2048) };
}
