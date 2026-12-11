/**
 * 进程侧共享状态与工具函数。
 *
 * 拆模块时所有 handler 都要读写同一份设置与运行态，集中放在这里，
 * 避免出现「各模块各自缓存一份设置、互相看不见」的问题。
 */

import { hostCall, log, type PluginArgs } from '@jieapi/plugin-sdk';
import {
  DEFAULT_SETTINGS,
  clampMood,
  normalizeSettings,
  MOOD_DEFAULT,
  type PetSettings
} from '../core/settings';

export const CONFIG_PATH = 'data://config.json';
export const STATE_PATH = 'data://state.json';
export const MUSIC_SESSION_PATH = 'data://music-session.json';
export const MUSIC_FAVORITES_PATH = 'data://music-favorites.json';
export const ASSET_DIR = 'data://assets';

/** 浮层 surface id，与 plugin.json 保持一致。 */
export const PET_SURFACE = 'pet';

export interface PetRuntimeState {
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
  sleeping: false,
  runActive: false,
  toolsActive: 0,
  mood: MOOD_DEFAULT,
  lastAnimation: null,
  lastWorkStatus: '',
  updatedAt: Date.now()
};

let settings: PetSettings = DEFAULT_SETTINGS;
let loaded = false;
let loadPromise: Promise<void> | null = null;

/** 设置是只读快照，改设置必须走 `updateSettings` 才能保证四处一致。 */
export function getSettings(): PetSettings {
  return settings;
}

export async function updateSettings(next: unknown): Promise<PetSettings> {
  settings = normalizeSettings(next);
  await hostCall('host.fs.write', {
    path: CONFIG_PATH,
    content: JSON.stringify(settings, null, 2)
  });
  return settings;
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

export function configPayload(): PetSettings {
  return settings;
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
    const file = await hostCall<{ content?: unknown }>('host.fs.read', { path: CONFIG_PATH });
    const content = typeof file?.content === 'string' ? file.content : '';
    if (!content.trim()) {
      // 空内容按「还没写过」处理，同首次安装。
      settings = normalizeSettings(null);
      return { settings, ok: true };
    }
    settings = normalizeSettings(JSON.parse(content));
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
    log(`[config] 读取失败（code=${code ?? '无'}），当前仍为默认 size=${settings.pet.size}：` + errorMessage(error));
    return { settings, ok: false };
  }
}

export async function loadState(): Promise<void> {
  try {
    const file = await hostCall<{ content?: unknown }>('host.fs.read', { path: STATE_PATH });
    const raw = typeof file?.content === 'string' ? JSON.parse(file.content) : null;
    if (!raw || typeof raw !== 'object') return;
    const saved = raw as Partial<PetRuntimeState>;
    state.sleeping = saved.sleeping === true;
    // 进程重启后不应保留「正在运行」的假象：上一轮已经随进程结束。
    state.runActive = false;
    state.toolsActive = 0;
    state.mood = typeof saved.mood === 'number' ? clampMood(saved.mood) : MOOD_DEFAULT;
    state.lastAnimation = typeof saved.lastAnimation === 'string' ? saved.lastAnimation : null;
    state.updatedAt = typeof saved.updatedAt === 'number' ? saved.updatedAt : Date.now();
  } catch {
    // 首次运行没有保存的状态，使用默认值即可。
  }
}

export function persistState(): void {
  state.updatedAt = Date.now();
  void hostCall('host.fs.write', { path: STATE_PATH, content: JSON.stringify(state) }).catch(() => {});
}

export function statePayload(): Record<string, unknown> {
  return {
    sleeping: state.sleeping,
    runActive: state.runActive,
    toolsActive: state.toolsActive,
    mood: state.mood,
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
export function load(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      if (loaded) return;
      const result = await loadSettings();
      if (!result.ok) {
        // 不置 loaded：下次调用再试。
        return;
      }
      await loadState();
      for (const loader of extraLoaders) {
        try {
          await loader();
        } catch (error) {
          log('加载模块数据失败：' + errorMessage(error));
        }
      }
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
