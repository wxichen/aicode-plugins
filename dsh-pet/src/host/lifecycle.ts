/**
 * 桌宠的定时器与生命周期。
 *
 * 旧实现把这些逻辑散在 `index.ts` 各处，互相覆盖定时器；这里集中管理，
 * 并在插件停用、浮层关闭时成组清理，避免进程常驻后定时器越积越多。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { clampMood, voiceOutputReady } from '../core/settings';
import { getSettings, state, persistState } from './store';
import { closeOverlay, currentOverlayId, hasAnyOverlay, PET_SURFACES, postOverlay, publishState, syncOverlayWindows } from './overlay';
import { speakAloud, speakLine } from '../speech';

const MOOD_DRIFT_MS = 10 * 60_000;
const MOOD_DRIFT_STEP = 2;
const MOOD_WORK_COST = 1;
/** 缺失窗口的周期补建间隔：创建偶发失败后自动拉起，不用重启。 */
const WINDOW_HEAL_MS = 20_000;

let whisperTimer: ReturnType<typeof setInterval> | null = null;
let moodTimer: ReturnType<typeof setInterval> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let windowHealTimer: ReturnType<typeof setInterval> | null = null;

function clearTimers(): void {
  if (whisperTimer) clearInterval(whisperTimer);
  if (moodTimer) clearInterval(moodTimer);
  if (sleepTimer) clearTimeout(sleepTimer);
  if (windowHealTimer) clearInterval(windowHealTimer);
  whisperTimer = null;
  moodTimer = null;
  sleepTimer = null;
  windowHealTimer = null;
}

function canPoke(): boolean {
  return hasAnyOverlay() && !state.sleeping && !state.runActive;
}

export async function whisper(): Promise<void> {
  if (!canPoke()) return;
  // 气泡已移除，没配语音时台词无处可去；这里直接跳过，
  // 否则每次碎碎念都白花一次模型调用。
  if (!voiceOutputReady(getSettings())) return;
  const line = await speakLine('idle', state.mood);
  // 碎碎念改为语音输出（气泡已移除）。
  void speakAloud(line.text);
  await publishState(state.mood < 30 ? '东张西望' : null);
}

function startWhisper(): void {
  if (whisperTimer) clearInterval(whisperTimer);
  whisperTimer = null;
  const settings = getSettings();
  if (!settings.behavior.idleWhisper) return;
  const intervalMs = Math.max(60_000, settings.behavior.whisperIntervalMinutes * 60_000);
  whisperTimer = setInterval(() => {
    void whisper().catch((error) => log('碎碎念失败：' + String(error)));
  }, intervalMs);
}

function startMoodDrift(): void {
  if (moodTimer) clearInterval(moodTimer);
  moodTimer = setInterval(() => {
    if (state.sleeping) return;
    const before = state.mood;
    state.mood = clampMood(before + (state.mood < 50 ? MOOD_DRIFT_STEP : -MOOD_DRIFT_STEP));
    if (state.mood !== before) {
      persistState();
      void postOverlay({ type: 'pet.state', state: statePayloadForOverlay() }).catch(() => {});
    }
  }, MOOD_DRIFT_MS);
}

function statePayloadForOverlay(): Record<string, unknown> {
  return {
    sleeping: state.sleeping,
    runActive: state.runActive,
    toolsActive: state.toolsActive,
    mood: state.mood,
    lastAnimation: state.lastAnimation,
    updatedAt: state.updatedAt
  };
}

function startAutoSleep(): void {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = null;
  const minutes = getSettings().behavior.autoSleepMinutes;
  if (!minutes || minutes <= 0) return;
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    if (state.sleeping || state.runActive) return;
    void setSleeping(true).catch(() => {});
  }, minutes * 60_000);
}

/**
 * 周期补建缺失的窗口。
 *
 * 启动/保存那一刻偶发创建失败（例如宿主服务短暂未就绪）后，之前的实现
 * 不会重试：只要主窗口活着，startAutomatically 就返回成功，保存设置也只同步一次，
 * 于是缺失的同伴窗口（如 GPT）一直不出来，只能重启 App。
 * 这里每 WINDOW_HEAL_MS 检查一次，槽位有角色但没窗口时自动补建。
 */
function startWindowHeal(): void {
  if (windowHealTimer) clearInterval(windowHealTimer);
  windowHealTimer = null;
  const settings = getSettings();
  if (!settings.pet.enabled || !settings.pet.autoStart) return;
  // 上一轮补建若还在跑就跳过，不叠发。
  let healing = false;
  windowHealTimer = setInterval(() => {
    if (healing) return;
    const current = getSettings();
    if (!current.pet.enabled || !current.pet.autoStart) return;
    const missing = current.roles.slots.some((role, index) => {
      const want = typeof role === 'string' && role.trim() !== '';
      if (!want) return false;
      const surface = ['pet', 'pet2', 'pet3'][index];
      return surface ? currentOverlayId(surface as 'pet' | 'pet2' | 'pet3') === null : false;
    });
    if (!missing) return;
    healing = true;
    log('检测到缺失的桌宠窗口，自动补建');
    void syncOverlayWindows(current.roles.slots)
      .catch(() => {})
      .finally(() => {
        healing = false;
      });
  }, WINDOW_HEAL_MS);
}

/** 按当前设置重启全部定时器；设置页保存后调用。 */
export function restartTimers(): void {
  clearTimers();
  startWhisper();
  startMoodDrift();
  startAutoSleep();
  startWindowHeal();
}

export function stopTimers(): void {
  clearTimers();
}

/** 用户操作后重置自动入睡计时。 */
export function touchActivity(): void {
  if (!getSettings().behavior.autoSleepMinutes) return;
  if (sleepTimer) clearTimeout(sleepTimer);
  startAutoSleep();
}

export async function setSleeping(next: boolean): Promise<{ ok: boolean; sleeping: boolean }> {
  if (next === state.sleeping) return { ok: true, sleeping: state.sleeping };
  state.sleeping = next;
  persistState();
  if (hasAnyOverlay()) {
    const line = await speakLine(next ? 'sleep' : 'wake', state.mood);
    void speakAloud(line.text);
    await publishState(next ? '原地小憩沉眠' : '打瞌睡被惊醒');
  }
  if (!next) restartTimers();
  return { ok: true, sleeping: state.sleeping };
}

/** 工作会让心情略微下降，成功/失败再各自加减。 */
export function costWorkMood(amount = MOOD_WORK_COST): void {
  state.mood = clampMood(state.mood - amount);
}

export function applyMood(delta: number): number {
  state.mood = clampMood(state.mood + delta);
  persistState();
  return state.mood;
}

/** 插件停用/关闭时的统一收尾。 */
export async function shutdown(): Promise<void> {
  stopTimers();
  await closeOverlay();
}

/**
 * 按设置决定是否自动拉起浮层。启动早期系统可能还没准备好，短暂重试。
 *
 * 槽位 0 是主窗口，必须有；槽位 1/2 有角色时各自拉起。
 * 以主窗口（pet）是否起来作为成功判据，与旧行为一致。
 */
export async function startAutomatically(): Promise<{ ok: boolean; overlayId?: string; code?: string }> {
  const settings = getSettings();
  restartTimers();
  if (!settings.pet.enabled) {
    await closeOverlay();
    return { ok: true };
  }
  if (!settings.pet.autoStart) return { ok: true };

  // App 冷启动时浮层服务与权限往往还没就绪，第一次 create 会失败。
  // 按递增间隔退避到约 10 秒，覆盖「刚装好第一次打开 App」这种最慢的情况。
  const delays = [400, 900, 1800, 3000, 4000];
  let lastError: { code?: string; message?: string } | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    const windows = await syncOverlayWindows(settings.roles.slots);
    // 判定成功要求「所有应该存在的窗口都存活」：只检查主窗口时，
    // 同伴（如 GPT）偶发创建失败会被当成成功返回，之后没人重试，
    // 它就一直缺失，要重启 App 才出来。
    const allAlive = PET_SURFACES.every((surface, index) => {
      const role = typeof settings.roles.slots[index] === 'string' ? settings.roles.slots[index].trim() : '';
      return role === '' || windows.alive[surface] === true;
    });
    if (allAlive) {
      const primary = currentOverlayId('pet');
      return { ok: true, overlayId: primary ?? undefined };
    }
    if (attempt < delays.length) {
      if (windows.opened === 0 && windows.alive.pet !== true) lastError = { code: 'OVERLAY_FAILED' };
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  return { ok: false, code: lastError?.code ?? 'OVERLAY_FAILED' };
}

/** 系统通知：任务完成/异常。 */
export async function notify(title: string, body: string, key = 'dsh-pet-run'): Promise<void> {
  await hostCall('host.notify', {
    title: title.slice(0, 100),
    body: body.slice(0, 1000),
    key
  }).catch(() => {});
}
