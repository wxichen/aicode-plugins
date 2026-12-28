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
import { measure } from '../../../feedback-client/client';
import { visibleSlots } from '../core/settings';
import { slotFrame } from '../framing';
import { readAsset } from './asset-files';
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
const sentRoles = new Map<PetSurface, string>();
const overlayPromises = new Map<PetSurface, Promise<string>>();
/**
 * 窗口刚创建的时分：刚建好的 WebView 还没加载页面脚本，不会回 pet.pong。
 * 这段宽限期内探活直接视为存活，否则刚建的窗口会被 600ms 超时误删 id，
 * 启动时 3 个桌宠要分好几轮重试才都出来。
 */
const overlayCreatedAt = new Map<PetSurface, number>();
const OVERLAY_GRACE_MS = 5000;
let launchError = '';
let windowEpoch = 0;
let playbackSeq = 0;
const playback = new Map<string, (reason?: string) => void>();

function wantsWindow(surface: PetSurface): boolean {
  const settings = getSettings();
  return settings.pet.enabled && state.hiddenUntil <= Date.now() && Boolean(visibleSlots(settings)[PET_SURFACES.indexOf(surface)]);
}

export function finishPlayback(requestId: string, reason?: string): void {
  playback.get(requestId)?.(reason);
}

export async function requestPlayback(payload: Record<string, unknown>, surface: PetSurface = 'pet'): Promise<void> {
  if (!currentOverlayId(surface) || !wantsWindow(surface)) throw new Error('桌宠浮层已关闭');
  const requestId = `${surface}:${Date.now()}-${++playbackSeq}`;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finishPlayback(requestId, '桌宠未确认播放，请检查浮层'), 20_000);
    playback.set(requestId, (reason) => {
      clearTimeout(timer);
      playback.delete(requestId);
      if (reason) reject(new Error(reason));
      else resolve();
    });
    void postOverlay({ ...payload, requestId }, surface).catch(() => finishPlayback(requestId, '桌宠播放消息投递失败，请检查浮层'));
  });
}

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
  if (surface && wantsWindow(surface)) overlays.set(surface, overlayId);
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
    const epoch = windowEpoch;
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
    if (epoch !== windowEpoch) return null;
    measure('alive',alive);
    if (alive) return id;
    if (overlays.get(surface) === id) {
      overlays.delete(surface);
      sentRoles.delete(surface);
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

let batchId = 0;
let batch: { id: number; surfaces: PetSurface[]; ready: Set<PetSurface>; timer: ReturnType<typeof setTimeout> } | null = null;

async function revealBatchNow(id: number): Promise<void> {
  if (!batch || batch.id !== id) return;
  const targets = batch.surfaces;
  clearTimeout(batch.timer);
  batch = null;
  await Promise.all(targets.map((s) => postOverlay({ type: 'pet.reveal', batch: id }, s).catch(() => {})));
}

export function revealBatch(surface: PetSurface): number {
  return batch && batch.surfaces.includes(surface) ? batch.id : 0;
}

async function revealIfComplete(): Promise<void> {
  const pending = batch;
  if (pending && pending.surfaces.every((s) => !wantsWindow(s) || pending.ready.has(s))) {
    await revealBatchNow(pending.id);
  }
}

export async function frameReady(surface: PetSurface, id: number): Promise<void> {
  if (!batch || batch.id !== id || !batch.surfaces.includes(surface)) return;
  // 从第一只可见起限制等待时间，慢解码或丢失回执不能拖住其它窗口。
  if (!batch.ready.size) {
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => void revealBatchNow(id), 100);
  }
  batch.ready.add(surface);
  await revealIfComplete();
}

export async function ensureOverlay(
  width?: number,
  height?: number,
  surface: PetSurface = PET_SURFACE
): Promise<string> {
  const epoch = windowEpoch;
  const target = width && height ? { width, height } : slotFrame(getSettings(), PET_SURFACES.indexOf(surface));
  width = target.width;
  height = target.height;
  const alive = await aliveOverlayId(surface);
  if (epoch !== windowEpoch || !wantsWindow(surface)) throw new Error('桌宠已关闭');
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
      visibilityPolicy: getSettings().plus.background ? 'background' : getSettings().pet.alwaysOnTop ? 'always' : 'foreground'
    })
      .then(async (info) => {
        const id = info?.overlayId ? String(info.overlayId) : '';
        if (!id) throw new Error(`桌宠浮层未返回 overlayId（${surface}）`);
        if (epoch !== windowEpoch || !wantsWindow(surface)) {
          await hostCall('host.overlay.close', { overlayId: id }).catch(() => {});
          throw new Error('桌宠已关闭');
        }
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
  if (!id || !wantsWindow(surface)) return;
  // 连续保存可在上一条消息回执前切回原角色，按投递顺序而非回执顺序记账。
  if (payload.role) sentRoles.set(surface, getSettings().roles.slots[PET_SURFACES.indexOf(surface)]);
  try {
    const result = await hostCall<{ ok?: boolean }>('host.overlay.postMessage', { overlayId: id, payload });
    if (result?.ok === false && payload.role) sentRoles.delete(surface);
    if (result?.ok === false && payload.requestId) throw new Error('桌宠播放消息投递失败');
  } catch (error) {
    if (payload.role) sentRoles.delete(surface);
    if (errorCode(error) !== 'OVERLAY_NOT_FOUND') throw error;
    // 被动消息不能拉起窗口；补建仅由显式同步和生命周期负责。
    if (overlays.get(surface) === id) {
      overlays.delete(surface);
      sentRoles.delete(surface);
      overlayCreatedAt.delete(surface);
    }
    if (payload.requestId) throw new Error('桌宠窗口已失效，请重新显示');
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

export async function publishState(animation?: string | null, outcome?: 'success' | 'error' | 'cancelled' | 'toolError'): Promise<void> {
  state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
  if (animation !== undefined) state.lastAnimation = animation;
  await Promise.all(activeSurfaces().map(surface =>
    postOverlay({ type: 'pet.state', state: statePayload(PET_SURFACES.indexOf(surface)), outcome }, surface).catch(() => {})
  ));
}

/**
 * 工作状态文字。
 *
 * 与动作分开推：文字是给使用者看的进度提示，即使动作没变（例如连续多个工具、
 * 同一阶段反复刷新）也要更新。`text` 为空表示清掉标签。
 */
export async function publishWorkStatus(text: string, finished = false, clock = false): Promise<void> {
  if(!finished && text===state.lastWorkStatus && clock===state.workClock)return;
  state.lastWorkStatus = text;
  state.workClock = clock;
  await postOverlay({ type: 'pet.workstatus', text, finished, clock }, 'pet');
}

export async function closeOverlay(surface?: PetSurface): Promise<void> {
  if (!surface) {
    windowEpoch++;
    if (batch) clearTimeout(batch.timer);
    batch = null;
    clearAssetCache();
  }
  for (const [id, finish] of playback) {
    if (!surface || id.startsWith(`${surface}:`)) finish('桌宠已关闭');
  }
  const targets: PetSurface[] = surface ? [surface] : [...PET_SURFACES];
  // 各窗口并行关：逐个 await 时窗口越多关闭越慢。
  await Promise.all(
    targets.map(async (s) => {
      const id = overlays.get(s);
      notifyPong(s);
      overlays.delete(s);
      sentRoles.delete(s);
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

/** 页面注册消息监听后再主动请求快照，避免向尚未就绪的 WebView 广播。 */
export async function openPet(surface: PetSurface = PET_SURFACE): Promise<{
  ok: boolean;
  overlayId?: string;
  code?: string;
  message?: string;
}> {
  try {
    await ensureOverlay(undefined, undefined, surface);
    measure('overlay',true);
    launchError = '';
    return { ok: true, overlayId: overlays.get(surface) };
  } catch (error) {
    if(wantsWindow(surface))measure('overlay',false);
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

export function hasCurrentRole(surface: PetSurface): boolean {
  return sentRoles.get(surface) === getSettings().roles.slots[PET_SURFACES.indexOf(surface)];
}

export function windowsMatchSettings(): boolean {
  return PET_SURFACES.every(surface => wantsWindow(surface) === overlays.has(surface));
}

export async function syncOverlayWindows(
  slots: string[]
): Promise<{ opened: number; closed: number; alive: Partial<Record<PetSurface, boolean>> }> {
  // 单飞：启动重试、保存设置、周期补建可能同时调到这里；
  // 两个并发的 sync 会同时 openPet 同一 surface，在宿主侧偶发失败。
  const epoch = windowEpoch;
  if (syncInFlight) {
    const result = await syncInFlight;
    if (epoch !== windowEpoch || !getSettings().pet.enabled) return result;
    if (PET_SURFACES.every((s) => wantsWindow(s) === Boolean(result.alive[s]))) return result;
    return syncOverlayWindows(getSettings().roles.slots);
  }
  syncInFlight = (async () => {
    let requested = slots;
    for (;;) {
      const result = await doSyncOverlayWindows(requested);
      const current = getSettings();
      if (epoch !== windowEpoch || !current.pet.enabled || requested.join(':') === current.roles.slots.join(':')) return result;
      requested = current.roles.slots;
    }
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function doSyncOverlayWindows(
  slots: string[]
): Promise<{ opened: number; closed: number; alive: Partial<Record<PetSurface, boolean>> }> {
  const epoch = windowEpoch;
  let opened = 0;
  let closed = 0;
  const aliveMap: Partial<Record<PetSurface, boolean>> = {};
  const toCreate: PetSurface[] = [];
  await Promise.all(
    PET_SURFACES.map(async (surface, i) => {
      const role = typeof slots[i] === 'string' ? slots[i].trim() : '';
      const want = role !== '' && wantsWindow(surface);
      if (!want) {
        if (currentOverlayId(surface) && !wantsWindow(surface)) {
          await closeOverlay(surface);
          closed += 1;
        }
        aliveMap[surface] = false;
        return;
      }
      const alive = Boolean(await aliveOverlayId(surface));
      if (epoch !== windowEpoch) return;
      if (alive) {
        aliveMap[surface] = true;
        return;
      }
      toCreate.push(surface);
    })
  );
  if (epoch !== windowEpoch) return { opened, closed, alive: aliveMap };
  if (toCreate.length > 1) {
    if (batch) void revealBatchNow(batch.id);
    const id = ++batchId;
    const timer = setTimeout(() => void revealBatchNow(id), OVERLAY_GRACE_MS);
    batch = { id, surfaces: toCreate, ready: new Set(), timer };
  }
  const create = async (surface: PetSurface) => {
    if (epoch !== windowEpoch || !wantsWindow(surface)) return;
    const result = await openPet(surface);
    if (epoch !== windowEpoch || !wantsWindow(surface)) return;
    aliveMap[surface] = result.ok;
    if (result.ok) opened++;
  };
  await Promise.all(toCreate.map(create));
  // 宿主忙时可能拒绝并发创建，仅对失败的槽位串行补一次。
  for (const surface of toCreate) {
    if (aliveMap[surface] === false) await create(surface);
  }
  // 失败槽位不能继续阻塞同批次的 reveal；只等待真正建成的窗口。
  if (batch) {
    batch.surfaces = batch.surfaces.filter((surface) => aliveMap[surface] === true);
    await revealIfComplete();
  }
  return { opened, closed, alive: aliveMap };
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 不同窗口按素材名分别续传分片。
 */
const assetCache = new Map<string, { chunks: string[]; mimeType: string }>();

export function clearAssetCache(name?: string): void {
  if (name) {
    assetCache.delete(name);
    previews.delete(name);
  } else {
    assetCache.clear();
    previews.clear();
  }
}

/** 素材文件名是否安全：只允许小写 ASCII、数字、连字符、下划线与中文，不允许路径分隔。 */
function isSafeAssetName(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return /^[\w\u4e00-\u9fff，-]+$/.test(name);
}

const previews = new Map<string, string>();
let previewCleanup: ReturnType<typeof setTimeout> | undefined;
export async function previewChunk(name: string, index: number) {
  if (!isSafeAssetName(name) || !Number.isSafeInteger(index) || index < 0) throw new Error('无效的素材请求');
  const cached = index > 0 && previews.get(name);
  const data = cached || await readAsset(name);
  const step = 256 * 1024;
  const start = step * index;
  if (!data || start >= data.length) throw new Error('素材未就绪');
  const more = start + step < data.length;
  previews.delete(name);
  if (more) {
    if (previews.size >= 3) previews.delete(previews.keys().next().value!);
    previews.set(name, data);
    clearTimeout(previewCleanup);
    previewCleanup = setTimeout(() => previews.clear(), 15000);
  }
  return { data: data.slice(start, start + step), more };
}

export async function pushAsset(name: string, surface: PetSurface = PET_SURFACE): Promise<{ ok: boolean; message?: string }> {
  if (!isSafeAssetName(name)) {
    return { ok: false, message: '非法素材名' };
  }
  try {
    const base64 = await readAsset(name);
    if (!base64) throw new Error('素材不存在或为空');
    // 分片长度是 3 的倍数，直接切宿主返回的 Base64 不会拆开编码单元。
    const step = ASSET_CHUNK_BYTES / 3 * 4;
    const chunks: string[] = [];
    for (let offset = 0; offset < base64.length; offset += step) {
      chunks.push(base64.slice(offset, offset + step));
    }
    if (chunks.length > 1) {
      assetCache.delete(name);
      assetCache.set(name, { chunks, mimeType: 'video/webm' });
      if (assetCache.size > PET_SURFACES.length) assetCache.delete(assetCache.keys().next().value!);
    }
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
