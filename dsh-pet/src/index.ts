/**
 * 插件入口：只做 handler 注册与模块装配。
 *
 * 具体职责已拆到各模块：
 * - host/store       设置与运行态
 * - host/overlay     浮层窗口与素材分片
 * - host/lifecycle   定时器、睡眠、自动启动
 * - speech/          台词生成、TTS
 * - assetPack        扩充素材下载
 */

import { definePlugin, hostCall, log, type PluginArgs, type PluginHandler } from '@jieapi/plugin-sdk';
import { withFeedback, measure } from '../../feedback-client/client';
import { CATALOG_JSON } from './catalog-data';
import {
  DEFAULT_SETTINGS,
  DEFAULT_ROLE_ID, SCENES, quietNow, care, type PetSettings,
  normalizeCatalog,
  normalizeTts,
  roleAnimationEntries,
  resolveSlotRoleId,
  resolveWorkText,
  voiceOutputReady,
  type AnimationEntry,
  type RoleEntry
} from './core';
import { toolGroup } from './core/studio';
import { changeMemory, memory } from './speech/memory';
import { arrange, automate, clearRound, finishRun, focus, modelEvent, nap, position, resumeFocus, snapshot, surfaceFor, welcome, work } from './host/companion';
import { localDay } from './core/options';
import { asleep, today, runtime, recordEvent, previousSettings } from './host/store';
import { finishSpeech, present } from './speech';
import { audit, importLocal, retryAsset } from './assetPack';
import { zipPart, preparedZip, forgetZip } from './host/role-zip';
import {
  ensureSettings,
  errorMessage,
  getSettings,
  isLoaded,
  load,
  loadVisuals,
  readNumber,
  readString,
  registerLoader,
  state,
  statePayload, persistState, bondFor, checkpoint, recordVisit,
  updatePet,
  updateSettings
} from './host/store';
import {
  adoptOverlayId,
  activeSurfaces,
  closeOverlay,
  finishPlayback,
  requestPlayback,
  notifyPong,
  currentOverlayId,
  hasAnyOverlay,
  surfaceOfOverlay,
  lastLaunchError,
  pushAsset,
  pushAssetChunk,
  previewChunk,
  openPet,
  postOverlay,
  publishSettings,
  publishState,
  publishWorkStatus,
  revealBatch,
  frameReady,
  syncOverlayWindows,
  windowsMatchSettings,
  hasCurrentRole,
  PET_SURFACES,
  type PetSurface
} from './host/overlay';
import {
  applyMood,
  costWorkMood,
  notify,
  restartTimers,
  setSleeping,
  shutdown,
  startAutomatically,
  stopTimers,
  touchActivity
} from './host/lifecycle';
import {
  INTERACTIONS,
  listVoiceOptions,
  listTtsPresets,
  probeTtsEndpoint,
  saveTtsKey,
  cancelSpeech,
  deliverSpeech,
  sayLine,
  speakLine,
  ttsKeyPresent
} from './speech';
import {
  assetStatus,
  cancelDownload,
  startDownloadInBackground,
  downloadAssetPack,
  downloadRole,
  installedAssets,
  installedRoles,
  isInstalled,
  isDownloading,
  loadAssetState,
  removeAsset,
  removeRoleAssets,
  roleCatalog,
  roleInstalled,
  startAllRoleDownloadsInBackground,
  startRoleDownloadInBackground
} from './assetPack';
import { maybeProbeMirrors } from './host/mirrors';
import { RunTracker } from './core/run-tracker';

const runs = new RunTracker();

registerLoader(loadAssetState);

/**
 * 素材清单：进程侧只需要名字、分类与是否核心，用来校验播放请求并列出动画。
 * 清单随构建内联，避免运行时去读包内资源（data:// 访问不到插件包）。
 */
let catalog: AnimationEntry[] | null = null;

function animationCatalog(): AnimationEntry[] {
  if (!catalog) catalog = normalizeCatalog(CATALOG_JSON);
  return catalog;
}

/**
 * 角色包（构建期内联）：进程侧用它告诉浮层当前槽位该播哪个角色的素材。
 */
function roleById(id: string): RoleEntry | null {
  if (id === DEFAULT_ROLE_ID) return null;
  return roleCatalog().find((role) => role.id === id) ?? null;
}

/**
 * 某个槽位对应哪个角色 ID。槽位为空时返回空串；槽位 0 缺省为 default。
 */
function roleIdForSurface(surface: PetSurface): string {
  const index = PET_SURFACES.indexOf(surface);
  if (index < 0) return DEFAULT_ROLE_ID;
  return resolveSlotRoleId(getSettings().roles.slots, index);
}

/**
 * 给一个窗口的角色数据包：角色映射 + 已下载素材名（排序后的 `<roleId>--名`）。
 * `default` 角色的映射用 catalog（空，页面按 catalog 自身的分类取）。
 */
function rolePayload(surface: PetSurface): Record<string, unknown> {
  const roleId = roleIdForSurface(surface);
  if (roleId === DEFAULT_ROLE_ID) {
    return { roleId: '', name: '', size: getSettings().pet.size, persona: '', animations: null, assets: [], downloaded: installedAssets() };
  }
  const role = roleById(roleId);
  if (!role) {
    return { roleId, missing: true, name: roleId, size: getSettings().pet.size, persona: '', animations: null, assets: [], downloaded: installedAssets() };
  }
  const downloaded = installedAssets().filter((name) => name.startsWith(roleId + '--'));
  return {
    roleId: role.id,
    name: role.name,
    size: role.size,
    persona: role.persona,
    animations: role.animations,
    assets: role.assets,
    downloaded,
    installed: roleInstalled(role),
    // 构建期实测的逐段包围盒与锚点，页面用它做尺寸归一（缺它会比默认角色小）。
    animationBoxes: role.animationBoxes ?? {},
    animationMs: role.animationMs ?? {},
    charHeight: role.charHeight ?? 267
  };
}

/** 设置与状态推送后，补推一份各窗口自己的角色数据（并行，不逐个窗口串行等）。 */
async function publishRoles(): Promise<void> {
  await Promise.all(
    activeSurfaces().map((surface) =>
      postOverlay({ type: 'pet.role', role: rolePayload(surface) }, surface).catch(() => {})
    )
  );
}

let disabled = false;
let mirrorTimer: ReturnType<typeof setTimeout> | undefined;

async function launchPets(installed = false) {
  disabled = false;
  const visuals = loadVisuals();
  if (!await ensureSettings() || disabled) return { ok: false, reason: 'not-ready' };
  // 建窗只依赖配置；素材和状态在页面报到时汇合，语音只在需要它的操作中等待。
  void load();
  if (installed && !getSettings().pet.enabled) return { ok: true };
  const result = await startAutomatically();
  if (!await visuals || disabled) return { ok:false, reason:'not-ready' };
  resumeFocus();
  const cfg=getSettings();
  const day=localDay(cfg.quietHours.offset);
  if(!installed && cfg.pet.enabled && cfg.pet.autoStart && cfg.plus.rotation!=='off' && (cfg.plus.rotation==='start'||day!==state.rotationDay)){
    await load();
    const pool=['default',...roleCatalog().filter(roleInstalled).map(r=>r.id)].filter(id=>!cfg.roles.slots.includes(id));
    if(pool.length && isLoaded() && cfg===getSettings() && !disabled){
      const slots=[...cfg.roles.slots];slots[0]=pool[Math.floor(Math.random()*pool.length)];
      const after=await updateSettings({...cfg,roles:{slots}});
      state.rotationDay=day;persistState();await applyEnabledState(after);
    }
  }
  clearTimeout(mirrorTimer);
  if (getSettings().assetSource.mirror && getSettings().assetSource.provider === 'auto') {
    mirrorTimer = setTimeout(() => maybeProbeMirrors(), 2000);
  }
  if (getSettings().pet.enabled && state.hiddenUntil > Date.now()) {
    await closeOverlay();
    restartTimers();
  } else if (hasAnyOverlay()) recordVisit();
  return { ok: true, overlay: currentOverlayId(), error: result.code };
}

function overlayState() {
  return {
    launchError: lastLaunchError() || null,
    overlayOpen: hasAnyOverlay()
  };
}

/**
 * 按开关与槽位同步浮层：
 * - 开关关闭：全部关掉；
 * - 开启：槽位 0 必须有窗口，1/2 按槽位是否选了角色建/关窗口。
 */
async function applyEnabledState(saved?: PetSettings): Promise<{ opened: boolean; closed: boolean }> {
  const settings = getSettings();
  if (disabled) return { opened: false, closed: true };
  if (saved && saved !== settings) return { opened: false, closed: false };
  if (!settings.pet.enabled) {
    stopTimers();
    await closeOverlay();
    return { opened: false, closed: true };
  }
  restartTimers();
  // 已有窗口直接用本次投递确认；WebView 静默失联仍由周期探活处理。
  const reuse = saved && windowsMatchSettings();
  let result = reuse ? { opened: 0, closed: 0 } : await syncOverlayWindows(settings.roles.slots);
  if (disabled || settings !== getSettings()) return { opened: false, closed: false };
  if (hasAnyOverlay()) recordVisit();
  await Promise.all(activeSurfaces().map(surface => {
    const index = PET_SURFACES.indexOf(surface);
    const changed = !saved || !hasCurrentRole(surface);
    return postOverlay({
      type: changed ? 'pet.role' : 'pet.settings', settings, state: statePayload(index),
      role: changed ? rolePayload(surface) : undefined
    }, surface);
  }));
  if (reuse && !disabled && settings === getSettings() && !windowsMatchSettings()) {
    result = await syncOverlayWindows(settings.roles.slots);
  }
  return { opened: result.opened > 0, closed: result.closed > 0 };
}

function catalogFor(surface: PetSurface = 'pet') {
  const role = roleById(roleIdForSurface(surface));
  return role && roleInstalled(role) ? roleAnimationEntries(role) : animationCatalog();
}

function playable(item: { name: string; core: boolean }): boolean {
  return (item.core || isInstalled(item.name)) && !getSettings().behavior.disabledAnimations.includes(item.name);
}

function requireAwake(surface:PetSurface='pet'): void {
  if (!isLoaded()) throw new Error('陪伴记录尚未读取，请重试');
  if (!getSettings().pet.enabled || !currentOverlayId(surface)) throw new Error('请先显示桌宠');
  if (asleep(PET_SURFACES.indexOf(surface))) throw new Error('桌宠正在睡觉，请先叫醒它');
}

async function say(text: string, animation?: string | null,surface:PetSurface='pet'): Promise<void> {
  await load();
  requireAwake(surface);
  if (!voiceOutputReady(getSettings())) throw new Error('请先配置语音服务和对应密钥或 MCP 工具');
  touchActivity();
  if (animation) await playNamed(animation,surface);
  await deliverSpeech(text,getSettings().voice.tts,'',surface);
}

function replyToPrimary(surface: PetSurface): void {
  const settings = getSettings();
  if (surface !== 'pet' || !settings.together || state.sleeping || state.runActive || settings.scene === 'focus' || Math.random() >= 0.4) return;
  const others = activeSurfaces().filter(s => s !== surface && !asleep(PET_SURFACES.indexOf(s)));
  if (others.length) void postOverlay({type:'pet.reply'}, others[Math.floor(Math.random() * others.length)]).catch(() => {});
}

async function interact(kind: string, surface: PetSurface = 'pet') {
  const spec = INTERACTIONS[kind];
  if (!Object.prototype.hasOwnProperty.call(INTERACTIONS,kind)) throw new Error(`未知互动：${kind}`);
  await load();
  requireAwake(surface);
  const id = roleIdForSurface(surface);
  const items = catalogFor(surface).filter(playable);
  const entry = items.find((item) => item.name === spec.animation) ?? items.find((item) => item.cat === 'click');
  if (!entry) throw new Error('当前角色没有可用的互动动作');
  await playEntry(entry.name, surface);
  if (disabled || id !== roleIdForSurface(surface) || asleep(PET_SURFACES.indexOf(surface))) throw new Error('角色或状态已变化');
  replyToPrimary(surface);
  const bond = bondFor(id);
  care(bond, spec.moodDelta,getSettings().quietHours.offset);
  today().touches++;recordEvent('和桌宠互动');
  const [line] = await Promise.all([sayLine(spec.kind, bond.mood, surface), persistState(), publishState(entry.name)]);
  return { ok: true, mood: bond.mood, text: line.text, source: line.source };
}

async function playNamed(animation: string, surface: PetSurface = 'pet'): Promise<void> {
  await load();
  requireAwake(surface);
  const item = catalogFor(surface).find((entry) => entry.name === animation);
  if (!item) throw new Error(`当前角色没有叫「${animation}」的动画`);
  if (!playable(item)) throw new Error('动画未下载或已禁用');
  await playEntry(item.name, surface);
  persistState();
}

async function playEntry(name: string, surface: PetSurface): Promise<void> {
  touchActivity();
  await requestPlayback({ type: 'pet.play', name }, surface);
  state.recent = [name, ...state.recent.filter(item => item !== name)].slice(0,20);
}

async function workEvent(kind: Parameters<RunTracker['update']>[0], args: PluginArgs) {
  await load();
  if (disabled || !isLoaded()) return { ok: false, reason: 'not-ready' };
  const next = runs.update(kind, readString(args, 'runId'), readString(args, 'sessionId'), readString(args, 'callId'), readString(args, 'toolName'), readString(args, 'status'));
  if (!next) return { ok: true };
  const starting = !state.runActive && next.runActive;
  if (starting) {cancelSpeech();clearRound();recordEvent('开始协作');}
  const quiet=runtime.quiet;
  const stats=today();
  Object.assign(work,{last:Date.now(),parallel:next.parallel,calls:next.calls,errors:next.errors});
  if(kind==='toolStarted'){
    stats.tools++;
    const group=toolGroup(readString(args,'toolName'));
    stats.groups[group]=(stats.groups[group]||0)+1;
  }
  if(next.recovered) stats.recovered++;
  if(kind==='toolFinished' && args.status==='error')stats.errors++;
  if(kind==='runFinished'){
    finishRun(readString(args,'runId')||readString(args,'sessionId'));
    if(args.status==='success')stats.tasks++;
    if(args.status==='error')stats.failed++;
    const status=args.status==='error'?'失败':args.status==='success'?'成功':'取消';
    if(next.endedRun){
      const at=Date.now(),duration=Math.max(0,at-next.endedRun.since),calls=next.endedRun.calls;
      state.history.unshift({at,duration,calls,status});state.history=state.history.slice(0,50);
      recordEvent(`任务${status} · ${Math.round(duration/1000)} 秒 · 工具 ${calls} 次`);
    }
    if(!next.runActive){runtime.quiet=false;if(next.outcome==='error' && getSettings().studio.alert && !quiet)state.unattended=true;}
    if(!next.runActive)state.report=`${next.summary || (next.outcome==='success'?'任务完成':next.outcome==='error'?'任务失败':'已取消')} · ${Math.floor((Date.now()-next.startedAt)/1000)} 秒 · 工具 ${next.calls} 次（异常 ${next.errors}） · Token ${work.input} 入 / ${work.output} 出`;
  }
  if (state.runActive !== next.runActive || kind === 'runFinished') {
    checkpoint(next.runActive, kind === 'runFinished' && args.status === 'success');
  }
  state.runActive = next.runActive;
  state.toolsActive = next.toolsActive;
  state.workStarted = next.startedAt;
  state.workKind = !next.runActive ? '' : next.toolsActive > 1 ? 'parallel' : next.tool ? toolGroup(next.tool) : '';
  Object.assign(runtime,work,{tools:next.activeNames.map(toolGroup)});
  touchActivity();
  const settings = getSettings();
  if(starting)void automate('start');
  if (!settings.pet.enabled || state.sleeping || state.hiddenUntil > Date.now()) {
    if (!next.runActive) state.lastWorkStatus = '';
    return { ok: true };
  }
  const status = readString(args, 'status');
  const done = !next.runActive;
  const failedTool = kind === 'toolFinished' && status === 'error';
  const outcome = done ? next.outcome : failedTool ? 'toolError' : undefined;
  if (kind === 'toolStarted' && next.calls<=4 && settings.workStatusEnabled) costWorkMood();
  if (settings.workStatusEnabled) {
    const key = done ? (outcome === 'success' ? 'done' : 'failed') : failedTool ? 'toolError' : next.toolsActive ? 'tool' : 'thinking';
    const animation = outcome === 'cancelled' ? null : key === 'done' ? '工作状态-雀跃庆祝'
      : key === 'failed' || failedTool ? '工作状态-垂头叹气冒汗' : key === 'thinking' ? '工作状态-思考冒泡'
      : next.toolsActive > 1 ? '工作状态-忙碌点按' : '工作状态-清点归档';
    const finished = done && outcome !== 'cancelled';
    if (finished) applyMood(outcome === 'success' ? 6 + Math.min(5,Math.floor(next.calls/8)) : -4);
    const details = settings.workDetails && !settings.workStatus.texts[key];
    let text = outcome === 'cancelled' ? '' : finished && next.summary && !settings.workStatus.texts[key] ? next.summary : resolveWorkText(settings, key, next.tool);
    if (details && text) {
      const label = ({browser:'浏览页面',image:'处理图片',search:'查找资料',read:'读取文件',write:'修改代码',terminal:'执行命令',parallel:`并行 × ${next.toolsActive}`} as Record<string,string>)[state.workKind];
      if (key === 'tool' && label) text = `${label} · ${text}`;
      if(next.recovered)text='恢复正常 · '+text;
      if(finished) text=settings.plus.summary?state.report:text+` · 用时 ${Math.floor((Date.now()-next.startedAt)/1000)} 秒`;
      else if(settings.plus.tokens)text+=` · 第 ${next.calls} 次调用 · ${work.input+work.output} Token`; 
    }
    const send=()=>Promise.all([publishState(animation,outcome),publishWorkStatus(text,finished && !quiet,details && !done)]);
    clearTimeout(workTimer);
    workTimer = undefined;
    if(!done&&!failedTool&&next.calls>5 && kind!=='runFinished'){
      workTimer=setTimeout(()=>{
        workTimer = undefined;
        if(!disabled&&settings===getSettings()&&state.runActive&&!state.sleeping&&!state.hiddenUntil)void send().catch(()=>{});
      },75);
    }else await send();
    if (finished && !quiet && settings.slots[0].follow && !state.runActive && !state.sleeping && settings === getSettings() && currentOverlayId()) {
      void sayLine(outcome === 'success' ? 'success' : 'error', state.mood);
    }
  }
  if (done && !quiet && (outcome==='success'||outcome==='error') && !state.runActive) void automate(outcome);
  if (done && !quiet && !state.sleeping && !quietNow(settings) && outcome !== 'cancelled' && (outcome === 'success' ? settings.notifyOnRunFinished : settings.notifyOnToolError)) {
    await notify(`${settings.petName} · ${outcome === 'success' ? '任务完成' : '任务失败'}`,
      next.summary || (outcome === 'success' ? '这一轮已经跑完啦，可以来看看结果。' : '这一轮任务执行失败。'));
  }
  return { ok: true };
}

let workTimer:ReturnType<typeof setTimeout>|undefined;
async function requestEvent(args: PluginArgs, finished: boolean) {
  await load();
  if (isLoaded() && !disabled) {
    const inRound = runs.isActive(readString(args, 'runId'), readString(args, 'sessionId'));
    if (workTimer && inRound && !state.toolsActive && !finished) {
      clearTimeout(workTimer);
      workTimer = undefined;
      await publishState();
    }
    await modelEvent(args, finished, inRound);
  }
  return {ok:true};
}

async function askPet(surface: PetSurface, text: string) {
  requireAwake(surface);
  if (!text || text.length > 240) throw new Error('请输入 1–240 字');
  const cfg = getSettings();
  touchActivity();
  const result = await sayLine('greet', bondFor(roleIdForSurface(surface)).mood, surface, text);
  if (cfg !== getSettings() || asleep(PET_SURFACES.indexOf(surface))) throw new Error('角色或设置已改变');
  return result;
}

const handlers: Record<string, PluginHandler> = {
  'hooks.requestStarted':args=>requestEvent(args,false),
  'hooks.requestFinished':args=>requestEvent(args,true),
  'ui.plus.status':async()=>{await load();return {...snapshot(),live:runs.live()};},
  'ui.studio.memory':async args=>{
    await load();const id=readString(args,'id'),action=readString(args,'action');
    if(id!=='default'&&!roleById(id))throw new Error('未找到角色');
    if(action==='clear'||action==='note'){
      if(action==='clear')PET_SURFACES.forEach(p=>{if(roleIdForSurface(p)===id)cancelSpeech(p);});
      await changeMemory(id,action,readString(args,'note'));
    }
    return memory(id);
  },
  'ui.studio.previous':async()=>{await load();return {settings:await previousSettings()};},
  'ui.studio.restart':async args=>{
    await load();const surface=surfaceFor(args);const s=getSettings();
    if(!s.pet.enabled || disabled || state.hiddenUntil>Date.now())throw new Error('请先显示桌宠');
    cancelSpeech(surface);await closeOverlay(surface);
    const result=await syncOverlayWindows(s.roles.slots);
    if(!result.alive[surface])throw new Error('窗口未启动，请检查角色或悬浮窗权限');return {ok:true};
  },
  'ui.studio.combo':async args=>{await load();const p=surfaceFor(args);requireAwake(p);await postOverlay({type:'pet.automatic',action:'combo'},p);return {ok:true};},
  'ui.plus.focus':async()=>{await load();return focus();},
  'ui.plus.nap':async args=>{await load();return nap(surfaceFor(args),'toggle');},
  'ui.plus.arrange':async args=>{await load();return arrange(readString(args,'mode'),readNumber(args,'index',0));},
  'ui.plus.ask':async args=>{
    await load();
    return askPet(surfaceFor(args), readString(args,'text'));
  },
  'ui.plus.audit':async()=>{await load();return audit();},
  'ui.plus.retry':async args=>{await load();const result=await retryAsset(readString(args,'name'));await publishRoles();return result;},
  'ui.studio.zip': async args=>{
    await load();return zipPart(readString(args,'id'),readNumber(args,'index',0),readString(args,'data'),readString(args,'path'),args.last===true);
  },
  'ui.studio.preview':async args=>{
    const role=preparedZip(readString(args,'id'));
    const data=role.files.get(readString(args,'name'));
    if(!data)throw new Error('找不到预览素材');
    const start=readNumber(args,'offset',0);
    if(!Number.isSafeInteger(start)||start<0||start>=data.length)throw new Error('无效的预览位置');
    const end=Math.min(start+192*1024,data.length);
    return {data:data.subarray(start,end).toString('base64'),next:end<data.length?end:0};
  },
  'ui.plus.import':async args=>{
    await load();return importLocal(readString(args,'path'),readString(args,'name'),readString(args,'zipId'),readString(args,'persona'));
  },
  /* ------------------------------------------------------------ 生命周期 */

  'hooks.boot': () => launchPets(),
  'hooks.enabled': () => launchPets(),

  /**
   * 替换安装/重装后宿主只派发这一个事件，不会触发 `app.started`。
   *
   * 宿主会按**上一版的尺寸**重建窗口（`reloadPlugin`），而新进程手里
   * 没有 `overlayId`，所以要主动拉起一次：`ensureOverlay` 拿到的就是
   * 那个旧尺寸的窗口，再用 `update` 改回当前设置的尺寸。
   * 不先关掉重建——那会白等一整个 WebView 重新加载。
   */
  'hooks.installed': () => launchPets(true),

  'hooks.disabled': async () => {
    disabled = true;
    forgetZip();
    clearTimeout(mirrorTimer);
    clearTimeout(workTimer);clearRound();runs.clear();
    checkpoint(false);
    state.runActive = false;
    state.toolsActive = 0;
    state.workStarted = 0;
    state.workKind = '';
    state.workClock = false;
    state.lastWorkStatus = '';
    const closing = shutdown();
    cancelDownload();
    await closing;
    return { ok: true };
  },

  'hooks.compaction': async (args) => {
    await load();
    if (args.compacted !== false && state.runActive && !state.sleeping && state.hiddenUntil <= Date.now() && getSettings().pet.enabled && getSettings().workStatusEnabled && getSettings().workDetails) {
      state.workKind = 'compact';
      await Promise.all([publishWorkStatus('整理上下文'), publishState('工作状态-清点归档')]);
    }
    return { ok:true };
  },
  'hooks.runStarted': (args) => workEvent('runStarted', args),
  'hooks.toolStarted': (args) => workEvent('toolStarted', args),
  'hooks.toolFinished': (args) => workEvent('toolFinished', args),
  'hooks.runFinished': (args) => workEvent('runFinished', args),

  /* ------------------------------------------------------------ 浮层消息 */

  'overlay.message': async (args: PluginArgs) => {
    // 宿主随消息送来窗口 id。进程重启（插件更新）后自己的 overlayId 是空的，
    // 不接住这个值，后续 publishSettings 就全都发不出去。
    const overlayId = readString(args, 'overlayId');
    const surface: PetSurface = surfaceOfOverlay(overlayId) ?? 'pet';
    const payload =
      args.payload && typeof args.payload === 'object' ? (args.payload as Record<string, unknown>) : {};
    const type = typeof payload.type === 'string' ? payload.type : '';

    const handshake = type === 'pet.ready' || type === 'pet.hello';
    if (handshake || type === 'pet.frameReady' || type === 'pet.pong' || type === 'asset.request' || type === 'asset.chunk') {
      if (!await loadVisuals()) return { ok: false, reason: 'not-ready' };
    } else {
      await load();
      if (!isLoaded()) return { ok: false, reason: 'not-ready' };
    }
    if (disabled) return { ok: false, reason: 'overlay-closed' };
    if (handshake) adoptOverlayId(overlayId);
    if (overlayId !== currentOverlayId(surface)) return { ok: false, reason: 'overlay-closed' };
    switch (type) {
      case 'pet.quality': {
        const check=readString(payload,'check');
        if (['frame','animation','layout','position','runtime'].includes(check) && typeof payload.ok==='boolean') measure(check,payload.ok);
        return {ok:true};
      }
      case 'pet.fault':{
        const name=readString(payload,'name');
        if(catalogFor(surface).some(i=>i.name===name)){recordEvent('素材异常，已临时隔离：'+name);void persistState();}
        return {ok:true};
      }
      case 'pet.roundQuiet':
        if(state.runActive){runtime.quiet=!runtime.quiet;if(runtime.quiet)cancelSpeech();await publishState();}
        return {ok:true};
      case 'pet.ack':state.unattended=false;await Promise.all([persistState(),publishState()]);return {ok:true};
      case 'pet.swap':{
        const i=PET_SURFACES.indexOf(surface);if(!i)return {ok:false};
        const updated=await updateSettings((s:PetSettings)=>{
          const slots=[...s.roles.slots];[slots[0],slots[i]]=[slots[i],slots[0]];
          return {...s,roles:{slots}};
        });await applyEnabledState(updated);return {ok:true};
      }
      case 'pet.speechEnd':finishSpeech(surface,Number(payload.id));return {ok:true};
      case 'pet.view':await position(surface,payload);return {ok:true};
      case 'pet.nap':return nap(surface,'toggle');
      case 'pet.focus':return focus();
      case 'pet.arrange':return arrange('line',0);
      case 'pet.playback':
        if (readString(payload, 'requestId').startsWith(`${surface}:`)) finishPlayback(readString(payload, 'requestId'), payload.ok === true ? undefined : readString(payload, 'reason', '播放失败'));
        return { ok: true };
      case 'pet.pong': {
        notifyPong(surface);
        return { ok: true };
      }
      case 'pet.frameReady': {
        await frameReady(surface, readNumber(payload, 'batch', 0));
        if(surface==='pet'&&isLoaded()){recordVisit();welcome();}
        return { ok: true };
      }
      case 'pet.diag': {
        // 页面回报的现场数据：一次日志即可定位尺寸问题的环节。
        log(
          `[diag] ${readString(payload, 'tag')} | size=${readNumber(payload, 'size', -1)}` +
            ` area=${readNumber(payload, 'areaPercent', -1)}` +
            ` target=${readNumber(payload, 'targetW', -1)}x${readNumber(payload, 'targetH', -1)}` +
            ` canvas=${readNumber(payload, 'canvasW', -1)}x${readNumber(payload, 'canvasH', -1)}` +
            ` css=${readNumber(payload, 'cssW', -1)}x${readNumber(payload, 'cssH', -1)}` +
            ` dpr=${readNumber(payload, 'deviceDpr', -1)}` +
            ` loaded=${isLoaded()}`
        );
        return { ok: true };
      }
      case 'pet.ready':
      case 'pet.hello': {
        recordVisit();
        // 初始化快照只发给当前窗口；其它窗口不应因一只 WebView 报到而重复初始化。
        await postOverlay({
          type: 'pet.init',
          surface,
          settings: getSettings(),
          role: rolePayload(surface),
          state: statePayload(PET_SURFACES.indexOf(surface)),
          revealBatch: revealBatch(surface),
          clock: state.workClock,
          workStatus: surface === 'pet' ? state.lastWorkStatus ?? '' : ''
        }, surface);
        return { ok: true };
      }
      case 'pet.tap': {
        if (asleep(PET_SURFACES.indexOf(surface))) return { ok: true };
        touchActivity();
        replyToPrimary(surface);
        const bond=bondFor(roleIdForSurface(surface));
        care(bond,1,getSettings().quietHours.offset);
        today().touches++;void automate('touch');
        if(bond.interactions%10===0)recordEvent(`累计互动 ${bond.interactions} 次`);
        if(bond.points>=30 && bond.interactions%5===0 && !state.runActive){
          const extra=catalogFor(surface).filter(i=>i.cat==='random'&&playable(i));
          if(extra.length)void playEntry(extra[Math.floor(Math.random()*extra.length)].name,surface).catch(()=>{});
          void present(bond.points>=120?'默契满分，再来一次！':'这是我们的专属暗号。',surface,true,true);
        }
        await Promise.all([persistState(), publishState()]);
        return { ok: true };
      }
      case 'pet.interact': {
        try {
          await interact(readString(payload, 'kind', 'headpat'), surface);
          return { ok:true };
        } catch (error) {
          await postOverlay({ type:'pet.feedback', text:errorMessage(error) }, surface).catch(() => {});
          return { ok: false, message: errorMessage(error) };
        }
      }
      case 'pet.ask': {
        const request = readString(payload, 'request');
        if (!request || readString(payload, 'roleId') !== roleIdForSurface(surface)) return {ok:false};
        let answer: string;
        try {
          answer = (await askPet(surface, readString(payload, 'text'))).text;
        } catch (error) {
          answer = errorMessage(error);
        }
        if (overlayId === currentOverlayId(surface)) {
          await postOverlay({type:'pet.answer', request, text:answer}, surface);
        }
        return {ok:true};
      }
      case 'pet.menu': {
        await postOverlay({type:'pet.choices', roles: [{ id:'default', name:'默认角色' }, ...roleCatalog().filter(roleInstalled).map(r => ({id:r.id,name:r.name}))]}, surface);
        return {ok:true};
      }
      case 'pet.choose': {
        const id = readString(payload,'roleId');
        const scene = readString(payload,'scene');
        if (id && id !== 'default' && !roleCatalog().some(r => r.id === id && roleInstalled(r))) throw new Error('角色未安装');
        if (!id && !Object.prototype.hasOwnProperty.call(SCENES,scene)) throw new Error('场景不可用');
        const saved = await updateSettings((s:PetSettings) => {
          if (!id) return {...s,scene};
          const slots = [...s.roles.slots];
          slots[PET_SURFACES.indexOf(surface)] = id;
          return {...s, roles:{slots}};
        });
        await applyEnabledState(saved);
        return {ok:true};
      }
      case 'pet.snooze': {
        checkpoint();
        state.hiddenUntil = Date.now() + Math.min(60,Math.max(1,readNumber(payload,'minutes',15)))*60000;
        state.lastWorkStatus = '';
        restartTimers();
        await Promise.all([closeOverlay(), persistState()]);
        return {ok:true};
      }
      case 'pet.mute': {
        state.mutedUntil = state.mutedUntil > Date.now() ? 0 : Date.now() + Math.min(60,Math.max(1,readNumber(payload,'minutes',15)))*60000;
        cancelSpeech(); persistState();
        await publishState();
        return {ok:true};
      }
      case 'pet.toggleSleep': {
        touchActivity();
        return setSleeping(!state.sleeping);
      }
      case 'pet.say': {
        await say(readString(payload, 'text', '嗯？'));
        return { ok: true };
      }
      case 'pet.play': {
        await playNamed(readString(payload, 'name'), surface);
        return { ok: true };
      }
      case 'pet.hide': {
        await updatePet({ enabled: false });
        stopTimers();
        await closeOverlay();
        return { ok: true };
      }
      case 'pet.saveSize': {
        const size = readNumber(payload, 'size', getSettings().pet.size);
        await updatePet({ size });
        return { ok: true };
      }
      case 'pet.openSettings': {
        await hostCall('host.tip', {
          title: '桌宠设置',
          text: '在「设置 → AI → 桌宠设置 → 陪伴」里选择角色聊天，或调整互动、悬浮窗与台词。'
        }).catch(() => {});
        return { ok: true };
      }
      case 'asset.request': {
        const name = readString(payload, 'name');
        return pushAsset(name, surface);
      }
      case 'asset.chunk': {
        await pushAssetChunk(readString(payload, 'name'), readNumber(payload, 'index', 0), surface);
        return { ok: true };
      }
      case 'asset.download': {
        return downloadAssetPack();
      }
      case 'pet.refresh': {
        await Promise.all([publishSettings(), publishRoles(), publishState(state.lastAnimation)]);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  },

  /* ------------------------------------------------------------ 设置与状态 */

  'ui.settings.get': async () => {
    if (!await ensureSettings()) return { ready: false };
    return { ready: true, settings: getSettings(), state: isLoaded() ? state : undefined, ...overlayState() };
  },

  'ui.settings.save': async (args: PluginArgs) => {
    await load();
    const after = await updateSettings(args.settings);
    if (!after.workStatusEnabled) state.lastWorkStatus = '';
    const result = await applyEnabledState(after);
    return { settings: after, state, ...overlayState(), ...result };
  },

  /**
   * 工作状态文字的实时预览。
   *
   * 设置页拖滑块时不能每次都落盘（一次拖动会有上百个中间值），
   * 也不能改内存里的设置（那会把未保存的值当成真实配置）。
   * 这里只把临时位置/字号/文案推给浮层，让使用者在悬浮窗里看到落点。
   */
  'ui.workstatus.preview': async (args: PluginArgs) => {
    await load();
    const settings = getSettings();
    if (!hasAnyOverlay()) return { ok: false, reason: 'overlay-closed' };
    await postOverlay({
      type: 'pet.workstatus.preview',
      textPosition: readNumber(args, 'textPosition', settings.workStatus.textPosition),
      textSize: readNumber(args, 'textSize', settings.workStatus.textSize),
      outline: readNumber(args, 'outline', settings.workStatus.outline),
      shadow: readNumber(args, 'shadow', settings.workStatus.shadow),
      sample: readString(args, 'sample')
    });
    return { ok: true };
  },

  /** 结束预览，回到已保存的值。 */
  'ui.workstatus.previewEnd': async () => {
    await load();
    await postOverlay({ type: 'pet.workstatus.previewEnd' });
    return { ok: true };
  },

  'ui.settings.reset': async () => {
    await load();
    await updateSettings(DEFAULT_SETTINGS);
    state.hiddenUntil = state.mutedUntil = 0;
    persistState();
    const result = await applyEnabledState();
    return { settings: getSettings(), state, ...overlayState(), ...result };
  },

  'ui.pet.state': async () => {
    await load();
    if (!isLoaded()) return { ready: false };
    // 兜底自愈：开关是开的、但主窗口或同伴窗口缺失时顺手补建。
    // 用户打开设置页这一动作本身就是「现在要用桌宠」的明确信号。
    if (!disabled && getSettings().pet.enabled) {
      await syncOverlayWindows(getSettings().roles.slots).catch(() => null);
      if (hasAnyOverlay()) recordVisit();
    }
    return {
      ready: true,
      settings: getSettings(),
      state,
      assets: installedAssets(),
      rolesInstalled: installedRoles(),
      ...overlayState()
    };
  },

  'ui.pet.progress': async () => {
    await load();
    if (!isLoaded()) return { ready:false };
    return { ready:true, state, settings:getSettings(), ...overlayState() };
  },

  'ui.pet.open': async () => {
    await load();
    if (!isLoaded()) return { ok: false, reason: 'not-ready' };
    return openPet();
  },

  'ui.pet.show': async () => {
    await load();
    await updatePet({ enabled: true });
    state.hiddenUntil = 0;
    persistState();
    const result = await applyEnabledState();
    return { settings: getSettings(), state, ...overlayState(), ...result };
  },

  'ui.pet.hide': async () => {
    await load();
    await updatePet({ enabled: false });
    stopTimers();
    await closeOverlay();
    return { settings: getSettings(), overlayOpen: false };
  },

  'ui.pet.say': async () => {
    await load();
    requireAwake();
    const settings = getSettings();
    const line = await speakLine('greet', state.mood);
    if (settings !== getSettings()) throw new Error('语音设置已变更，请重试');
    await say(line.text);
    return { ok: true, text: line.text, source: line.source };
  },

  'ui.pet.play': async (args: PluginArgs) => {
    const surface = PET_SURFACES[readNumber(args, 'slot', 0)];
    if (!surface) throw new Error('无效槽位');
    await playNamed(readString(args, 'animation'), surface);
    return { ok: true };
  },

  'ui.pet.interact': async (args: PluginArgs) => ({ ...await interact(readString(args, 'kind')), state }),

  'ui.pet.preview': async (args) => {
    await load();
    const name = readString(args, 'name');
    if (!isInstalled(name)) throw new Error('请先下载该素材');
    return previewChunk(name, readNumber(args, 'index', 0));
  },

  'ui.pet.animations': async () => {
    await load();
    const items = animationCatalog();
    return {
      items: items.map((item) => ({
        name: item.name,
        cat: item.cat,
        core: item.core,
        noMirror: item.noMirror,
        bytes: item.bytes,
        available: item.core || isInstalled(item.name)
      }))
    };
  },

  /* ------------------------------------------------------------ 角色 */

  /** 16 位角色与安装状态；设置页角色卡片与槽位选择用。 */
  'ui.roles.list': async () => {
    await load();
    const installedMap = installedRoles();
    const installedNow = installedAssets();
    return {
      roles: roleCatalog().map((role) => {
        const prefix = role.id + '--';
        const downloadedCount = installedNow.filter((name) => name.startsWith(prefix)).length;
        return {
          id: role.id,
          name: role.name,
          size: role.size,
          persona: role.persona,
          installed: installedMap[role.id] === true,
          downloadedCount,
          assetCount: role.assets.length,
          hasPreview: isInstalled(prefix + role.animations.idle[0]),
          assets: role.assets,
          bytes: role.bytes,
          downloadedBytes: role.assets.reduce((sum, name) => sum + (isInstalled(prefix + name) ? role.bytes[name] || 0 : 0), 0),
          local:role.id.startsWith('local-')?role:undefined,
          categories: role.animations.categories,
          idle: role.animations.idle,
          turn: role.animations.turn,
          drag: role.animations.drag,
          clicks: role.animations.clicks
        };
      })
    };
  },

  /** 后台下载某个角色的素材；返回 { started }。 */
  'ui.roles.preview': async (args) => {
    await load();
    return downloadRole(readString(args, 'roleId'), true);
  },

  'ui.roles.download': async (args: PluginArgs) => {
    await load();
    return startRoleDownloadInBackground(readString(args, 'roleId'));
  },

  /** 一键下载全部未完整下载的角色（入队依次下载）。 */
  'ui.roles.downloadAll': async () => {
    await load();
    return startAllRoleDownloadsInBackground();
  },

  /** 删除某个角色的全部已下素材。 */
  'ui.roles.remove': async (args: PluginArgs) => {
    await load();
    const result = await removeRoleAssets(readString(args, 'roleId'));
    await publishSettings();
    await publishRoles();
    return result;
  },

  'ui.roles.status': async () => {
    await load();
    const status = assetStatus();
    return {
      running: isDownloading(),
      installed: installedRoles(),
      roleId: (status.roleId as string | null) ?? null,
      queue: Array.isArray(status.queue) ? (status.queue as string[]) : []
    };
  },

  /** 下载完成后把新素材同步给各窗口：重新下发角色数据 + 素材列表。 */
  'ui.roles.refresh': async () => {
    await load();
    await publishRoles();
    await postOverlay({ type: 'pet.assets', names: installedAssets() }, 'all');
    return { ok: true };
  },

  'ui.pet.deleteAsset': async (args: PluginArgs) => {
    await load();
    const name = readString(args, 'name');
    return removeAsset(name);
  },

  /* ------------------------------------------------------------ 素材包 */

  'ui.assets.status': async () => {
    await load();
    return assetStatus();
  },

  'ui.assets.downloaded': async () => {
    await load();
    return { names: installedAssets() };
  },

  // 后台启动：设置页的取消按钮要在下载过程中立即可用。
  'ui.assets.download': async () => startDownloadInBackground(),

  'ui.assets.cancel': async () => {
    cancelDownload();
    return { ok: true };
  },

  /* ------------------------------------------------------------ 语音 */

  'ui.voice.options': async () => listVoiceOptions(),

  'ui.tts.presets': async () => listTtsPresets(),

  'ui.tts.state': async (args) => {
    await load();
    const tts = normalizeTts(args.tts ?? getSettings().voice.tts);
    tts.hasKey = await ttsKeyPresent(tts);
    return { tts, hasKey: tts.hasKey };
  },

  'ui.tts.saveKey': async (args: PluginArgs) => {
    await load();
    const tts = normalizeTts(args.tts ?? getSettings().voice.tts);
    await saveTtsKey(tts, readString(args, 'apiKey'));
    const hasKey = await ttsKeyPresent(tts);
    const current = getSettings().voice.tts;
    if (current.provider === tts.provider && current.baseUrl === tts.baseUrl) current.hasKey = hasKey;
    if (!args.tts) await updateSettings(getSettings);
    return { hasKey };
  },

  'ui.tts.probe': async (args: PluginArgs) => {
    await load();
    const current = getSettings().voice.tts;
    const baseUrl = readString(args, 'baseUrl') || current.baseUrl;
    const protocol = readString(args, 'provider', current.provider) === 'gemini' ? 'gemini' : 'openai';
    return probeTtsEndpoint(baseUrl, protocol);
  },

  'ui.tts.preview': async (args: PluginArgs) => {
    await load();
    const text = readString(args, 'text') || '你好呀，我是' + getSettings().petName + '。';
    try {
      requireAwake();
      const tts = normalizeTts(args.tts ?? getSettings().voice.tts);
      const audio = await deliverSpeech(text, tts, readString(args, 'apiKey'));
      return { ok: true, durationHintMs: audio.durationHintMs };
    } catch (error) {
      return { ok: false, reason: errorMessage(error) };
    }
  },

  /* ------------------------------------------------------------ AI 工具 */

  'tools.say': async (args: PluginArgs) => {
    const text = readString(args, 'text');
    if (!text || text.length > 240) throw new Error('请提供 1 至 240 字的朗读内容');
    await say(text, readString(args, 'animation') || null,surfaceFor(args));
    return { ok: true, text, pet: getSettings().petName };
  },

  'tools.listAnimations': async (args: PluginArgs) => {
    await load();
    const items = catalogFor(surfaceFor(args));
    const category = readString(args, 'category');
    const rows = items
      .filter((item) => !category || item.cat === category)
      .map((item) => ({
        name: item.name,
        category: item.cat,
        available: playable(item)
      }));
    return { total: rows.length, animations: rows };
  },

  'tools.play': async (args: PluginArgs) => {
    const animation = readString(args, 'animation');
    if (!animation) throw new Error('animation 不能为空');
    await playNamed(animation,surfaceFor(args));
    return { ok: true, animation };
  },

  'tools.sleep': async (args: PluginArgs) => {
    await load();
    if (!isLoaded()) throw new Error('陪伴记录尚未读取，请重试');
    const action = readString(args, 'action', 'toggle');
    if(args.slot!==undefined)return nap(surfaceFor(args),action);
    return setSleeping(action === 'sleep' ? true : action === 'wake' ? false : !state.sleeping);
  },

  'tools.interact': async (args: PluginArgs) => interact(readString(args, 'kind', 'headpat'),surfaceFor(args)),

  'ui.debug.catalog': async () => {
    const items = animationCatalog();
    return { count: items.length, sample: items.slice(0, 5) };
  }
};

withFeedback(definePlugin,hostCall,require('../plugin.json'),async()=>{
  const ready=await ensureSettings();
  const results=[{check:'storage',ok:ready}];
  if(ready){
    const s=getSettings();
    if(s.pet.enabled && state.hiddenUntil<=Date.now() && (hasAnyOverlay()||lastLaunchError())){
      results.push({check:'overlay',ok:!!currentOverlayId()});
    }
  }
  return results;
})({handlers});
