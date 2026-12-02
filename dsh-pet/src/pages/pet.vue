<template>
  <div ref="rootEl" class="pet-root" :class="{ dragging: dragActive }">
    <div
      ref="bubbleEl"
      v-show="bubbleText"
      class="bubble"
      :class="bubbleEdge"
      :style="bubbleStyle"
    >
      <span class="bubble-text">{{ bubbleText }}</span>
      <button class="bubble-close" type="button" aria-label="收起气泡" @click.stop="dismissBubble">×</button>
    </div>

    <canvas ref="canvasEl" class="pet-canvas" @pointerdown="onPointerDown" @dblclick="onDoubleTap"></canvas>

    <div v-if="menuOpen" class="menu" :style="menuStyle">
      <button v-for="item in menuItems" :key="item.id" type="button" @click.stop="runMenu(item.id)">
        {{ item.label }}
      </button>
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
  computeGeometry,
  clampPosition,
  estimateReleaseVelocity,
  findEntry,
  isAtRest,
  isLooping,
  normalizeSettings,
  pickAnimation,
  throwStep,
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
  paintRect,
  pendingUrl,
  rememberUrl,
  setPending
} from './assets';

const MENU_ITEMS = [
  { id: 'headpat', label: '摸头' },
  { id: 'feed', label: '喂食' },
  { id: 'play', label: '来一段' },
  { id: 'sleep', label: '睡觉' },
  { id: 'size', label: '大小' },
  { id: 'settings', label: '设置' },
  { id: 'hide', label: '隐藏' }
] as const;

type MenuId = (typeof MENU_ITEMS)[number]['id'];

const rootEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const bubbleEl = ref<HTMLElement | null>(null);

const settings = ref<PetSettings>(DEFAULT_SETTINGS);
const state = ref<PetState>({
  sleeping: false,
  runActive: false,
  toolsActive: 0,
  mood: MOOD_DEFAULT,
  lastAnimation: null,
  lastText: '',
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

const bubbleText = ref('');
const menuOpen = ref(false);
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
const bubbleHeight = ref(34);

let ctx2d: CanvasRenderingContext2D | null = null;
let rafId = 0;
let lastFrameAt = 0;
const FRAME_ACTIVE_MS = 1000 / 25;
const FRAME_IDLE_MS = 1000 / 10;

let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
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
    const url = bundledUrl(entry.name + '.webm');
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

function layout(): void {
  const entry = currentEntry();
  const geo = computeGeometry({ size: settings.value.pet.size, entry, bubbleHeight: bubbleHeight.value });
  if (geo.width === windowWidth.value && geo.height === windowHeight.value) return;
  windowWidth.value = geo.width;
  windowHeight.value = geo.height;
  void aicode.overlay.resize(geo.width, geo.height).catch(() => {});
  void aicode.overlay
    .setVisibilityPolicy(settings.value.pet.alwaysOnTop ? 'always' : 'foreground')
    .catch(() => {});
}

function mountCanvas(): void {
  const canvas = canvasEl.value;
  if (!canvas) return;
  // 必须用布局尺寸，不能量 getBoundingClientRect：后者会把 Q 弹的 transform 算进去。
  const cssW = Math.max(1, canvas.clientWidth);
  const cssH = Math.max(1, canvas.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.round(cssW * dpr);
  const bh = Math.round(cssH * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
    ctx2d = canvas.getContext('2d');
    ctx2d?.clearRect(0, 0, bw, bh);
    lastFrameAt = 0;
  }
  void aicode.overlay
    .setDragRegion({ left: 0, top: 0, width: cssW, height: cssH })
    .catch(() => {});
}

function paint(now: number): void {
  const canvas = canvasEl.value;
  const context = ctx2d;
  const video = engine.value?.activeVideo() ?? null;
  if (!canvas || !context) return;
  const active = phase !== 'idle' && phase !== 'sleep' ? FRAME_ACTIVE_MS : FRAME_IDLE_MS;
  if (now - lastFrameAt < active) return;
  lastFrameAt = now;

  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!video) return;
  const entry = findEntry(items.value, engine.value?.currentName ?? '') ?? null;
  const rect = paintRect(entry, canvas.width, canvas.height, insetBottomPx());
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
}

/**
 * 画布下方被气泡占用的高度（设备像素）。
 * 气泡是独立 DOM 元素，画布本身铺满窗口，绘制时需要把这块让出来，
 * 否则角色会整体偏上、看起来像被裁掉下半身。
 */
function insetBottomPx(): number {
  const canvas = canvasEl.value;
  const bubble = bubbleEl.value;
  if (!canvas || !bubble || !bubbleText.value) return 0;
  const canvasRect = canvas.getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();
  const overlap = Math.max(0, canvasRect.bottom - bubbleRect.top);
  const dpr = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
  return overlap * dpr;
}

function frameLoop(now: number): void {
  paint(now);
  rafId = requestAnimationFrame(frameLoop);
}

/* ---------------------------------------------------------------- 状态 */

function currentEntry(): AnimationEntry | null {
  const name = engine.value?.currentName ?? '';
  return name ? findEntry(items.value, name) ?? null : null;
}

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
  layout();
  scheduleIdle();
}

async function onPhaseEntered(next: PetPhase): Promise<void> {
  if (next === 'drag') {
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

const bubbleStyle = computed(() => ({ minHeight: '30px' }));
const bubbleEdge = computed(() => (settings.value.bubble.placement === 'below' ? 'below' : 'above'));

function showBubble(text: string, options: { durationMs?: number } = {}): void {
  if (!text) return;
  bubbleText.value = text.slice(0, 240);
  if (bubbleTimer) clearTimeout(bubbleTimer);
  const duration = options.durationMs ?? settings.value.bubble.durationMs;
  bubbleTimer = setTimeout(() => {
    bubbleText.value = '';
    bubbleTimer = null;
  }, Math.max(1500, duration));
  queueMicrotask(() => syncBubbleHeight());
}

/** 气泡高度按实际内容量，并把窗口一起调大，避免两行文字被裁掉。 */
function syncBubbleHeight(): void {
  const el = bubbleEl.value;
  if (!el) return;
  const height = Math.ceil(el.getBoundingClientRect().height);
  if (!height) return;
  const next = Math.min(76, Math.max(34, height + 4));
  if (Math.abs(next - bubbleHeight.value) < 2) return;
  bubbleHeight.value = next;
  layout();
}

function dismissBubble(): void {
  bubbleText.value = '';
  if (bubbleTimer) clearTimeout(bubbleTimer);
  bubbleTimer = null;
}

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
let flyRaf = 0;
let flyState = { x: 0, y: 0, vx: 0, vy: 0 };
let longPressTimer: ReturnType<typeof setTimeout> | null = null;
let lastTapAt = 0;

function screenBounds(): { left: number; top: number; right: number; bottom: number } {
  return {
    left: 0,
    top: 0,
    right: Math.max(0, window.screen.width - windowWidth.value),
    bottom: Math.max(0, window.screen.height - windowHeight.value)
  };
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  unlockAudio();
  if (menuOpen.value) closeMenu();
  if (flyRaf) stopFly(true);

  const now = performance.now() / 1000;
  drag = {
    startX: event.screenX,
    startY: event.screenY,
    lastX: event.screenX,
    lastY: event.screenY,
    startAt: now,
    moved: false,
    trail: [{ t: now, x: event.screenX, y: event.screenY }],
    pointerId: event.pointerId,
    originX: originX.value,
    originY: originY.value
  };
  dragActive.value = true;
  try {
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  } catch {
    // 老内核不支持指针捕获，仍可依靠 window 上的监听。
  }
  if (longPressTimer) clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    longPressTimer = null;
    if (drag && !drag.moved) {
      drag = null;
      dragActive.value = false;
      void openMenu();
    }
  }, 500);
  dispatch({ type: 'dragStart' });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp, { once: true });
  window.addEventListener('pointercancel', onPointerUp, { once: true });
}

function onPointerMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const dx = event.screenX - drag.startX;
  const dy = event.screenY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) > 6) {
    drag.moved = true;
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }
  if (!drag.moved) return;

  const now = performance.now() / 1000;
  drag.trail.push({ t: now, x: event.screenX, y: event.screenY });
  if (drag.trail.length > 60) drag.trail.shift();
  drag.lastX = event.screenX;
  drag.lastY = event.screenY;

  const bounds = screenBounds();
  const next = clampPosition(drag.originX + dx, drag.originY + dy, bounds);
  originX.value = next.x;
  originY.value = next.y;
  void aicode.overlay.moveBy(dx - (next.x - drag.originX), dy - (next.y - drag.originY)).catch(() => {});
}

function onPointerUp(): void {
  window.removeEventListener('pointermove', onPointerMove);
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
  const session = drag;
  drag = null;
  dragActive.value = false;
  if (!session) return;

  if (!session.moved) {
    const now = Date.now();
    if (now - lastTapAt < 320) {
      lastTapAt = 0;
      void onDoubleTap();
      dispatch({ type: 'dragEnd', settled: true });
      return;
    }
    lastTapAt = now;
    playClickSound();
    quietUntil = now + settings.value.behavior.tapQuietMs;
    dispatch({ type: 'tap' });
    void aicode.overlay.postMessage({ type: 'pet.tap' }).catch(() => {});
    dispatch({ type: 'dragEnd', settled: true });
    return;
  }

  const now = performance.now() / 1000;
  const velocity = estimateReleaseVelocity(session.trail, now);
  const power = settings.value.throwPower;
  if (power > 0 && Math.hypot(velocity.vx, velocity.vy) > 500) {
    startFly(velocity.vx * power, velocity.vy * power);
    return;
  }
  dispatch({ type: 'dragEnd', settled: true });
}

function startFly(vx: number, vy: number): void {
  dispatch({ type: 'dragEnd', settled: false });
  const bounds = screenBounds();
  flyState = { x: originX.value, y: originY.value, vx, vy };
  let last = performance.now();
  const step = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const next = throwStep(flyState, dt, bounds);
    flyState = { x: next.x, y: next.y, vx: next.vx, vy: next.vy };
    void aicode.overlay.moveBy(next.x - originX.value, next.y - originY.value).catch(() => {});
    originX.value = next.x;
    originY.value = next.y;
    if (isAtRest(flyState, bounds, next.bounced)) {
      flyRaf = 0;
      dispatch({ type: 'land' });
      return;
    }
    flyRaf = requestAnimationFrame(step);
  };
  flyRaf = requestAnimationFrame(step);
}

function stopFly(landed: boolean): void {
  if (flyRaf) cancelAnimationFrame(flyRaf);
  flyRaf = 0;
  if (landed) dispatch({ type: 'land' });
}

async function onDoubleTap(): Promise<void> {
  unlockAudio();
  void aicode.overlay.postMessage({ type: 'pet.openSettings' }).catch(() => {});
  flashNotice('在「设置 → 插件 → AiCode 桌宠」里调整');
}

/* ---------------------------------------------------------------- 菜单 */

const menuStyle = computed(() => ({ left: '8px', right: '8px', bottom: '4px' }));
const menuItems = computed(() => {
  const list: Array<{ id: MenuId; label: string }> = MENU_ITEMS.map((item) => ({
    id: item.id,
    label: item.id === 'sleep' && state.value.sleeping ? '叫醒' : item.label
  }));
  return list;
});

async function openMenu(): Promise<void> {
  menuOpen.value = true;
  const rows = Math.ceil(MENU_ITEMS.length / 2);
  const nextHeight = Math.min(1200, windowHeight.value + rows * 34 + 8);
  await nextTick();
  await aicode.overlay.resize(windowWidth.value, nextHeight).catch(() => {});
}

async function closeMenu(): Promise<void> {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  await nextTick();
  const entry = currentEntry();
  const geo = computeGeometry({ size: settings.value.pet.size, entry, bubbleHeight: bubbleHeight.value });
  await aicode.overlay.resize(geo.width, geo.height).catch(() => {});
}

function runMenu(id: MenuId): void {
  void closeMenu();
  switch (id) {
    case 'headpat':
    case 'feed':
      void aicode.overlay.postMessage({ type: 'pet.interact', kind: id }).catch(() => {});
      break;
    case 'play':
      dispatch({ type: 'idleTick' });
      break;
    case 'sleep':
      if (state.value.sleeping) dispatch({ type: 'wake' });
      else dispatch({ type: 'sleep' });
      void aicode.overlay.postMessage({ type: 'pet.toggleSleep' }).catch(() => {});
      break;
    case 'size': {
      const next = settings.value.pet.size >= 320 ? 160 : settings.value.pet.size + 60;
      settings.value = {
        ...settings.value,
        pet: { ...settings.value.pet, size: next }
      };
      layout();
      flashNotice('大小 ' + next + ' dp');
      void aicode.overlay
        .postMessage({ type: 'pet.saveSize', size: next })
        .catch(() => {});
      break;
    }
    case 'settings':
      void aicode.overlay.postMessage({ type: 'pet.openSettings' }).catch(() => {});
      flashNotice('在「设置 → 插件 → AiCode 桌宠」里调整');
      break;
    case 'hide':
      void aicode.overlay.postMessage({ type: 'pet.hide' }).catch(() => {});
      break;
    default:
      break;
  }
}

/* ---------------------------------------------------------------- 消息 */

function parse(raw: OverlayMessage): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

function applySettings(raw: unknown): void {
  settings.value = normalizeSettings(raw);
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
    lastText: typeof raw.lastText === 'string' ? raw.lastText : '',
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
  };

  // 插件进程推来的是一种「期望」；页面状态机自己维护真实的播放阶段。
  if (state.value.sleeping && !previous.sleeping) dispatch({ type: 'sleep' });
  if (!state.value.sleeping && previous.sleeping) dispatch({ type: 'wake' });
  if (state.value.lastText && state.value.lastText !== previous.lastText) {
    showBubble(state.value.lastText);
  }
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
    case 'pet.showBubble':
      if (typeof message.text === 'string') showBubble(message.text);
      break;
    case 'pet.dismissBubble':
      dismissBubble();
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
    case 'pet.snap':
      if (typeof message.edge === 'string' && message.edge) {
        facing.value = message.edge === 'left' ? 1 : message.edge === 'right' ? -1 : facing.value;
        if (engine.value) engine.value.setFacing(facing.value < 0);
      }
      break;
    case 'appState':
      engine.value?.setSuspended(message.foreground !== true);
      if (message.foreground !== true) closeMenu();
      break;
    default:
      break;
  }
}

/* ---------------------------------------------------------------- 生命周期 */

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

  dispatch({ type: 'ready' });
  rafId = requestAnimationFrame(frameLoop);
  window.addEventListener('resize', mountCanvas);

  // 公告板：让进程知道页面准备好了。
  void aicode.overlay.postMessage({ type: 'pet.ready' }).catch(() => {});
}

onMounted(() => {
  offMessage = aicode.overlay.onMessage(onMessage);
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  void boot().catch((error) => {
    flashNotice('初始化失败：' + (error as Error).message, 6000);
  });
});

onBeforeUnmount(() => {
  if (offMessage) offMessage();
  if (rafId) cancelAnimationFrame(rafId);
  if (flyRaf) cancelAnimationFrame(flyRaf);
  if (bubbleTimer) clearTimeout(bubbleTimer);
  if (idleTimer) clearTimeout(idleTimer);
  if (longPressTimer) clearTimeout(longPressTimer);
  if (noticeTimer) clearTimeout(noticeTimer);
  window.removeEventListener('resize', mountCanvas);
  window.removeEventListener('pointermove', onPointerMove);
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
  display: block;
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  touch-action: none;
}

.pet-root.dragging .pet-canvas {
  cursor: grabbing;
}

.bubble {
  position: relative;
  margin: 2px 4px;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 12px;
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.18);
  font-size: calc(12px * var(--aicode-font-scale));
  line-height: 1.4;
  flex: 0 0 auto;
}

.bubble.below {
  order: 2;
}

.bubble-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.bubble-close {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--aicode-on-surface-variant);
  font-size: 14px;
  line-height: 18px;
  cursor: pointer;
}

.menu {
  position: absolute;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: rgba(20, 24, 34, 0.92);
  z-index: 5;
}

.menu button {
  height: 28px;
  padding: 0 2px;
  border: 0;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 11px;
  line-height: 1.1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.menu button:active {
  background: rgba(255, 255, 255, 0.24);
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
