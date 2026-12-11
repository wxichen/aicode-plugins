<template>
  <div
    ref="rootEl"
    class="pet-root"
    :class="{ dragging: dragActive }"
    :style="{
      '--work-status-size': workStatusSize + 'px',
      '--work-status-scale': workStatusScale,
      '--work-status-top': workStatusPosition + '%',
      '--work-status-viewport': workStatusViewport + 'px',
      '--work-status-outline': workStatusOutline / 100,
      '--work-status-outline-w': workStatusOutlineWidth + 'px',
      '--work-status-outline-c': workStatusOutlineColor,
      '--work-status-shadow-blur': workStatusShadow / 100,
      '--work-status-shadow-y': workStatusShadowY + 'px',
      '--work-status-shadow-r': workStatusShadowRadius + 'px',
      '--work-status-color': settings.workStatus.color
    }"
  >
    <canvas ref="canvasEl" class="pet-canvas" @pointerdown="onPointerDownEvent" @pointermove="onPointerMoveEvent"></canvas>

    <!--
      文字不挂背景板：深色底在透明窗上很显眼，且会盖住角色。
      改用描边 + 轻投影，在深色/浅色壁纸上都能看清。
      内容放在内层：超长时需要平移内层，外层负责裁切。
    -->
    <div
      v-if="workStatusShown"
      ref="workStatusEl"
      class="work-status"
      :class="{ outline: settings.workStatus.outlineBox }"
    >
      <span class="work-status-inner" :class="{ scrolling: workStatusScrolling }">
        {{ workStatusShown }}
      </span>
    </div>

    <div v-if="notice" class="notice">{{ notice }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { OverlayMessage } from '@jieapi/plugin-sdk/page';
import {
  DEFAULT_SETTINGS,
  MOOD_DEFAULT,
  BOTTOM_GAP_DP,
  autoOutlineColor,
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
import { maxActionSize as coreMaxActionSize, workStatusPad } from '../core/geometry';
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

/** 已经应用过的配置签名；pullSettings 据此判断是否还要继续请求。 */
let pulledSignature = '';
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

/** 当前工作状态文字；空字符串表示不显示。 */
const workStatusText = ref('');

/**
 * 设置页的实时预览覆盖值。
 *
 * 拖滑块时还没有保存，不能让临时值污染真实设置，
 * 所以单独存一份覆盖量；预览结束后清空，自然回落到已保存的设置。
 */
const previewPos = ref<number | null>(null);
const previewSize = ref<number | null>(null);
const previewOutline = ref<number | null>(null);
const previewShadow = ref<number | null>(null);
const previewSample = ref('');

/** 文字纵向位置（窗口高度的百分比），预览优先。 */
const workStatusPosition = computed(() =>
  previewPos.value ?? settings.value.workStatus.textPosition
);
/** 文字字号，预览优先。 */
const workStatusSize = computed(() => previewSize.value ?? settings.value.workStatus.textSize);

/**
 * 实际字号靠缩放实现，基准 20px。
 *
 * WebView 有最小字号（实测 8px），直接写 font-size: 5px 会被强制拉回 8px，
 * 所以统一用 20px 排字再缩到目标比例，5 与 8 的差别才看得出来。
 */
const WORK_STATUS_BASE_FONT = 20;
const workStatusScale = computed(
  () => (workStatusSize.value / WORK_STATUS_BASE_FONT).toFixed(4)
);
/**
 * 投影的偏移与模糊半径。
 *
 * 注意字是一层 `scale()` 缩小的，投影也会跟着缩。
 * 若按字号算好再用，字 5（缩放 0.25）时半径 3px 实际只剩 0.75px，
 * 拖到 100 也看不出来。所以这里先按字号定比例，再除回缩放比，
 * 让屏幕上看到的强度与滑块档位一致。
 */
const workStatusShadowY = computed(() => {
  const base = Math.max(1, Math.round(workStatusSize.value * 0.15));
  return Math.max(1, Math.round(base / (workStatusSize.value / WORK_STATUS_BASE_FONT)));
});
const workStatusShadowRadius = computed(() => {
  const base = Math.max(2, Math.round(workStatusSize.value * 0.5));
  return Math.max(2, Math.round(base / (workStatusSize.value / WORK_STATUS_BASE_FONT)));
});
const workStatusOutline = computed(
  () => previewOutline.value ?? settings.value.workStatus.outline
);

/**
 * 描边颜色：自动取与文字相反的明暗。
 *
 * 描边的作用是把字从背景里“抠”出来，必须与字色成反差：
 * 黑字配白边、白字配黑边。写死黑色时，黑字就等于没有描边。
 */
const workStatusOutlineColor = computed(() => {
  // 用户指定了就用手动色；空串表示自动反色。
  const manual = settings.value.workStatus.outlineColor;
  if (manual) return manual;
  /*
   * 自动色在核心层给的是纯黑白 hex（设置页取色器只能回显 hex），
   * 这里转成带透明度的 rgba：纯黑边在浅底上太生硬，略微透明更像阴影过渡。
   */
  const hex = autoOutlineColor(settings.value.workStatus.color);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, 0.9)`;
});

/**
 * 描边粗细：滑块 0–100 映射到 0–0.9px，再除回缩放比。
 *
 * `-webkit-text-stroke` 是沿字形内外各半描边，同样数值看上去比四向阴影细，
 * 所以上限取 0.9px 而不是 1.2px。补偿缩放的原因不变：
 * 字被 scale 缩小后描边也会跟着缩，不除回来的话小字号下就看不见了。
 */
const workStatusOutlineWidth = computed(() => {
  const base = (workStatusOutline.value / 100) * 0.9;
  if (base <= 0) return 0;
  return Math.max(0.2, base / (workStatusSize.value / WORK_STATUS_BASE_FONT));
});
/** 投影强度（0–100），预览优先。 */
const workStatusShadow = computed(
  () => previewShadow.value ?? settings.value.workStatus.shadow
);
/** 预览时若没有真实任务在跑，用一句示意文字让位置可见。 */
const workStatusShown = computed(
  () => workStatusText.value || (previewPos.value !== null ? previewSample.value : '')
);
/** 文字过长时是否滚动（由实测宽度决定）；短文字直接居中显示。 */
const workStatusScrolling = ref(false);
/** 工作状态文本节点，用于测量是否溢出。 */
const workStatusEl = ref<HTMLElement | null>(null);
/** 容器可视宽度（px），滚动动画据此算位移终点。 */
const workStatusViewport = ref(0);

const engine = shallowRef<AnimationEngine | null>(null);
/** 角色朝向：1 朝右，-1 朝左。 */
const facing = ref(1);
/** 窗口在屏幕上的位置（dp），由宿主同步。 */
const originX = ref(0);
const originY = ref(0);
const windowWidth = ref(240);
const windowHeight = ref(260);
/** 是否已至少向宿主下发过一次尺寸校正；用于 `layout()` 的短路判断。 */
let sizedOnce = false;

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
  const base = maxActionSize(settings.value.pet.size);
  reportDiag('layout 触发 | want=' + base.width + 'x' + base.height);
  // 尺寸已经对就不发 resize：设置推送、启动报到的场景里窗口多半早已合适，
  // 白跑一次 resize + self() 往返只会把画面往后拖。
  // 但必须等至少校正过一次（sizedOnce）才敢短路：windowWidth 的初值是常量，
  // 巧合等于目标值时短路，旧窗口就会被误当成已调好。
  if (
    sizedOnce &&
    base.width === windowWidth.value &&
    base.height === windowHeight.value
  ) {
    mountCanvas();
    return;
  }
  void applyWindowSize(base.width, base.height);
}

/**
 * 把宿主窗口调整到目标尺寸。
 *
 * `overlay.resize()` 会返回**实际生效的尺寸**，直接采用返回值，
 * 不需要再单独查一次。若返回的尺寸与目标不符，说明宿主没接受这次调整
 * （插件更新后沿用旧窗口时常见），再试一次。
 *
 * 拿到真实尺寸后立刻按它重建画布：画布 CSS 是 100%、跟随真实窗口，
 * backing 必须与之匹配，否则浏览器会拉伸画面——那就是「被裁剪」的观感。
 */
async function applyWindowSize(targetW: number, targetH: number): Promise<void> {
  const applied = await resizeTo(targetW, targetH);
  sizedOnce = true;
  if (applied.width === targetW && applied.height === targetH) {
    windowWidth.value = targetW;
    windowHeight.value = targetH;
    window.setTimeout(mountCanvas, 60);
    return;
  }
  // 宿主没照办：再发一次。
  const retry = await resizeTo(targetW, targetH);
  windowWidth.value = retry.width;
  windowHeight.value = retry.height;
  window.setTimeout(mountCanvas, 60);
  reportDiag('窗口已调整');
}

/**
 * 发一次 resize，返回**宿主真实的窗口尺寸**。
 *
 * 不能用 `resize()` 的返回值判断成败：它只是把请求值原样带回，
 * 即使宿主没真正改窗口也会「看起来成功」。必须用 `self()` 读回实际尺寸。
 * 早先 catch 里直接返回目标值，把失败伪装成成功——
 * 日志里 `target=240x260` 而 `css=48x56`（48dp 是宿主下限）就是这么来的，
 * 窗口一直卡在最小尺寸，角色自然显得极小。
 */
async function resizeTo(targetW: number, targetH: number): Promise<{ width: number; height: number }> {
  // 确认 aicode.overlay.resize 是否真的存在——它由宿主注入的脚本提供，
  // 若缺失，调用会抛 TypeError，而早先被 catch 吞掉，看起来像「resize 没效果」。
  const bridge = aicode?.overlay as { resize?: unknown } | undefined;
  reportDiag(
    'resize 前 | hasResize=' + (typeof bridge?.resize === 'function') +
      ' want=' + targetW + 'x' + targetH
  );
  try {
    const ret = await aicode.overlay.resize(targetW, targetH);
    reportDiag('resize 返回 | ' + JSON.stringify(ret ?? null));
  } catch (error) {
    reportDiag('resize 抛错：' + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const self = await aicode.overlay.self();
    const width = typeof self.width === 'number' && self.width > 0 ? self.width : targetW;
    const height = typeof self.height === 'number' && self.height > 0 ? self.height : targetH;
    return { width, height };
  } catch {
    return { width: targetW, height: targetH };
  }
}


/**
 * 所有动作里最大的窗口需求（dp）。
 *
 * 计算逻辑在 `core/geometry.ts`，进程侧创建窗口时用同一条公式，
 * 避免「进程按一套算、页面按另一套纠正」导致窗口尺寸对不上。
 */
function maxActionSize(size: number): { width: number; height: number } {
  const pet = settings.value.pet;
  return coreMaxActionSize(items.value, {
    size,
    areaPercent: pet.areaPercent,
    areaFineTune: pet.areaFineTune,
    areaInset: pet.areaInset,
    // 文字开启时要给它在角色之外留出上下空间，否则 0% 与 100% 都贴在角色身上。
    statusPad: showWorkStatus.value ? workStatusPad(workStatusSize.value) : 0
  });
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

/**
 * 按当前动作实际要画的范围，算出「完整落在画布内」的最大角色高度（设备像素）。
 *
 * 窗口尺寸由设置决定，理应一直够大；但插件更新后宿主可能沿用旧窗口，
 * 此时窗口比需求小，按 size 原样绘制就会越界被裁。
 * 这里直接用 paintRect 试算：从期望身高开始，超出就等比收缩。
 * 用试算而不是解析式，是因为脚底对齐、中心对齐、留白都参与了定位，
 * 手推公式极易算错（前一版就是）。
 */
function fitBodyToCanvas(
  entry: AnimationEntry | null,
  canvasW: number,
  canvasH: number,
  sizeDp: number,
  dpr: number,
  gapPx: number
): number {
  const want = Math.round(sizeDp * dpr);
  if (!entry || entry.char[2] <= 8) return want;

  const fits = (body: number): boolean => {
    const r = paintRect(entry, canvasW, canvasH, body, gapPx);
    return r.dx >= -1 && r.dy >= -1 && r.dx + r.dw <= canvasW + 1 && r.dy + r.dh <= canvasH + 1;
  };
  if (fits(want)) return want;

  // 二分出能放下的最大值：等比缩小，最多 12 次即可收敛到 1px。
  let lo = 8;
  let hi = want;
  for (let i = 0; i < 12 && hi - lo > 1; i += 1) {
    const mid = Math.round((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return Math.max(8, lo);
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
  // 角色按设置的高度绘制，但**必须保证该动作完整落在画布内**。
  //
  // 宿主窗口可能比「所有动作的最大需求」还小（插件更新后沿用旧窗口时会这样），
  // 此时按 size 原样绘制就会越界被裁——不同动作的包围盒差异很大，
  // 不能用统一的百分比估算，必须按**当前动作的 box** 反推上限。
  // 脚底留白：精细模式下用用户设的底边内缩，否则随显示面积收缩。
  const areaRatio = Math.max(0, Math.min(100, settings.value.pet.areaPercent)) / 100;
  const fine = settings.value.pet.areaFineTune;
  const baseGapPx = fine
    ? Math.max(0, settings.value.pet.areaInset.bottom) * dpr
    : BOTTOM_GAP_DP * dpr * areaRatio;
  //
  // 窗口为了给状态文字腾位置，上下各多留了 statusPad；
  // paintRect 是“脚底贴画布底部”定位，不补偿的话角色会整体下沉，
  // 留白全堆到上方，0% 依然压在头顶。把这段补回底部间距，角色就居中。
  const statusPadPx = showWorkStatus.value ? workStatusPad(workStatusSize.value) * dpr : 0;
  const gapPx = baseGapPx + statusPadPx;
  // 按当前动作的包围盒收缩到画布内，避免窗口偏小时被裁。
  const bodyPx = fitBodyToCanvas(
    entry,
    canvas.width,
    canvas.height,
    settings.value.pet.size,
    dpr,
    gapPx
  );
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
    // 工作结束的提示音是自动触发的，没有用户手势；AudioContext 可能仍是
    // suspended，直接 start 会静默无声。能 resume 就 resume，不能就等下次手势。
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {});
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
/**
 * 同步窗口位置。
 *
 * **不覆盖 width/height**：这两个值代表「我们想要的窗口尺寸」，
 * 由 `applyWindowSize()` 负责下发并核对。若在这里用宿主的实际尺寸覆盖，
 * 插件更新后读到的是旧窗口尺寸，`layout()` 会认为「已经对了」而不再纠正，
 * 画面就一直是裁的。
 */
async function syncOverlayGeometry(): Promise<void> {
  try {
    const self = await aicode.overlay.self();
    if (typeof self.x === 'number') originX.value = self.x;
    if (typeof self.y === 'number') originY.value = self.y;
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

/** 两个开关都开着才显示工作状态文字。 */
const showWorkStatus = computed(
  () => settings.value.workStatusEnabled && settings.value.workStatus.textEnabled
);

function applySettings(raw: unknown): void {
  settings.value = normalizeSettings(raw);
  // 记下「已经拿到真实配置」，pullSettings 的轮询据此结束。
  pulledSignature = JSON.stringify(settings.value);
  // 开关关掉或跟随运行状态被关闭时，旧文字不应该继续挂着。
  // 但预览期间例外：使用者在调位置，正要看着它，不能因为开关状态把它抹掉。
  if (!showWorkStatus.value && previewPos.value === null) workStatusText.value = '';
  // 字号变了会影响是否溢出，重新量一次。
  scheduleWorkStatusMeasure();
  void aicode.overlay
    .setVisibilityPolicy(settings.value.pet.alwaysOnTop ? 'always' : 'foreground')
    .catch(() => {});
  // 无条件校正窗口：设置到达后尺寸必须立即生效。
  // `layout()` 在拖动中会把工作推迟，而插件更新后正是「刚启动、还没拖动」的时机，
  // 一旦漏掉这次调整，画面就会一直按旧窗口渲染。
  layout();
  reportDiag('设置已应用');
}

/**
 * 渲染进程推来的工作状态文字。
 *
 * `finished` 表示这一轮工作结束：除了显示文字，还要在点击音效打开时
 * 敲一下提示音——使用者往往不在看屏幕，声音是提醒。
 */
function applyWorkStatus(message: Record<string, unknown>): void {
  const text = typeof message.text === 'string' ? message.text : '';
  workStatusText.value = showWorkStatus.value ? text : '';
  scheduleWorkStatusMeasure();
  if (message.finished === true && settings.value.pet.clickSound) {
    playClickSound();
  }
}

/**
 * 设置页拖滑块时的实时预览。
 *
 * 只看数字看不出文字落在角色哪里，把临时位置/字号推过来直接渲染，
 * 使用者能一边拖一边看。没有真实任务在跑时用一句示意文字占位。
 */
function applyWorkStatusPreview(message: Record<string, unknown>): void {
  const pos = Number(message.textPosition);
  const size = Number(message.textSize);
  const outline = Number(message.outline);
  const shadow = Number(message.shadow);
  if (Number.isFinite(pos)) previewPos.value = pos;
  if (Number.isFinite(size)) previewSize.value = size;
  if (Number.isFinite(outline)) previewOutline.value = outline;
  if (Number.isFinite(shadow)) previewShadow.value = shadow;
  const sample = typeof message.sample === 'string' ? message.sample : '';
  previewSample.value = sample || '工作状态示例';
  armPreviewTimeout();
  scheduleWorkStatusMeasure();
}

/**
 * 预览兜底超时。
 *
 * 预览结束原本完全依赖 `previewEnd` 消息；只要那条消息没送到（页面被回收、
 * 通道重启、页面切走时定时器被清），示例文字就会一直挂在浮层上。
 * 这里自己计时：超过 watchdog 没再收到预览请求，就自动退出预览。
 */
const PREVIEW_WATCHDOG_MS = 12_000;
let previewWatchdog: ReturnType<typeof setTimeout> | null = null;

function armPreviewTimeout(): void {
  if (previewWatchdog) clearTimeout(previewWatchdog);
  previewWatchdog = setTimeout(() => {
    previewWatchdog = null;
    endWorkStatusPreview();
  }, PREVIEW_WATCHDOG_MS);
}

function endWorkStatusPreview(): void {
  if (previewWatchdog) {
    clearTimeout(previewWatchdog);
    previewWatchdog = null;
  }
  previewPos.value = null;
  previewSize.value = null;
  previewOutline.value = null;
  previewShadow.value = null;
  previewSample.value = '';
  scheduleWorkStatusMeasure();
}

/**
 * 量一下文字是否比容器宽，决定要不要滚动。
 *
 * 必须在未滚动状态下量：滚动会把内层改成 `width: max-content`，
 * 那时再量永远“没溢出”，一旦开了就再也关不掉。
 * 因此先清掉滚动类，量完再根据结果决定是否加回。
 */
function scheduleWorkStatusMeasure(): void {
  void nextTick(() => {
    const el = workStatusEl.value;
    if (!el) {
      workStatusScrolling.value = false;
      workStatusViewport.value = 0;
      return;
    }
    const inner = el.firstElementChild as HTMLElement | null;
    if (!inner) {
      workStatusScrolling.value = false;
      return;
    }
    // clientWidth 含左右 padding，文字实际可用的宽度要扣掉它。
    const style = window.getComputedStyle(el);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const available = Math.max(1, el.clientWidth - padX);
    workStatusViewport.value = available;
    if (workStatusScrolling.value) {
      // 先退回普通排版，下一帧再量，否则读到的是滚动布局。
      workStatusScrolling.value = false;
      void nextTick(() => finalizeMeasure(inner, available));
      return;
    }
    finalizeMeasure(inner, available);
  });
}

function finalizeMeasure(inner: HTMLElement, available: number): void {
  /*
   * 整块字被 `scale()` 缩小过，测出来的是「视觉宽度」，而容器宽度是未缩放的像素。
   * 两者量纲不同，直接比较会让大字号明明溢出却不滚动、小字号明明不溢出却滚动。
   * 把容器宽度换算到同一坐标系（布局像素）再比。
   */
  const scale = workStatusSize.value / WORK_STATUS_BASE_FONT;
  const availableLayout = scale > 0 ? available / scale : available;
  const range = document.createRange();
  range.selectNodeContents(inner);
  // 同样换回布局坐标：getBoundingClientRect 给的是缩放后的视觉宽度。
  const neededVisual = range.getBoundingClientRect().width;
  range.detach();
  const neededLayout = scale > 0 ? neededVisual / scale : neededVisual;
  workStatusScrolling.value = availableLayout > 0 && neededLayout > availableLayout + 1;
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
    case 'pet.ping':
      // 回应存活探测：进程据此判断窗口是否真的还在。
      // 只靠「postMessage 不报错」无法区分「窗口还在」和「宿主接受了投递但窗口已销毁」，
      // 那会让进程误以为浮层存活，从而永远不重建——表现为关闭再开启后桌宠消失。
      void aicode.overlay.postMessage({ type: 'pet.pong' }).catch(() => {});
      break;
    case 'pet.settings':
      applySettings(message.settings);
      break;
    case 'pet.state':
      if (message.state && typeof message.state === 'object') {
        applyState(message.state as Record<string, unknown>);
      }
      break;
    case 'pet.workstatus':
      applyWorkStatus(message);
      break;
    case 'pet.workstatus.preview':
      applyWorkStatusPreview(message);
      break;
    case 'pet.workstatus.previewEnd':
      endWorkStatusPreview();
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
    case 'resize':
      // 宿主改完窗口会推这条消息，带上真实 dp 尺寸。
      // 拿到它就说明窗口确实变了，比 self() 轮询更可靠。
      if (typeof message.width === 'number' && typeof message.height === 'number') {
        windowWidth.value = message.width;
        windowHeight.value = message.height;
        window.setTimeout(mountCanvas, 30);
        reportDiag('收到 resize 消息');
      }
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

  dispatch({ type: 'ready' });
  startFrameLoop();
  window.addEventListener('resize', mountCanvas);

  // 先报到、再加载素材。
  // 窗口尺寸由进程推送的设置直接决定，与素材无关；
  // 原先把 pet.ready / 主动拉设置放在拖拽素材预载之后，
  // 等于让尺寸校正白等一次素材解码，表现为「更新后过一会儿才变回正常大小」。
  void aicode.overlay.postMessage({ type: 'pet.ready' }).catch(() => {});
  void pullSettings();

  // 预载拖拽素材保手感，但不再阻塞上报。
  // 若用户此时就按下，ensureDragClip / 按需加载仍会触发，只是第一下可能略有延迟。
  void primeDragClip();
  void warmUp();

  reportDiag('boot 完成');
}

/**
 * 主动向进程要设置并应用。
 *
 * 走 `ui.settings.get`（宿主 RPC），不经过 overlay 消息通道，
 * 因此不受 overlayId 失配影响。
/**
 * 把关键时刻的真实数值回报给进程，由进程写入应用日志。
 *
 * 页面侧没有 log()，而尺寸问题靠猜改了很多轮都没命中；
 * 这里直接上报「读了什么配置、算出的窗口、实际窗口、画布」，
 * 看一次日志就能定位到底哪一环不对。
 */
function reportDiag(tag: string): void {
  const canvas = canvasEl.value;
  void aicode.overlay
    .postMessage({
      type: 'pet.diag',
      tag,
      size: settings.value.pet.size,
      areaPercent: settings.value.pet.areaPercent,
      fine: settings.value.pet.areaFineTune,
      targetW: windowWidth.value,
      targetH: windowHeight.value,
      canvasW: canvas?.width ?? 0,
      canvasH: canvas?.height ?? 0,
      cssW: canvas?.clientWidth ?? 0,
      cssH: canvas?.clientHeight ?? 0,
      deviceDpr: window.devicePixelRatio || 1
    })
    .catch(() => {});
}

/**
 * 请进程重推一次设置。
 *
 * 浮层页面的桥只有 `overlay.*`，没有 `aicode.invoke`，所以此前这里
 * 调 `ui.settings.get` 每次都是 `METHOD_UNKNOWN`，被 catch 吞掉——
 * 「页面自拉配置」从来没有真正生效过。改走 `overlay.postMessage`，
 * 由进程在收到 `pet.hello` 后回推 `pet.settings`。
 *
 * 仍然要等：插件更新后进程刚启动，配置可能还没读完，此时回推的是默认值；
 * 进程侧在未就绪时会直接跳过，页面下一轮会再问。
 */
async function pullSettings(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await aicode.overlay.postMessage({ type: 'pet.hello' });
    } catch {
      // 单次失败继续重试。
    }
    if (pulledSignature) return;
    // 间隔递增，累计约 4 秒。
    await new Promise((resolve) => window.setTimeout(resolve, 200 + attempt * 100));
  }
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

.work-status {
  position: absolute;
  left: 50%;
  /*
   * 不夹取：位置本身已允许 -30%–130%，窗口也为文字留了上下留白，
   * 再夹一次会把超出窗口的位置重新按回角色身上。
   */
  top: var(--work-status-top, 88%);
  transform: translate(-50%, -50%);
  /*
   * 宽度必须固定：外层是绝对定位，宽度由内容决定，
   * 那样 clientWidth 永远等于 scrollWidth，溢出检测会完全失效。
   */
  width: 92%;
  /*
   * 用 flex 居中而不靠 margin: 0 auto。
   * 内层是按 20px 排字再 scale 缩小的，布局宽度远大于视觉宽度；
   * 靠 auto 外边距时居中发生在**布局宽度**上，缩放后视觉中心会偏左（实测偏 30px）。
   * flex 会把缩放后的盒子居中，实测中点与容器中点一致。
   */
  display: flex;
  justify-content: center;
  align-items: center;
  /* 只裁横向：纵向裁切会切掉字的上半/下半（基准字号 20px 高于行高）。 */
  overflow-x: hidden;
  overflow-y: visible;
  /*
   * 两侧留内边距：矢量描边和 paint-order 都会让描边向外扩张，
   * 紧贴容器边缘时最左/最右那笔的描边会被 overflow-x 裁掉。
   * 6px 覆盖最大描边（字号 5 时 CSS 值约 3.6px）。
   */
  padding: 0 6px;
  box-sizing: border-box;
  z-index: 5;
  pointer-events: none;
}

/* 文字区域的常驻虚线框：开关打开就一直显示，框住文字本身的占位。 */
.work-status.outline .work-status-inner {
  outline: 1px dashed rgba(74, 91, 214, 0.7);
  outline-offset: 3px;
  border-radius: 4px;
}

/*
 * 不画背景板：深色底在透明悬浮窗上很抢眼，也会盖住角色。
 *
 * 可读性由两层阴影叠出来，强度分开控制：
 * - 描边（--work-status-outline）：四向阴影把字从背景里“抠”出来，
 *   强度 0 时完全去掉，字就只剩白字。
 * - 投影（--work-status-shadow）：向下的柔化投影，作用是让字在
 *   浅色壁纸上也有凹下去的一层，不参与描边的“重”感。
 */
.work-status-inner {
  /* 贴合内容宽度：短文字不在 92% 宽的外层里占满整行，
     虚线框才能框住文字本身。溢出时由 scrolling 覆盖为 max-content。 */
  display: block;
  width: fit-content;
  /* 居中由外层的 flex 负责，这里不再用 auto 外边距（会在布局宽度上居中）。 */
  /*
   * 字号必须写成固定的基准值，实际大小靠 scale 变换。
   * Android WebView 有最小字号（实测 8px）：直接写 font-size: 5px 仍按 8px 渲染，
   * 于是 5–8 档位看起来完全不变。放大基准字号就不会碰到那个下限。
   */
  font-size: 20px;
  transform: scale(var(--work-status-scale, 0.55));
  transform-origin: center center;
  line-height: 1.3;
  white-space: nowrap;
  color: var(--work-status-color, #fff);
  text-align: center;
  /*
   * 描边用矢量描边（-webkit-text-stroke），不用四向 text-shadow。
   *
   * 四向阴影在基准字号 20px 下要把偏移放大 4–5 倍才能抵消缩放，
   * 但阴影模糊只有 1px，放大后的偏移就成了硬边——缩回原尺寸后就是锯齿和毛边，
   * 强度越高越明显。矢量描边跟着字形轮廓走，由渲染器抗锯齿，粗细变大也不会毛。
   *
   * `paint-order: stroke fill` 是关键：默认顺序是 fill stroke，描边画在填充**之上**，
   * 且 stroke 向字形内外各占一半，于是黑色从边缘向内吃掉白色，
   * 强度越高字越细、看上去像在调文字粗细甚至变透明。
   * 改成先画 stroke 再画 fill，描边只留在字形外侧。
   */
  -webkit-text-stroke-width: var(--work-status-outline-w, 0px);
  -webkit-text-stroke-color: var(--work-status-outline-c, rgba(255, 255, 255, 0.92));
  paint-order: stroke fill;
  /*
   * 投影单独用 text-shadow：它是向内/向下扩散的柔化暗影，
   * 与描边职责不同，并且靠模糊打出层次，不会形生硬边。
   */
  text-shadow:
    0 calc(var(--work-status-shadow-y, 2px))
      calc(var(--work-status-shadow-r, 6px))
      rgba(0, 0, 0, calc(0.9 * var(--work-status-shadow-blur, 0.4)));
}

/*
 * 超长文字滚动：来回平移，比截断好读。
 * 终点为 `-100% + 可视宽度`：-100% 相对内层自身宽度，
 * 正好让文字尾部停在容器右缘。
 */
.work-status-inner.scrolling {
  /* 滚动时必须按内容宽度排，否则被外层夹住无法平移。 */
  width: max-content;
  animation: work-status-marquee 9s linear infinite alternate;
  padding-right: 12px;
}

@keyframes work-status-marquee {
  /*
   * 缩放必须写进关键帧：animation 里的 transform 会整体覆盖元素上的 scale，
   * 而位移量是未缩放的布局坐标，需要乘回缩放比才能对上视觉宽度。
   */
  from {
    transform: scale(var(--work-status-scale, 0.55)) translateX(0);
  }
  to {
    transform: scale(var(--work-status-scale, 0.55))
      translateX(calc((-100% + var(--work-status-viewport, 100px)) / var(--work-status-scale, 0.55)));
  }
}

@media (prefers-reduced-motion: reduce) {
  .work-status-inner.scrolling {
    animation: none;
  }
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
