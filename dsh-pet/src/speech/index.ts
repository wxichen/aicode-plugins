/**
 * 台词入口：按人设生成，失败退回内置语料，并在需要时朗读。
 *
 * 这一层负责「拿到一句能显示的话」，把模型调用、TTS 合成与浮层推送
 * 都挡在调用方之外，让生命周期与工具 handler 只关心语义。
 */

import { log } from '@jieapi/plugin-sdk';
import type { PetSettings } from '../core/settings';
import { getSettings } from '../host/store';
import { currentOverlayId, postOverlay } from '../host/overlay';
import { speak as generateLine } from './generate';
import { synthesize } from './tts';
import type { VoiceKind } from './lines-data';

export interface LineResult {
  text: string;
  source: 'model' | 'canned';
}

export function voiceRequested(settings: PetSettings = getSettings()): boolean {
  return settings.voice.mode === 'auto';
}

/** 生成一句台词。永不抛错：模型不可用时用内置语料兜底。 */
export async function speakLine(kind: VoiceKind, mood: number): Promise<LineResult> {
  const settings = getSettings();
  try {
    return await generateLine(settings, kind, mood);
  } catch (error) {
    log('台词生成失败：' + (error instanceof Error ? error.message : String(error)));
    return { text: '……', source: 'canned' };
  }
}

/**
 * 台词落到气泡后朗读。
 * 失败只记日志，不影响气泡与动画；新台词视为打断上一句。
 */
export async function speakAloud(text: string): Promise<void> {
  const settings = getSettings();
  if (!settings.voice.speakAloud || settings.voice.tts.provider === 'none') return;
  if (!currentOverlayId()) return;
  try {
    const audio = await synthesize(settings, text);
    if (!audio) return;
    await postOverlay({ type: 'pet.speech', audio });
  } catch (error) {
    log('桌宠朗读失败：' + (error instanceof Error ? error.message : String(error)));
  }
}

/** 显示一句台词并按需朗读。 */
export async function sayLine(kind: VoiceKind, mood: number): Promise<LineResult> {
  const line = await speakLine(kind, mood);
  void speakAloud(line.text);
  return line;
}

export { listVoiceOptions } from './generate';
export { saveTtsKey, synthesize, ttsKeyPresent, listTtsPresets, probeTtsEndpoint } from './tts';
export { INTERACTIONS, type VoiceKind, CANNED_LINES } from './lines-data';
