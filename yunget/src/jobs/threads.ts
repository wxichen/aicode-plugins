/**
 * 下载并发线程数的策略。
 *
 * 规则参考 YunGet 的 `internal/policy/policy.go`：每个网盘有一个「安全上限」，
 * 目的是降低触发平台风控（429/503、账号限速）的概率，而不是追求最高速度。
 * 用户可以在安全上限内自己调，也可以在单个平台上覆盖。
 *
 * 关键限制：aria2 的 `--max-connection-per-server` 官方硬上限是 16。
 * 所以平台上限即使写 32，最终也只有 16 条连接真正生效——
 * 这一点必须在界面上说明，否则用户会以为调高了就该更快。
 */

import type { Platform } from '../core/link';

/** aria2 单服务器连接数的硬上限。 */
export const ARIA2_MAX_PER_SERVER = 16;

/**
 * gopeed 的并发上限。
 *
 * 实测（60MB 文件 + 慢速服务器，重复可现）：
 * -C 16 → 16，-C 32 → 32，-C 64 → 35，-C 128 → 35。
 * 也就是说超过 35 就不再增加，所以不必向用户开放更大值。
 */
export const GOPEED_MAX_CONNECTIONS = 35;

/** 用户可设置的上限，按引擎决定：aria2 16、gopeed 35。 */
export function maxConfigurableFor(engine: 'aria2' | 'gopeed' | 'curl'): number {
  if (engine === 'aria2') return ARIA2_MAX_PER_SERVER;
  if (engine === 'gopeed') return GOPEED_MAX_CONNECTIONS;
  return 1;
}

/** 默认取最保守的上限；具体引擎的上限用 maxConfigurableFor()。 */
export const MAX_CONFIGURABLE = ARIA2_MAX_PER_SERVER;

/** 默认值，与 YunGet 的 GlobalThreads 一致。 */
export const DEFAULT_THREADS = 16;

/**
 * 各平台的安全上限（风控视角，不是引擎能力）。
 *
 * 数值来源 YunGet `policy.go` 的 `ManagedProviders`：百度 4、迅雷 8 风控最严；
 * UC/115 16（115 还另有直链 c= 硬限制）；其余 32。
 *
 * 注意：这里的 32 不是「能跑 32 条」——aria2 自己会在 16 截断。
 * 这里表达的是「平台能容忍多少并发」，引擎能力由 connectionCapFor() 管。
 * 两层分开才能让 gopeed 在某些平台用上 >16 的连接。
 */
export const PLATFORM_SAFE_CAP: Partial<Record<Platform, number>> = {
  baidu: 4,
  xunlei: 8,
  uc: 16,
  pan115: 16,
  quark: 32,
  pan123: 32,
  c139: 32,
  guangya: 32,
  lanzou: 32,
  ilanzou: 32
};

/**
 * 风控严格的平台：失败次数越多，并发要降得越狠。
 * 其余平台失败不降档，避免偶发错误把速度永久压低。
 */
const STRICT_THROTTLE: Platform[] = ['baidu', 'xunlei', 'uc', 'pan115'];

export function isStrictThrottle(platform: Platform): boolean {
  return STRICT_THROTTLE.includes(platform);
}

export function safeCapOf(platform: Platform): number {
  // 未列出的平台按引擎能力上限处理，而不是硬写的 16。
  return PLATFORM_SAFE_CAP[platform] ?? ARIA2_MAX_PER_SERVER;
}

export interface ThreadSettings {
  /** 全局线程数，作为各平台的基准值。 */
  globalThreads: number;
  /** 按平台覆盖；键不存在表示跟随全局值。 */
  threadsByPlatform?: Partial<Record<Platform, number>>;
}

export interface ResolveInput {
  platform: Platform;
  settings: ThreadSettings;
  /** 下载直链，115 会从中读 CDN 允许的并发上限。 */
  url?: string;
  /** 该任务已经失败的次数，用于降档。 */
  failures?: number;
  /** 实际使用的引擎；不同引擎的上限不同。 */
  engine?: 'aria2' | 'gopeed' | 'curl';
}

export interface ResolvedThreads {
  /** 最终给 aria2 用的连接数。 */
  connections: number;
  /** 决策来源，便于界面与日志解释「为什么是这个数」。 */
  source: 'platform-override' | 'global' | 'safe-cap' | 'url-cap' | 'throttled';
  /** 若因安全上限或 URL 限制被压低，这里是限制前的值。 */
  cappedFrom?: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * 115 直链的 `c=<N>` 参数标明 CDN 允许的最大并发连接数，超出会直接 403。
 * 这是硬约束，优先于任何用户设置。
 */
export function pan115UrlCap(rawUrl: string | undefined): number {
  if (!rawUrl) return 0;
  try {
    const value = new URL(rawUrl).searchParams.get('c');
    if (!value) return 0;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/**
 * 算出这次下载实际该用多少条连接。
 *
 * 优先级：平台覆盖值 → 全局值 → 平台安全上限 → 115 URL 上限 → 失败降档。
 * 安全上限只做「向下压」，用户调低不会被抬回去。
 */
export function resolveThreads(input: ResolveInput): ResolvedThreads {
  const { platform, settings, url, failures = 0 } = input;
  const override = settings.threadsByPlatform?.[platform];
  const hasOverride = typeof override === 'number' && override > 0;

  const base = clamp(
    hasOverride ? override : settings.globalThreads || DEFAULT_THREADS,
    1,
    // 上限跟着引擎走：aria2 最多 16，gopeed 实测能到 35。
    maxConfigurableFor(input.engine ?? 'aria2')
  );
  let resolved = base;
  let source: ResolvedThreads['source'] = hasOverride ? 'platform-override' : 'global';
  let cappedFrom: number | undefined;

  // 平台安全上限：只在用户设置高于它时下压。
  const safeCap = safeCapOf(platform);
  if (safeCap < resolved) {
    cappedFrom = resolved;
    resolved = safeCap;
    source = 'safe-cap';
  }

  // 115 的 URL 并发上限是硬的，超出会 403。
  if (platform === 'pan115') {
    const urlCap = pan115UrlCap(url);
    if (urlCap > 0 && urlCap < resolved) {
      cappedFrom = resolved;
      resolved = urlCap;
      source = 'url-cap';
    }
  }

  // 严格限流平台：每失败一次降一半，最多降三次，保底 1 条。
  if (isStrictThrottle(platform) && failures > 0) {
    const shift = Math.min(failures, 3);
    const throttled = Math.max(1, resolved >> shift);
    if (throttled < resolved) {
      cappedFrom = resolved;
      resolved = throttled;
      source = 'throttled';
    }
  }

  return { connections: resolved, source, cappedFrom };
}

/**
 * 某个引擎真正能用到的并发上限。
 *
 * aria2 被单服务器 16 条限制卡住；gopeed 实测能到 35。
 * 设置值仍然只允许到 16（跨引擎统一），但 gopeed 可以在平台上限内用满 35。
 */
export function connectionCapFor(engine: 'aria2' | 'gopeed' | 'curl'): number {
  if (engine === 'aria2') return ARIA2_MAX_PER_SERVER;
  if (engine === 'gopeed') return GOPEED_MAX_CONNECTIONS;
  return 1;
}

export function describeThreads(platform: Platform, connections: number): string {
  const cap = safeCapOf(platform);
  if (connections >= cap) {
    return `${connections} 线程（已达到本平台建议上限 ${cap}）`;
  }
  return `${connections} 线程（本平台建议上限 ${cap}）`;
}

/** 界面提示：是否需要提醒用户调得过高。必须传入引擎，因为两个引擎的上限不同。 */
export function threadWarning(threads: number, engine: 'aria2' | 'gopeed' | 'curl' = 'aria2'): string {
  const cap = connectionCapFor(engine);
  if (engine === 'curl') {
    return 'curl 不分片并发，无论设多少都只用 1 条连接。';
  }
  if (engine === 'aria2') {
    if (threads > ARIA2_MAX_PER_SERVER) {
      return `aria2 对单个服务器最多只用 ${ARIA2_MAX_PER_SERVER} 条连接，超出部分不会生效。`;
    }
    if (threads >= ARIA2_MAX_PER_SERVER) {
      return '已到 aria2 单服务器上限。并发过高时部分平台会限速或直接拒绝，速度不一定更快。';
    }
    return '';
  }
  // gopeed
  if (threads > cap) {
    return `gopeed 实测最多约 ${cap} 条连接，超出部分不会生效。`;
  }
  return '';
}
