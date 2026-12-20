/**
 * 浮层窗口管理与素材分片传输。
 *
 * 宿主每个插件最多 3 个浮层 surface（`wxichen.dsh-pet:pet` / `:pet2` / `:pet3`），
 * 每个 surface 对应一个窗口、各有一个 overlayId（形如 `wxichen.dsh-pet:pet2`）。
 * 这里按 surface 维护窗口映射，并支持按窗口投递消息与广播。
 *
 * 浮层页面拿不到插件数据目录，但扩充素材存在那里；因此页面用
 * `asset.request` 要，进程在这里按 480 KiB 分片（base64 后约 640 KiB，
 * 低于宿主单条消息 4 MiB 限制）推回 `assetChunk`。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { maxActionSize, normalizeCatalog, workStatusPad, type AnimationEntry } from '../core';
import type { PetSettings } from '../core/settings';
import { CATALOG_JSON } from '../catalog-data';
import { PET_SURFACE, errorCode, getSettings, state, statePayload } from './store';

export const CREATE_WIDTH = 240;
export const CREATE_HEIGHT = 300;
/** 单条消息承载的原始字节；base64 膨胀后仍远低于 4 MiB。 */
export const ASSET_CHUNK_BYTES = 480 * 1024;
/** 与 plugin.json 里 surfaces 对应的窗口槽位。 */
export const PET_SURFACES = [PET_SURFACE, 'pet2', 'pet3'] as const;
export type PetSurface = (typeof PET_SURFACES)[number];

type OverlayMap = Map<PetSurface, string>;
const overlays: OverlayMap = new Map();
const overlayPromises = new Map<PetSurface, Promise<string>>();
/**
 * 窗口刚创建的时分：刚建好的 WebView 还没加载页面脚本，不会回 pet.pong。
 * 这段宽限期内探活直接视为存活，否则刚建的窗口会被 600ms 超时误删 id，
 * 启动时 3 个桌宠要分好几轮重试才都出来。
 */
const overlayCreatedAt = new Map<PetSurface, number>();
const OVERLAY_GRACE_MS = 5000;
let launchError = '';

/** 某个 surface 的窗口 id；默认取主窗口。 */
export function currentOverlayId(surface: PetSurface = PET_SURFACE): string | null {
  return overlays.get(surface) ?? null;
}

/** 当前所有活动窗口 id（按槽位顺序）。 */
export function overlayIds(): string[] {
  return PET_SURFACES.map((s) => overlays.get(s)).filter((id): id is string => Boolean(id));
}

/** 是否至少有一个活动窗口。 */
export function hasAnyOverlay(): boolean {
  return overlayIds().length > 0;
}

/** 由 overlayId（`pluginId:surfaceId`）反推槽位；认不出返回 null。 */
export function surfaceOfOverlay(overlayId: string): PetSurface | null {
  const id = overlayId.split(':').pop() ?? '';
  return (PET_SURFACES as readonly string[]).includes(id) ? (id as PetSurface) : null;
}

/**
 * 记下浮层自报的窗口 id。
 *
 * 宿主把 `overlayId`（即 `pluginId:surfaceId`）随 `overlay.message` 一起送进进程，
 * 这是新进程唯一能知道当前窗口的途径：更新插件后进程重启，此前持有的 id 已失效，
 * 而 `postOverlay` 在 id 为空时会丢弃推送——页面收不到设置也就不会校正尺寸。
 */
export function adoptOverlayId(overlayId: string): void {
  if (!overlayId) return;
  const surface = surfaceOfOverlay(overlayId);
  if (surface) overlays.set(surface, overlayId);
}
export function lastLaunchError(): string {
  return launchError;
}

export function clearLaunchError(): void {
  launchError = '';
}

/**
 * 等待页面回 pong 的唤醒器，按窗口分。
 *
 * 宿主对已销毁的窗口仍可能接受投递、不抛错，于是进程永远认为浮层还在，
 * 绝不重建——表现就是「关掉悬浮窗再开启，桌宠不见了，必须重启网关或进一次配置页」。
 * 因此必须等页面主动回 `pet.pong`。
 */
const pongWaiters = new Map<PetSurface, () => void>();
/** 同一 surface 正在探测中的存活检查：并发调用共享同一轮 ping，避免互相覆盖回调。 */
const aliveInFlight = new Map<PetSurface, Promise<string | null>>();

/** 页面回 pong 时调用，通知探活成功（按窗口）。 */
export function notifyPong(surface: PetSurface = PET_SURFACE): void {
  const waiter = pongWaiters.get(surface);
  if (!waiter) return;
  pongWaiters.delete(surface);
  waiter();
}

/**
 * 确认某个 surface 的窗口仍真实存活；超时未回 pong 视为失效并丢弃 id。
 * 同一窗口并发探活共享同一轮 ping，避免互相覆盖 pongWaiters 回调。
 */
export async function aliveOverlayId(surface: PetSurface = PET_SURFACE, timeoutMs = 600): Promise<string | null> {
  const running = aliveInFlight.get(surface);
  if (running) return running;
  const task: Promise<string | null> = (async (): Promise<string | null> => {
    const id = overlays.get(surface);
    if (!id) return null;
    // 刚创建还没加载完页面的窗口不会回 pong：宽限期内直接按存活处理。
    const createdAt = overlayCreatedAt.get(surface) ?? 0;
    if (Date.now() - createdAt < OVERLAY_GRACE_MS) return id;
    const alive = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (pongWaiters.get(surface) === onPong) pongWaiters.delete(surface);
        resolve(false);
      }, timeoutMs);
      const onPong = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      pongWaiters.set(surface, onPong);
      void hostCall('host.overlay.postMessage', { overlayId: id, payload: { type: 'pet.ping' } }).catch(() => {
        clearTimeout(timer);
        if (pongWaiters.get(surface) === onPong) pongWaiters.delete(surface);
        resolve(false);
      });
    });
    if (alive) return id;
    if (overlays.get(surface) === id) {
      overlays.delete(surface);
      overlayCreatedAt.delete(surface);
    }
    return null;
  })();
  aliveInFlight.set(surface, task);
  try {
    return await task;
  } finally {
    if (aliveInFlight.get(surface) === task) aliveInFlight.delete(surface);
  }
}

/** 两个开关都开着才会显示文字，与页面侧同一条件。 */
function workStatusShown(settings: PetSettings): boolean {
  return settings.workStatusEnabled && settings.workStatus.textEnabled;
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
      areaInset: settings.pet.areaInset,
      // 与页面用同一条留白：文字开启时给角色上下各留一段，
      // 否则进程建窗按紧贴算、页面又朝下留，两边会反复 resize。
      statusPad: workStatusShown(settings) ? workStatusPad(settings.workStatus.textSize) : 0
    });
  } catch {
    return { width: CREATE_WIDTH, height: CREATE_HEIGHT };
  }
}

export async function ensureOverlay(
  width?: number,
  height?: number,
  surface: PetSurface = PET_SURFACE
): Promise<string> {
  const target = width && height ? { width, height } : createSizeFor();
  width = target.width;
  height = target.height;
  const alive = await aliveOverlayId(surface);
  if (alive) {
    // 窗口已存在：宿主 create 会直接复用并**忽略**传入的宽高，
    // 尺寸只能走 update 改。
    await resizeOverlay(width, height, surface);
    return alive;
  }
  let pending = overlayPromises.get(surface);
  if (!pending) {
    pending = hostCall<{ overlayId?: unknown; width?: unknown; height?: unknown }>('host.overlay.create', {
      surface,
      width,
      height,
      visibilityPolicy: getSettings().pet.alwaysOnTop ? 'always' : 'foreground'
    })
      .then(async (info) => {
        const id = info?.overlayId ? String(info.overlayId) : '';
        if (!id) throw new Error(`桌宠浮层未返回 overlayId（${surface}）`);
        overlays.set(surface, id);
        overlayCreatedAt.set(surface, Date.now());
        // 更新插件后宿主可能把旧窗口原尺寸还回来（它按上一版尺寸重建），
        // 此时创建请求里的宽高被忽略，需要再显式改一次。
        const gotW = Number(info?.width);
        const gotH = Number(info?.height);
        if (gotW !== width || gotH !== height) await resizeOverlay(width, height, surface);
        return id;
      })
      .finally(() => {
        overlayPromises.delete(surface);
      });
    overlayPromises.set(surface, pending);
  }
  return pending;
}

/** 向指定 surface（或全部已有窗口）投递消息。 */
export async function postOverlay(
  payload: Record<string, unknown>,
  surface: PetSurface | 'all' = PET_SURFACE
): Promise<void> {
  if (surface === 'all') {
    // 只向已存在的窗口发：向不存在的 surface 发会让宿主回 OVERLAY_NOT_FOUND，
    // 进而被错误地当成“窗口丢失”去重建——同伴槽位为空时就会凭空多出窗口。
    const targets = [...overlays.keys()];
    await Promise.all(targets.map((s) => postOverlayOne(payload, s)));
    return;
  }
  await postOverlayOne(payload, surface);
}

async function postOverlayOne(payload: Record<string, unknown>, surface: PetSurface): Promise<void> {
  const id = overlays.get(surface);
  // id 未知时按 surface 投递：宿主对进程侧调用支持这种定位，
  // 也保证插件更新后（新进程还没拿到 id）设置仍能送达页面。
  const ref = id ? { overlayId: id } : { surface };
  try {
    await hostCall('host.overlay.postMessage', { ...ref, payload });
  } catch (error) {
    if (errorCode(error) !== 'OVERLAY_NOT_FOUND') throw error;
    // 窗口被系统回收后重建一次，避免一次失败导致后续所有推送都失效。
    overlays.delete(surface);
    overlayCreatedAt.delete(surface);
    await ensureOverlay(undefined, undefined, surface);
    const next = overlays.get(surface);
    if (next) await hostCall('host.overlay.postMessage', { overlayId: next, payload });
  }
}

/** 设置与角色数据推到全部窗口：每个窗口按自己的槽位取角色。 */
export async function publishSettings(): Promise<void> {
  await postOverlay({ type: 'pet.settings', settings: getSettings() }, 'all');
}

/** 已开窗口的 surface 列表（广播用）。 */
export function activeSurfaces(): PetSurface[] {
  return [...overlays.keys()];
}

export async function publishState(animation?: string | null): Promise<void> {
  state.updatedAt = Date.now();
  if (animation) state.lastAnimation = animation;
  await postOverlay(
    { type: 'pet.state', state: statePayload(), animation: animation ?? null },
    'all'
  );
}

/**
 * 工作状态文字。
 *
 * 与动作分开推：文字是给使用者看的进度提示，即使动作没变（例如连续多个工具、
 * 同一阶段反复刷新）也要更新。`text` 为空表示清掉标签。
 */
export async function publishWorkStatus(text: string, finished = false): Promise<void> {
  state.lastWorkStatus = text;
  await postOverlay({ type: 'pet.workstatus', text, finished }, 'all');
}

export async function closeOverlay(surface?: PetSurface): Promise<void> {
  const targets: PetSurface[] = surface ? [surface] : [...PET_SURFACES];
  // 各窗口并行关：逐个 await 时窗口越多关闭越慢。
  await Promise.all(
    targets.map(async (s) => {
      const id = overlays.get(s);
      overlays.delete(s);
      overlayCreatedAt.delete(s);
      if (id) await hostCall('host.overlay.close', { overlayId: id }).catch(() => {});
    })
  );
}

export async function resizeOverlay(
  width: number,
  height: number,
  surface: PetSurface = PET_SURFACE
): Promise<void> {
  const id = overlays.get(surface);
  if (!id) return;
  const safeW = Math.min(720, Math.max(48, Math.round(width)));
  const safeH = Math.min(1200, Math.max(48, Math.round(height)));
  await hostCall('host.overlay.update', { overlayId: id, width: safeW, height: safeH }).catch(() => {});
}

/** 打开浮层并推送当前设置与状态；失败时记录可读的错误码。 */
export async function openPet(surface: PetSurface = PET_SURFACE): Promise<{
  ok: boolean;
  overlayId?: string;
  code?: string;
  message?: string;
}> {
  try {
    await ensureOverlay(undefined, undefined, surface);
    launchError = '';
    await publishSettings();
    await publishState(state.lastAnimation);
    return { ok: true, overlayId: overlays.get(surface) };
  } catch (error) {
    launchError = errorCode(error) ?? 'OVERLAY_FAILED';
    log('打开桌宠浮层失败：' + errorMessageOf(error));
    return { ok: false, code: launchError, message: errorMessageOf(error) };
  }
}

/**
 * 关掉没有角色的窗口（槽位为空）。槽位放角色时只建窗，不关。
 * 返回实际创建与关闭的数量，以及各 surface 最终是否存活。
 */
let syncInFlight: Promise<{ opened: number; closed: number; alive: Partial<Record<PetSurface, boolean>> }> | null = null;

export async function syncOverlayWindows(
  slots: string[]
): Promise<{ opened: number; closed: number; alive: Partial<Record<PetSurface, boolean>> }> {
  // 单飞：启动重试、保存设置、周期补建可能同时调到这里；
  // 两个并发的 sync 会同时 openPet 同一 surface，在宿主侧偶发失败。
  if (syncInFlight) return syncInFlight;
  syncInFlight = doSyncOverlayWindows(slots).finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function doSyncOverlayWindows(
  slots: string[]
): Promise<{ opened: number; closed: number; alive: Partial<Record<PetSurface, boolean>> }> {
  let opened = 0;
  let closed = 0;
  const aliveMap: Partial<Record<PetSurface, boolean>> = {};
  // 存活探活与关闭并行（快）；创建依次串行，避免并发 create 在宿主侧偶发失败：
  // 串行创建最多 ~3 次顺序调用，远小于探活的 600ms 量级。
  const toCreate: PetSurface[] = [];
  await Promise.all(
    PET_SURFACES.map(async (surface, i) => {
      const role = typeof slots[i] === 'string' ? slots[i].trim() : '';
      const want = role !== '';
      const alive = Boolean(await aliveOverlayId(surface));
      if (!want) {
        if (alive) {
          await closeOverlay(surface);
          closed += 1;
        }
        aliveMap[surface] = false;
        return;
      }
      if (alive) {
        aliveMap[surface] = true;
        return;
      }
      toCreate.push(surface);
    })
  );
  // 按槽位顺序依次创建：每个建不起来的窗口重试一次。
  for (const surface of PET_SURFACES) {
    if (!toCreate.includes(surface)) continue;
    let result = await openPet(surface);
    if (!result.ok) result = await openPet(surface);
    if (result.ok) {
      opened += 1;
      aliveMap[surface] = true;
    } else {
      aliveMap[surface] = false;
    }
  }
  return { opened, closed, alive: aliveMap };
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

/** 素材文件名是否安全：只允许小写 ASCII、数字、连字符、下划线与中文，不允许路径分隔。 */
function isSafeAssetName(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return /^[\w\u4e00-\u9fff-]+$/.test(name);
}

export async function pushAsset(name: string, surface: PetSurface = PET_SURFACE): Promise<{ ok: boolean; message?: string }> {
  if (!isSafeAssetName(name)) {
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
    await postOverlay(
      {
        type: 'pet.assetChunk',
        name,
        base64: chunks[0] ?? '',
        index: 0,
        total: chunks.length
      },
      surface
    );
    return { ok: true };
  } catch (error) {
    await postOverlay({ type: 'pet.assetChunk', name, error: errorMessageOf(error) }, surface).catch(() => {});
    return { ok: false, message: errorMessageOf(error) };
  }
}

/** 页面后续分片按 index 拉取。 */
export async function pushAssetChunk(
  name: string,
  index: number,
  surface: PetSurface = PET_SURFACE
): Promise<void> {
  const entry = assetCache.get(name);
  if (!entry) {
    await postOverlay({ type: 'pet.assetChunk', name, index, error: '素材已失效' }, surface).catch(() => {});
    return;
  }
  const chunk = entry.chunks[index];
  if (chunk === undefined) {
    await postOverlay({ type: 'pet.assetChunk', name, index, error: '分片越界' }, surface).catch(() => {});
    return;
  }
  await postOverlay(
    {
      type: 'pet.assetChunk',
      name,
      index,
      base64: chunk,
      total: entry.chunks.length,
      mimeType: entry.mimeType
    },
    surface
  ).catch(() => {});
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
