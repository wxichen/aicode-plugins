/**
 * 桌宠的定时器与生命周期。
 *
 * 旧实现把这些逻辑散在 `index.ts` 各处，互相覆盖定时器；这里集中管理，
 * 并在插件停用、浮层关闭时成组清理，避免进程常驻后定时器越积越多。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { clampMood, voiceOutputReady } from '../core/settings';
import { getSettings, state, persistState } from './store';
import { closeOverlay, currentOverlayId, openPet, postOverlay, publishState } from './overlay';
import { speakAloud, speakLine } from '../speech';

const MOOD_DRIFT_MS = 10 * 60_000;
const MOOD_DRIFT_STEP = 2;
const MOOD_WORK_COST = 1;

let whisperTimer: ReturnType<typeof setInterval> | null = null;
let moodTimer: ReturnType<typeof setInterval> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers(): void {
  if (whisperTimer) clearInterval(whisperTimer);
  if (moodTimer) clearInterval(moodTimer);
  if (sleepTimer) clearTimeout(sleepTimer);
  whisperTimer = null;
  moodTimer = null;
  sleepTimer = null;
}

function canPoke(): boolean {
  return Boolean(currentOverlayId()) && !state.sleeping && !state.runActive;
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

/** 按当前设置重启全部定时器；设置页保存后调用。 */
export function restartTimers(): void {
  clearTimers();
  startWhisper();
  startMoodDrift();
  startAutoSleep();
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
  if (currentOverlayId()) {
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
  // 之前的重试窗口只有约 2.4 秒，太短；这里按递增间隔退避到约 10 秒，
  // 覆盖「刚装好第一次打开 App」这种最慢的情况。
  const delays = [400, 900, 1800, 3000, 4000];
  let lastError: { code?: string; message?: string } | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    const result = await openPet();
    if (result.ok) return { ok: true, overlayId: result.overlayId };
    lastError = result;
    if (attempt < delays.length) {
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
