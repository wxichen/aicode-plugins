/**
 * 台词入口：按人设生成，失败退回内置语料，并在需要时朗读。
 *
 * 这一层负责「拿到一句能显示的话」，把模型调用、TTS 合成与浮层推送
 * 都挡在调用方之外，让生命周期与工具 handler 只关心语义。
 */

import { log } from '@jieapi/plugin-sdk';
import type { PetSettings, SpeechAudio } from '../core/settings';
import { getSettings } from '../host/store';
import { voiceOutputReady } from '../core/settings';
import { currentOverlayId, postOverlay } from '../host/overlay';
import { speak as generateLine } from './generate';
import { synthesizeViaMcp } from './mcp-tts';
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
 * 台词以语音形式输出。
 *
 * 气泡已移除，语音是台词唯一的出口，因此不再受「朗读开关」限制：
 * 只要配置了 TTS 供应商就念出来。未配置时静默（没有别的展示渠道）。
 * 失败只记日志，不影响动画；新台词视为打断上一句。
 */
export async function speakAloud(text: string): Promise<void> {
  const settings = getSettings();
  if (!voiceOutputReady(settings)) return;
  if (!currentOverlayId()) return;
  try {
    // MCP 工具只能收文本、回文本，音频以 base64 夹在结果里，
    // 单句长度受宿主 256 KiB 结果上限约束，因此走单独的合成路径。
    const audio = await synthesizeSpeech(settings, text);
    if (!audio) return;
    await postOverlay({ type: 'pet.speech', audio });
  } catch (error) {
    log('桌宠朗读失败：' + (error instanceof Error ? error.message : String(error)));
  }
}

/** 生成一句台词并以语音输出（气泡已移除，语音是唯一出口）。 */
export async function sayLine(kind: VoiceKind, mood: number): Promise<LineResult> {
  const line = await speakLine(kind, mood);
  void speakAloud(line.text);
  return line;
}

/**
 * 按当前语音来源合成一句语音。
 *
 * MCP 工具只能收文本、只能回文本，音频以 base64 夹在结果里，
 * 单句长度受宿主 256 KiB 结果上限约束，因此走单独的合成路径。
 * 调用方（朗读与试听）都用这一个入口，避免两处行为不一致。
 */
export async function synthesizeSpeech(
  settings: PetSettings,
  text: string
): Promise<SpeechAudio | null> {
  return settings.voice.tts.provider === 'mcp'
    ? synthesizeViaMcp(settings, text)
    : synthesize(settings, text);
}

export { listVoiceOptions } from './generate';
export { saveTtsKey, synthesize, ttsKeyPresent, listTtsPresets, probeTtsEndpoint } from './tts';
export { INTERACTIONS, type VoiceKind, CANNED_LINES } from './lines-data';
