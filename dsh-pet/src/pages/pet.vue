<template>
  <div
    ref="rootEl"
    class="pet-root"
    :class="{ dragging: dragActive, compact: mini, 'menu-open': menu }"
    :style="{ visibility: revealed ? 'visible' : 'hidden',opacity:menu?1:settings.plus.opacity/100 }"
  >
    <canvas ref="canvasEl" class="pet-canvas"></canvas>
    <div v-if="mini" class="mini-hit" @click="settings.plus.lock && handleClick()" :aria-label="miniLabel+'，轻点展开桌宠'">
      <div class="mini-dot" :class="settings.studio.form" :style="badgeStyle">
        <template v-if="settings.studio.form==='avatar'">
          <canvas ref="avatar" width="128" height="128" />
          <i class="status-pin"></i>
        </template>
        <template v-else>
          <span class="mini-mark" :class="{ active:workInfo.active && !state.sleeping }">
            <span v-if="workInfo.busy && settings.studio.form==='capsule' && !state.sleeping">{{ workInfo.busy>9?'9+':workInfo.busy }}</span>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
              <path v-if="state.sleeping" d="M20 15.4A9.2 9.2 0 0 1 8.6 4a8.9 8.9 0 1 0 11.4 11.4Z"/>
              <path v-else-if="unanswered || resultLabel==='任务失败'" d="M12 5v9m0 4v.3" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/>
              <path v-else-if="resultLabel==='已完成'" d="m5 12 4.5 4.5L19 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
              <path v-else-if="workInfo.active" d="M5 10v4m7-9v14m7-11v8" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/>
              <g v-else>
                <ellipse cx="4.4" cy="10" rx="2" ry="2.8" transform="rotate(-28 4.4 10)"/>
                <ellipse cx="9.2" cy="5.9" rx="2.2" ry="3" transform="rotate(-10 9.2 5.9)"/>
                <ellipse cx="14.8" cy="5.9" rx="2.2" ry="3" transform="rotate(10 14.8 5.9)"/>
                <ellipse cx="19.6" cy="10" rx="2" ry="2.8" transform="rotate(28 19.6 10)"/>
                <path d="M12 10.5c-2.6 0-3.6 2.4-5.8 4.5-3 3-1.1 7.1 2.7 5.9 2.3-.8 3.9-.8 6.2 0 3.8 1.2 5.7-2.9 2.7-5.9-2.2-2.1-3.2-4.5-5.8-4.5Z"/>
              </g>
            </svg>
          </span>
          <template v-if="settings.studio.form==='capsule'">
            <strong>{{ capsuleLabel }}</strong><small v-if="workInfo.active && !state.sleeping">{{ capsuleTime }}</small>
          </template>
        </template>
      </div>
    </div>
    <div v-if="unanswered && !mini && !menu" class="error-flag">任务失败 · 点按确认</div>
    <small v-if="timerLabel&&!mini&&!menu&&!workStatusShown" class="countdown">{{timerLabel}}</small>

    <WorkStatus v-if="workStatusShown && !mini && !menu" :studio="settings.studio" :config="workStatusConfig" :text="workStatusShown" :clock="clockText" />

    <div v-if="menu" class="menu-zone" @click.self="closeMenu()">
      <QuickMenu :key="roleId" :studio="settings.studio" :primary="isPrimaryWindow" :info="workInfo" :label="miniLabel" :elapsed="elapsedLabel" :asking="!!chatRequest" :answer="chatAnswer" @ask="askPet" @activity="extendMenu" :feeling="feeling" :energy="energy" :timing="!!focusEnd" :name="role?.name || settings.petName" :mood="state.mood" :sleeping="state.sleeping" :muted="muteActive" :choices="choices" :role-id="roleId || 'default'" :scene="settings.scene" @close="closeMenu()" @action="quick" />
    </div>
    <div v-if="notice&&!mini&&!menu" ref="noticeEl" class="notice" :style="noticeStyle" role="status">{{ notice }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import WorkStatus from './ui/work-status.vue';
import QuickMenu from './ui/quick-menu.vue';
import {cacheBudget} from '../core/options';
import { miniBadge, smartChoice, toolLabels, type Step, type mapping } from '../core/studio';
import {limitUrls,urlCount} from './assets';
import { visibleSlots, PERFORMANCE, forSlot, customRandom, muted, type GESTURES } from '../core/settings';
import type { OverlayMessage } from '@jieapi/plugin-sdk/page';
import {
  DEFAULT_SETTINGS,
  MOOD_DEFAULT,
  findEntry,
  isLooping,
  normalizeSettings,
  normalizeCatalog,
  pickAnimation,
  pickRoleAnimation,
  roleAnimationEntries,
  transition,
  type AnimationCatalog,
  type AnimationEntry,
  type PetEvent,
  type PetMachine,
  type PetPhase,
  type PetSettings,
  type RoleEntry
} from '../core';
import { centeredPosition, framedRect, maxActionSize as coreMaxActionSize, workStatusPad, type WindowBox } from '../core/geometry';
import type { PetState, SpeechAudio } from '../core/settings';
import { AnimationEngine } from './engine';
import {
  base64ToBlobUrl,
  bundledUrl,
  cachedUrl,
  clearAssets,
  loadCatalog,
  pendingUrl,
  rememberUrl,
  releaseUrl,
  setPending
} from './assets';

const rootEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);

const settings = ref<PetSettings>(DEFAULT_SETTINGS);
const revealed = ref(false);
let initReceived = false;
let revealBatchId = 0;
let frameReadySent = false;
let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null;

const menu = ref(false);
let menuOrigin: WindowBox | undefined;
let miniOrigin: WindowBox | undefined;
let sizeRequest = 0;
const chatRequest = ref('');
const chatAnswer = ref('');
let chatTimer = 0;
const choices = ref<Array<{id:string; name:string}>>([]);
const muteActive = ref(false);
let mutedUntil = 0;
let clickTimer = 0;
let menuTimer = 0;
let reactionTimer = 0;
let slotIndex = 0;
const mini=ref(false),feeling=ref('平静'),energy=ref(100),timerLabel=ref('');
const noticeStyle=computed(()=>{
  const p=settings.value.plus;
  const color=p.bubbleColor;
  const light=parseInt(color.slice(1,3),16)*.3+parseInt(color.slice(3,5),16)*.59+parseInt(color.slice(5),16)*.11>150;
  return {fontSize:Math.min(p.bubbleSize,Math.max(11,Math.floor(windowWidth.value/6)))+'px',backgroundColor:color+Math.round(p.bubbleOpacity*2.55).toString(16).padStart(2,'0'),color:light?'#111':'white'};
});
let lastActivity=Date.now(),deep=false,frames=0,sample=performance.now(),fpsValue=0,loadMs=0,focusEnd=0,resting=false;
let dragStart={x:0,y:0,at:0},latest={x:0,y:0},secondTap=false,speechId=0;
let lockedPress: { id: number; x: number; y: number; timer: number } | null = null;
function budget(){const s=settings.value;return cacheBudget(PERFORMANCE[s.performance].cache,visibleSlots(s).filter(Boolean).length,slotIndex===0);}
function activeNow(){lastActivity=Date.now();if(deep){deep=false;engine.value?.resume();startFrameLoop();}}
const avatar=ref<HTMLCanvasElement>();
const workInfo=ref({active:false,quiet:false,input:0,output:0,calls:0,busy:0,parallel:0,waiting:0,kind:''});
const unanswered=ref(false),resultLabel=ref('');
let wasMini=false, favoriteHour=false, fallback=false, restoreTimer=0, typeTimer=0, quality=1, speechGain=1;
const moves=computed(()=>settings.value.studio.moves[roleId.value||'default']);
const elapsedLabel=computed(()=>`${Math.floor(elapsedSeconds.value/60)}:${String(elapsedSeconds.value%60).padStart(2,'0')}`);
const miniLabel=computed(()=>{
  const w=workInfo.value;
  if(state.value.sleeping)return '睡眠中';
  if(!w.active)return unanswered.value?'任务失败':resultLabel.value || '待机';
  return w.busy>1?'并行工作':w.busy?`${toolLabels[w.kind as keyof typeof toolLabels]||'执行'}中`:w.waiting?'模型请求':'思考中';
});
const miniColor=computed(()=>state.value.sleeping?'#243450':unanswered.value||resultLabel.value==='任务失败'?'#ac3646':workInfo.value.active?workInfo.value.busy>1?'#06727b':workInfo.value.busy?'#225fa2':'#6c43af':resultLabel.value==='已完成'?'#197453':settings.value.studio.accent);
const badge = computed(() => miniBadge(settings.value.studio.form, settings.value.studio.miniSize));
const badgeStyle = computed(() => ({
  '--tone': miniColor.value, '--diameter': badge.value.height + 'px', width: badge.value.width + 'px'
}));
const capsuleLabel = computed(() => {
  if (miniLabel.value === '待机') return timerLabel.value || role.value?.name || settings.value.petName;
  const label = miniLabel.value.replace('模型请求','请求中').replace('并行工作','并行').replace('浏览器中','浏览中');
  return badge.value.height < 40 && workInfo.value.active ? label.replace(/中$/, '') : label;
});
const capsuleTime = computed(() => {
  const hours = Math.floor(elapsedSeconds.value / 3600);
  if (!hours) return elapsedLabel.value;
  if (hours >= 100) return '99h+';
  return `${hours}h${String(Math.floor(elapsedSeconds.value / 60) % 60).padStart(2, '0')}`;
});
function drawAvatar() {
  const ctx = avatar.value?.getContext('2d');
  const video = engine.value?.activeVideo();
  const entry = findEntry(items.value, engine.value?.currentName ?? '');
  if (!ctx || !video || !entry) return;
  const [x, foot, body] = entry.char;
  const side = body * .78;
  ctx.clearRect(0, 0, 128, 128);
  ctx.drawImage(video, x - side / 2, foot - body * 1.04, side, side, 0, 0, 128, 128);
}
async function setMini(next: boolean, resize = false) {
  if (disposed || menu.value || (!resize && mini.value === next)) return;
  const request = ++sizeRequest;
  mini.value = next;
  lastActivity = Date.now();
  if (next) {
    cancelCombo(); temporaryClip = '';
    if (idleTimer) clearTimeout(idleTimer);
    void nextTick(drawAvatar);
  }
  try {
    const origin = miniOrigin ?? {...await aicode.overlay.self()};
    if (disposed || request !== sizeRequest) return;
    if (next) {
      miniOrigin = origin;
      const width = Math.max(48, badge.value.width + 8);
      const pos = centeredPosition(origin, width, 48);
      if (origin.x === 0) pos.x = 0;
      else if (origin.x + origin.width >= screen.width) pos.x = screen.width - width;
      if (origin.y === 0) pos.y = 0;
      else if (origin.y + origin.height >= screen.height) pos.y = screen.height - 48;
      await aicode.overlay.resize(width, 48, pos);
      if (request === sizeRequest) mountCanvas();
      return;
    }
    miniOrigin = undefined;
    const {width, height} = actionFrame.value;
    await applyWindowSize(width, height, centeredPosition(origin, width, height));
  } catch {
    if (request !== sizeRequest || disposed) return;
    mini.value = false; miniOrigin = undefined;
    layout();
  }
  if (disposed || mini.value || menu.value) return;
  activeNow(); requestPaintNow();
  if (booted) resumePhase();
  scheduleIdle();
}
async function view(moved=false){
  if(disposed||menu.value)return;
  try{
    const info=await aicode.overlay.self();latest={x:info.x,y:info.y};
    await aicode.overlay.postMessage({type:'pet.view',...latest,width:info.width,height:info.height,sw:screen.width,sh:screen.height,moved,phase:fallback?'回退':mini.value?'迷你':deep?'深睡':phase,fps:deep?0:fpsValue,cache:engine.value?.cachedNames.length??0,urls:urlCount(),ms:loadMs});
  }catch{}
}
async function place(x:number,y:number){
  if (mini.value) miniOrigin = undefined;
  const info=await aicode.overlay.self();
  await aicode.overlay.moveBy(Math.round(x-info.x),Math.round(y-info.y));
  window.setTimeout(()=>void view(),350);
}
function speechEnd(){if(!speechId)return;const id=speechId;speechId=0;void aicode.overlay.postMessage({type:'pet.speechEnd',id}).catch(()=>{});}
let workKind = '';
let elapsedStart = 0;
const showClock = ref(false);
const elapsedSeconds = ref(0);
let lastSecond = -1;
let disposed = false;
let settingsRetry = 0;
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

/**
 * 当前窗口的角色数据（由进程按槽位推送）。
 * `roleId` 为空表示默认蓝毛小女仆（catalog）；否则用角色素材条目替换 items。
 */
const role = ref<RoleEntry | null>(null);
const roleId = ref('');
/** 当前角色已下载的素材名（带 `<roleId>--` 前缀）。 */
let roleDownloaded = new Set<string>();

/** 拖动期间被推迟的尺寸同步。 */
let layoutPending = false;
const dragActive = ref(false);
const notice = ref('');
const noticeEl = ref<HTMLElement>();
let noticeScroll = 0;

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

const workStatusConfig = computed(() => {
  const config = settings.value.workStatus;
  return {
    ...config,
    textPosition: previewPos.value ?? config.textPosition,
    textSize: previewSize.value ?? config.textSize,
    outline: previewOutline.value ?? config.outline,
    shadow: previewShadow.value ?? config.shadow
  };
});
/** 预览时若没有真实任务在跑，用一句示意文字让位置可见。 */
const workStatusShown = computed(
  () => workStatusText.value || (previewPos.value !== null ? previewSample.value : '')
);
const clockText = computed(() => {
  if (!showClock.value || !state.value.runActive || !settings.value.workDetails || !workStatusText.value) return '';
  const sec = elapsedSeconds.value;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
});

const engine = shallowRef<AnimationEngine | null>(null);
/** 角色朝向：1 朝右，-1 朝左。 */
const facing = ref(1);
/** 窗口在屏幕上的位置（dp），由宿主同步。 */
const windowWidth = ref(240);
const windowHeight = ref(260);

let ctx2d: CanvasRenderingContext2D | null = null;
let suspended = false;

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let quietUntil = 0;
let offMessage: (() => void) | null = null;

let audioCtx: AudioContext | null = null;
let speechEl: HTMLAudioElement | null = null;

/* ---------------------------------------------------------------- 素材 */

const corePlayable = computed(() => new Set(items.value.filter((item) => item.core).map((item) => item.name)));

function playableNames(): Set<string> {
  if (role.value) return new Set(roleDownloaded);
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
  if (role.value) {
    if (!roleDownloaded.has(entry.name)) return null;
  } else if (!downloaded.value.has(entry.name)) {
    return null;
  }

  const task = new Promise<string>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const armTimer = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        assetWaiters.delete(entry.name);
        reject(new Error('素材分片超时'));
      }, 15000);
    };
    armTimer();
    assetWaiters.set(entry.name, {
      parts: [],
      got: 0,
      total: 0,
      armTimer,
      resolve: (base64) => {
        if (timer) clearTimeout(timer);
        try {
          const url = base64ToBlobUrl(base64, 'video/webm');
          rememberUrl(entry.name, url, Math.ceil(base64.length*.75));
          resolve(url);
        } catch (error) {
          reject(error);
        }
      },
      reject: (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      }
    });
    const waiter = assetWaiters.get(entry.name);
    void aicode.overlay.postMessage({ type: 'asset.request', name: entry.name }).catch((error) => {
      if (timer) clearTimeout(timer);
      if (assetWaiters.get(entry.name) === waiter) assetWaiters.delete(entry.name);
      reject(error);
    });
  });
  setPending(entry.name, task);
  return task;
}

/**
 * 素材分片收集器：进程按 480KB 切片，第一片由 asset.request 推回，
 * 后续分片要页面用 asset.chunk 逐片拉。只拿第一片拼出来的视频是截断的
 * （500KB 以上的素材直接解码失败，随机动作卡住不切换）。
 */
const assetWaiters = new Map<
  string,
  {
    parts: string[];
    got: number;
    total: number;
    /** 每收到一片就重计一片的超时：大文件多片不会被总时长误判。 */
    armTimer: () => void;
    resolve: (base64: string) => void;
    reject: (error: Error) => void;
  }
>();

function settleAsset(message: Record<string, unknown>): void {
  const name = typeof message.name === 'string' ? message.name : '';
  const waiter = assetWaiters.get(name);
  if (!waiter) return;
  if (typeof message.error === 'string' && message.error) {
    assetWaiters.delete(name);
    waiter.reject(new Error(message.error));
    return;
  }
  const base64 = typeof message.base64 === 'string' ? message.base64 : '';
  if (!base64) {
    assetWaiters.delete(name);
    waiter.reject(new Error('素材为空'));
    return;
  }
  const index = typeof message.index === 'number' ? message.index : 0;
  const total = typeof message.total === 'number' ? message.total : 1;
  waiter.total = total;
  // 按 index 入位（分片可能乱序到达）；重复推送同一个 index 不重复计数。
  if (waiter.parts[index] === undefined) {
    waiter.parts[index] = base64;
    waiter.got += 1;
  }
  if (waiter.got < total) {
    // 单片计时：每推进一片就重置，避免多片累积超过总超时。
    waiter.armTimer();
    const nextIndex = waiter.parts.findIndex((part) => part === undefined);
    void aicode.overlay
      .postMessage({ type: 'asset.chunk', name, index: nextIndex >= 0 ? nextIndex : index + 1 })
      .catch((error) => {
        assetWaiters.delete(name);
        waiter.reject(error instanceof Error ? error : new Error(String(error)));
      });
    return;
  }
  // 全部到齐才拼成完整素材：只拿第一片会让 >480KB 的视频截断解码失败。
  assetWaiters.delete(name);
  waiter.resolve(waiter.parts.join(''));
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
  if(mini.value)return;
  if (disposed || menu.value) return;
  // 拖动中改窗口尺寸会打断宿主的触摸序列（断触），表现为拖一下就松手。
  // 拖动期间只记下待办，松手后再补。
  if (dragActive.value || phase === 'drag' || phase === 'fly') {
    layoutPending = true;
    return;
  }
  const base = actionFrame.value;
  const canvas = canvasEl.value;
  // 更新时宿主可能复用旧窗口，只有真实布局与目标相同才能跳过校正。
  if (canvas?.clientWidth === base.width && canvas.clientHeight === base.height) {
    windowWidth.value = base.width;
    windowHeight.value = base.height;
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
async function applyWindowSize(targetW: number, targetH: number, position?: {x:number; y:number}): Promise<void> {
  const request = ++sizeRequest;
  const applied = await resizeTo(targetW, targetH, position);
  if (disposed || request !== sizeRequest) return;
  if (applied.width === targetW && applied.height === targetH) {
    windowWidth.value = targetW;
    windowHeight.value = targetH;
    window.setTimeout(mountCanvas, 60);
    return;
  }
  // 宿主没照办：再发一次。
  const retry = await resizeTo(targetW, targetH, position);
  if (disposed || request !== sizeRequest) return;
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
async function resizeTo(targetW: number, targetH: number, position?: {x:number; y:number}): Promise<{ width: number; height: number }> {
  // 确认 aicode.overlay.resize 是否真的存在——它由宿主注入的脚本提供，
  // 若缺失，调用会抛 TypeError，而早先被 catch 吞掉，看起来像「resize 没效果」。
  const bridge = aicode?.overlay as { resize?: unknown } | undefined;
  reportDiag(
    'resize 前 | hasResize=' + (typeof bridge?.resize === 'function') +
      ' want=' + targetW + 'x' + targetH
  );
  try {
    const ret = await aicode.overlay.resize(targetW, targetH, position);
    reportDiag('resize 返回 | ' + JSON.stringify(ret ?? null));
  } catch (error) {
    reportDiag('resize 抛错：' + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const self = await aicode.overlay.self();
    if(position && !dragActive.value && !menu.value)reportCheck('position',Math.abs(self.x-position.x)<=1 && Math.abs(self.y-position.y)<=1);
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
const actionFrame = computed(() => coreMaxActionSize(items.value, {
  ...settings.value.pet,
  statusPad: showWorkStatus.value ? workStatusPad(settings.value.workStatus.textSize) : 0
}));

function mountCanvas(): void {
  if (menu.value) {
    updateDragRegion(1, 1);
    return;
  }
  const canvas = canvasEl.value;
  if (!canvas) return;
  // 优先用布局尺寸；窗口刚变化时 clientWidth 可能还没刷新，
  // 此时回落到宿主给的 dp 尺寸（两者同量级），避免画布与窗口错位。
  const cssW = Math.max(1, canvas.clientWidth || windowWidth.value);
  const cssH = Math.max(1, canvas.clientHeight || windowHeight.value);
  if (mini.value) {
    updateDragRegion(cssW, cssH);
    return;
  }
  const tier=settings.value.performance;
  const cap=tier==='hd'?3:tier==='saver'?1:tier==='eco'?1.25:settings.value.studio.autoQuality && settings.value.pet.size<=50?1.5:2;
  const dpr = Math.max(1,Math.min(window.devicePixelRatio || 1, cap)*quality);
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
let dragRegion = '';
function updateDragRegion(cssW: number, cssH: number): void {
  if(settings.value.plus.lock)cssW=cssH=1;
  const size = `${cssW}x${cssH}`;
  if (dragRegion === size) return;
  dragRegion = size;
  void aicode.overlay
    .setDragRegion({ left: 0, top: 0, width: cssW, height: cssH })
    .catch(() => { if (dragRegion === size) dragRegion = ''; });
}

function paint(): void {
  if (suspended || disposed || ((menu.value || mini.value) && frameReadySent)) return;
  const canvas = canvasEl.value;
  if (!canvas) return;
  // 自愈：任何时序导致上下文没拿到，这里补一次，避免画面永久空白。
  if (!ctx2d) ctx2d = canvas.getContext('2d');
  const context = ctx2d;
  const video = engine.value?.activeVideo() ?? null;
  if (!context || !video) return;

  context.clearRect(0, 0, canvas.width, canvas.height);
  const entry = findEntry(items.value, engine.value?.currentName ?? '') ?? null;
  const dpr = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
  const mirror = facing.value < 0 && !(entry?.noMirror ?? false);
  const rect = framedRect(entry, actionFrame.value, canvas.width, canvas.height, dpr, mirror);

  context.save();
  const transform=moves.value;
  if(transform){
    context.translate(canvas.width*(.5+transform.x/100),canvas.height*(.5+transform.y/100));
    context.scale(transform.zoom/100,transform.zoom/100);
    context.translate(-canvas.width/2,-canvas.height/2);
  }
  if (mirror) {
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
  }
  try {
    context.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh);
  } catch {
    // 解码还没准备好时不能提前向其它窗口报告首帧。
    return;
  } finally {
    context.restore();
  }
  frames++;
  notifyFrameReady();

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
let frameTimer: ReturnType<typeof setTimeout> | null = null;

/** 立刻绘制一帧（不等定时器、不受帧率节流），用于改尺寸后消除闪白。 */
function requestPaintNow(): void {
  try {
    paint();
  } catch {
    // 忽略：下一帧定时器会重试。
  }
}

function startFrameLoop(): void {
  stopFrameLoop();
  let due = performance.now();
  function tick(): void {
    if (suspended || disposed) return;
    const idleMs=Date.now()-lastActivity,p=settings.value.plus;
    const elapsed=performance.now()-sample;
    if(elapsed>3000){
      fpsValue=Math.round(frames*1000/elapsed);frames=0;sample=performance.now();
      if(p.diagnostics)void view();
      if(!deep && !mini.value && settings.value.studio.autoQuality && settings.value.performance!=='hd' && phase!=='idle' && phase!=='sleep'){
        const target=PERFORMANCE[settings.value.performance].active;
        const next=fpsValue<target*.6?.72:fpsValue>=target*.9?1:quality;
        if(quality!==next){quality=next;mountCanvas();}
      }
    }
    if(phase==='idle' && !menu.value && !dragActive.value && !state.value.runActive && !temporaryClip && p.shrink && idleMs>=p.shrink*60000) setMini(true);
    if(!deep && !temporaryClip && engine.value?.activeVideo() && (mini.value || (phase==='sleep'&&p.deepSleep&&idleMs>=30000))){engine.value.pause();engine.value.trim();deep=true;}
    if(deep && !mini.value && (phase!=='sleep'||!p.deepSleep)){deep=false;engine.value?.resume();}
    const secs=Math.max(0,Math.ceil((focusEnd-Date.now())/1000));
    timerLabel.value=secs?`${resting?'休息':'专注'} ${Math.floor(secs/60)}:${String(secs%60).padStart(2,'0')}`:'';
    if (speechEl && !speechEl.paused && muted(settings.value,mutedUntil)) speechEl.pause();
    if (workInfo.value.active && elapsedStart && !state.value.sleeping) {
      const sec = Math.max(0,Math.floor((Date.now()-elapsedStart)/1000));
      if (lastSecond !== sec) {
        lastSecond = sec;
        elapsedSeconds.value = sec;
        if (settings.value.workDetails && state.value.runActive && sec && sec % 180 === 0 && !temporaryClip && settings.value.scene === 'daily' && (phase === 'thinking' || phase === 'working')) {
          workKind = 'break';
          void playPhase(phase,true);
        }
      }
    }
    if(!deep)requestPaintNow();else engine.value?.pause();
    const mode = PERFORMANCE[settings.value.performance];
    const fps = deep ? (focusEnd||workInfo.value.active?1:.2) : temporaryClip ? mode.active : phase==='idle' && p.adaptive && idleMs>120000 ? (idleMs>600000?2:4) : phase === 'sleep' ? 3 : phase === 'idle'
      ? (isPrimaryWindow.value ? mode.idle : Math.ceil(mode.idle * 0.65)) : mode.active;
    const now = performance.now();
    due += 1000 / fps;
    if (due <= now) due = now + 1000 / fps;
    frameTimer = setTimeout(tick, Math.ceil(due - now));
  }
  if(slotIndex) frameTimer=setTimeout(tick,slotIndex*12);
  else tick();
}

function stopFrameLoop(): void {
  if (frameTimer) clearTimeout(frameTimer);
  frameTimer = null;
}

/* ---------------------------------------------------------------- 状态 */

let temporaryClip = '';
let lastRandom: string | null = null;
let foreground = true;

function syncVisibility(): void {
  const hidden = document.hidden || (settings.value.plus.background ? foreground : !foreground && !settings.value.pet.alwaysOnTop);
  if (disposed || hidden === suspended) return;
  suspended = hidden;
  engine.value?.setSuspended(hidden);
  if (hidden) {
    speechEl?.pause();
    cancelCombo();
    engine.value?.trim();
    cancelLockedPress();
    void closeMenu();
    window.clearTimeout(clickTimer);
    clickTimer = 0;
    stopFrameLoop();
    if (idleTimer) clearTimeout(idleTimer);
    phaseRequest++;
  } else {
    deep=false;startFrameLoop();
    if (booted) resumePhase();
  }
}

function resumePhase(): void {
  temporaryClip = '';
  const previous = phase;
  dispatch({ type: 'resume', sleeping: state.value.sleeping,
    active: settings.value.workStatusEnabled && state.value.runActive, tools: state.value.toolsActive });
  if (phase === previous) void playPhase(phase, true);
}

function dispatch(event: PetEvent): void {
  const next = transition(machine.value, event, Date.now());
  if (!next) return;
  if (next.phase === 'idle' && event.type !== 'resume' && (state.value.sleeping || (state.value.runActive && settings.value.workStatusEnabled))) {
    resumePhase();
    return;
  }
  machine.value = next;
  const changed = next.phase !== phase;
  phase = next.phase;
  if (changed || event.type === 'tap') void onPhaseEntered(next.phase);
}

function pickForPhase(target: PetPhase): AnimationEntry | null {
  const available = playableNames();
  const usable = (entry: AnimationEntry) => available.has(entry.name);
  const disabled = new Set(settings.value.behavior.disabledAnimations);
  const allowed = (entry: AnimationEntry) => usable(entry) && !disabled.has(entry.name) && (faults.get(entry.name)||0)<2;
  const mapped=moves.value?.map[target as keyof typeof mapping];
  if(mapped){const hit=items.value.find(i=>i.name===mapped && allowed(i));if(hit)return hit;}
  const last = engine.value?.currentName ?? null;

  if (target === 'random') {
    if (!settings.value.behavior.randomActions || settings.value.scene === 'focus') return null;
    const custom = customRandom(items.value, settings.value, allowed, lastRandom);
    if (custom) return custom;
    if(settings.value.studio.smart){
      const hour=new Date(Date.now()-settings.value.quietHours.offset*60000).getUTCHours();
      const style=settings.value.plus.profiles[roleId.value||'default']?.style||'';
      const choice=smartChoice(items.value.filter(allowed),recentMoves,style,energy.value,state.value.mood,hour);
      if(choice)return choice;
    }
  }
  if (settings.value.workDetails && (target === 'working' || target === 'thinking')) {
    const pattern = ({read:/读书|阅读|看书|清点归档/,write:/写代码|打字|忙碌点按/,terminal:/电脑|键盘|忙碌点按/,compact:/归档|整理/,parallel:/忙碌点按/,break:/伸懒腰|喝水|喝茶|原地踱步/} as Record<string, RegExp>)[workKind];
    const found = pattern && items.value.find(i=>allowed(i) && pattern.test(i.name));
    if (found) return found;
  }
  if (role.value) {
    const picked = pickRoleAnimation(role.value, target as Parameters<typeof pickRoleAnimation>[1],
      target === 'random' ? lastRandom : last, (name) => available.has(name) && !disabled.has(name) && (faults.get(name)||0)<2);
    return items.value.find((item) => item.name === picked) ?? null;
  }

  const mirrorSafe = facing.value < 0;
  if (target === 'idle') {
    const idle = items.value.filter((item) => item.cat === 'idle' && allowed(item));
    return idle[0] ?? null;
  }
  if (target === 'random') {
    return pickAnimation(items.value, { cat: 'random', filter: allowed, exclude: lastRandom });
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
  if (target === 'sleep') {
    const hit = items.value.filter((item) => item.name === '原地小憩沉眠' && allowed(item));
    return hit[0] ?? null;
  }
  if (target === 'sleepExit') {
    return items.value.find((item) => item.name === '打瞌睡被惊醒' && allowed(item)) ?? null;
  }
  return null;
}

/* ---------------------------------------------------------------- 拖拽 */

/** 单次动作的阶段：播完（或播不出来）要回 idle 的。 */
const ONE_SHOT_PHASES: PetPhase[] = ['random', 'turn', 'click', 'move', 'speak', 'success', 'error', 'sleepEnter', 'sleepExit', 'result'];

/**
 * 动作没播出来时的兜底：不能把状态机留在一次性阶段里。
 *
 * 一次性阶段靠视频 ended → clipEnd 才能回 idle。若素材加载失败/超时，
 * 状态机永远停在 random，永不抽下一个动作，于是画面一直循环上一个待机动画。
 */
function recoverPhase(target: PetPhase): void {
  // 只有状态机还停在这个阶段时才收尾（期间用户点了/进入工作态就不能乱改）。
  if (phase !== target) return;
  if (ONE_SHOT_PHASES.includes(target)) {
    dispatch({ type: 'clipEnd' });
  } else {
    scheduleIdle();
  }
}

function reportCheck(check: string, ok: boolean) {
  void aicode.overlay.postMessage({type:'pet.quality',check,ok}).catch(()=>{});
}
function reportRuntime(){reportCheck('runtime',false)}
let firstFrameTimer=0;
let phaseRequest = 0;
const recentMoves:string[]=[];
const faults=new Map<string,number>();
function badClip(entry: AnimationEntry,target:PetPhase){
  reportCheck('animation',false);
  const count=(faults.get(entry.name)||0)+1;
  faults.set(entry.name,count);engine.value?.release(entry.name);releaseUrl(entry.name);
  if(count>=2)void aicode.overlay.postMessage({type:'pet.fault',name:entry.name}).catch(()=>{});
  if(target==='idle' || (!frameReadySent && isLooping(target))){
    if(count<2){void playPhase(target,true);return;}
    if(role.value){fallback=true;applyRole(null);flashNotice('角色载入失败，已切回内置形象，请检查素材',6000);return;}
    if(pickForPhase('idle')){void playPhase(target,true);return;}
    reveal();flashNotice('待机素材不可用，请在设置中检查',6000);
  }
  recoverPhase(target);
}
let chain:Step[]=[],chainTimer=0,stepDelay=0;
function cancelCombo(){window.clearTimeout(chainTimer);chainTimer=0;chain=[];}
async function nextStep(){
  const step=chain.shift();
  if(!step || suspended || disposed || state.value.sleeping || mini.value){cancelCombo();if(!disposed)resumePhase();return;}
  const request=++phaseRequest;
  const entry=items.value.find(v=>v.name===step.name && playableNames().has(v.name) && !settings.value.behavior.disabledAnimations.includes(v.name));
  const url=entry && await resolveSource(entry).catch(()=>null);
  if(request!==phaseRequest || disposed)return;
  if(!entry || !url || !await engine.value?.play({name:entry.name,url,loop:false},true)){
    if(request===phaseRequest){cancelCombo();resumePhase();flashNotice('连招动作不可用');}return;
  }
  if(request===phaseRequest)stepDelay=step.delay;
}
function startCombo(steps:Step[]){
  if(suspended||state.value.sleeping)return;
  if(!steps.length){flashNotice('请先在编排页添加动作');return;}
  if(mini.value)setMini(false);
  cancelCombo();activeNow();
  chain=steps.flatMap(step=>Array.from({length:step.loops},()=>step));
  temporaryClip=':combo';if(idleTimer)clearTimeout(idleTimer);void nextStep();
}

async function playPhase(target: PetPhase, force = false): Promise<void> {
  if (suspended || (mini.value && frameReadySent)) return;
  const request = ++phaseRequest;
  const started=performance.now();
  const entry = pickForPhase(target) ?? (isLooping(target) && target !== 'idle' ? pickForPhase('idle') : null);
  if (!entry) {
    if(target==='idle' && role.value){fallback=true;applyRole(null);flashNotice('待机动作不可用，暂用内置形象');return;}
    if(target==='idle' && !frameReadySent){reveal();flashNotice('请启用待机动画');}
    recoverPhase(target);
    return;
  }
  let url: string | null = null;
  try {
    url = await resolveSource(entry);
  } catch {
    url = null;
  }
  if (disposed || request !== phaseRequest || phase !== target) return;
  if (!url) {
    badClip(entry,target);
    return;
  }
  const looping = isLooping(target);
  const ok = await engine.value?.play(
    { name: entry.name, url, loop: looping, noMirror: entry.noMirror },
    force
  );
  if (disposed || request !== phaseRequest || phase !== target) return;
  if (!ok) {
    badClip(entry,target);
    return;
  }
  reportCheck('animation',true);
  faults.delete(entry.name);
  startFrameLoop();
  loadMs=Math.round(performance.now()-started);
  if(mini.value)engine.value?.pause();
  if (target === 'random') {
    lastRandom = entry.name;
    recentMoves.unshift(entry.name);recentMoves.length=Math.min(3,recentMoves.length);
    if(settings.value.plus.walk && !settings.value.plus.lock && !menu.value && !mini.value && settings.value.scene==='daily'&&!state.value.runActive && !dragActive.value){
      const zone=settings.value.studio.team[slotIndex].zone;
      const min=zone==='right'?screen.width/2:0,max=Math.max(min,(zone==='left'?screen.width/2:screen.width)-windowWidth.value);
      const dx=Math.round(Math.max(min,Math.min(max,latest.x+(latest.x>=max-12?-24:latest.x<=min+12?24:facing.value*24)))-latest.x);
      const dy=zone==='bottom'?Math.max(0,Math.floor(screen.height/2)-latest.y):0;
      facing.value=dx>0?1:-1;
      void aicode.overlay.moveBy(dx,dy).then(()=>view(true)).catch(()=>{});
    }
  }
  // 不在这里调 layout：窗口尺寸已按「最大动作」预留，
  // 切动作不需要改窗口，否则每次切换都要等一次宿主 resize，动作会明显延迟。
  scheduleIdle();
}

async function onPhaseEntered(next: PetPhase): Promise<void> {
  if (next === 'drag') {
    // 按住/拖动只移动窗口，不改当前动作：不播拖拽素材（开头有拎起前摇），
    // 也不切回待机（切了就是「改变了现在的动作」）。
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
  if (suspended || phase !== 'idle' || temporaryClip) return;
  if(mini.value)return;
  const s=settings.value;
  const profile=s.plus.profiles[s.roles.slots[slotIndex]];
  const activity=s.studio.smart?(favoriteHour?1.25:1)*(profile?.style==='活泼'?1.35:profile?.style==='高冷'?.65:1):1;
  const frequency = activity*s.slots[slotIndex].frequency*(profile?.frequency??100)/100*(energy.value<25?.5:1)*(s.plus.adaptive && Date.now()-lastActivity>600000?.25:1);
  if (!frequency || !settings.value.behavior.randomActions || settings.value.scene === 'focus') return;
  const { idleMinMs, idleMaxMs } = settings.value.behavior;
  const delay = Math.max(idleMinMs, quietUntil - Date.now()) + Math.random() * Math.max(0, idleMaxMs - idleMinMs);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (Date.now() < quietUntil) {
      scheduleIdle();
      return;
    }
    dispatch({ type: 'idleTick' });
  }, Math.max(1000, quietUntil - Date.now(), delay * (settings.value.scene === 'night' ? 4 : 1) / frequency));
}

/* ---------------------------------------------------------------- 气泡 */

/** 短暂提示（加载失败等），与已移除的气泡是两套东西。 */
function flashNotice(text: string, durationMs = 2600): void {
  window.clearInterval(typeTimer);
  window.clearInterval(noticeScroll);
  notice.value = text;
  const start = Date.now();
  void nextTick(() => {
    const el = noticeEl.value;
    if (!el) return;
    el.scrollTop = 0;
    window.clearInterval(noticeScroll);
    noticeScroll = window.setInterval(() => {
      if (el !== noticeEl.value) { window.clearInterval(noticeScroll); return; }
      if (Date.now()-start < 800) return;
      if (el.scrollTop + el.clientHeight < el.scrollHeight-1) {
        el.scrollTop += 2;
        if (noticeTimer) clearTimeout(noticeTimer);
        noticeTimer = setTimeout(hide, 1400);
      } else if (notice.value === text) window.clearInterval(noticeScroll);
    }, 55);
  });
  if(settings.value.studio.typewriter && text.length>1){
    const chars=Array.from(text);let i=1;notice.value=chars[0];
    if(chars.length>1)typeTimer=window.setInterval(()=>{notice.value+=chars[i++];if(i>=chars.length)window.clearInterval(typeTimer);},Math.min(55,Math.floor(durationMs*.7/chars.length)));
  }
  if (noticeTimer) clearTimeout(noticeTimer);
  function hide() {
    window.clearInterval(noticeScroll);
    window.clearInterval(typeTimer);
    notice.value = '';
    noticeTimer = null;
  }
  noticeTimer = setTimeout(hide, durationMs);
}

/* ---------------------------------------------------------------- 音频 */

function prepareClickSound(): boolean {
  if (disposed || suspended || state.value.sleeping || !settings.value.pet.clickSound || muted(settings.value, mutedUntil)) return false;
  try {
    audioCtx ??= new AudioContext({ latencyHint: 'interactive' });
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function playClickSound(): void {
  if (!prepareClickSound() || !audioCtx) return;
  try {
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

async function playSpeech(audio: SpeechAudio | null): Promise<void> {
  if (!audio?.url) throw new Error('未收到语音数据');
  if (!speechEl) {
    speechEl = new Audio();
    speechEl.preload = 'auto';
  }
  speechEl.pause();
  speechEl.src = audio.url;
  speechEl.volume=settings.value.plus.volume/100*speechGain;
  speechEl.onended=speechEnd;speechEl.onerror=speechEnd;speechEl.onpause=()=>{if(speechEl?.paused)speechEnd();};
  try {
    await speechEl.play();
  } catch {
    throw new Error('语音播放失败，请点按桌宠解锁音频或检查音频格式');
  }
}

async function playRequested(message: Record<string, unknown>): Promise<void> {
  const requestId = message.requestId;
  if (typeof requestId !== 'string' || !requestId) return;
  let reason = '';
  let request = 0;
  try {
    if (state.value.sleeping || !booted || suspended) throw new Error('窗口不可见、未就绪或正在睡眠');
    if (message.type === 'pet.speech') {
      if (muted(settings.value, mutedUntil)) throw new Error('当前已静音');
      speechGain=Math.max(0,Math.min(1,Number(message.volume??100)/100));
      speechId=Number(message.id);await playSpeech(message.audio as SpeechAudio);
    } else {
      const entry = findEntry(items.value, String(message.name));
      if (!entry || !playableNames().has(entry.name) || settings.value.behavior.disabledAnimations.includes(entry.name)) {
        throw new Error('当前动作未安装或已禁用');
      }
      if(mini.value)setMini(false);activeNow();
      cancelCombo();request = ++phaseRequest;
      temporaryClip = entry.name;
      if (idleTimer) clearTimeout(idleTimer);
      const url = await resolveSource(entry);
      if (disposed || request !== phaseRequest) throw new Error('点播已取消');
      if (!url || !await engine.value?.play({ name: entry.name, url, loop: false, noMirror: entry.noMirror }, true)) {
        throw new Error('动作加载或播放失败');
      }
      if (disposed || request !== phaseRequest) throw new Error('点播已取消');
    }
  } catch (error) {
    reason = (error as Error).message || '播放失败';
    if (!disposed && request && request === phaseRequest) resumePhase();
  }
  if (!disposed) {
    await aicode.overlay.postMessage({ type: 'pet.playback', requestId, ok: !reason, reason }).catch(() => {});
  }
}

/* ---------------------------------------------------------------- 手势 */

/** 按住 / 拖动只移动窗口，不改动作、不触发动作。 */

const isPrimaryWindow = ref(true);

/**
 * 拖拽交给宿主。
 *
 * 浮层声明了 draggable 后，宿主在 setDragRegion 划定的区域内自己完成按下、
 * 移动、吸附，并回传 dragStart / dragEnd（带 dp 坐标）。页面若同时监听
 * pointerdown 去抢事件，两套逻辑会互相打断，表现为「拖不动」。
 * 因此这里只保留「点按 / 长按」的判定，位置一律以宿主回传的值为准。
 */
function onImmediatePointerDown(event: PointerEvent): void {
  if (!event.isPrimary || event.button !== 0 || suspended) return;
  if (!menu.value) prepareClickSound();
  unlockAudio();
  // 锁定后画布离开宿主拖拽区，改由页面判定点按和长按。
  if (!settings.value.plus.lock || menu.value || mini.value || event.target !== canvasEl.value) return;
  cancelLockedPress();
  const timer = window.setTimeout(() => {
    lockedPress = null;
    handleLongPress();
  }, 580);
  lockedPress = { id: event.pointerId, x: event.clientX, y: event.clientY, timer };
}

function cancelLockedPress(): void {
  if (!lockedPress) return;
  window.clearTimeout(lockedPress.timer);
  lockedPress = null;
}

function trackLockedPress(event: PointerEvent): void {
  if (!lockedPress || event.pointerId !== lockedPress.id) return;
  const moved = Math.hypot(event.clientX - lockedPress.x, event.clientY - lockedPress.y) > 10;
  if (!moved && event.type === 'pointermove') return;
  cancelLockedPress();
  if (!moved && event.type === 'pointerup' && event.target === canvasEl.value) handleClick();
}

function handleLongPress(): void {
  window.clearTimeout(clickTimer);
  clickTimer = 0;
  const action = settings.value.gestures.long;
  if (action === 'none' || suspended || menu.value || mini.value) return;
  dragActive.value = false;
  if (action === 'tap') playClickSound();
  gesture(action);
}

/** 宿主松手：位置以宿主为准。 */
function onHostDragEnd(_payload: Record<string, unknown>): void {
  const dx=Number(_payload.x)-dragStart.x,dy=Number(_payload.y)-dragStart.y;
  const distance=Math.hypot(dx,dy),speed=distance/Math.max(1,Date.now()-dragStart.at);
  window.setTimeout(()=>void view(true),350);
  if(distance>42 && speed>.5 && settings.value.gestures.swipe!=='none')gesture(settings.value.gestures.swipe);
  else if(settings.value.plus.dragEffect && distance>12&&!state.value.sleeping){
    facing.value=dx<0?-1:1;
    if(speed>.6)dispatch({type:'tap'});
    flashNotice(speed>.6?'好快！抓稳了。':distance>140?'搬到新家啦。':'这里也不错。');
  }
  window.clearTimeout(clickTimer);
  clickTimer = 0;
  clearLongPressReset();
  dragActive.value = false;
  flushLayout();
  // 万一状态机还停在 drag（旧路径/外部事件），收尾回待机；正常路径不会进 drag。
  if (phase === 'drag') dispatch({ type: 'dragEnd', settled: true });
}

function extendMenu() {
  if (!menu.value) return;
  window.clearTimeout(menuTimer);
  menuTimer = window.setTimeout(closeMenu, 30000);
}

function resetChat(answer = '') {
  window.clearTimeout(chatTimer);
  chatRequest.value = '';
  chatAnswer.value = answer;
}

function askPet(text: string) {
  if (chatRequest.value || state.value.sleeping) return;
  const request = String(Date.now());
  chatRequest.value = request;
  chatTimer = window.setTimeout(() => resetChat('等待回复超时，请重试。'), 18000);
  void aicode.overlay.postMessage({type:'pet.ask', roleId:roleId.value || 'default', text, request}).catch(() => {
    if (chatRequest.value === request) resetChat('发送失败，请重试。');
  });
}

async function openMenu() {
  if (menu.value || mini.value || disposed) return;
  const request = ++sizeRequest;
  dragActive.value = false;
  menu.value = true;
  muteActive.value = mutedUntil > Date.now();
  mountCanvas();
  extendMenu();
  try {
    // 宿主会将放大后的窗口挪进屏幕，不能用菜单的坐标反推原位置。
    const origin = await aicode.overlay.self();
    if (disposed || request !== sizeRequest) return;
    menuOrigin = {...origin};
    const width = Math.min(348, screen.width - 8);
    const height = Math.min(400, screen.height - 8);
    await aicode.overlay.resize(width, height, centeredPosition(origin, width, height));
    if (disposed || request !== sizeRequest) return;
    void aicode.overlay.postMessage({type:'pet.menu'}).catch(() => {});
  } catch {
    if (!disposed && request === sizeRequest) await closeMenu();
  }
}

async function closeMenu() {
  if (!menu.value) return;
  const origin = menuOrigin;
  menuOrigin = undefined;
  menu.value = false;
  resetChat();
  window.clearTimeout(menuTimer);
  lastActivity = Date.now();
  const {width, height} = actionFrame.value;
  await applyWindowSize(width, height, origin && centeredPosition(origin, width, height));
  if (!disposed && !menu.value && !mini.value) {
    mountCanvas();
    requestPaintNow();
  }
}

function menuKey(event: KeyboardEvent) {
  if (menu.value && event.key === 'Escape') void closeMenu();
}

function onWindowBlur() {
  cancelLockedPress();
  if (menu.value && !document.activeElement?.matches('select, textarea')) void closeMenu();
}

async function quick(type: string, data: Record<string,string> = {}) {
  if (menu.value) await closeMenu();
  if (disposed) return;
  if (type === 'combo') return startCombo(moves.value?.steps || []);
  if (type === 'mini') return setMini(true);
  void aicode.overlay.postMessage({type,...data}).catch(() => flashNotice('操作未完成'));
}
function gesture(action: keyof typeof GESTURES) {
  if (action === 'menu') void openMenu();
  else if (action === 'tap') onHostClick();
  else if (action === 'sleep') quick('pet.toggleSleep');
  else if (action === 'mute') quick('pet.mute');
  else if(action==='mini')setMini(true);
  else if(action==='feed'||action==='cheer')quick('pet.interact',{kind:action});
  else if(action==='focus')quick('pet.focus');
}
function handleClick() {
  if (menu.value || suspended) return;
  if(unanswered.value){unanswered.value=false;void aicode.overlay.postMessage({type:'pet.ack'}).catch(()=>{});if(!mini.value)return;}
  if(mini.value){setMini(false);return;}
  activeNow();
  const actions = settings.value.gestures;
  // 首次点击立即给声音反馈，只有互动动作需要等双击判定。
  if (clickTimer) {
    window.clearTimeout(clickTimer); clickTimer = 0;
    if (actions.single !== 'tap' && actions.double === 'tap') playClickSound();
    if(actions.triple!=='none'){
      if(secondTap){secondTap=false;gesture(actions.triple);return;}
      secondTap=true;clickTimer=window.setTimeout(()=>{secondTap=false;clickTimer=0;gesture(actions.double);},settings.value.plus.tapMs);return;
    }
    gesture(actions.double);
    return;
  }
  if (actions.single === 'tap') playClickSound();
  secondTap=false;
  if (actions.double === 'none' && actions.triple==='none') gesture(actions.single);
  else clickTimer = window.setTimeout(() => {clickTimer=0; gesture(actions.single);},settings.value.plus.tapMs);
}
function onHostClick(): void {
  clearLongPressReset();
  dragActive.value = false;
  if (state.value.sleeping) return;
  cancelCombo();temporaryClip = '';
  quietUntil = Date.now() + settings.value.behavior.tapQuietMs;
  // 点按不是「放下」：直接回待机并播点击回应，不播放下段。
  // 只有真的在拖拽阶段才需要先收尾；否则 dragEnd 会立刻把 tap 动画打断。
  if (phase === 'drag') {
    dispatch({ type: 'dragEnd', settled: true });
  }
  dispatch({ type: 'tap' });
  void aicode.overlay.postMessage({ type: 'pet.tap' }).catch(() => {});
}

/* ---------------------------------------------------------------- 消息 */

function parse(raw: OverlayMessage): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

/** 两个开关都开着才显示工作状态文字；同伴窗口不显示。 */
const showWorkStatus = computed(
  () =>
    isPrimaryWindow.value &&
    settings.value.workStatusEnabled &&
    settings.value.workStatus.textEnabled
);

/**
 * 启动闸门：页面初始化完成但还没收到角色数据时不入待机。
 *
 * 否则 boot 当下会先用 catalog（默认角色的素材）进入 idle、立刻画一帧大肥鱼，
 * 等 `pet.role` 到了才切到实际角色——看起来就是「先闪一下大肥鱼再变 GPT」。
 * 改为等角色到达再一起入 idle，首帧就是对的形象。
 */
let booted = false;
/** 初始化完成（目录加载 + 引擎建立）后才允许入 idle。 */
let bootFinished = false;

/** 页面初始化完成后调；角色数据先到就入 idle，否则等 applyRole 里调。 */
function enterIdleWhenReady(): void {
  if (booted) return;
  // 至少要拿到角色讯息（applyRole 会设 roleReady），且 boot 已完成初始化。
  if (!roleReady || !bootFinished) return;
  booted = true;
  dispatch({ type: 'ready' });
  if (state.value.sleeping || state.value.runActive) resumePhase();
}

/** 是否已收到过一次角色数据（default 也是角色，空角色同样算）。 */
let roleReady = false;

/**
 * 应用窗口的角色数据。
 *
 * 角色素材（非 default）会替换当前动画条目池与已下载集合：
 * 页面后续的 pickForPhase / resolveSource / 素材预热都自动指向该角色的素材。
 * 角色改变时清掉停在旧角色上的动画并重新拉起一次（回到当前阶段）。
 */
function applyRole(raw: Record<string, unknown> | null): void {
  const nextId = raw && typeof raw.roleId === 'string' ? raw.roleId : '';
  const next = raw && raw.animations && typeof raw.animations === 'object' ? (raw as { animations: RoleEntry['animations'] }) : null;
  const nextAssets = Array.isArray(raw?.assets) ? (raw!.assets as string[]) : [];
  const nextDownloaded = Array.isArray(raw?.downloaded) ? (raw!.downloaded as string[]) : [];
  const beforeId = roleId.value;
  // 选了角色但素材没下载完：播不了这个角色，退回默认素材并给出提示，
  // 避免窗口一片空白（用户可在设置页下载该角色）。
  const ready = nextAssets.length > 0 && nextAssets.every((name) => nextDownloaded.includes(`${nextId}--${name}`));
  const usableId = nextId && next && ready ? nextId : '';
  if (nextId && !usableId) {
    flashNotice(`角色素材还没下载完，先显示默认角色（${nextId}）`, 4000);
  }
  roleId.value = usableId;
  roleDownloaded = new Set(nextDownloaded);
  if (!usableId) downloaded.value = new Set(nextDownloaded);
  if (usableId && next && nextAssets.length > 0) {
    const roleEntry: RoleEntry = {
      id: usableId,
      name: typeof raw?.name === 'string' ? raw.name : usableId,
      size: typeof raw?.size === 'number' ? raw.size : 462,
      persona: typeof raw?.persona === 'string' ? raw.persona : '',
      animations: next.animations,
      assets: nextAssets,
      bytes: {},
      animationBoxes: (raw?.animationBoxes as RoleEntry['animationBoxes']) ?? {},
      animationMs: (raw?.animationMs as RoleEntry['animationMs']) ?? {},
      charHeight: typeof raw?.charHeight === 'number' ? raw.charHeight : 267
    };
    role.value = roleEntry;
    items.value = roleAnimationEntries(roleEntry) as unknown as AnimationEntry[];
  } else {
    role.value = null;
    if (catalog.value) items.value = normalizeCatalog(catalog.value);
  }
  const first = !roleReady;
  roleReady = true;
  if (first) {
    // 首次角色到达：现在可以入 idle（此前在 boot，不会画默认角色）。
    enterIdleWhenReady();
    layout();
    return;
  }
  if (beforeId !== usableId) {
    cancelCombo();recentMoves.length=0;
    engine.value?.setSpeed((moves.value?.speed??100)/100);
    window.clearTimeout(reactionTimer);
    // 角色换了：旧素材不可再用，清预解析缓存并回到当前阶段的动画。
    lastRandom = null;
    for (const waiter of assetWaiters.values()) waiter.reject(new Error('角色已切换'));
    assetWaiters.clear();
    engine.value?.clearRole();
    clearAssets();
    if (booted) resumePhase();
  }
  layout();
}

function applySettings(raw: unknown, resize = true): void {
  const before = settings.value;
  settings.value = forSlot(normalizeSettings(raw), slotIndex);
  if (muted(settings.value,mutedUntil)) speechEl?.pause();
  const active = temporaryClip || engine.value?.currentName || '';
  if (booted && (before.workStatusEnabled !== settings.value.workStatusEnabled ||
      settings.value.behavior.disabledAnimations.includes(active))) resumePhase();
  else if (booted) scheduleIdle();
  const studio=settings.value.studio;
  const count=visibleSlots(settings.value).filter(Boolean).length;
  engine.value?.setCacheLimit(Math.min(budget(),Math.max(2,Math.floor(studio.ram/count/2))));
  engine.value?.setSpeed((studio.moves[settings.value.roles.slots[slotIndex]]?.speed??100)/100);
  limitUrls(Math.max(8,budget()*4),studio.ram*1048576/count);
  if(mini.value && (before.studio.form!==studio.form || before.studio.miniSize!==studio.miniSize))setMini(true,true);
  if(before.performance!==settings.value.performance || before.studio.autoQuality!==studio.autoQuality){quality=1;mountCanvas();}
  if (before.plus.lock !== settings.value.plus.lock) {
    cancelLockedPress();
    mountCanvas();
  }
  if(speechEl)speechEl.volume=settings.value.plus.volume/100*speechGain;
  if(before.roles.slots[slotIndex]!==settings.value.roles.slots[slotIndex]){resetChat();window.clearInterval(typeTimer);notice.value='';speechEl?.pause();}
  syncVisibility();
  if (before.performance !== settings.value.performance && !suspended) startFrameLoop();
  // 开关关掉或跟随运行状态被关闭时，旧文字不应该继续挂着。
  // 但预览期间例外：使用者在调位置，正要看着它，不能因为开关状态把它抹掉。
  if (!showWorkStatus.value && previewPos.value === null) workStatusText.value = '';
  if (!booted || before.plus.background!==settings.value.plus.background || before.pet.alwaysOnTop !== settings.value.pet.alwaysOnTop) {
    void aicode.overlay
      .setVisibilityPolicy(settings.value.plus.background?'background':settings.value.pet.alwaysOnTop ? 'always' : 'foreground')
      .catch(() => {});
  }
  if (resize) layout();
}

/**
 * 渲染进程推来的工作状态文字。
 *
 * `finished` 表示这一轮工作结束：除了显示文字，还要在点击音效打开时
 * 敲一下提示音——使用者往往不在看屏幕，声音是提醒。
 */
function applyWorkStatus(message: Record<string, unknown>): void {
  // 同伴窗口不显示任务状态文字，也不敲提示音（否则几个窗一起响）。
  if (!isPrimaryWindow.value || state.value.sleeping || !settings.value.workStatusEnabled) {
    workStatusText.value = '';
    return;
  }
  const text = typeof message.text === 'string' ? message.text : '';
  showClock.value = message.clock === true;
  workStatusText.value = showWorkStatus.value ? text : '';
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
}

function applyState(raw: Record<string, unknown>, outcome: unknown): void {
  const previous = state.value;
  if (booted && typeof raw.updatedAt === 'number' && raw.updatedAt < previous.updatedAt) return;
  focusEnd=Number(raw.focusEnd)||0;resting=raw.resting===true;
  feeling.value=String(raw.feeling||'平静');energy.value=Number(raw.energy??100);
  const prior=workInfo.value.active, opts=settings.value.studio;
  favoriteHour=raw.favoriteHour===true;
  unanswered.value=opts.alert && raw.unanswered===true;
  workInfo.value={active:raw.runActive===true,quiet:raw.roundQuiet===true,input:Number(raw.input||0),output:Number(raw.output||0),busy:Number(raw.toolsActive||0),calls:Number(raw.calls||0),parallel:Number(raw.parallel||0),waiting:Number(raw.waiting||0),kind:String(raw.workKind||'')};
  if(!prior && raw.runActive){
    wasMini=mini.value;resultLabel.value='';window.clearTimeout(restoreTimer);
    if(mini.value && opts.form!=='capsule')setMini(false);
    if(temporaryClip.startsWith(':')){cancelCombo();temporaryClip='';phaseRequest++;}
    activeNow();
  }else if(prior && !raw.runActive){
    resultLabel.value=outcome==='success'?'已完成':outcome==='error'?'任务失败':'';
    if(opts.expandDone && mini.value)setMini(false);
    restoreTimer=window.setTimeout(()=>{resultLabel.value='';if(!disposed&&wasMini&&opts.restore&&!workInfo.value.active)setMini(true);},8000);
  }
  if(previous.sleeping!==raw.sleeping){if(mini.value)setMini(false);activeNow();}
  mutedUntil = Number(raw.mutedUntil) || 0;
  if (muted(settings.value,mutedUntil)) speechEl?.pause();
  const oldKind = workKind;
  workKind = String(raw.workKind || '');
  const elapsed = Math.max(0, Number(raw.elapsedMs) || 0);
  elapsedStart = raw.runActive ? Date.now() - elapsed : 0;
  elapsedSeconds.value = Math.floor(elapsed / 1000);
  lastSecond = -1;
  state.value = {
    sleeping: raw.sleeping === true,
    runActive: raw.runActive === true && raw.onDuty!==false,
    toolsActive: typeof raw.toolsActive === 'number' ? raw.toolsActive : 0,
    mood: typeof raw.mood === 'number' ? raw.mood : MOOD_DEFAULT,
    lastAnimation: (raw.lastAnimation as PetState['lastAnimation']) ?? null,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
  };

  if (!booted) return;
  const current = state.value;
  if (current.sleeping || current.runActive) window.clearTimeout(reactionTimer);
  if (current.sleeping) {
    cancelCombo();
    temporaryClip = '';
    speechEl?.pause();
    workStatusText.value = '';
    if (!previous.sleeping) dispatch({ type: 'sleep' });
    return;
  }
  if (previous.sleeping) {
    dispatch({ type: 'wake' });
    return;
  }
  if (temporaryClip || !settings.value.workStatusEnabled) return;
  if (!current.runActive && previous.runActive) {
    const status = outcome === 'success' || outcome === 'error' ? outcome : 'cancelled';
    if (status === 'success' && slotIndex && settings.value.together) {
      window.clearTimeout(reactionTimer);
      reactionTimer = window.setTimeout(() => {
        if (!temporaryClip && !state.value.runActive && !state.value.sleeping && settings.value.workStatusEnabled) {
          dispatch({ type: 'runFinished', status });
        }
      }, 420 * slotIndex);
    } else dispatch({ type: 'runFinished', status });
  } else if (current.runActive && outcome === 'toolError') {
    dispatch({ type: 'toolError' });
  } else if (current.runActive && (!previous.runActive || current.toolsActive !== previous.toolsActive || oldKind !== workKind)) {
    resumePhase();
  }
}

function reveal(): void {
  if (revealFallbackTimer) clearTimeout(revealFallbackTimer);
  revealFallbackTimer = null;
  if (revealed.value) return;
  revealed.value = true;
  window.setTimeout(() => { if (!disposed) void warmUp(); }, 300+slotIndex*350);
}

function notifyFrameReady(): void {
  if (!initReceived || frameReadySent) return;
  frameReadySent = true;
  if(firstFrameTimer){window.clearTimeout(firstFrameTimer);reportCheck('frame',true);}
  if (revealBatchId > 0) {
    void aicode.overlay.postMessage({ type: 'pet.frameReady', batch: revealBatchId }).catch(() => {});
    revealFallbackTimer = setTimeout(reveal, 250);
  } else {
    reveal();
  }
}

function applyInit(message: Record<string, unknown>): void {
  if (initReceived) return;
  initReceived = true;
  firstFrameTimer=window.setTimeout(()=>{
    if(!disposed&&!suspended&&!mini.value&&!frameReadySent)reportCheck('frame',false);
    firstFrameTimer=0;
  },15000);
  window.clearTimeout(settingsRetry);
  slotIndex = message.surface === 'pet3' ? 2 : message.surface === 'pet2' ? 1 : 0;
  isPrimaryWindow.value = slotIndex === 0;
  revealBatchId = Number(message.revealBatch) || 0;
  // 角色条目决定窗口尺寸，等同一份快照的角色就绪后只布局一次。
  applySettings(message.settings, false);
  if (message.state && typeof message.state === 'object') {
    applyState(message.state as Record<string, unknown>, undefined);
  }
  if (typeof message.workStatus === 'string' && isPrimaryWindow.value) {
    showClock.value = message.clock === true;
    workStatusText.value = showWorkStatus.value ? message.workStatus : '';
  }
  applyRole(message.role && typeof message.role === 'object' ? (message.role as Record<string, unknown>) : null);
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
    case 'pet.init':
      applyInit(message);
      break;
    case 'pet.reveal':
      if (initReceived && revealBatchId > 0 && message.batch === revealBatchId) reveal();
      break;
    case 'pet.settings':
    case 'pet.role':
      if (!initReceived) break;
      if (message.settings) applySettings(message.settings, type !== 'pet.role');
      if (message.state && typeof message.state === 'object') applyState(message.state as Record<string, unknown>, undefined);
      if(type==='pet.role'){faults.clear();fallback=false;}
      if (type === 'pet.role') applyRole(message.role && typeof message.role === 'object' ? (message.role as Record<string, unknown>) : null);
      break;
    case 'pet.state':
      if (message.state && typeof message.state === 'object') {
        applyState(message.state as Record<string, unknown>, message.outcome);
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
    case 'pet.play':
      void playRequested(message);
      break;
    case 'pet.assetChunk':
      settleAsset(message);
      break;
    case 'pet.assets': {
      const names = new Set(Array.isArray(message.names) ? message.names.filter((n): n is string => typeof n === 'string') : []);
      const removed = [...downloaded.value].filter((name) => !names.has(name));
      const active = temporaryClip || engine.value?.currentName || '';
      downloaded.value = names;
      for (const name of removed) {
        assetWaiters.get(name)?.reject(new Error('素材已删除'));
        assetWaiters.delete(name);
        engine.value?.release(name);
        releaseUrl(name);
      }
      if (booted && removed.includes(active)) resumePhase();
      break;
    }
    case 'pet.arrange': {
      const i=Number(message.index);
      if(message.mode==='preset'||message.mode==='measure')void view();
      else {
        const top=message.mode==='reset'?60:Math.max(0,(screen.height-3*windowHeight.value)/2);
        const step=Math.min(windowHeight.value+6,Math.max(0,(screen.height-windowHeight.value-top)/2));
        const x=message.mode==='reset'?Math.round((screen.width-windowWidth.value)/2):message.mode==='edges'&&i%2?screen.width-windowWidth.value:0;
        void place(x,Math.round(top+i*step)).catch(()=>{});
      }
      break;
    }
    case 'pet.face':facing.value=message.left?-1:1;break;
    case 'pet.emote':{
      const pattern=({鼓励:/加油|鼓励|挥手/,开心:/开心|雀跃|笑/,思考:/思考|专心|看书/,休息:/喝|休闲|小憩/,招呼:/招呼|挥手|点击/} as Record<string,RegExp>)[String(message.tag)];
      if(pattern instanceof RegExp && !state.value.runActive){
        const entry=items.value.find(i=>pattern.test(i.name)&&playableNames().has(i.name)&&!settings.value.behavior.disabledAnimations.includes(i.name));
        if(entry)startCombo([{name:entry.name,loops:1,delay:0}]);else dispatch({type:'tap'});
      }break;
    }
    case 'pet.automatic':
      if(message.action==='mini')setMini(true);
      if(message.action==='expand')setMini(false);
      if(message.action==='rest')flashNotice('休息一下，喝口水吧。',5000);
      if(message.action==='combo')startCombo(moves.value?.steps||[]);
      if(message.action==='cheer'&&!state.value.sleeping)dispatch({type:'tap'});
      break;
    case 'pet.invalidate': {
      faults.delete(String(message.name));
      const name=String(message.name);const active=engine.value?.currentName===name;
      engine.value?.release(name);releaseUrl(name);if(active)resumePhase();break;
    }
    case 'pet.place': void place(Number(message.x),Number(message.y)).catch(()=>{});break;
    case 'pet.stopSpeech':if(speechId===Number(message.id))speechEl?.pause();break;
    case 'pet.feedback':
      if (typeof message.text === 'string') flashNotice(message.text, settings.value.plus.bubbleSeconds*1000);
      break;
    case 'pet.reply':
      if (phase === 'idle' && settings.value.together && !state.value.runActive && !state.value.sleeping) {
        window.clearTimeout(reactionTimer);
        reactionTimer = window.setTimeout(() => {
          if (!temporaryClip && !suspended && !menu.value && phase === 'idle' && settings.value.together) dispatch({ type: 'tap' });
        }, 360 * slotIndex);
      }
      break;
    case 'pet.answer':
      if (menu.value && chatRequest.value && message.request === chatRequest.value && typeof message.text === 'string') {
        resetChat(message.text);
        extendMenu();
      }
      break;
    case 'pet.choices':
      if (Array.isArray(message.roles)) choices.value = message.roles;
      break;
    case 'dragStart':
      if (settings.value.plus.lock || menu.value) break;
      if (mini.value) miniOrigin = undefined;
      clearLongPressReset();
      window.clearTimeout(clickTimer);
      clickTimer = 0;
      activeNow();dragStart={x:Number(message.x??latest.x),y:Number(message.y??latest.y),at:Date.now()};
      // 按住/拖动不改动作：只抑制拖动期间的 resize，不动状态机。
      dragActive.value = true;
      break;
    case 'longPress':
      if (settings.value.plus.lock) break;
      handleLongPress();
      if (settings.value.gestures.long === 'none') {
        dragActive.value = true;
        scheduleLongPressReset();
      }
      break;
    case 'dragEnd':
      if (dragActive.value) onHostDragEnd(message);
      break;
    case 'click':
      if (!settings.value.plus.lock) handleClick();
      break;
    case 'snap':
      if(settings.value.plus.edge&&!state.value.runActive)window.setTimeout(()=>{if(!disposed&&!dragActive.value)setMini(true);},300);
      if (settings.value.pet.snap && typeof message.edge === 'string' && message.edge) {
        facing.value = message.edge === 'left' ? 1 : message.edge === 'right' ? -1 : facing.value;
        if (engine.value) engine.value.setFacing(facing.value < 0);
      }
      break;
    case 'appState':
      foreground = message.foreground === true;
      syncVisibility();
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

async function warmUp(): Promise<void> {
  void view();
  if(settings.value.performance==='saver'||mini.value||state.value.sleeping)return;
  if(role.value){
    const expected=role.value;
    window.setTimeout(async()=>{
      if(disposed||role.value!==expected||suspended||mini.value||state.value.sleeping||settings.value.performance==='eco'||phase!=='idle')return;
      const entry=items.value.find(v=>v.cat==='click'&&playableNames().has(v.name));
      if(!entry)return;
      const url=await resolveSource(entry).catch(()=>null);
      if(url&&!disposed&&role.value===expected&&!suspended&&phase==='idle')await engine.value?.preload({name:entry.name,url,loop:false});
    },1400+slotIndex*900);return;
  }
  const picked = items.value.filter((entry) => entry.core && (entry.cat === 'click' || entry.cat === 'idle'));

  const sources: Array<{ name: string; url: string; loop: boolean; noMirror: boolean }> = [];
  for (const entry of picked.slice(0, budget() - 1)) {
    if (disposed || suspended || role.value) return;
    try {
      const url = await resolveSource(entry);
      if (!url) continue;
      const clip = { name: entry.name, url, loop: entry.cat === 'idle', noMirror: entry.noMirror };
      sources.push(clip);
    } catch {
      // 单个失败不影响其它。
    }
  }
  await engine.value?.preloadMany(sources);
}

let longPressResetTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 长按后无后续事件时视为已松手：播放下段回待机。
 *
 * 宿主长按后不再发任何事件（长按松手既不发 click 也不发 dragEnd），
 * 插件拿不到松手信号，只能靠超时兑底。
 */
function scheduleLongPressReset(): void {
  if (longPressResetTimer) clearTimeout(longPressResetTimer);
  longPressResetTimer = setTimeout(() => {
    longPressResetTimer = null;
    // 只清理拖拽标记（没进过 drag 阶段，不动状态机）。
    dragActive.value = false;
    flushLayout();
  }, 1000);
}

function clearLongPressReset(): void {
  if (longPressResetTimer) clearTimeout(longPressResetTimer);
  longPressResetTimer = null;
}



async function boot(): Promise<void> {
  const loaded = loadCatalog();
  if (disposed) return;
  catalog.value = loaded.catalog;
  // 角色数据可能先于目录到达（applyRole 已按角色生成条目池）：
  // 不能无条件用默认目录覆盖，否则角色条目被冲掉，窗口回落默认角色
  // （同伴显示成蓝毛小女仆，要等下次刷新重新推 pet.role 才恢复）。
  items.value = role.value ? (roleAnimationEntries(role.value) as unknown as AnimationEntry[]) : loaded.items;

  mountCanvas();

  const el = rootEl.value;
  if (el) {
    engine.value = new AnimationEngine(el, {
      onEnded: (name) => {
        if(temporaryClip===':combo'){
          temporaryClip=':waiting';
          chainTimer=window.setTimeout(()=>{temporaryClip=':combo';void nextStep();},stepDelay);return;
        }
        if (!temporaryClip) dispatch({ type: 'clipEnd' });
        else if (temporaryClip === name) resumePhase();
      },
      onError: (name, reason) => flashNotice(name + '：' + reason)
    });
  }

  document.addEventListener('visibilitychange', syncVisibility);
  syncVisibility();
  startFrameLoop();
  window.addEventListener('resize', mountCanvas);

  bootFinished = true;
  enterIdleWhenReady();
  void pullSettings();
}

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

// 只有完整快照才能结束重试；保存设置时的单独广播不包含窗口身份和批次。
async function pullSettings(attempt = 0): Promise<void> {
  if (disposed || initReceived) return;
  if (attempt < 19) {
    settingsRetry = window.setTimeout(() => void pullSettings(attempt + 1), 400 + attempt * 100);
  } else {
    revealed.value = true;
    flashNotice('未收到桌宠配置，请重新显示桌宠', 6000);
  }
  await aicode.overlay.postMessage({ type: attempt ? 'pet.hello' : 'pet.ready' }).catch(() => {});
}

onMounted(() => {
  offMessage = aicode.overlay.onMessage(onMessage);
  window.addEventListener('pointerdown', onImmediatePointerDown, { passive: true });
  window.addEventListener('pointermove', trackLockedPress, { passive: true });
  window.addEventListener('pointerup', trackLockedPress);
  window.addEventListener('pointercancel', trackLockedPress);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('keydown', menuKey);
  window.addEventListener('error',reportRuntime);
  window.addEventListener('unhandledrejection',reportRuntime);
  void boot().catch((error) => {
    if (!disposed) flashNotice('初始化失败：' + (error as Error).message, 6000);
  });
});

onBeforeUnmount(() => {
  cancelCombo();window.clearTimeout(restoreTimer);window.clearInterval(typeTimer);window.clearInterval(noticeScroll);
  window.removeEventListener('error',reportRuntime);
  window.removeEventListener('unhandledrejection',reportRuntime);
  window.clearTimeout(firstFrameTimer);
  resetChat();cancelLockedPress();speechEnd();disposed = true;
  window.clearTimeout(menuTimer); window.clearTimeout(clickTimer); window.clearTimeout(reactionTimer);
  if (offMessage) offMessage();
  window.removeEventListener('pointerdown', onImmediatePointerDown);
  window.removeEventListener('pointermove', trackLockedPress);
  window.removeEventListener('pointerup', trackLockedPress);
  window.removeEventListener('pointercancel', trackLockedPress);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('keydown', menuKey);
  window.clearTimeout(settingsRetry);
  if (previewWatchdog) clearTimeout(previewWatchdog);
  if (revealFallbackTimer) clearTimeout(revealFallbackTimer);
  for (const waiter of assetWaiters.values()) waiter.reject(new Error('浮层已关闭'));
  assetWaiters.clear();
  speechEl?.pause();
  speechEl = null;
  stopFrameLoop();
  if (idleTimer) clearTimeout(idleTimer);
  if (noticeTimer) clearTimeout(noticeTimer);
  clearLongPressReset();
  document.removeEventListener('visibilitychange', syncVisibility);
  window.removeEventListener('resize', mountCanvas);
  engine.value?.dispose();
  engine.value = null;
  clearAssets();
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
  background: var(--aicode-surface, #fff);
  color: var(--aicode-on-surface, #1b1b1f);
  box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.24), 0 1px 4px rgba(0, 0, 0, 0.10);
  font-size: calc(11px * var(--aicode-font-scale, 1));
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
  max-height: calc(100% - 12px);
  padding: 4px clamp(2px, 3vw, 8px);
  border-radius: 10px;
  background: var(--aicode-surface, #20232c);
  color: var(--aicode-on-surface, #fff);
  box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.24), 0 1px 4px rgba(0, 0, 0, 0.10);
  font-size: calc(11px * var(--aicode-font-scale, 1));
  line-height: 1.4;
  font-weight: 500;
  overflow-wrap: anywhere;
  white-space: normal;
  overflow: hidden;
  text-align: center;
  z-index: 6;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .notice {
    transition: none;
  }
}
.pet-root.compact .pet-canvas, .pet-root.menu-open .pet-canvas { visibility: hidden; }
.menu-zone, .mini-hit {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: auto;
}
.menu-zone { z-index: 20; }
.mini-hit { touch-action: none; }
.mini-dot {
  height: var(--diameter);
  display: flex;
  position: relative;
  align-items: center;
  justify-content: center;
  border-radius: 99px;
  color: white;
  background: radial-gradient(ellipse at 24% -18%, #ffffff61, transparent 70%),
    linear-gradient(135deg, #1916370d 15%, #100e3059), var(--tone);
  box-shadow: inset 0 0 0 1px #ffffff94, 0 2px 4px #12193542;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.mini-mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 72%;
  aspect-ratio: 1;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.mini-mark svg { width: 100%; height: 100%; filter: drop-shadow(0 1px 1px #25204450); }
.mini-dot.avatar { padding: 2px; }
.mini-dot.avatar canvas {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: linear-gradient(145deg, #fff, #dce5ffe8);
}
.status-pin {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 30%;
  aspect-ratio: 1;
  border-radius: 50%;
  border: 1px solid white;
  background: var(--tone);
  box-shadow: 0 1px 2px #17153655;
}
.mini-dot.capsule {
  justify-content: flex-start;
  gap: 2px;
  padding: 0 4px 0 3px;
  background: linear-gradient(110deg, #11142a70, #13152def 75%), var(--tone);
  box-shadow: inset 0 0 0 1px #ffffff59, 0 2px 4px #12193540;
}
.capsule .mini-mark {
  width: max(14px, calc(var(--diameter) * .5));
  background: var(--tone);
  border-radius: 50%;
  box-shadow: 0 0 5px #ffffff38, inset 0 0 0 1px #ffffff61;
}
.capsule .mini-mark svg { width: 80%; height: 80%; }
.mini-mark.active { outline: 1px solid #ffffff75; border-radius: 50%; }
.capsule strong, .capsule small {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  line-height: 1.2;
}
.capsule strong { font-size: clamp(10px, calc(var(--diameter) * .35), 13px); font-weight: 600; }
.capsule small {
  margin-left: auto;
  flex: none;
  font: 500 clamp(9px, calc(var(--diameter) * .31), 12px)/1.2 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  color: #def0ff;
}
.countdown {position:absolute;display:grid;place-items:center;color:white;font:600 17px sans-serif}
.error-flag{position:absolute;top:0;left:0;right:0;z-index:9;background:#ac3646;color:white;border-radius:9px;font-size:11px;text-align:center;pointer-events:none}
.countdown{inset:auto 5% 1px;border-radius:12px;font-size:11px;background:#242942da;pointer-events:none}
.pet-root .notice{max-width:96%;box-sizing:border-box;border-radius:10px;line-height:1.35}
.pet-canvas{pointer-events:auto}
</style>
