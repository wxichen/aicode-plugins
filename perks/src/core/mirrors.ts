/**
 * 远程清单镜像优选。
 *
 * 清单放 GitHub raw；直连 raw.githubusercontent.com 在部分网络不可达，所以走 GitHub 代理。
 * 镜像列表与测速来自 https://git.hiwiki.org/data/mirror-speeds.json（git.hiwiki.org 公开数据），
 * 取其中 status 为 ok 的条目，按速度降序选前若干个。镜像属于第三方，按「不可信」处理：
 * 只接受 https、只按 base + 完整原始 URL 透传的拼接形式、每个请求短超时、失败即换下一个，
 * 全部失败时回退到内置的静态候选。
 */
import type { HttpLike } from './store';

export const RAW_MANIFEST =
  'https://raw.githubusercontent.com/wxichen/aicode-plugins/main/perks/manifest.json';

/** 镜像测速列表地址。 */
export const MIRROR_LIST_URL = 'https://git.hiwiki.org/data/mirror-speeds.json';

/** 静态回退候选：测速列表不可用、或优选镜像全失败时按顺序尝试。 */
export const STATIC_MIRRORS: string[] = [
  'https://gh-proxy.com/',
  'https://ghproxy.imciel.com/'
];

/** 单次镜像请求超时（秒）。镜像只是加速手段，慢就换下一个。 */
export const MIRROR_TIMEOUT_SECONDS = 8;

/** 最多尝试多少个优选镜像：排序靠前的几个已经覆盖，避免网络差时逐个拖满超时。 */
export const MAX_MANIFEST_MIRRORS = 4;

export interface MirrorEntry {
  key: string;
  base: string;
  speed: number;
  latency: number;
}

/** 解析镜像列表：只取 status 为 ok、https、base 合法的条目，按速度降序。 */
export function parseMirrors(raw: unknown): MirrorEntry[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as Record<string, unknown>).mirrors;
  if (!Array.isArray(list)) return [];
  const out: MirrorEntry[] = [];
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    if (item.status !== 'ok') continue;
    const base = typeof item.base === 'string' ? item.base.trim() : '';
    if (!base.startsWith('https://')) continue;
    const key = typeof item.key === 'string' && item.key.trim() ? item.key.trim() : base;
    const speed = typeof item.speed === 'number' && Number.isFinite(item.speed) ? item.speed : 0;
    const latency = typeof item.latency === 'number' && Number.isFinite(item.latency) ? item.latency : 9999;
    out.push({ key, base: base.endsWith('/') ? base : base + '/', speed, latency });
  }
  out.sort((a, b) => (b.speed !== a.speed ? b.speed - a.speed : a.latency - b.latency));
  return out;
}

/**
 * 拉镜像测速列表，返回按速度排好序的代理 base（例如 `https://gh-proxy.com/`）。
 * 列表过大或超时都返回空数组，由调用方回退静态候选。
 */
export async function loadMirrorBases(http: HttpLike): Promise<string[]> {
  try {
    const response = await http.request({
      url: MIRROR_LIST_URL,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeout: 8
    });
    if (response.status < 200 || response.status >= 300) return [];
    const parsed = parseMirrors(JSON.parse(response.body));
    return parsed.slice(0, MAX_MANIFEST_MIRRORS).map((mirror) => mirror.base);
  } catch {
    return [];
  }
}

/**
 * 清单的所有候选地址：先原始 raw（官网源，最可信，用来核实是不是最新），
 * 再优选的代理，最后静态回退候选；去重，顺序即尝试顺序。
 * 直连 raw 在部分网络不可达，失败就换镜像。
 *
 * cacheBust 会作为查询参数加在每个候选上：部分第三方镜像/CDN 会长期缓存旧文件
 * （曾遇到某个镜像返回几天前的清单），带时间戳能让它回源。
 */
export function manifestCandidates(mirrorBases: string[], cacheBust: string | number = Date.now()): string[] {
  const suffix = `?t=${encodeURIComponent(String(cacheBust))}`;
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (base: string): void => {
    const url = base + RAW_MANIFEST + suffix;
    if (seen.has(url)) return;
    seen.add(url);
    out.push(url);
  };
  add('');
  for (const base of mirrorBases) add(base);
  for (const base of STATIC_MIRRORS) add(base);
  return out;
}
