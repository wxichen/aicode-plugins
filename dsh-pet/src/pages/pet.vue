<template>
  <div ref="rootEl" class="pet-root" :class="{ dragging: dragActive }">
    <canvas ref="canvasEl" class="pet-canvas" @pointerdown="onPointerDownEvent" @pointermove="onPointerMoveEvent"></canvas>

    <div v-if="notice" class="notice">{{ notice }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { OverlayMessage } from '@jieapi/plugin-sdk/page';
import {
  DEFAULT_SETTINGS,
  MOOD_DEFAULT,
  AREA_MIN,
  BOTTOM_GAP_DP,
  computeGeometry,
  findEntry,
  isLooping,
  normalizeSettings,
  paintRect,
  pickAnimation,
  transition,
  type AnimationCatalog,
  type AnimationEntry,
  type PetEvent,
  type PetMachine,
  type PetPhase,
  type PetSettings,
  type TrailSample
} from '../core';
import type { PetState, SpeechAudio } from '../core/settings';
import { AnimationEngine } from './engine';
import {
  base64ToBlobUrl,
  bundledUrl,
  cachedUrl,
  loadCatalog,
  pendingUrl,
  rememberUrl,
  setPending
} from './assets';

const rootEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);

const settings = ref<PetSettings>(DEFAULT_SETTINGS);
const state = ref<PetState>({
  sleeping: false,
  runActive: false,
  toolsActive: 0,
  mood: MOOD_DEFAULT,
  lastAnimation: null,
  updatedAt: 0
});

const machine = shallowRef<PetMachine>({
  phase: 'boot',
  since: 0,
  runId: 0,
  tools: 0,
  frozen: false
});
let phase: PetPhase = 'boot';

const catalog = ref<AnimationCatalog | null>(null);
const items = ref<AnimationEntry[]>([]);
const downloaded = ref<Set<string>>(new Set());

/** 拖动期间被推迟的尺寸同步。 */
let layoutPending = false;
const dragActive = ref(false);
const notice = ref('');

const engine = shallowRef<AnimationEngine | null>(null);
/** 角色朝向：1 朝右，-1 朝左。 */
const facing = ref(1);
/** 窗口在屏幕上的位置（dp），由宿主同步。 */
const originX = ref(0);
const originY = ref(0);
const windowWidth = ref(240);
const windowHeight = ref(260);

let ctx2d: CanvasRenderingContext2D | null = null;
let lastFrameAt = 0;
const FRAME_ACTIVE_MS = 1000 / 25;
const FRAME_IDLE_MS = 1000 / 10;
/** 绘制循环的定时器间隔：取动作帧率，静止时降频省电。 */
const PAINT_INTERVAL_MS = 1000 / 30;

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let quietUntil = 0;
let offMessage: (() => void) | null = null;

let audioCtx: AudioContext | null = null;
let speechEl: HTMLAudioElement | null = null;

/* ---------------------------------------------------------------- 素材 */

const corePlayable = computed(() => new Set(items.value.filter((item) => item.core).map((item) => item.name)));

function playableNames(): Set<string> {
  return new Set([...corePlayable.value, ...downloaded.value]);
}

/** 取素材的播放地址：核心素材直接指向包内文件，扩充素材向进程要分片。 */
async function resolveSource(entry: AnimationEntry): Promise<string | null> {
  const cached = cachedUrl(entry.name);
  if (cached) return cached;
  const inFlight = pendingUrl(entry.name);
  if (inFlight) return inFlight;

  if (entry.core) {
    // 用清单里的 ASCII 资产名取文件，不用中文名：
    // 中文名在不同 ZIP 实现、文件系统与解压工具上容易出现编码偏差，
    // 一旦解码不一致就 404。
    const url = bundledUrl(entry.asset);
    rememberUrl(entry.name, url);
    return url;
  }
  if (!downloaded.value.has(entry.name)) return null;

  const task = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('素材分片超时')), 15000);
    assetWaiters.set(entry.name, {
      resolve: (base64) => {
        clearTimeout(timer);
        const url = base64ToBlobUrl(base64, 'video/webm');
        rememberUrl(entry.name, url);
        resolve(url);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      }
    });
    void aicode.overlay.postMessage({ type: 'asset.request', name: entry.name }).catch((error) => {
      clearTimeout(timer);
      assetWaiters.delete(entry.name);
      reject(error);
    });
  });
  setPending(entry.name, task);
  return task;
}

const assetWaiters = new Map<
  string,
  { resolve: (base64: string) => void; reject: (error: Error) => void }
>();

function settleAsset(message: Record<string, unknown>): void {
  const name = typeof message.name === 'string' ? message.name : '';
  const waiter = assetWaiters.get(name);
  if (!waiter) return;
  assetWaiters.delete(name);
  if (typeof message.base64 === 'string' && message.base64) waiter.resolve(message.base64);
  else waiter.reject(new Error(typeof message.error === 'string' ? message.error : '素材为空'));
}

/* ---------------------------------------------------------------- 绘制 */

/**
 * 同步窗口尺寸。
 *
 * resize 会让宿主重建/重排窗口，频繁调用是启动卡顿的主因：
 * 每切一段动画 box 不同就会触发一次。这里只在尺寸真变化时才发请求，
 * 并且不在这里重复设置 visibilityPolicy（那个只在设置变更时改）。
 */
/** 拖动/飞行结束后补做被推迟的尺寸同步。 */
function flushLayout(): void {
  if (!layoutPending) return;
  layoutPending = false;
  // 等宿主把拖拽序列收尾再改窗口，避免立刻又打断一次。
  window.setTimeout(() => {
    layoutPending = false;
    layout();
  }, 120);
}

function layout(): void {
  // 拖动中改窗口尺寸会打断宿主的触摸序列（断触），表现为拖一下就松手。
  // 拖动期间只记下待办，松手后再补。
  if (dragActive.value || phase === 'drag' || phase === 'fly') {
    layoutPending = true;
    return;
  }
  // 窗口按「所有动作的最大需求」定尺寸。
  //
  // 必须用最大值而不是常见值：画布是统一坐标系，各动作按同一画布绘制，
  // 窗口小于某个动作的需求时，该动作只能缩小或被迫偏移，
  // 出现「某些动作脚部被裁」「切换时跳位」这类问题。
  // 气泡已移除，窗口变宽不再有副作用。
  const base = maxActionSize(settings.value.pet.size);
  const targetW = base.width;
  const targetH = base.height;

  if (targetW === windowWidth.value && targetH === windowHeight.value) return;
  windowWidth.value = targetW;
  windowHeight.value = targetH;
  void aicode.overlay
    .resize(targetW, targetH)
    .then(() => {
      // 窗口变了，canvas 的 CSS 尺寸与拖拽区域要一起跟上。
      window.setTimeout(mountCanvas, 60);
    })
    .catch(() => {});
}

/**
 * 所有动作里最大的窗口需求（dp）。
 *
 * 画布是统一坐标系：所有动作都按同一画布绘制并按角色脚底/中心对齐。
 * 窗口一旦小于某个动作的需求，该动作就会被裁或被迫偏移，
 * 所以这里取最大值，保证任何动作都完整可见且不跳位。
 * 结果按 size 缓存，切动作时不再重算。
 */
let maxSizeCache: {
  size: number;
  width: number;
  height: number;
  pct: number;
  fine: boolean;
  inset: string;
} | null = null;

function maxActionSize(size: number): { width: number; height: number } {
  const pctNow = Math.max(AREA_MIN, Math.min(100, settings.value.pet.areaPercent));
  const fineNow = settings.value.pet.areaFineTune;
  const insetNow = settings.value.pet.areaInset;
  const insetKey = `${insetNow.top},${insetNow.bottom},${insetNow.left},${insetNow.right}`;
  if (
    maxSizeCache &&
    maxSizeCache.size === size &&
    maxSizeCache.pct === pctNow &&
    maxSizeCache.fine === fineNow &&
    maxSizeCache.inset === insetKey
  ) {
    return { width: maxSizeCache.width, height: maxSizeCache.height };
  }

  // 两个基准：
  // - 角色本体：角色完整可见所需的最小窗口（面积 0% 时）
  // - 所有动作：连蝴蝶环绕、落叶这类特效都完整放下（面积 100% 时）
  // 面积滑块在这两者之间插值 —— 只裁特效，角色永远完整。
  const ratio = pctNow / 100;
  let maxW = 0;
  let maxH = 0;
  let baseW = 0;
  let baseH = 0;
  for (const entry of items.value) {
    const charH = entry.char[2] > 8 ? entry.char[2] : 272;
    const sc = size / charH;
    const box = entry.box;

    // 角色本体最小窗口：按角色身高估算的窄框，作为面积 0% 的基准。
    // 注意这只是「窗口」基准，绘制始终用完整包围盒，不会裁素材。
    const bodyW = charH * sc * 0.62;
    baseW = Math.max(baseW, bodyW);
    baseH = Math.max(baseH, size);

    // 完整动作范围（角色中心居中、脚底贴底）
    const dw = box[2] * sc;
    const shift = (box[0] + box[2] / 2 - entry.char[0]) * sc;
    maxW = Math.max(maxW, dw + Math.abs(shift) * 2);

    const footOffset = (entry.char[1] - box[1]) * sc;
    const dh = box[3] * sc;
    maxH = Math.max(maxH, Math.max(footOffset + BOTTOM_GAP_DP, dh + BOTTOM_GAP_DP));
  }

  if (maxW === 0) {
    const fallback = computeGeometry({ size });
    maxW = fallback.width;
    maxH = fallback.height;
  }

  // 角色本体基准：只按角色真实尺寸留 4dp 边距，不再硬性加 12dp。
  // 之前的下限（max(...,60)+12）比角色本身还大，导致面积调到最小
  // 也有一圈明显的透明区域。
  baseW = Math.max(baseW, 40) + 4;
  baseH = Math.max(baseH, 40) + 4;

  let w: number;
  let h: number;
  if (fineNow) {
    // 精细调整：窗口 = 角色本体 + 四边留白，严格对应，不掺额外余量。
    // 多留 1dp 都会让角色看起来偏上/偏左，所以这里只用这三项。
    const bodyW = Math.max(24, size * 0.62);
    // 低于 48dp 时宿主会强制放大，导致角色偏位，所以按 48 兜底。
    // 兜底后角色仍居中，只是留白会比设定值略大。
    w = Math.max(48, Math.round(bodyW + insetNow.left + insetNow.right));
    h = Math.max(48, Math.round(size + insetNow.top + insetNow.bottom));
  } else {
    // 在「角色本体」与「完整动作」之间线性插值。
    w = Math.round(baseW + (Math.ceil(maxW) + 16 - baseW) * ratio);
    h = Math.round(baseH + (Math.ceil(maxH) + 16 - baseH) * ratio);
  }
  w = Math.max(48, w);
  h = Math.max(48, h);
  maxSizeCache = { size, width: w, height: h, pct: pctNow, fine: fineNow, inset: insetKey };
  return { width: w, height: h };
}

function mountCanvas(): void {
  const canvas = canvasEl.value;
  if (!canvas) return;
  // 优先用布局尺寸；窗口刚变化时 clientWidth 可能还没刷新，
  // 此时回落到宿主给的 dp 尺寸（两者同量级），避免画布与窗口错位。
  const cssW = Math.max(1, canvas.clientWidth || windowWidth.value);
  const cssH = Math.max(1, canvas.clientHeight || windowHeight.value);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  // 上下文必须无条件获取：早先只在尺寸变化时赋值，
  // 若初始尺寸恰好等于目标值，ctx2d 会一直是 null，绘制永远被跳过。
  ctx2d = ctx2d ?? canvas.getContext('2d');
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
    // 改 backing 尺寸会重置上下文状态，重新取一次。
    ctx2d = canvas.getContext('2d');
    ctx2d?.clearRect(0, 0, bw, bh);
    lastFrameAt = 0;
    // 改尺寸会清空画布，立刻补画一帧，避免闪白。
    requestPaintNow();
  }
  updateDragRegion(cssW, cssH);
}

/**
 * 声明拖拽区域。
 *
 * 菜单展开时必须把拖拽区缩到画布部分：整块窗口都交给宿主拖拽的话，
 * 菜单按钮的点击会被宿主的拖拽手势吃掉，表现为「点了没反应」。
 */
function updateDragRegion(cssW: number, cssH: number): void {
  // 整块画布都是拖拽区（面板已移除，不再需要为气泡让位）。
  void aicode.overlay
    .setDragRegion({ left: 0, top: 0, width: cssW, height: cssH })
    .catch(() => {});
}

function paint(now: number): void {
  const canvas = canvasEl.value;
  if (!canvas) return;
  // 自愈：任何时序导致上下文没拿到，这里补一次，避免画面永久空白。
  if (!ctx2d) ctx2d = canvas.getContext('2d');
  const context = ctx2d;
  const video = engine.value?.activeVideo() ?? null;
  if (!context) return;
  const active = phase !== 'idle' && phase !== 'sleep' ? FRAME_ACTIVE_MS : FRAME_IDLE_MS;
  if (now - lastFrameAt < active) return;
  lastFrameAt = now;

  // 新素材还没解码出画面时不要清屏：清屏会让画面闪成空白。
  // 保留上一帧，等新画面可用再替换（切换动作时的闪烁就出在这里）。
  if (!video) return;

  context.clearRect(0, 0, canvas.width, canvas.height);
  const entry = findEntry(items.value, engine.value?.currentName ?? '') ?? null;
  // 角色高度严格按设置里的 size 换算成设备像素；气泡是覆盖层，
  // 不参与计算，避免界面状态改变角色大小。
  const dpr = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
  // 角色大小只由 size 决定；「显示面积」只调整窗口能容纳多少特效范围。
  // 两者必须区分开：否则面积滑块就退化成第二个「大小」滑块。
  const bodyPx = Math.round(settings.value.pet.size * dpr);
  // 脚底留白：精细模式下用用户设的底边内缩，否则随显示面积收缩。
  const areaRatio = Math.max(0, Math.min(100, settings.value.pet.areaPercent)) / 100;
  const fine = settings.value.pet.areaFineTune;
  const gapPx = fine
    ? Math.max(0, settings.value.pet.areaInset.bottom) * dpr
    : BOTTOM_GAP_DP * dpr * areaRatio;
  const rect = paintRect(entry, canvas.width, canvas.height, bodyPx, gapPx);

  // 精细模式下再按左右/上边内缩平移，让四边的留白各自生效。
  if (fine) {
    const inset = settings.value.pet.areaInset;
    const scale = rect.dh / rect.sh;

    // 横向：让角色本体居中于「扣掉左右留白后」的可用区域。
    // 四边留白相等时，角色正好在窗口正中。
    // 用画布实际尺寸算可用区域：窗口可能因 48dp 下限被放大，
    // 此时多出来的空间要均分，角色才能保持居中。
    const cw = canvas.width;
    const ch = canvas.height;
    const bodyH = entry && entry.char[2] > 8 ? entry.char[2] * scale : rect.dh;

    const availW = Math.max(1, cw - inset.left * dpr - inset.right * dpr);
    const availH = Math.max(1, ch - inset.top * dpr - inset.bottom * dpr);

    // 窗口被兜底放大时，把富余空间均分到两侧，视觉上仍居中。
    const extraW = Math.max(0, availW - bodyH * 0.62);
    const extraH = Math.max(0, availH - bodyH);
    const wantCenterX = inset.left * dpr + extraW / 2 + (availW - extraW) / 2;
    const curCenterX = entry ? rect.dx + (entry.char[0] - rect.sx) * scale : rect.dx + rect.dw / 2;
    rect.dx += Math.round(wantCenterX - curCenterX);

    // 纵向：头顶落在上留白 + 富余空间的一半处。
    if (entry && entry.char[2] > 8) {
      const headOffsetInBox = (entry.char[1] - entry.char[2] - rect.sy) * scale;
      rect.dy = Math.round(inset.top * dpr + extraH / 2 - headOffsetInBox);
    } else {
      rect.dy = Math.round(inset.top * dpr + extraH / 2);
    }
  }
  const mirror = facing.value < 0 && !(entry?.noMirror ?? false);

  context.save();
  if (mirror) {
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
  }
  try {
    context.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh);
  } catch {
    // 解码还没准备好时 drawImage 会抛错，下一帧再试。
  }
  context.restore();

  // 悬浮窗面积提示：沿画布边缘画一圈淡虚线，方便确认「窗口到哪儿为止」。
  if (settings.value.pet.showAreaOutline) {
    context.save();
    context.setLineDash([4, 4]);
    context.lineWidth = 1;
    context.strokeStyle = 'rgba(120, 160, 255, 0.55)';
    context.strokeRect(0.5, 0.5, canvas.width - 1, canvas.height - 1);
    context.restore();
  }
}

/**
 * 气泡覆盖画布时，角色需要让出的空间（设备像素）。
 *
 * 气泡是铺在画布上的覆盖层，不再挤压布局，所以只让出气泡自身高度，
 * 且按气泡在上/在下分别留出对应方向的空档；绝不按「画布到气泡」的距离算，
 * 那样会把可用高度算成接近 0，角色直接看不见。
 */
/**
 * 绘制循环。
 *
 * 不用 requestAnimationFrame：实测本 WebView 里 rAF 可能长时间不回调
 *（出现过 900ms 内 0 帧），导致画面卡住、动作切换要等一秒才出画面。
 * 定时器由主线程驱动，稳定得多。
 */
let frameTimer: ReturnType<typeof setInterval> | null = null;

/** 立刻绘制一帧（不等定时器、不受帧率节流），用于改尺寸后消除闪白。 */
function requestPaintNow(): void {
  lastFrameAt = 0;
  try {
    paint(performance.now());
  } catch {
    // 忽略：下一帧定时器会重试。
  }
}

function startFrameLoop(): void {
  if (frameTimer) clearInterval(frameTimer);
  frameTimer = setInterval(() => {
    try {
      paint(performance.now());
    } catch (error) {
      // 单帧异常不能中断整个循环。
      console.warn('绘制失败', error);
    }
  }, PAINT_INTERVAL_MS);
}

function stopFrameLoop(): void {
  if (frameTimer) clearInterval(frameTimer);
  frameTimer = null;
}

/* ---------------------------------------------------------------- 状态 */

function dispatch(event: PetEvent): void {
  const next = transition(machine.value, event, Date.now());
  if (!next) return;
  machine.value = next;
  const changed = next.phase !== phase;
  phase = next.phase;
  if (changed) void onPhaseEntered(next.phase);
}

function pickForPhase(target: PetPhase): AnimationEntry | null {
  const available = playableNames();
  const usable = (entry: AnimationEntry) => available.has(entry.name);
  const disabled = new Set(settings.value.behavior.disabledAnimations);
  const allowed = (entry: AnimationEntry) => usable(entry) && !disabled.has(entry.name);
  const last = engine.value?.currentName ?? null;

  const mirrorSafe = facing.value < 0;
  if (target === 'idle') {
    const idle = items.value.filter((item) => item.cat === 'idle' && allowed(item));
    return idle[0] ?? null;
  }
  if (target === 'random') {
    if (!settings.value.behavior.randomActions) return pickForPhase('idle');
    return pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'click') {
    return pickAnimation(items.value, { cat: 'click', filter: allowed, allowMirror: !mirrorSafe });
  }
  if (target === 'turn') {
    return pickAnimation(items.value, { cat: 'turn', filter: allowed });
  }
  if (target === 'drag' || target === 'fly') {
    return pickAnimation(items.value, { cat: 'drag', filter: allowed });
  }
  if (target === 'success') {
    const hit = items.value.filter((item) => item.name === '工作状态-雀跃庆祝' && allowed(item));
    return hit[0] ?? pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'error') {
    const hit = items.value.filter((item) => item.name === '工作状态-垂头叹气冒汗' && allowed(item));
    return hit[0] ?? pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'thinking') {
    const hit = items.value.filter((item) => item.name === '工作状态-思考冒泡' && allowed(item));
    return hit[0] ?? pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'working') {
    const pool = items.value.filter(
      (item) => allowed(item) && (item.name === '工作状态-忙碌点按' || item.name === '工作状态-清点归档' || item.name === '工作状态-原地踱步张望')
    );
    return pool.length > 0 ? pickAnimation(pool, { exclude: last }) : pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'waiting' || target === 'result') {
    const hit = items.value.filter((item) => item.name === '工作状态-清点归档' && allowed(item));
    return hit[0] ?? pickAnimation(items.value, { cat: 'random', filter: allowed });
  }
  if (target === 'sleep' || target === 'sleepEnter') {
    const hit = items.value.filter((item) => item.name === '原地小憩沉眠' && allowed(item));
    return hit[0] ?? null;
  }
  if (target === 'sleepExit') {
    return items.value.find((item) => item.name === '打瞌睡被惊醒' && allowed(item)) ?? null;
  }
  return null;
}

async function playPhase(target: PetPhase, force = false): Promise<void> {
  const entry = pickForPhase(target);
  if (!entry) return;
  const url = await resolveSource(entry);
  if (!url) return;
  const looping = isLooping(target);
  const ok = await engine.value?.play(
    { name: entry.name, url, loop: looping, noMirror: entry.noMirror },
    force
  );
  if (!ok) return;
  // 不在这里调 layout：窗口尺寸已按「最大动作」预留，
  // 切动作不需要改窗口，否则每次切换都要等一次宿主 resize，动作会明显延迟。
  scheduleIdle();
}

async function onPhaseEntered(next: PetPhase): Promise<void> {
  if (next === 'drag') {
    // 优先用预解析好的素材：按下指针就立刻切，不等异步加载。
    if (dragClip) {
      void engine.value?.play(dragClip, true);
      return;
    }
    void playPhase('drag', true);
    return;
  }
  if (next === 'fly') return;
  if (next === 'speak') {
    // 说话期间保持当前动画，不再切素材。
    return;
  }
  await playPhase(next);
}

function scheduleIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (phase !== 'idle') return;
  if (settings.value.behavior.autoSleepMinutes > 0) {
    const sleepMs = settings.value.behavior.autoSleepMinutes * 60000;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      dispatch({ type: 'sleep' });
    }, sleepMs);
    return;
  }
  if (!settings.value.behavior.randomActions) return;
  const { idleMinMs, idleMaxMs } = settings.value.behavior;
  const delay = Math.max(idleMinMs, quietUntil - Date.now()) + Math.random() * Math.max(0, idleMaxMs - idleMinMs);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (Date.now() < quietUntil) {
      scheduleIdle();
      return;
    }
    dispatch({ type: 'idleTick' });
  }, Math.max(1000, delay));
}

/* ---------------------------------------------------------------- 气泡 */

/** 短暂提示（加载失败等），与已移除的气泡是两套东西。 */
function flashNotice(text: string, durationMs = 2600): void {
  notice.value = text;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = '';
    noticeTimer = null;
  }, durationMs);
}

/* ---------------------------------------------------------------- 音频 */

function playClickSound(): void {
  if (!settings.value.pet.clickSound) return;
  try {
    audioCtx = audioCtx ?? new AudioContext();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.08);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  } catch {
    // 浮层没有音频焦点时静默跳过。
  }
}

/** WebView 要求用户手势后才能异步播放，这里用极短静音解锁。 */
let audioUnlocked = false;
let unlockEl: HTMLAudioElement | null = null;

function unlockAudio(): void {
  if (audioUnlocked) return;
  try {
    if (!unlockEl) {
      unlockEl = new Audio();
      unlockEl.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQAAAAA=';
      unlockEl.volume = 0;
    }
    void unlockEl
      .play()
      .then(() => {
        audioUnlocked = true;
        unlockEl?.pause();
      })
      .catch(() => {});
  } catch {
    // 解锁失败不影响其它功能。
  }
}

function playSpeech(audio: SpeechAudio | null): void {
  if (!audio?.url) return;
  if (!speechEl) {
    speechEl = new Audio();
    speechEl.preload = 'auto';
  }
  speechEl.pause();
  speechEl.src = audio.url;
  void speechEl.play().catch(() => {});
}

/* ---------------------------------------------------------------- 手势 */

interface DragSession {
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  startAt: number;
  moved: boolean;
  trail: TrailSample[];
  pointerId: number;
  originX: number;
  originY: number;
}

let drag: DragSession | null = null;

/**
 * 从宿主读回窗口的真实位置与尺寸。
 *
 * 位置必须以宿主为准：页面自己从 0 起步的话，拖拽的 moveBy 增量与抛掷的
 * 绝对坐标都会偏，表现为「拖不动」或「甩一下就乱跑」。
 */
async function syncOverlayGeometry(): Promise<void> {
  try {
    const self = await aicode.overlay.self();
    if (typeof self.x === 'number') originX.value = self.x;
    if (typeof self.y === 'number') originY.value = self.y;
    if (typeof self.width === 'number' && self.width > 0) windowWidth.value = self.width;
    if (typeof self.height === 'number' && self.height > 0) windowHeight.value = self.height;
  } catch {
    // 读不到就沿用当前值，拖拽退化为相对移动。
  }
}

/**
 * 拖拽交给宿主。
 *
 * 浮层声明了 draggable 后，宿主在 setDragRegion 划定的区域内自己完成按下、
 * 移动、吸附，并回传 dragStart / dragEnd（带 dp 坐标）。页面若同时监听
 * pointerdown 去抢事件，两套逻辑会互相打断，表现为「拖不动」。
 * 因此这里只保留「点按 / 长按」的判定，位置一律以宿主回传的值为准。
 */
/**
 * 按下即响应。
 *
 * 挂 window 而不是只挂 canvas：宿主接管拖拽区时不一定把事件派发到画布上，
 * 但 window 级监听通常仍能收到。这个通道让「拎起来」不依赖宿主的拖拽判定，
 * 从而消除按下后的延迟。
 */
function onImmediatePointerDown(event: PointerEvent): void {
  unlockAudio();
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  ensureDragClip();
  if (phase !== 'drag') dispatch({ type: 'dragStart' });
}

function onPointerDownEvent(event: PointerEvent): void {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  unlockAudio();
  // 按下即「被拎起来」：不等宿主 dragStart，也不等素材加载。
  // 宿主的 dragStart 只用于标记拖拽状态，动画已经在播了。
  ensureDragClip();
  if (phase !== 'drag') dispatch({ type: 'dragStart' });

  const now = performance.now() / 1000;
  drag = {
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    startAt: now,
    moved: false,
    trail: [{ t: now, x: event.clientX, y: event.clientY }],
    pointerId: event.pointerId,
    originX: originX.value,
    originY: originY.value
  };
}

/** 记录轨迹：宿主负责移动窗口，这里只用来估算松手速度。 */
function onPointerMoveEvent(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) > 6) drag.moved = true;
  const now = performance.now() / 1000;
  drag.trail.push({ t: now, x: event.clientX, y: event.clientY });
  if (drag.trail.length > 60) drag.trail.shift();
  drag.lastX = event.clientX;
  drag.lastY = event.clientY;
}

/** 宿主松手：位置以宿主为准，结束拖拽并回到待机。 */
function onHostDragEnd(payload: Record<string, unknown>): void {
  clearLongPressReset();
  drag = null;
  dragActive.value = false;
  flushLayout();
  if (typeof payload.x === 'number') originX.value = payload.x;
  if (typeof payload.y === 'number') originY.value = payload.y;
  dispatch({ type: 'dragEnd', settled: true });
}

/** 宿主判定为点按（非拖拽）。 */
function onHostClick(): void {
  clearLongPressReset();
  drag = null;
  dragActive.value = false;
  playClickSound();
  quietUntil = Date.now() + settings.value.behavior.tapQuietMs;
  // 只有真的在拖拽阶段才需要先收尾；否则 dragEnd 会立刻把 tap 动画打断。
  if (phase === 'drag') dispatch({ type: 'dragEnd', settled: true });
  dispatch({ type: 'tap' });
  void aicode.overlay.postMessage({ type: 'pet.tap' }).catch(() => {});
}

/* ---------------------------------------------------------------- 消息 */

function parse(raw: OverlayMessage): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

function applySettings(raw: unknown): void {
  settings.value = normalizeSettings(raw);
  // 尺寸/面积可能变了，清掉缓存让 layout 重算窗口。
  maxSizeCache = null;
  void aicode.overlay
    .setVisibilityPolicy(settings.value.pet.alwaysOnTop ? 'always' : 'foreground')
    .catch(() => {});
  layout();
}

function applyState(raw: Record<string, unknown>): void {
  const previous = state.value;
  state.value = {
    sleeping: raw.sleeping === true,
    runActive: raw.runActive === true,
    toolsActive: typeof raw.toolsActive === 'number' ? raw.toolsActive : 0,
    mood: typeof raw.mood === 'number' ? raw.mood : MOOD_DEFAULT,
    lastAnimation: (raw.lastAnimation as PetState['lastAnimation']) ?? null,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
  };

  // 插件进程推来的是一种「期望」；页面状态机自己维护真实的播放阶段。
  if (state.value.sleeping && !previous.sleeping) dispatch({ type: 'sleep' });
  if (!state.value.sleeping && previous.sleeping) dispatch({ type: 'wake' });
  if (state.value.runActive && !previous.runActive) dispatch({ type: 'runStarted' });
  if (!state.value.runActive && previous.runActive) {
    dispatch({ type: 'runFinished', status: 'success' });
  }
  if (state.value.toolsActive > previous.toolsActive) {
    for (let i = previous.toolsActive; i < state.value.toolsActive; i += 1) {
      dispatch({ type: 'toolStarted' });
    }
  } else if (state.value.toolsActive < previous.toolsActive) {
    for (let i = state.value.toolsActive; i < previous.toolsActive; i += 1) {
      dispatch({ type: 'toolFinished' });
    }
  }
}

function onMessage(raw: OverlayMessage): void {
  const message = parse(raw);
  const type = typeof message.type === 'string' ? message.type : '';
  switch (type) {
    case 'pet.settings':
      applySettings(message.settings);
      break;
    case 'pet.state':
      if (message.state && typeof message.state === 'object') {
        applyState(message.state as Record<string, unknown>);
      }
      break;
    case 'pet.speech':
      playSpeech((message.audio as SpeechAudio) ?? null);
      break;
    case 'pet.assetChunk':
      settleAsset(message);
      break;
    case 'pet.assets':
      downloaded.value = new Set(
        Array.isArray(message.names) ? message.names.filter((n): n is string => typeof n === 'string') : []
      );
      break;
    case 'pet.play':
      if (typeof message.name === 'string') {
        const entry = findEntry(items.value, message.name);
        if (entry) {
          void resolveSource(entry).then((url) => {
            if (!url) return;
            void engine.value?.play({ name: entry.name, url, loop: false, noMirror: entry.noMirror }, true);
          });
        }
      }
      break;
    case 'dragStart':
      dragActive.value = true;
      dispatch({ type: 'dragStart' });
      break;
    case 'longPress':
      // 宿主判定长按后只发这个事件，不会补发 dragStart。
      // 长按期间要显示「被拎起来」的姿态（菜单已移除，这里只做动作反馈）。
      ensureDragClip();
      dragActive.value = true;
      if (phase !== 'drag') dispatch({ type: 'dragStart' });
      // 兜底：长按后若没有后续 dragEnd（例如原地松手），一段时间后自动复位，
      // 否则会一直停在拖拽姿态。
      scheduleLongPressReset();
      break;
    case 'dragEnd':
      onHostDragEnd(message);
      break;
    case 'click':
      onHostClick();
      break;
    case 'pet.snap':
      if (typeof message.edge === 'string' && message.edge) {
        facing.value = message.edge === 'left' ? 1 : message.edge === 'right' ? -1 : facing.value;
        if (engine.value) engine.value.setFacing(facing.value < 0);
      }
      break;
    case 'appState':
      engine.value?.setSuspended(message.foreground !== true);
      break;
    default:
      break;
  }
}

/* ---------------------------------------------------------------- 生命周期 */

/**
 * 预热常用动作。
 *
 * 拖拽动作必须在按下前就绪，否则第一下拖动会明显延迟。
 * 这里把待机与拖拽素材提前读进 video 缓冲，失败不影响启动。
 */
async function warmUp(): Promise<void> {
  const ready = playableNames();
  // 预热顺序即优先级：拖拽最影响手感，其次待机与点击、工作状态。
  const order = ['drag', 'idle', 'click', 'turn'];
  const picked: AnimationEntry[] = [];
  for (const cat of order) {
    for (const entry of items.value) {
      if (entry.cat !== cat || !ready.has(entry.name)) continue;
      picked.push(entry);
    }
  }
  // 包内的核心动作也一并预热：它们本来就在本地，读盘很快。
  for (const entry of items.value) {
    if (entry.core && ready.has(entry.name) && !picked.includes(entry)) picked.push(entry);
  }

  const sources: Array<{ name: string; url: string; loop: boolean; noMirror: boolean }> = [];
  for (const entry of picked) {
    try {
      const url = await resolveSource(entry);
      if (!url) continue;
      const clip = { name: entry.name, url, loop: isLoopingCat(entry.cat), noMirror: entry.noMirror };
      if (entry.cat === 'drag' && !dragClip) dragClip = clip;
      sources.push(clip);
    } catch {
      // 单个失败不影响其它。
    }
  }
  await engine.value?.preloadMany(sources);
}

/** 该分类默认是否循环播放。 */
function isLoopingCat(cat: string): boolean {
  return cat === 'drag' || cat === 'idle' || cat === 'turn';
}

/** 预解析好的拖拽素材，按下指针即可零等待切换。 */
let dragClip: { name: string; url: string; loop: boolean; noMirror: boolean } | null = null;

/** 启动时把拖拽素材备好并进缓存，保证长按/拖动立刻有画面。 */
async function primeDragClip(): Promise<void> {
  const entry = items.value.find((item) => item.cat === 'drag');
  if (!entry) return;
  try {
    const url = await resolveSource(entry);
    if (!url) return;
    dragClip = { name: entry.name, url, loop: true, noMirror: entry.noMirror };
    await engine.value?.preload(dragClip);
  } catch {
    // 失败就退回按需加载。
  }
}

let longPressResetTimer: ReturnType<typeof setTimeout> | null = null;

/** 长按后无后续事件时自动复位到待机。 */
function scheduleLongPressReset(): void {
  if (longPressResetTimer) clearTimeout(longPressResetTimer);
  longPressResetTimer = setTimeout(() => {
    longPressResetTimer = null;
    if (phase !== 'drag') return;
    dragActive.value = false;
    dispatch({ type: 'dragEnd', settled: true });
  }, 2500);
}

function clearLongPressReset(): void {
  if (longPressResetTimer) clearTimeout(longPressResetTimer);
  longPressResetTimer = null;
}

function ensureDragClip(): void {
  if (dragClip) return;
  const entry = items.value.find((item) => item.cat === 'drag');
  if (!entry) return;
  void resolveSource(entry).then((url) => {
    if (url) dragClip = { name: entry.name, url, loop: true, noMirror: entry.noMirror };
  }).catch(() => {});
}

async function boot(): Promise<void> {
  const loaded = await loadCatalog();
  catalog.value = loaded.catalog;
  items.value = loaded.items;

  const canvas = canvasEl.value;
  if (canvas) {
    canvas.addEventListener('pointerdown', unlockAudio, { passive: true });
  }
  mountCanvas();

  const el = rootEl.value;
  if (el) {
    engine.value = new AnimationEngine(el, {
      onEnded: () => dispatch({ type: 'clipEnd' }),
      onError: (name, reason) => flashNotice(name + '：' + reason)
    });
  }

  await syncOverlayGeometry();

  // 先把拖拽素材解析好并交给引擎缓存，再继续启动。
  // 这个必须 await：否则用户刚进来就长按/拖动时，素材还在加载，
  // 表现为「按住了但没被拎起来」。
  await primeDragClip();
  void warmUp();

  dispatch({ type: 'ready' });
  startFrameLoop();
  window.addEventListener('resize', mountCanvas);

  // 公告板：让进程知道页面准备好了。
  void aicode.overlay.postMessage({ type: 'pet.ready' }).catch(() => {});
}

onMounted(() => {
  offMessage = aicode.overlay.onMessage(onMessage);
  window.addEventListener('pointerdown', onImmediatePointerDown, { passive: true });
  void boot().catch((error) => {
    flashNotice('初始化失败：' + (error as Error).message, 6000);
  });
});

onBeforeUnmount(() => {
  if (offMessage) offMessage();
  stopFrameLoop();
  if (idleTimer) clearTimeout(idleTimer);
  if (noticeTimer) clearTimeout(noticeTimer);
  clearLongPressReset();
  window.removeEventListener('resize', mountCanvas);
  engine.value?.dispose();
  engine.value = null;
  void audioCtx?.close().catch(() => {});
  audioCtx = null;
});
</script>

<style>
html,
body {
  margin: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent;
  color: var(--aicode-on-surface);
  font-family: var(--aicode-font-sans, system-ui, sans-serif);
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
}

* {
  box-sizing: border-box;
}

button {
  font: inherit;
}

/* 宿主页面把应用挂到 #app，浮层窗口的整体高度由它撑开，
   否则 flex 子项会按内容收缩，角色看起来被挤到画布上半部分。 */
#app {
  width: 100%;
  height: 100%;
}

.pet-root {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
}

.pet-canvas {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 100%;
  display: block;
  width: 100%;
  touch-action: none;
}

.pet-root.dragging .pet-canvas {
  cursor: grabbing;
}

/* 气泡绝对定位：不参与文档流，避免出现时挤压画布把角色挤没。 */
/*
 * 气泡宽度按内容自适应，最小 120px：
 * 桌宠窗口可能只有 50dp 宽，若让气泡跟着窗口左右留边，可用宽度只剩几十像素，
 * 中文会被逐字折行，看起来就是“竖着的一列”。这里允许气泡超出窗口宽度绘制，
 * 浮层本身不裁剪子元素，视觉上仍然完整。
 */
.bubble {
  position: absolute;
  /* 宽度只跟角色本体走，不铺满窗口。
     窗口还要容纳挥手/道具的横向余量，铺满会让气泡比角色宽出好几倍。 */
  left: 50%;
  transform: translateX(-50%);
  width: var(--bubble-w, 120px);
  top: 2px;
  display: flex;
  align-items: flex-start;
  padding: 5px 7px;
  border-radius: 12px;
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.18);
  font-size: calc(11px * var(--aicode-font-scale));
  line-height: 1.35;
  z-index: 3;
}

.bubble.below {
  top: auto;
  bottom: 2px;
}

.bubble-viewport {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.bubble-text {
  /* 永远是单行、按自然宽度排布：不做省略号截断，超出部分靠滚动显示。 */
  display: inline-block;
  white-space: nowrap;
  vertical-align: top;
}

/* 超长文字：单向循环左移，文字整体滚出后再从右侧进入，不做回弹。 */
.bubble-text.scrolling {
  text-overflow: clip;
  will-change: transform;
}

.notice {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  padding: 5px 8px;
  border-radius: 8px;
  background: rgba(20, 24, 34, 0.86);
  color: #fff;
  font-size: 11px;
  text-align: center;
  z-index: 6;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .notice {
    transition: none;
  }
}
</style>
