/**
 * 进程侧共享状态与工具函数。
 *
 * 拆模块时所有 handler 都要读写同一份设置与运行态，集中放在这里，
 * 避免出现「各模块各自缓存一份设置、互相看不见」的问题。
 */

import { hostCall, log, type PluginArgs } from '@jieapi/plugin-sdk';
import { ttsKeyPresent } from '../speech/tts';
import { localDay } from '../core/options';
import { onDuty, type toolLabels } from '../core/studio';
import { restoreBond, visit, feeling, type Bond } from '../core/companionship';
import {
  DEFAULT_SETTINGS,
  visibleSlots,
  normalizeSettings,
  type PetSettings
} from '../core/settings';

export const CONFIG_PATH = 'data://config.json';
export const STATE_PATH = 'data://state.json';
export const MUSIC_SESSION_PATH = 'data://music-session.json';
export const MUSIC_FAVORITES_PATH = 'data://music-favorites.json';
export const ASSET_DIR = 'data://assets';

/** 浮层 surface id，与 plugin.json 保持一致。 */
export const PET_SURFACE = 'pet';

const BACKUP_PATH = 'data://config.previous.json';
export let recoveredConfig = false;
export const runtime = {tools:[] as string[], quiet:false, waiting:0, parallel:0, calls:0, input:0, output:0};
function dayStats(day:number){return {day,ms:0,input:0,output:0,tools:0,errors:0,tasks:0,failed:0,lines:0,focus:0,touches:0,recovered:0,mood:70,groups:{} as Partial<Record<keyof typeof toolLabels,number>>};}
export function recordEvent(text:string) {
  state.events.unshift({at:Date.now(),text});
  state.events.length = Math.min(state.events.length,100);
}
export function today(now=Date.now()){
  const day=localDay(settings.quietHours.offset,now);
  if(state.today.day!==day) {
    if(state.today.day) state.days = [state.today,...state.days.filter(v=>v.day!==state.today.day && v.day!==day)].slice(0,30);
    state.today=dayStats(day);
  }
  state.today.mood=state.mood;
  return state.today;
}
export function asleep(slot:number){return state.sleeping || state.naps[slot];}
export interface PetRuntimeState {
  naps:boolean[];
  today:ReturnType<typeof dayStats>;
  days:ReturnType<typeof dayStats>[];
  events:{at:number;text:string}[];
  history:{at:number;duration:number;calls:number;status:string}[];
  unattended:boolean;
  rotationDay:number;
  greetingDay:number;
  friends:Record<string,number>;
  focusEnd:number;
  resting:boolean;
  report:string;
  recent: string[];
  bonds: Record<string,Bond>;
  mutedUntil: number;
  hiddenUntil: number;
  workClock: boolean;
  workStarted: number;
  workKind: string;
  sleeping: boolean;
  runActive: boolean;
  toolsActive: number;
  mood: number;
  /** 最近一次推给页面的动作名（素材名，不是阶段名）。 */
  lastAnimation: string | null;
  /** 当前工作状态文字；窗口重建后要靠它补发。 */
  lastWorkStatus: string;
  updatedAt: number;
}

export const state: PetRuntimeState = {
  days:[],events:[],history:[],unattended:false,
  recent: [], naps:[false,false,false],today:dayStats(0),rotationDay:0,greetingDay:0,friends:Object.create(null),focusEnd:0,resting:false,report:'',
  bonds: Object.create(null),
  mutedUntil: 0, hiddenUntil: 0, workClock: false, workStarted: 0, workKind: '',
  sleeping: false,
  runActive: false,
  toolsActive: 0,
  get mood() { return bondFor().mood; },
  lastAnimation: null,
  lastWorkStatus: '',
  updatedAt: Date.now()
};

let settings: PetSettings = DEFAULT_SETTINGS;
let workCheckpoint = 0;

export function bondFor(id = settings.roles.slots[0]): Bond {
  return state.bonds[id] ??= restoreBond();
}

export function attending(work = false): Bond[] {
  if (!settings.pet.enabled || state.hiddenUntil > Date.now() || state.sleeping) return [];
  const ids = visibleSlots(settings).filter((id,i) => id && !asleep(i) && (!work || settings.slots[i].follow));
  return [...new Set(ids)].map(id => bondFor(id));
}

export function recordVisit(): void {
  const now = Date.now();
  let changed = false;
  for (const b of attending()) if (visit(b, now, settings.quietHours.offset)) changed = true;
  if (changed) {recordEvent('今天第一次见面');persistState();}
}

// 并行任务共用一段墙钟时间；在参与角色变化前结算旧时段。
export function checkpoint(active = state.runActive, success = false): void {
  const now = Date.now();
  if(workCheckpoint){
    const stats=today(now);
    stats.ms+=Math.max(0,now-Math.max(workCheckpoint,stats.day*86400000+settings.quietHours.offset*60000));
  }
  if (workCheckpoint && !state.hiddenUntil) {
    for (const b of attending(true)) {
      b.codingMs += Math.max(0, now - workCheckpoint);
      if (success) { b.tasks++; b.points += 2; }
    }
  }
  // 隐藏期间不累计时长，但结束任务或停用时仍需把 runActive 的变化写入队列。
  if (workCheckpoint && (!state.hiddenUntil || !active)) persistState();
  workCheckpoint = active ? now : 0;
}
let loaded = false;
let loadPromise: Promise<void> | null = null;
let settingsReady = false;
let settingsRead: Promise<boolean> | null = null;

/** 设置是只读快照，改设置必须走 `updateSettings` 才能保证四处一致。 */
export function getSettings(): PetSettings {
  return settings;
}

let writes = Promise.resolve();

export async function updateSettings(next: unknown): Promise<PetSettings> {
  if (!loaded) throw new Error('设置未读取成功，请重试');
  const write = writes.then(async () => {
    // 局部修改必须基于队列中前一次成功写入的快照。
    const snapshot = normalizeSettings(typeof next === 'function' ? next(settings) : next);
    const tts = snapshot.voice.tts;
    const current = settings.voice.tts;
    // 只复用运行时核对过的标志，不能信任页面传入的 hasKey。
    tts.hasKey = tts.provider === current.provider && tts.baseUrl === current.baseUrl
      ? current.hasKey : await ttsKeyPresent(tts);
    const content = JSON.stringify(snapshot);
    if (Buffer.byteLength(content)>500*1024) throw new Error('设置内容超过安全保存上限');
    const backup = await hostCall<{ok?:boolean}>('host.fs.write',{path:BACKUP_PATH,content:JSON.stringify(settings)});
    if (backup?.ok===false) throw new Error('备份上一版设置失败');
    const result = await hostCall<{ ok?: boolean }>('host.fs.write', {path: CONFIG_PATH,content});
    if (result?.ok === false) throw new Error('设置写入失败');
    checkpoint();
    if (tts.provider === current.provider && tts.baseUrl === current.baseUrl) tts.hasKey = current.hasKey;
    settings = snapshot;
    recoveredConfig = false;
    return snapshot;
  });
  writes = write.then(() => {}, () => {});
  return write;
}

export function updatePet(patch: Partial<PetSettings['pet']>): Promise<PetSettings> {
  return updateSettings((current: PetSettings) => ({ ...current, pet: { ...current.pet, ...patch } }));
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code ? code : undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readString(args: PluginArgs, key: string, fallback = ''): string {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

export function readNumber(args: PluginArgs, key: string, fallback: number): number {
  const value = Number(args[key]);
  return Number.isFinite(value) ? value : fallback;
}

// 配置页和启动钩子共享同一次文件读取，但配置可用不必等素材扫描和浮层初始化。
export async function ensureSettings(): Promise<boolean> {
  if (settingsReady) return true;
  if (!settingsRead) {
    settingsRead = loadSettings().then(({ ok }) => {
      settingsReady = ok;
      return ok;
    }).finally(() => { settingsRead = null; });
  }
  return settingsRead;
}

async function readFile(path: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const file = await Promise.race([
      hostCall<{ content: string }>('host.fs.read', { path }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('读取文件超时')), 15000);
      })
    ]);
    if (typeof file?.content !== 'string' || !file.content.trim()) throw new Error('文件内容为空');
    return file.content;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取设置。
 *
 * 返回 `ok: false` 表示「读失败但配置可能存在」，调用方不应把它当成已加载，
 * 以便稍后重试。插件更新后进程可能早于文件系统就绪，
 * 一次失败就用默认值（size=200）会把用户的真实设置盖掉——
 * 表现就是「更新后桌宠尺寸不对，重启插件才能恢复」。
 *
 * 只有明确的「文件不存在」（首次安装）才视为正常，直接用默认值。
 */
export async function loadSettings(): Promise<{ settings: PetSettings; ok: boolean }> {
  try {
    const text = await readFile(CONFIG_PATH);
    try {
      const raw = JSON.parse(text);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配置格式无效');
      settings = normalizeSettings(raw);
    } catch {
      settings = await previousSettings().catch(()=>{throw new Error('配置损坏且无可用备份');});
      recoveredConfig = true;
    }
    // 文件中的标志可能属于旧服务；等运行时核对密钥库后再启用语音。
    settings.voice.tts.hasKey = false;
    log(`[config] 读取成功 size=${settings.pet.size} area=${settings.pet.areaPercent}`);
    return { settings, ok: true };
  } catch (error) {
    const code = errorCode(error);
    if (code === 'FILE_NOT_FOUND' || code === 'NOT_FOUND') {
      // 首次安装，确实没有配置。
      settings = normalizeSettings(null);
      log(`[config] 无配置文件，使用默认值 size=${settings.pet.size}`);
      return { settings, ok: true };
    }
    // 读取异常：保留已有内存值，并让调用方稍后重试。
    log(`[config] 读取失败（code=${code ?? '无'}），等待重试`);
    return { settings, ok: false };
  }
}

export async function previousSettings() {
  const raw = JSON.parse(await readFile(BACKUP_PATH));
  if(!raw?.pet || !raw.roles?.slots) throw new Error('没有可用的配置备份');
  return normalizeSettings(raw);
}

async function loadState(config: Promise<boolean>): Promise<void> {
  try {
    const raw = JSON.parse(await readFile(STATE_PATH));
    // 旧版心情必须迁移给配置中的主宠，不能使用尚未加载的默认槽位。
    if (!await config) return;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('状态格式无效');
    const saved = raw as Partial<PetRuntimeState>;
    if (Array.isArray(saved.recent)) state.recent = saved.recent.filter(n => typeof n === 'string').slice(0,20);
    state.sleeping = saved.sleeping === true;
    state.mutedUntil = Number(saved.mutedUntil) || 0;
    const now = Date.now();
    state.hiddenUntil = Number(saved.hiddenUntil) > now ? Math.min(now + 3600000, Number(saved.hiddenUntil)) : 0;
    state.naps=[0,1,2].map(i=>saved.naps?.[i]===true);
    state.today={...dayStats(0),...saved.today};
    state.events=Array.isArray(saved.events)?saved.events.slice(0,100):[];
    state.days=Array.isArray(saved.days)?saved.days.slice(0,30):[];
    state.history=Array.isArray(saved.history)?saved.history.slice(0,50):[];
    state.unattended=saved.unattended===true;
    state.friends=Object.assign(Object.create(null),saved.friends);
    state.focusEnd=Math.min(now+7200000,Number(saved.focusEnd)||0);
    state.resting=saved.resting===true;
    state.report=typeof saved.report==='string'?saved.report.slice(0,512):'';
    state.rotationDay=Number(saved.rotationDay)||0;
    state.greetingDay=Number(saved.greetingDay)||0;
    // 进程重启后不应保留「正在运行」的假象：上一轮已经随进程结束。
    state.runActive = false;
    state.toolsActive = 0;
    if (saved.bonds && typeof saved.bonds === 'object') {
      for (const [id, b] of Object.entries(saved.bonds)) state.bonds[id] = restoreBond(b);
    } else {
      state.bonds[settings.roles.slots[0]] = restoreBond({ mood: saved.mood });
    }
    state.lastAnimation = typeof saved.lastAnimation === 'string' ? saved.lastAnimation : null;
    state.updatedAt = typeof saved.updatedAt === 'number' ? saved.updatedAt : Date.now();
  } catch (error) {
    if (!['FILE_NOT_FOUND','NOT_FOUND'].includes(errorCode(error) ?? '')) throw error;
  }
}

let stateWrites = Promise.resolve();
let pendingWrite = false;
let stateWriteFailed = false;

export async function flushWrites(): Promise<void> {
  await writes;
  await stateWrites;
  if (stateWriteFailed) await persistState();
}

export function persistState(): Promise<void> {
  state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
  if (!pendingWrite) {
    pendingWrite = true;
    stateWrites = stateWrites.then(async () => {
      pendingWrite = false;
      const result = await hostCall<{ok?:boolean}>('host.fs.write', { path: STATE_PATH, content: JSON.stringify(state) });
      if (result?.ok === false) throw new Error('写入失败');
      stateWriteFailed = false;
    }).catch(() => {
      stateWriteFailed = true;
      log('陪伴记录保存失败');
    });
  }
  return stateWrites;
}

export function statePayload(slot = 0): Record<string, unknown> {
  const bond=bondFor(settings.roles.slots[slot]);
  const hour=new Date(Date.now()-settings.quietHours.offset*60000).getUTCHours();
  const peak=Math.max(...bond.hours);
  return {
    favoriteHour: peak>=3 && bond.hours[hour]===peak,
    onDuty:onDuty(settings.studio.team[slot].duty,runtime.tools),
    unanswered:state.unattended, roundQuiet:runtime.quiet,
    parallel:runtime.parallel,calls:runtime.calls,waiting:runtime.waiting,input:runtime.input,output:runtime.output,
    mutedUntil: runtime.quiet?Number.MAX_SAFE_INTEGER:state.mutedUntil,
    workKind: state.workKind,
    elapsedMs: state.workStarted ? Math.max(0, Date.now() - state.workStarted) : 0,
    sleeping: asleep(slot),
    feeling:feeling(bondFor(settings.roles.slots[slot])),
    energy:bondFor(settings.roles.slots[slot]).energy,
    focusEnd:state.focusEnd,resting:state.resting,
    runActive: state.runActive,
    toolsActive: state.toolsActive,
    mood: bondFor(settings.roles.slots[slot]).mood,
    lastAnimation: state.lastAnimation,
    updatedAt: state.updatedAt
  };
}

export interface LoadHooks {
  onLoaded?: () => Promise<void> | void;
}

let extraLoaders: Array<() => Promise<void>> = [];

/** 其它模块把自己的加载逻辑挂进来，统一在首次 `load()` 时执行。 */
export function registerLoader(loader: () => Promise<void>): void {
  extraLoaders.push(loader);
}

/**
 * 首次加载：设置、状态与各模块数据。
 *
 * 设置读取失败时**不标记为已加载**，这样后续每次 `load()` 都会重试。
 * 插件更新后进程可能早于文件系统就绪，一次读失败就把 `loaded` 置真，
 * 会让整个进程生命周期都用默认值（size=200）——
 * 表现是「更新后桌宠尺寸不对/被裁，必须重启插件或进一次配置页」。
 */
let visualLoad: Promise<boolean> | null = null;

export function loadVisuals(): Promise<boolean> {
  if (!visualLoad) {
    const config = ensureSettings();
    visualLoad = Promise.all([
      config,
      loadState(config),
      ...extraLoaders.map(async (loader) => {
        try {
          await loader();
        } catch (error) {
          log('加载模块数据失败：' + errorMessage(error));
        }
      })
    ]).then(([ok]) => {
      if (!ok) visualLoad = null;
      return ok;
    }).catch(() => {
      visualLoad = null;
      log('陪伴记录读取失败，等待重试');
      return false;
    });
  }
  return visualLoad;
}

export function load(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = (async () => {
      const visuals = loadVisuals();
      if (!await ensureSettings()) return;
      const tts = settings.voice.tts;
      const [hasKey, ready] = await Promise.all([ttsKeyPresent(tts), visuals]);
      if (!ready) return;
      tts.hasKey = hasKey;
      loaded = true;
    })().finally(() => {
      loadPromise = null;
    });
  }
  return loadPromise;
}

export function markLoaded(): void {
  loaded = true;
}

/**
 * 配置是否已真正读取成功。
 *
 * 页面据此判断拿到的设置是「用户的真实配置」还是「进程刚启动时的默认值」。
 * 插件更新后进程可能还没读完配置文件，此时 `getSettings()` 返回的是
 * DEFAULT_SETTINGS（size=200），页面若照此建窗口就会尺寸全错。
 */
export function isLoaded(): boolean {
  return loaded;
}
