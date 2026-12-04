/**
 * 下载引擎探测与选择。
 *
 * 支持三种引擎，按用途和能力分工：
 * - `aria2`：首选。支持自定义请求头、并发分片。网盘直链基本都要它。
 * - `gopeed`：可选。它的 CLI 不支持自定义请求头，因此只能用于不需要认证头的直链。
 * - `curl`：兜底。单连接，任何环境基本都有。
 *
 * 探测结果按执行环境缓存：SSH 模式下命令跑在服务器上，和手机容器是两套环境，不能共用缓存。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { PluginError } from '../core/errors';

export type Engine = 'aria2' | 'gopeed' | 'curl';

/** 用户可选的引擎；`auto` 表示按 aria2 → gopeed → curl 的顺序自动挑。 */
export type EngineChoice = 'auto' | Engine;

export interface EngineProbe {
  /** 实际会用的引擎。 */
  engine: Engine;
  /** 该环境里装了哪些引擎（顺序固定）。 */
  available: Engine[];
  at: number;
}

let cached: EngineProbe | null = null;

/** 探测结果缓存时长：同一环境内不必每次下载都探一遍。 */
const CACHE_MS = 5 * 60 * 1000;

async function shell(command: string, timeout = 20): Promise<string> {
  const result = await hostCall<{ output: string; exitCode: number | null }>('host.bash', {
    command,
    timeout
  });
  return result.exitCode === 0 ? result.output.trim() : '';
}

/** 一次命令问清楚三个工具在不在，避免三次往返。 */
export async function detectAvailable(): Promise<Engine[]> {
  const output = await shell(
    'for c in aria2c gopeed curl; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done',
    15
  ).catch(() => '');
  const found = output.split('\n').map((line) => line.trim());
  const available: Engine[] = [];
  // 顺序即优先级，不要按 found 的顺序。
  if (found.includes('aria2c')) available.push('aria2');
  if (found.includes('gopeed')) available.push('gopeed');
  if (found.includes('curl')) available.push('curl');
  return available;
}

/**
 * 选引擎。
 *
 * 用户指定了具体引擎时优先尊重，但引擎没装就明确报错，不要静默换成别的——
 * 用户以为在用 aria2、实际跑了单连接 curl，是最容易引起困惑的情况。
 */
export function pickEngine(choice: EngineChoice, available: Engine[]): Engine {
  if (available.length === 0) {
    throw new PluginError('NO_ENGINE', '执行环境里没有 aria2c、gopeed 或 curl，无法下载');
  }
  if (choice === 'auto') {
    return available[0];
  }
  if (!available.includes(choice)) {
    throw new PluginError(
      'ENGINE_UNAVAILABLE',
      `执行环境里没有 ${engineBinary(choice)}，请先安装或改用自动选择`
    );
  }
  return choice;
}

/**
 * gopeed CLI 不支持自定义请求头，而网盘直链通常需要 Referer/UA/Cookie。
 * 有这些头时必须绕开 gopeed，否则会直接 403。
 */
export function gopeedCanHandle(headers: Record<string, string>): boolean {
  const meaningful = Object.keys(headers).filter(
    (key) => key.trim() !== '' && headers[key].trim() !== ''
  );
  return meaningful.length === 0;
}

/** gopeed 的并发能力与 aria2 不同：它没有单服务器上限，但受平台风控约束。 */
export function engineBinary(engine: Engine): string {
  return engine === 'aria2' ? 'aria2c' : engine === 'gopeed' ? 'gopeed' : 'curl';
}

export function engineLabel(engine: Engine): string {
  if (engine === 'aria2') return 'aria2c 多线程';
  if (engine === 'gopeed') return 'gopeed 多连接';
  return 'curl 单连接';
}

export interface ProbeOptions {
  choice?: EngineChoice;
  /** 本次下载要带的请求头，用于判断 gopeed 是否可用。 */
  headers?: Record<string, string>;
  force?: boolean;
}

export interface EngineResolution {
  engine: Engine;
  available: Engine[];
  /** 用户选了某个引擎但被跳过的原因，供界面与日志解释。 */
  skipped: string;
}

/**
 * 决定本次用的引擎。
 *
 * 除了「选哪个」还要处理两个现实问题：
 * 1. 指定了 gopeed 但这单需要请求头 —— 必须让给 aria2/curl；
 * 2. 指定了没装的引擎 —— 报错而不是悄悄降级。
 */
export async function resolveEngine(options: ProbeOptions = {}): Promise<EngineResolution> {
  const choice = options.choice ?? 'auto';
  /** 已设置的具体引擎现在不可用时，回退到自动，而不是让每单都失败。 */
  const usableChoice = (available: Engine[]): EngineChoice =>
    choice === 'auto' || available.includes(choice) ? choice : 'auto';

  if (!options.force && cached && Date.now() - cached.at < CACHE_MS) {
    const picked = pickEngine(usableChoice(cached.available), cached.available);
    const guarded = guardGopeed(picked, cached.available, options.headers);
    if (usableChoice(cached.available) !== choice) {
      guarded.skipped = `已设置的 ${engineBinary(choice as Engine)} 现在不可用，本次改用 ${engineBinary(picked)}`;
    }
    return guarded;
  }

  const available = await detectAvailable();
  const engine = pickEngine(usableChoice(available), available);
  cached = { engine, available, at: Date.now() };
  log(`下载引擎探测：可用 ${available.join('/') || '无'}，选择 ${engine}`);
  const guarded = guardGopeed(engine, available, options.headers);
  if (usableChoice(available) !== choice) {
    guarded.skipped = `已设置的 ${engineBinary(choice as Engine)} 现在不可用，本次改用 ${engineBinary(engine)}`;
  }
  return guarded;
}

function guardGopeed(
  engine: Engine,
  available: Engine[],
  headers?: Record<string, string>
): EngineResolution {
  if (engine !== 'gopeed' || gopeedCanHandle(headers ?? {})) {
    return { engine, available, skipped: '' };
  }
  // gopeed 不支持请求头，这单必须换引擎。
  const fallback = available.find((item) => item !== 'gopeed');
  if (!fallback) {
    throw new PluginError(
      'ENGINE_UNAVAILABLE',
      '这单需要自定义请求头，但环境里只有 gopeed（它不支持请求头）。请安装 aria2c 或 curl'
    );
  }
  return {
    engine: fallback,
    available,
    skipped: `gopeed 不支持自定义请求头，本单改用 ${engineBinary(fallback)}`
  };
}

/** 兼容旧调用点：只要最终引擎。 */
export async function probeEngine(force = false): Promise<EngineProbe> {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached;
  const available = await detectAvailable();
  const engine = pickEngine('auto', available);
  cached = { engine, available, at: Date.now() };
  return cached;
}

export interface EngineStatusItem {
  engine: Engine;
  label: string;
  available: boolean;
  /** 该引擎的能力限制说明，供界面展示。 */
  note: string;
}

/** 供页面展示：装了哪些引擎、当前用哪个、各自限制是什么。 */
export async function engineStatus(choice: EngineChoice = 'auto'): Promise<{
  engine: Engine;
  label: string;
  choice: EngineChoice;
  available: Engine[];
  items: EngineStatusItem[];
  suggestAria2: boolean;
  error: string;
}> {
  try {
    const available = await detectAvailable();
    const picked = pickEngine(choice, available);
    cached = { engine: picked, available, at: Date.now() };
    const items: EngineStatusItem[] = [
      {
        engine: 'aria2',
        label: engineLabel('aria2'),
        available: available.includes('aria2'),
        note: '支持自定义请求头与并发分片，网盘直链首选'
      },
      {
        engine: 'gopeed',
        label: engineLabel('gopeed'),
        available: available.includes('gopeed'),
        note: '不支持自定义请求头，只能下载无需认证的直链'
      },
      {
        engine: 'curl',
        label: engineLabel('curl'),
        available: available.includes('curl'),
        note: '单连接，任何环境基本都有，作为兜底'
      }
    ];
    return {
      engine: picked,
      label: engineLabel(picked),
      choice,
      available,
      items,
      suggestAria2: !available.includes('aria2'),
      error: ''
    };
  } catch (error) {
    return {
      engine: 'curl',
      label: '未探测到下载工具',
      choice,
      available: [],
      items: [],
      suggestAria2: true,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
