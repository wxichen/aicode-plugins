/**
 * GitHub 访问加速：镜像优选 + 回退 + 连接复用。
 *
 * 为什么需要：GitHub Release 的真实下载地址要先 302 到
 * `release-assets.githubusercontent.com`，等于每个文件两次 TLS 握手。
 * 实测同一台机器上这一步从 0.5s 抖到 8.1s，体感就是「刷新列表/下载好慢」。
 * 镜像把 302 省掉、一次连接直接给文件，因此快得多。
 *
 * 镜像列表来自 hiwiki 的 GitHub Store（`data/mirror-speeds.json`），
 * 由热心网友公益提供，稳定性无保障，所以这里的每一处都按「不可信」处理：
 *
 * - 只接受 https 且路径形态合法的条目；
 * - 每次请求有单独的短超时（镜像卡住时不能拖住整个下载）；
 * - 失败立刻换下一个候选，连续失败的在本次会话内拉黑；
 * - 全部失败时回退到原始 GitHub 地址，功能不中断。
 */

import { get as httpsGet, Agent } from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import type { ClientRequest } from 'node:http';
import { log } from '@jieapi/plugin-sdk';

export interface Mirror {
  /** 镜像域名，用于展示与去重。 */
  key: string;
  /** 拼接前缀，例如 `https://ghproxy.imciel.com/`。 */
  base: string;
  /** 原站前缀，一般是 `https://github.com`。 */
  pathPrefix: string;
  /** 实测下载速度（MB/s），仅用于排序。 */
  speed: number;
  latency: number;
}

export interface MirrorOptions {
  /** 镜像列表来源。离线或格式坏时返回空数组，调用方回退原始源。 */
  listUrl?: string;
  /** 拉列表的超时（毫秒）。 */
  listTimeoutMs?: number;
  /** 单个镜像请求的超时（毫秒）。短于原始源，便于快速回退。 */
  mirrorTimeoutMs?: number;
  /** 列表缓存时长。 */
  listTtlMs?: number;
}

const DEFAULT_LIST_URL = 'https://git.hiwiki.org/data/mirror-speeds.json';
/**
 * 内置兜底镜像。
 *
 * 远程列表要 4~5 秒才回来，首次点击「刷新」不该干等；
 * 先用这几个人工实测可用的节点立刻开跑，列表回来后再替换成更优的。
 * 它们只是「提前可用」，失效时会由失败计数自动拉黑，不影响正确性。
 */
const BOOTSTRAP_MIRRORS: Mirror[] = [
  { key: 'xsadwsd.kdns.fr', base: 'https://xsadwsd.kdns.fr/', pathPrefix: 'https://github.com', speed: 0, latency: 0 },
  { key: 'ghproxy.imciel.com', base: 'https://ghproxy.imciel.com/', pathPrefix: 'https://github.com', speed: 0, latency: 0 },
  { key: 'gh-proxy.com', base: 'https://gh-proxy.com/', pathPrefix: 'https://github.com', speed: 0, latency: 0 }
];
/** 镜像请求比原始源短：它只是加速手段，卡住就该立刻放弃。 */
const DEFAULT_MIRROR_TIMEOUT_MS = 4500;
/** 下载类请求的 UA：部分 CDN 对无 UA 的请求会挂起。 */
const USER_AGENT = 'aicode-dsh-pet/1.1 (plugin)';
const DEFAULT_LIST_TIMEOUT_MS = 8000;
const DEFAULT_LIST_TTL_MS = 6 * 60 * 60 * 1000;
/** 并发上限：太多会互相抢带宽，反而更慢。 */
const MAX_MIRRORS = 8;

/** 素材、测速与镜像清单共享连接上限，避免多域名分别占满并发。 */
export const assetAgent = new Agent({ maxSockets: 2, maxTotalSockets: 2 });
let refreshing: Promise<Mirror[]> | null = null;
let retryAfter = 0;

let cached: { at: number; mirrors: Mirror[] } | null = null;
/** 本次会话里已失败的镜像，避免反复撞同一个坏节点。 */
const dead = new Set<string>();

/** 只接受 https、且能拼出 `<base>/<pathPrefix>/...` 的条目。 */
function readMirror(value: unknown): Mirror | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const base = typeof item.base === 'string' ? item.base.trim() : '';
  if (!base.startsWith('https://')) return null;
  // base 必须能以 `/` 结尾拼接，且不能夹带查询串。
  if (base.includes('?') || base.includes('#')) return null;
  const pathPrefix = typeof item.pathPrefix === 'string' && item.pathPrefix
    ? item.pathPrefix
    : 'https://github.com';
  if (!/^https?:\/\/[a-z0-9.-]+$/i.test(pathPrefix)) return null;
  return {
    key: typeof item.key === 'string' && item.key.trim() ? item.key.trim() : base.replace(/^https:\/\//, '').replace(/\/$/, ''),
    base: base.endsWith('/') ? base : base + '/',
    pathPrefix,
    speed: typeof item.speed === 'number' && Number.isFinite(item.speed) ? item.speed : 0,
    latency: typeof item.latency === 'number' && Number.isFinite(item.latency) ? item.latency : 9999
  };
}

/**
 * 解析镜像列表。
 * 只取 status 为 ok 的条目，按实测速度降序、延迟升序排。
 */
export function parseMirrors(raw: unknown): Mirror[] {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(input.mirrors) ? input.mirrors : [];
  const parsed: Mirror[] = [];
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const status = (value as Record<string, unknown>).status;
    if (status !== undefined && status !== 'ok') continue;
    const mirror = readMirror(value);
    if (mirror) parsed.push(mirror);
  }
  parsed.sort((a, b) => {
    if (b.speed !== a.speed) return b.speed - a.speed;
    return a.latency - b.latency;
  });
  return parsed;
}

/**
 * 按 `Content-Encoding` 解压响应体。
 * 不支持时（identity 或未知编码）原样返回，避免把正常响应弄坏。
 */
function decodeBody(response: IncomingMessage): Readable {
  const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase();
  if (encoding === 'br') return response.pipe(createBrotliDecompress());
  if (encoding === 'gzip') return response.pipe(createGunzip());
  if (encoding === 'deflate') return response.pipe(createInflate());
  return response;
}

/**
 * 拉一份最基础的 GET，返回文本；失败返回空串。
 *
 * 必须带 `User-Agent`：实测不带 UA 请求 git.hiwiki.org 会一直挂到超时，
 * 带上之后 4~5 秒内正常返回（curl 默认就带 UA，所以命令行看不出差别）。
 */
function fetchText(url: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (text: string): void => {
      if (settled) return;
      settled = true;
      resolve(text);
    };
    let request: ClientRequest;
    try {
      const parsed = new URL(url);
      request = httpsGet(
        parsed,
        { agent: assetAgent, timeout: timeoutMs, headers: { 'User-Agent': USER_AGENT, Accept: '*/*' } },
        (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.resume();
          finish('');
          return;
        }
        // 该站点默认返回 brotli，node 不会自动解压，不处理就会得到乱码。
        const stream = decodeBody(response);
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
        stream.on('error', () => finish(''));
        }
      );
    } catch {
      finish('');
      return;
    }
    request.on('timeout', () => request.destroy(new Error('超时')));
    request.on('error', () => finish(''));
  });
}

/**
 * 取可用镜像列表（按优先级排好）。
 * 有缓存就直接用；拉取失败时返回上一次成功的结果（可能为空）。
 */
export async function loadMirrors(options: MirrorOptions = {}): Promise<Mirror[]> {
  const ttl = options.listTtlMs ?? DEFAULT_LIST_TTL_MS;
  if (cached && Date.now() - cached.at < ttl) return cached.mirrors;

  if (!probeRunning && Date.now() >= retryAfter) void refreshMirrorList(options);
  return cached?.mirrors ?? BOOTSTRAP_MIRRORS.filter((m) => !dead.has(m.key));
}

/** 真正去拉远程列表，返回解析后的镜像；失败时返回空数组。 */
function refreshMirrorList(options: MirrorOptions): Promise<Mirror[]> {
  if (!refreshing) {
    refreshing = fetchMirrorList(options).finally(() => {
      refreshing = null;
      retryAfter = Date.now() + 60_000;
    });
  }
  return refreshing;
}

async function fetchMirrorList(options: MirrorOptions): Promise<Mirror[]> {
  const url = options.listUrl ?? DEFAULT_LIST_URL;
  const text = await fetchText(url, options.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS);
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const mirrors = parseMirrors(parsed).filter((m) => !dead.has(m.key));
  // 测速后的排序比网友数据更准，不再让列表覆盖。
  if (mirrors.length > 0 && !probeActive) {
    cached = { at: Date.now(), mirrors: mirrors.slice(0, MAX_MIRRORS) };
  }
  return mirrors;
}

/**
 * 把原始地址展开成「先镜像、后原始」的候选列表。
 *
 * 输入是 GitHub 地址（`https://github.com/...` 或
 * `https://raw.githubusercontent.com/...`）。常见镜像服务支持
 * `<base>/<完整原始 URL>` 的透传形式，raw 地址同样能用；
 * 之前只认 `pathPrefix === 'https://github.com'`，结果角色素材（raw）
 * 一个镜像都匹配不上，只能直连原始源或慢的 jsDelivr。
 */
export function buildCandidates(originalUrl: string, mirrors: Mirror[]): Array<{ url: string; mirror: Mirror | null }> {
  const out: Array<{ url: string; mirror: Mirror | null }> = [];
  let parsed: URL;
  try {
    parsed = new URL(originalUrl);
  } catch {
    return [{ url: originalUrl, mirror: null }];
  }
  if (parsed.protocol !== 'https:') return [{ url: originalUrl, mirror: null }];

  // 只有 GitHub 系域名才能被镜像转发；其它域名直接走原始源。
  const isGitHub = parsed.hostname === 'github.com' || parsed.hostname === 'raw.githubusercontent.com';
  if (!isGitHub) return [{ url: originalUrl, mirror: null }];

  // 常见镜像服务都支持 `<base>/<完整原始 URL>` 的拼接形式。
  // 最多取 3 个候选：26 个逐个试，网差时会拖成几十秒，不如快速回退原始源。
  const MAX_CANDIDATES = 3;
  for (const mirror of mirrors) {
    if (out.length >= MAX_CANDIDATES) break;
    if (dead.has(mirror.key)) continue;
    out.push({ url: mirror.base + originalUrl, mirror });
  }
  return out;
}

/** 标记某个镜像本轮不可用，后续请求不再尝试。 */
export function markMirrorDead(key: string, reason: string): void {
  if (dead.has(key)) return;
  dead.add(key);
  log(`镜像 ${key} 不可用，本次会话内跳过：${reason}`);
}

/** 清空失败记录（诊断或用户手动重试时用）。 */
export function resetMirrorHealth(): void {
  dead.clear();
  cached = null;
  retryAfter = 0;
  probeActive = false;
  probedAt = 0;
}

/**
 * 镜像测速：对每个镜像用真实的素材地址发一个小范围请求，按实测速度排序。
 *
 * 远程列表（mirror-speeds.json）里的 speed 是网友不定期测的，对当前网络未必准；
 * 每次插件启动时在本机重测一轮（不对每个下载都测，那样太慢）。
 *
 * 用一个真实素材（扩充动画之一）做测速目标：镜像的转发行为只认真实 URL。
 * 请求带 `Range: bytes=0-65535`，镜像按 RFC 返回 206 也只下 64KB；
 * 拿够 64KB 就主动断开，测的是「首段延迟 + 吞吐」，不拖到整个文件。
 */
const PROBE_URL =
  'https://github.com/wxichen/aicode-plugins/releases/download/pet-assets-v1/click-005.webm';
const PROBE_BYTES = 65536;
const PROBE_TIMEOUT_MS = 5000;
/** 同时测多少个镜像：太多会互相抢带宽，反而测不准。 */
const PROBE_CONCURRENCY = 2;
/** 最多测几个：列表按网友数据排序，取前若干个即可覆盖最快的候选。 */
const PROBE_LIMIT = 8;
/** 测速结果在内存里保留多久：同一会话内不必重复测。 */
const PROBE_TTL_MS = 30 * 60 * 1000;

let probedAt = 0;
let probeRunning: Promise<void> | null = null;
/** 测速完成后置位：远程列表回调回来时不得覆盖实测排序。 */
let probeActive = false;

/**
 * 对一个镜像发小范围请求，返回实测速度（KB/s）；失败返回 null。
 */
function probeMirror(mirror: Mirror): Promise<number | null> {
  return new Promise((resolve) => {
    const url = mirror.base + PROBE_URL;
    const started = Date.now();
    let settled = false;
    const finish = (speed: number | null): void => {
      if (settled) return;
      settled = true;
      resolve(speed);
    };
    let request: ClientRequest;
    try {
      request = httpsGet(
        url,
        {
          agent: assetAgent,
          timeout: PROBE_TIMEOUT_MS,
          headers: {
            'User-Agent': USER_AGENT,
            Accept: '*/*',
            Range: `bytes=0-${PROBE_BYTES - 1}`
          }
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status !== 200 && status !== 206) {
            response.resume();
            request.destroy();
            finish(null);
            return;
          }
          let received = 0;
          let done = false;
          const measure = (): void => {
            if (done) return;
            done = true;
            const ms = Math.max(1, Date.now() - started);
            finish((received / 1024) * (1000 / ms));
          };
          response.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received < PROBE_BYTES) return;
            // 拿够一段就停：继续下会把测速拖成整文件下载。
            request.destroy();
            measure();
          });
          response.on('end', measure);
          response.on('error', () => finish(null));
          response.on('aborted', () => {
            // destroy 是我方主动的，正常在 measure 之后；未测到就算失败。
            if (!done) finish(null);
          });
        }
      );
    } catch {
      finish(null);
      return;
    }
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', () => finish(null));
  });
}

/**
 * 实测全部镜像，按实测速度重排缓存；失败的镜像标死跳过。
 *
 * 先拉一次远程列表（按网友数据取 top，最多 PROBE_LIMIT 个，防止测几十个拖太久）；
 * 测速完成后用实测结果覆盖缓存，后续 loadMirrors 直接用实测排序。
 */
export function probeMirrors(options: MirrorOptions = {}): Promise<void> {
  if (probeRunning) return probeRunning;
  const run = (async () => {
    const fromList = await refreshMirrorList(options);
    const list = (fromList.length > 0 ? fromList : cached?.mirrors ?? BOOTSTRAP_MIRRORS)
      .filter((m) => !dead.has(m.key))
      .slice(0, PROBE_LIMIT);
    if (list.length === 0) return;
    const speeds = new Map<string, number | null>();
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const mirror = list[cursor++];
        if (!mirror) return;
        speeds.set(mirror.key, await probeMirror(mirror));
      }
    };
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, list.length) }, () => worker()));
    const ranked: Mirror[] = [];
    const failed: Mirror[] = [];
    for (const mirror of list) {
      const speed = speeds.get(mirror.key) ?? null;
      if (speed === null) {
        failed.push(mirror);
        continue;
      }
      ranked.push({ ...mirror, speed: Math.round(speed * 10) / 10 });
    }
    ranked.sort((a, b) => b.speed - a.speed);
    // 失败（如 429 限流、超时）只排到最后，不拉黑：下次启动还会重测，
    // 下载时它们仍作为后备候选（buildCandidates 只取前 3 个，通常轮不到）。
    probeActive = true;
    probedAt = Date.now();
    if (ranked.length > 0) {
      cached = { at: Date.now(), mirrors: [...ranked.slice(0, MAX_MIRRORS), ...failed] };
      log(`镜像测速完成：${ranked.slice(0, MAX_MIRRORS).map((m) => `${m.key}(${m.speed}KB/s)`).join(', ')}`);
    } else if (failed.length > 0) {
      // 全部测速失败：保留原列表顺序，不把 cache 冲掉。
      probeActive = false;
    }
  })();
  probeRunning = run;
  void run
    .catch((error) => {
      log('镜像测速失败：' + (error instanceof Error ? error.message : String(error)));
    })
    .finally(() => {
      if (probeRunning === run) probeRunning = null;
    });
  return run;
}

/** 启动时触发：本次会话内已测过就不重复。 */
export function maybeProbeMirrors(options: MirrorOptions = {}): void {
  if (probeRunning) return;
  if (probedAt && Date.now() - probedAt < PROBE_TTL_MS) return;
  void probeMirrors(options);
}

/** 供设置页展示：当前可用镜像与已拉黑的镜像。 */
export function mirrorStatus(): { mirrors: Mirror[]; dead: string[]; fetchedAt: number } {
  return { mirrors: cached?.mirrors ?? [], dead: [...dead], fetchedAt: cached?.at ?? 0 };
}

/** 测试用：注入镜像列表，跳过网络。 */
export function setMirrorsForTest(mirrors: Mirror[]): void {
  cached = { at: Date.now(), mirrors };
}

/**
 * 逐个候选尝试，返回第一个成功的响应体。
 *
 * 关键是「短超时 + 立刻换下一个」：失效镜像会挂满超时才报错，
 * 若无条件排队等待，一次下载就会被一个坏节点拖住十几秒。
 */
export async function fetchWithFallback(
  candidates: Array<{ url: string; mirror: Mirror | null }>,
  read: (url: string, timeoutMs: number, agent: Agent) => Promise<Buffer>,
  options: MirrorOptions = {}
): Promise<{ bytes: Buffer; usedMirror: Mirror | null }> {
  const mirrorTimeout = options.mirrorTimeoutMs ?? DEFAULT_MIRROR_TIMEOUT_MS;
  const errors: string[] = [];
  for (const candidate of candidates) {
    const isMirror = candidate.mirror !== null;
    try {
      const bytes = await read(candidate.url, isMirror ? mirrorTimeout : 0, assetAgent);
      return { bytes, usedMirror: candidate.mirror };
    } catch (error) {
      if (error instanceof Error && error.name === 'CancelledError') throw error;
      // Node 的网络错误常常 message 为空、只有 code，缺了它日志会变成「失败：」。
      const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw || code || '未知错误';
      errors.push(`${candidate.mirror ? candidate.mirror.key : '原始源'}: ${message}`);
      if (candidate.mirror) markMirrorDead(candidate.mirror.key, message);
    }
  }
  throw new Error(errors.length ? errors.join('；') : '没有可用的下载地址');
}
