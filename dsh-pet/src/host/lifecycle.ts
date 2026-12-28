/**
 * 桌宠的定时器与生命周期。
 *
 * 旧实现把这些逻辑散在 `index.ts` 各处，互相覆盖定时器；这里集中管理，
 * 并在插件停用、浮层关闭时成组清理，避免进程常驻后定时器越积越多。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import { clampMood, muted, visibleSlots, voiceOutputReady } from '../core/settings';
import { attending, checkpoint, flushWrites, getSettings, isLoaded, recordVisit, state, persistState } from './store';
import { closeOverlay, currentOverlayId, hasAnyOverlay, PET_SURFACES, publishState, syncOverlayWindows } from './overlay';
import { cancelSpeech, sayLine } from '../speech';
import { active, checkClock, minute, resumeFocus, stopFocusTimer, welcome } from './companion';

let timerEpoch = 0;
let cancelRetry: (() => void) | undefined;
let restoreTimer: ReturnType<typeof setTimeout> | undefined;
function restoreLater(): void {
  clearTimeout(restoreTimer);
  if (state.hiddenUntil <= Date.now() || !getSettings().pet.enabled) return;
  restoreTimer = setTimeout(() => {
    checkpoint();
    state.hiddenUntil = 0;
    restartTimers();
    persistState();
    if (getSettings().pet.enabled) void syncOverlayWindows(getSettings().roles.slots).catch(() => {});
  }, Math.min(3600000, state.hiddenUntil - Date.now()));
}

const MOOD_DRIFT_MS = 10 * 60_000;
const MOOD_DRIFT_STEP = 2;
const MOOD_WORK_COST = 1;
/** 缺失窗口的周期补建间隔：创建偶发失败后自动拉起，不用重启。 */
const WINDOW_HEAL_MS = 20_000;

let whisperTimer: ReturnType<typeof setInterval> | null = null;
let moodTimer: ReturnType<typeof setInterval> | null = null;
let companionTimer: ReturnType<typeof setInterval> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let windowHealTimer: ReturnType<typeof setInterval> | null = null;

function clearTimers(): void {
  if (whisperTimer) clearInterval(whisperTimer);
  if (moodTimer) clearInterval(moodTimer);
  if (sleepTimer) clearTimeout(sleepTimer);
  if (companionTimer) clearInterval(companionTimer);
  companionTimer = null;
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
  if (!canPoke() || muted(getSettings(),state.mutedUntil)) return;
  if (state.naps[0] || (!voiceOutputReady(getSettings()) && !['text','both'].includes(getSettings().plus.output))) return;
  await sayLine('idle', state.mood);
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
    if (!isLoaded() || !hasAnyOverlay()) return;
    let changed = false;
    for (const bond of attending()) {
      if (bond.mood === 50) continue;
      bond.mood += Math.sign(50 - bond.mood) * Math.min(MOOD_DRIFT_STEP, Math.abs(50 - bond.mood));
      changed = true;
    }
    if (changed) {
      persistState();
      void publishState().catch(() => {});
    }
  }, MOOD_DRIFT_MS);
}

function startAutoSleep(): void {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = null;
  const minutes = getSettings().behavior.autoSleepMinutes;
  if (!getSettings().pet.enabled || state.sleeping || state.runActive || minutes <= 0) return;
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    if (!isLoaded() || !canPoke()) return;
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
  let healing = false, stable=0, failures=0;
  windowHealTimer = setInterval(() => {
    if (healing) return;
    if(stable>0 && (failures || (!state.runActive && currentOverlayId()))){stable--;return;}
    const current = getSettings();
    if (!current.pet.enabled || !current.pet.autoStart) return;
    // 宿主回收 WebView 时可能保留窗口 ID，需通过同步中的 ping 确认存活。
    healing = true;
    void syncOverlayWindows(current.roles.slots)
      .then(result=>{
        if(visibleSlots(current).every((id,i)=>!id||result.alive[PET_SURFACES[i]])) {failures=0;stable=state.sleeping?5:2;}
        else stable=Math.min(10,2**failures++);
      })
      .catch(() => {stable=Math.min(10,2**failures++);})
      .finally(() => {
        healing = false;
      });
  }, WINDOW_HEAL_MS);
}

/** 按当前设置重启全部定时器；设置页保存后调用。 */
export function restartTimers(): void {
  stopTimers();
  if (!getSettings().pet.enabled) return;
  resumeFocus();
  restoreLater();
  if (state.hiddenUntil > Date.now()) return;
  companionTimer = setInterval(() => {
    if (!isLoaded() || !hasAnyOverlay()) return;
    recordVisit();checkClock();minute();welcome();
    if (state.runActive) checkpoint();
  }, 60000);
  startWhisper();
  startMoodDrift();
  startAutoSleep();
  startWindowHeal();
}

export function stopTimers(): void {
  clearTimeout(restoreTimer);
  stopFocusTimer();
  timerEpoch++;
  cancelRetry?.();
  cancelSpeech();
  clearTimers();
}

/** 用户操作后重置自动入睡计时。 */
export function touchActivity(): void {
  active();
  startAutoSleep();
}

export async function setSleeping(next: boolean): Promise<{ ok: boolean; sleeping: boolean }> {
  if (next === state.sleeping && !state.naps.some(Boolean)) return { ok: true, sleeping: state.sleeping };
  checkpoint();
  state.sleeping = next;
  state.naps.fill(false);
  if (!next && hasAnyOverlay()) recordVisit();
  cancelSpeech();
  persistState();
  startAutoSleep();
  if (next) state.lastWorkStatus = '';
  if (hasAnyOverlay()) {
    await publishState(next ? '原地小憩沉眠' : '打瞌睡被惊醒');
    if (!next && !state.sleeping && (voiceOutputReady(getSettings())||['text','both'].includes(getSettings().plus.output))) void sayLine('wake', state.mood);
  }
  return { ok: true, sleeping: state.sleeping };
}

/** 工作会让心情略微下降，成功/失败再各自加减。 */
export function costWorkMood(amount = MOOD_WORK_COST): void {
  for (const b of attending(true)) b.mood = clampMood(b.mood - amount);
}

export function applyMood(delta: number): void {
  for (const b of attending(true)) b.mood = clampMood(b.mood + delta);
  persistState();
}

export async function shutdown(): Promise<void> {
  stopTimers();
  // 停用生效后宿主会回收浮窗，清理钩子只需等未完成的写入，不等窗口销毁回执。
  void closeOverlay();
  await flushWrites();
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

  const epoch = timerEpoch;
  // App 冷启动时浮层服务与权限往往还没就绪，第一次 create 会失败。
  // 按递增间隔退避到约 10 秒，覆盖「刚装好第一次打开 App」这种最慢的情况。
  const delays = [400, 900, 1800, 3000, 4000];
  let lastError: { code?: string; message?: string } | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (epoch !== timerEpoch || !getSettings().pet.enabled) return { ok: true };
    const windows = await syncOverlayWindows(settings.roles.slots);
    if (epoch !== timerEpoch) return { ok: true };
    // 判定成功要求「所有应该存在的窗口都存活」：只检查主窗口时，
    // 同伴（如 GPT）偶发创建失败会被当成成功返回，之后没人重试，
    // 它就一直缺失，要重启 App 才出来。
    if (state.hiddenUntil > Date.now()) return { ok:true };
    const slots = visibleSlots(settings);
    const allAlive = PET_SURFACES.every((surface, index) => {
      const role = slots[index]?.trim() ?? '';
      return role === '' || windows.alive[surface] === true;
    });
    if (allAlive) {
      const primary = currentOverlayId('pet');
      return { ok: true, overlayId: primary ?? undefined };
    }
    if (attempt < delays.length) {
      if (windows.opened === 0 && windows.alive.pet !== true) lastError = { code: 'OVERLAY_FAILED' };
      await new Promise<void>((resolve) => {
        const timer = setTimeout(finish, delays[attempt]);
        function finish() {
          clearTimeout(timer);
          cancelRetry = undefined;
          resolve();
        }
        cancelRetry = finish;
      });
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
