/**
 * 浮层窗口管理与素材分片传输。
 *
 * 浮层页面拿不到插件数据目录，但扩充素材存在那里；因此页面用
 * `asset.request` 要，进程在这里按 480 KiB 分片（base64 后约 640 KiB，
 * 低于宿主单条消息 4 MiB 限制）推回 `assetChunk`。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { maxActionSize, normalizeCatalog, type AnimationEntry } from '../core';
import { CATALOG_JSON } from '../catalog-data';
import { PET_SURFACE, errorCode, getSettings, state, statePayload } from './store';

export const CREATE_WIDTH = 240;
export const CREATE_HEIGHT = 300;
/** 单条消息承载的原始字节；base64 膨胀后仍远低于 4 MiB。 */
export const ASSET_CHUNK_BYTES = 480 * 1024;

let overlayId: string | null = null;
let overlayPromise: Promise<string> | null = null;
let launchError = '';

export function currentOverlayId(): string | null {
  return overlayId;
}

export function lastLaunchError(): string {
  return launchError;
}

export function clearLaunchError(): void {
  launchError = '';
}

/**
 * 确认缓存的 overlayId 仍然对应一个真实窗口。
 *
 * 宿主在撤销授权、系统回收、App 重启等情况下会销毁窗口，但进程里的
 * overlayId 还在。此时再发 postMessage 只是静默失败，表现为“开关是开的，
 * 桌宠却不显示”。这里用一个轻量请求探活，失败就丢掉旧 id 重建。
 */
/** 等待页面回 pong 的唤醒器；收到即 resolve。 */
let pongWaiter: (() => void) | null = null;

/** 页面回 pong 时调用，通知探活成功。 */
export function notifyPong(): void {
  const waiter = pongWaiter;
  pongWaiter = null;
  waiter?.();
}

/**
 * 确认缓存的 overlayId 仍对应一个真实存活的窗口。
 *
 * 只判断「postMessage 不报错」是不够的：宿主对已销毁的窗口仍可能接受投递、
 * 不抛错，于是进程永远认为浮层还在，绝不重建——
 * 表现就是「关掉悬浮窗再开启，桌宠不见了，必须重启网关或进一次配置页」。
 *
 * 因此必须等页面主动回 `pet.pong`。超时未回即视为失效并丢弃 id。
 */
export async function aliveOverlayId(timeoutMs = 600): Promise<string | null> {
  if (!overlayId) return null;
  const id = overlayId;
  const alive = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      if (pongWaiter === onPong) pongWaiter = null;
      resolve(false);
    }, timeoutMs);
    const onPong = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    pongWaiter = onPong;
    void hostCall('host.overlay.postMessage', { overlayId: id, payload: { type: 'pet.ping' } }).catch(() => {
      clearTimeout(timer);
      if (pongWaiter === onPong) pongWaiter = null;
      resolve(false);
    });
  });
  if (alive) return id;
  if (overlayId === id) overlayId = null;
  return null;
}

/**
 * 按当前设置算出浮层初始尺寸。
 *
 * 早先固定用 240×300 创建，再靠页面发 resize 纠正；
 * 一旦 resize 没能及时生效（插件更新后尤其常见），画面就是被裁的，
 * 必须手动关掉重开。这里在创建时就给出正确尺寸，消除这个窗口期。
 */
function createSizeFor(): { width: number; height: number } {
  try {
    const settings = getSettings();
    const items: AnimationEntry[] = normalizeCatalog(CATALOG_JSON);
    return maxActionSize(items, {
      size: settings.pet.size,
      areaPercent: settings.pet.areaPercent,
      areaFineTune: settings.pet.areaFineTune,
      areaInset: settings.pet.areaInset
    });
  } catch {
    return { width: CREATE_WIDTH, height: CREATE_HEIGHT };
  }
}

export async function ensureOverlay(
  width?: number,
  height?: number
): Promise<string> {
  const target = width && height ? { width, height } : createSizeFor();
  width = target.width;
  height = target.height;
  const alive = await aliveOverlayId();
  if (alive) return alive;
  if (!overlayPromise) {
    overlayPromise = hostCall<{ overlayId?: unknown }>('host.overlay.create', {
      surface: PET_SURFACE,
      width,
      height,
      visibilityPolicy: getSettings().pet.alwaysOnTop ? 'always' : 'foreground'
    })
      .then((info) => {
        const id = info?.overlayId ? String(info.overlayId) : '';
        if (!id) throw new Error('桌宠浮层未返回 overlayId');
        overlayId = id;
        return id;
      })
      .finally(() => {
        overlayPromise = null;
      });
  }
  return overlayPromise;
}

export async function postOverlay(payload: Record<string, unknown>): Promise<void> {
  if (!overlayId) return;
  try {
    await hostCall('host.overlay.postMessage', { overlayId, payload });
  } catch (error) {
    if (errorCode(error) !== 'OVERLAY_NOT_FOUND') throw error;
    // 窗口被系统回收后重建一次，避免一次失败导致后续所有推送都失效。
    overlayId = null;
    await ensureOverlay();
    await hostCall('host.overlay.postMessage', { overlayId, payload });
  }
}

export async function publishSettings(): Promise<void> {
  await postOverlay({ type: 'pet.settings', settings: getSettings() });
}

export async function publishState(animation?: string | null): Promise<void> {
  state.updatedAt = Date.now();
  if (animation) state.lastAnimation = animation;
  await postOverlay({
    type: 'pet.state',
    state: statePayload(),
    animation: animation ?? null
  });
}

export async function closeOverlay(): Promise<void> {
  const current = overlayId;
  overlayId = null;
  if (!current) return;
  await hostCall('host.overlay.close', { overlayId: current }).catch(() => {});
}

export async function resizeOverlay(width: number, height: number): Promise<void> {
  if (!overlayId) return;
  const safeW = Math.min(720, Math.max(48, Math.round(width)));
  const safeH = Math.min(1200, Math.max(48, Math.round(height)));
  await hostCall('host.overlay.update', { overlayId, width: safeW, height: safeH }).catch(() => {});
}

/** 打开浮层并推送当前设置与状态；失败时记录可读的错误码。 */
export async function openPet(): Promise<{
  ok: boolean;
  overlayId?: string;
  code?: string;
  message?: string;
}> {
  try {
    await ensureOverlay();
    launchError = '';
    await publishSettings();
    await publishState(state.lastAnimation);
    return { ok: true, overlayId: overlayId ?? undefined };
  } catch (error) {
    launchError = errorCode(error) ?? 'OVERLAY_FAILED';
    log('打开桌宠浮层失败：' + errorMessageOf(error));
    return { ok: false, code: launchError, message: errorMessageOf(error) };
  }
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把素材读到内存并按片返回。只保留最近一次请求，避免多只宠物同时点播时爆内存。
 */
const assetCache = new Map<string, { chunks: string[]; mimeType: string; bytes: number }>();

export function clearAssetCache(): void {
  assetCache.clear();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return Buffer.from(binary, 'binary').toString('base64');
}

export async function pushAsset(name: string): Promise<{ ok: boolean; message?: string }> {
  if (!name || name.includes('..') || name.includes('/')) {
    return { ok: false, message: '非法素材名' };
  }
  const path = 'data://assets/' + name + '.webm';
  try {
    const file = await hostCall<{ base64?: unknown; size?: unknown }>('host.fs.readBinary', { path });
    const base64 = typeof file?.base64 === 'string' ? file.base64 : '';
    if (!base64) return { ok: false, message: '素材不存在或为空' };
    const raw = Buffer.from(base64, 'base64');
    const chunks: string[] = [];
    for (let offset = 0; offset < raw.length; offset += ASSET_CHUNK_BYTES) {
      chunks.push(toBase64(raw.subarray(offset, offset + ASSET_CHUNK_BYTES)));
    }
    assetCache.set(name, { chunks, mimeType: 'video/webm', bytes: raw.length });
    await postOverlay({
      type: 'pet.assetChunk',
      name,
      base64: chunks[0] ?? '',
      index: 0,
      total: chunks.length
    });
    return { ok: true };
  } catch (error) {
    await postOverlay({ type: 'pet.assetChunk', name, error: errorMessageOf(error) }).catch(() => {});
    return { ok: false, message: errorMessageOf(error) };
  }
}

/** 页面后续分片按 index 拉取。 */
export async function pushAssetChunk(name: string, index: number): Promise<void> {
  const entry = assetCache.get(name);
  if (!entry) {
    await postOverlay({ type: 'pet.assetChunk', name, index, error: '素材已失效' }).catch(() => {});
    return;
  }
  const chunk = entry.chunks[index];
  if (chunk === undefined) {
    await postOverlay({ type: 'pet.assetChunk', name, index, error: '分片越界' }).catch(() => {});
    return;
  }
  await postOverlay({
    type: 'pet.assetChunk',
    name,
    index,
    base64: chunk,
    total: entry.chunks.length,
    mimeType: entry.mimeType
  }).catch(() => {});
}

/** 列出已经下载到数据目录的素材名。 */
export async function listDownloadedAssets(): Promise<string[]> {
  try {
    const result = await hostCall<{ entries?: Array<{ name: string; isDir: boolean }> }>('host.fs.list', {
      path: 'data://assets'
    });
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    return entries
      .filter((item) => !item.isDir && item.name.endsWith('.webm'))
      .map((item) => item.name.slice(0, -5));
  } catch {
    return [];
  }
}
