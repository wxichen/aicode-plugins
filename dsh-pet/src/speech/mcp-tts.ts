import { hostCall } from '@jieapi/plugin-sdk';
import type { PetSettings, SpeechAudio } from '../core/settings';

const MAX_AUDIO_BYTES = 120 * 1024;

interface AudioPart {
  encoded: string;
  mime?: string;
}

function audioPart(value: unknown, depth = 0): AudioPart | null {
  if (depth > 5) return null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^[\[{]/.test(text)) {
      try {
        return audioPart(JSON.parse(text), depth + 1);
      } catch {
        return null;
      }
    }
    const data = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(text);
    if (data) return { encoded: data[2], mime: data[1] };
    const match = text.match(/(?:^|[\s：:])([A-Za-z0-9+/]{32,}(?:[\r\n]+[A-Za-z0-9+/]+)*={0,2})(?=$|\s)/);
    return match ? { encoded: match[1] } : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const part = audioPart(item, depth + 1);
      if (part) return part;
    }
  } else if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if (item.isError || item.truncated) throw new Error('MCP 语音结果出错或被截断');
    for (const field of ['audio', 'base64', 'data', 'structuredContent', 'content', 'result', 'output', 'text']) {
      const part = audioPart(item[field], depth + 1);
      if (part) {
        if (typeof item.mimeType === 'string') part.mime = item.mimeType;
        return part;
      }
    }
  }
  return null;
}

function sniffMime(bytes: Buffer): string {
  const magic = bytes.toString('latin1', 0, 4);
  if (magic === 'RIFF' && bytes.length >= 44 && bytes.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
  if (magic === 'OggS') return 'audio/ogg';
  if (magic.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  throw new Error('MCP 音频格式不受支持');
}

export async function synthesizeViaMcp(settings: PetSettings, text: string): Promise<SpeechAudio | null> {
  const tts = settings.voice.tts;
  const input = text.trim().slice(0, 300);
  if (!tts.mcpTool || !input) return null;
  const result = await hostCall<{ status?: string; data?: unknown; message?: string; truncated?: boolean }>('host.tools.execute', {
    name: tts.mcpTool,
    arguments: { input, ...(tts.mcpVoice ? { voice: tts.mcpVoice } : {}) },
    timeoutMs: 60_000
  }).catch(() => { throw new Error('MCP 语音调用失败，请检查工具名和授权'); });
  if (result.truncated || (result.status && result.status !== 'success')) throw new Error('MCP 语音调用失败或结果被截断');
  const part = audioPart(result.data ?? result.message);
  if (!part) throw new Error('MCP 语音工具未返回音频数据');
  const encoded = part.encoded.replace(/\s/g, '');
  if (encoded.length > MAX_AUDIO_BYTES / 3 * 4) throw new Error('MCP 语音过大，请缩短台词');
  const bytes = Buffer.from(encoded, 'base64');
  const canonical = bytes.toString('base64');
  if (!bytes.length || (encoded !== canonical && encoded !== canonical.replace(/=+$/, ''))) throw new Error('MCP 音频编码不完整');
  const mimeType = sniffMime(bytes);
  const declared = part.mime?.split(';')[0].trim().toLowerCase().replace('audio/x-wav', 'audio/wav').replace('audio/mp3', 'audio/mpeg');
  if (declared && declared !== mimeType) throw new Error('MCP 音频类型与内容不一致');
  const durationHintMs = Math.min(30_000, Math.max(800, input.length * 220));
  return { url: `data:${mimeType};base64,${canonical}`, mimeType, durationHintMs };
}
