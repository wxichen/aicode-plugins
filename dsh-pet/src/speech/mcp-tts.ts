/**
 * 通过 MCP 工具合成语音。
 *
 * MCP 工具只能收发文本，所以约定是：调用一个「文字进、音频 base64 出」的工具，
 * 从它返回的文本里把 base64 抠出来（WorkBuddy 的 `speak` 就是这个形状）。
 *
 * 为什么不用 host.tools.execute 直接取二进制：宿主把工具结果序列化成 JSON，
 * `data` 超过 256 KiB 会被截断，音频只能以 base64 文本流传回。这也决定了
 * 单句必须短——一分钟的语音 base64 早超过这个上限。
 */

import { hostCall, log } from '@jieapi/plugin-sdk';
import type { PetSettings, SpeechAudio } from '../core/settings';

/** 与直连 TTS 对齐：文本上限保持一致，避免两边表现不同。 */
const MAX_TTS_CHARS = 300;
/** data 字段上限 256 KiB；base64 膨胀 4/3，留出余量按解码后 120 KiB 卡。 */
const MAX_AUDIO_BYTES = 120 * 1024;

interface ToolResult {
  status?: unknown;
  data?: unknown;
  message?: unknown;
  code?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 把工具结果压成一段纯文本，便于从中找 base64。 */
function resultText(result: ToolResult): string {
  const { data } = result;
  if (typeof data === 'string') return data;
  if (isRecord(data)) {
    // MCP 结果常见形状：{content: [{type:'text', text:'...'}]}
    const content = (data as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const item of content) {
        if (isRecord(item) && typeof item.text === 'string') parts.push(item.text);
      }
      if (parts.length > 0) return parts.join('\n');
    }
    for (const key of ['text', 'result', 'output', 'content']) {
      const value = (data as Record<string, unknown>)[key];
      if (typeof value === 'string') return value;
    }
    return JSON.stringify(data);
  }
  if (typeof result.message === 'string') return result.message;
  return '';
}

/** 从文本里挑出最长的 base64 片段；没有返回空串。 */
function extractBase64(text: string): string {
  const matches = text.match(/[A-Za-z0-9+/=\r\n]{64,}/g) ?? [];
  let best = '';
  for (const raw of matches) {
    const compact = raw.replace(/\s+/g, '');
    // 去掉行尾可能粘进来的多余 '='，再按 4 的倍数截断。
    const trimmed = compact.replace(/=+$/, '');
    const usable = trimmed.slice(0, trimmed.length - (trimmed.length % 4));
    if (usable.length > best.length) best = usable;
  }
  return best;
}

/** base64 头部判断音频格式：MCP 工具通常不回声返回 mime。 */
function sniffMime(bytes: Buffer): string {
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'RIFF') return 'audio/wav';
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return 'audio/mpeg';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return 'audio/ogg';
  }
  return 'audio/wav';
}

export async function synthesizeViaMcp(
  settings: PetSettings,
  text: string
): Promise<SpeechAudio | null> {
  const tts = settings.voice.tts;
  const tool = tts.mcpTool.trim();
  if (!tool) {
    log('MCP 语音未配置工具名，跳过朗读');
    return null;
  }
  const input = text.trim().slice(0, MAX_TTS_CHARS);
  if (!input) return null;

  // 参数名与 WorkBuddy 的 speak 工具一致：input / voice。
  const args: Record<string, unknown> = { input };
  const voice = tts.mcpVoice.trim();
  if (voice) args.voice = voice;

  const result = (await hostCall('host.tools.execute', {
    name: tool,
    arguments: args,
    // 语音合成是短请求；但首次调用可能要等使用者授权，给足时间。
    timeoutMs: 60_000
  })) as ToolResult;

  if (result?.status === 'error') {
    throw new Error(String(result.message || result.code || 'MCP 语音工具返回错误'));
  }

  const base64 = extractBase64(resultText(result));
  if (!base64) throw new Error('MCP 语音工具未返回音频数据');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) throw new Error('MCP 语音工具返回的音频为空');
  if (bytes.length > MAX_AUDIO_BYTES) {
    throw new Error(`MCP 语音过大（${Math.round(bytes.length / 1024)}KB），请缩短台词`);
  }

  const mimeType = sniffMime(bytes);
  const url = `data:${mimeType};base64,${bytes.toString('base64')}`;
  const durationHintMs = Math.min(30_000, Math.max(800, Math.round(input.length * 220)));
  return { url, mimeType, durationHintMs };
}
