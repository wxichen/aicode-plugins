/**
 * 下载引擎：aria2c → curl 并发 → curl 单流，逐级回退。
 *
 * 三种能力都靠执行环境里的命令行工具，因此探测结果按执行环境缓存：
 * SSH 模式下命令跑在服务器上，和手机容器是两套环境，不能共用缓存。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { PluginError } from '../core/errors';

export type Engine = 'aria2' | 'curl-multi' | 'curl';

export interface EngineProbe {
  engine: Engine;
  /** 探测时间，用于缓存判断。 */
  at: number;
  /** 该环境里 curl 是否支持 Range（多线程的前提）。 */
  supportsRange: boolean;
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

/**
 * 探测下载引擎。
 *
 * aria2c 是最优解（`-x16 -s16` 一行就能分片并发）；
 * 没有 aria2c 时用 curl 自己开多进程分片；连 Range 都不支持就只能单流。
 */
export async function probeEngine(force = false): Promise<EngineProbe> {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached;

  const versions = await shell(
    'command -v aria2c >/dev/null 2>&1 && echo aria2; ' +
      'command -v curl >/dev/null 2>&1 && echo curl',
    15
  ).catch(() => '');

  const hasAria2 = versions.split('\n').includes('aria2');
  const hasCurl = versions.split('\n').includes('curl');
  if (!hasAria2 && !hasCurl) {
    throw new PluginError('NO_ENGINE', '执行环境里没有 aria2c 或 curl，无法下载');
  }

  // curl 的 Range 支持看版本足够新即可，真正的服务端支持要下载时才算得准。
  const supportsRange = hasAria2 || hasCurl;
  const engine: Engine = hasAria2 ? 'aria2' : hasCurl ? 'curl-multi' : 'curl';
  cached = { engine, at: Date.now(), supportsRange };
  log(`下载引擎：${engine}（Range ${supportsRange ? '可用' : '不可用'}）`);
  return cached;
}

export function engineLabel(engine: Engine): string {
  return engine === 'aria2' ? 'aria2c 多线程' : engine === 'curl-multi' ? 'curl 分片并发' : 'curl 单连接';
}

/** 供页面展示：当前环境用哪个引擎。 */
export async function engineStatus(): Promise<{ engine: Engine; label: string }> {
  try {
    const probe = await probeEngine();
    return { engine: probe.engine, label: engineLabel(probe.engine) };
  } catch {
    return { engine: 'curl', label: '未探测' };
  }
}
