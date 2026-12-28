import { hostCall, log } from '@jieapi/plugin-sdk';
import type { PetSettings, SpeechAudio, TtsSettings } from '../core/settings';

/**
 * 台词朗读的音频合成。
 *
 * 必须在插件进程内直接发请求：host.http.request 会把响应体按 UTF-8 解码成字符串，
 * 音频二进制会被破坏，而且响应上限只有 1 MiB。插件进程与 Bash 同级，可用 Node 的 https。
 */

const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini-tts';
const DEFAULT_OPENAI_VOICE = 'alloy';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-preview-tts';
const DEFAULT_GEMINI_VOICE = 'Kore';
/** 合成文本上限：音频按 base64 传回浮层，宿主单行上限 4 MiB。 */
const MAX_TTS_CHARS = 300;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_URL = 3.5 * 1024 * 1024;

interface TtsRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function checkedUrl(value: string): URL {
  // URL 会容忍多余斜杠、反斜杠和空的认证/查询部分，不能只检查解析后的字段。
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1];
  if (!authority || /[@%]/.test(authority) || /[\\?#\s\x00-\x1f\x7f]/.test(value)) {
    throw new Error('TTS 地址无效，请填写不含认证信息、查询或片段的服务地址');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('TTS 地址无效');
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('TTS 地址必须使用 HTTPS，仅本机回环地址可用 HTTP');
  }
  if (url.port === '0') throw new Error('TTS 地址端口无效');
  return url;
}

function baseUrlOf({ provider, baseUrl }: Pick<TtsSettings, 'provider' | 'baseUrl'>): string {
  if (provider !== 'openai' && provider !== 'gemini' && provider !== 'custom') {
    throw new Error('未选择直连 TTS 服务');
  }
  const value = baseUrl.trim();
  if (!value && provider === 'custom') throw new Error('请填写自定义 TTS 地址');
  const url = checkedUrl(value || (provider === 'gemini' ? DEFAULT_GEMINI_BASE : DEFAULT_OPENAI_BASE));
  return url.origin + url.pathname.replace(/\/+$/, '');
}

function secretName(provider: TtsSettings['provider'], base: string): string {
  // 旧的全局密钥没有可验证的目标服务，不能作为任何地址的回退。
  const { createHash } = require('crypto') as typeof import('crypto');
  const scope = createHash('sha256').update(`${provider}\n${base}`).digest('hex').slice(0, 48);
  return `tts.apiKey.${scope}`;
}

async function readKey(key: string): Promise<string> {
  try {
    const result = await hostCall<{ value?: unknown }>('host.secrets.get', { key });
    return typeof result?.value === 'string' ? result.value.trim() : '';
  } catch {
    return '';
  }
}

export async function ttsKeyPresent(tts: TtsSettings): Promise<boolean> {
  if (tts.provider === 'none' || tts.provider === 'mcp') return false;
  try {
    return Boolean(await readKey(secretName(tts.provider, baseUrlOf(tts))));
  } catch {
    return false;
  }
}

export async function saveTtsKey(tts: TtsSettings, key: string): Promise<void> {
  const name = secretName(tts.provider, baseUrlOf(tts));
  const value = key.trim();
  try {
    if (value) await hostCall('host.secrets.set', { key: name, value });
    else await hostCall('host.secrets.delete', { key: name });
  } catch {
    throw new Error('TTS 密钥更新失败');
  }
}

/** 生成与供应商对应的请求；Gemini 的接口形状与 OpenAI 差异较大，单独拼。 */
function buildRequest(tts: TtsSettings, base: string, apiKey: string, text: string): TtsRequest {
  const speed = Math.min(2, Math.max(0.5, tts.speed));
  if (tts.provider === 'gemini') {
    const model = tts.model.replace(/^models\//, '') || DEFAULT_GEMINI_MODEL;
    const voice = tts.voice || DEFAULT_GEMINI_VOICE;
    return {
      url: `${base}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
        }
      })
    };
  }
  const model = tts.model || DEFAULT_OPENAI_MODEL;
  const voice = tts.voice || DEFAULT_OPENAI_VOICE;
  // OpenAI 兼容接口没有统一个语速字段，用 instructions 描述比乱塞未知字段更稳。
  const instructions = speed === 1 ? undefined : `请以约 ${speed} 倍速朗读。`;
  return {
    url: `${base}/audio/speech`,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      voice,
      input: text,
      response_format: 'mp3',
      ...(instructions ? { instructions } : {})
    })
  };
}

export interface HttpAudioResult {
  status: number;
  mimeType: string;
  bytes: Buffer;
}

/** 用 Node 原生 https 取二进制；容器内可直接联网，不经过宿主的文本响应体。 */
export function fetchBinary(request: TtsRequest,signal?:AbortSignal): Promise<HttpAudioResult> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      reject(new Error('TTS 地址无效'));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const isHttp = parsed.protocol === 'http:';
    if (!isHttps && !isHttp) {
      reject(new Error('TTS 地址必须是 http 或 https'));
      return;
    }
    // 延迟 require，避免把 Node 模块打进其它运行路径。
    const transport = require(isHttps ? 'https' : 'http') as typeof import('https');
    const req = transport.request(
      {
        hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST', signal,
        headers: { ...request.headers, 'Content-Length': Buffer.byteLength(request.body) },
        timeout: REQUEST_TIMEOUT_MS
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          // 兜底，避免异常响应把内存占满。
          if (size > MAX_RESPONSE_BYTES) {
            reject(new Error('合成响应过大，请缩短台词'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', () => reject(new Error('TTS 音频传输中断')));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;
          const contentType = String(res.headers['content-type'] ?? '');
          if (status < 200 || status >= 300) {
            reject(new Error(`TTS 请求失败（HTTP ${status}）`));
            return;
          }
          const mimeType = contentType.split(';')[0].trim().toLowerCase();
          const gemini = Boolean(request.headers['x-goog-api-key']);
          if (!bytes.length || (gemini ? mimeType !== 'application/json' : !/^(audio\/[a-z0-9.+-]+|application\/octet-stream)$/.test(mimeType))) {
            reject(new Error('语音服务返回的内容格式不正确'));
            return;
          }
          resolve({ status, mimeType: mimeType === 'application/octet-stream' ? 'audio/mpeg' : mimeType, bytes });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('TTS 请求超时'));
    });
    req.on('error', () => reject(new Error('TTS 网络连接失败')));
    req.write(request.body);
    req.end();
  });
}

/** Gemini 返回的是裸 PCM，需要补 WAV 头才能被 <audio> 播放。 */
export function pcmToWav(pcm: Buffer, sampleRate = 24_000, channels = 1, bitsPerSample = 16): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function geminiAudio(bytes: Buffer): { bytes: Buffer; mimeType: string } {
  const payload = JSON.parse(bytes.toString('utf8')) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
      };
    }>;
  };
  const inline = payload.candidates?.[0]?.content?.parts?.find((part) => part.inlineData)?.inlineData;
  if (!inline?.data) throw new Error('Gemini 未返回音频数据');
  const raw = Buffer.from(inline.data, 'base64');
  const mimeType = inline.mimeType ?? '';
  // Gemini 返回 audio/L16;codec=pcm;rate=24000，需转成 WAV 才能播。
  if (/l16|pcm/i.test(mimeType)) {
    const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 24_000);
    return { bytes: pcmToWav(raw, rate), mimeType: 'audio/wav' };
  }
  return { bytes: raw, mimeType: mimeType || 'audio/mpeg' };
}

/** 合成一句台词。返回 null 表示未配置 TTS 或不可用，调用方应继续用纯文字。 */
export async function synthesize(settings: PetSettings, text: string, previewKey = '',signal?:AbortSignal): Promise<SpeechAudio | null> {
  const tts = settings.voice.tts;
  if (tts.provider === 'none') return null;
  const input = text.trim().slice(0, MAX_TTS_CHARS);
  if (!input) return null;
  const base = baseUrlOf(tts);
  const apiKey = previewKey.trim() || await readKey(secretName(tts.provider, base));
  if (!apiKey) {
    log('TTS 未配置密钥，跳过朗读');
    return null;
  }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new Error('TTS 密钥格式不正确');
  const result = await fetchBinary(buildRequest(tts, base, apiKey, input),signal);
  let normalized;
  try {
    normalized = tts.provider === 'gemini' ? geminiAudio(result.bytes) : result;
  } catch {
    throw new Error('Gemini 返回的音频数据无效');
  }
  if (!normalized.bytes.length || !/^audio\/[a-z0-9.+-]+$/i.test(normalized.mimeType)) throw new Error('TTS 音频格式无效');
  const url = `data:${normalized.mimeType};base64,${normalized.bytes.toString('base64')}`;
  if (url.length > MAX_AUDIO_URL) throw new Error('合成音频过大，请缩短台词');
  // 粗略估算时长，供页面规划气泡停留时间。
  const durationHintMs = Math.min(30_000, Math.max(800, Math.round(input.length * 220)));
  return { url, mimeType: normalized.mimeType, durationHintMs };
}

/**
 * 从使用者已在 AiCode 配好的供应商推断 TTS 预设。
 *
 * 宿主只暴露 id/name/type/defaultModel，且明确不返回 baseUrl 与 Key，
 * 所以这里只能带入「供应商类型、默认地址、可用模型」，Key 仍需单独保存一次。
 */
export interface TtsPreset {
  providerId: string;
  providerName: string;
  tts: Pick<TtsSettings, 'provider' | 'baseUrl' | 'model'>;
  /** 该供应商是否已配置可用的 Key（仅供参考，插件读不到 Key 本身）。 */
  hasKey: boolean;
}

interface ListedProvider {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  hasKey: boolean;
  isPlugin: boolean;
  defaultModel: string;
}

function presetFor(provider: ListedProvider): TtsPreset['tts'] | null {
  const type = provider.type.toLowerCase();
  if (type === 'google' || type === 'gemini') {
    return { provider: 'gemini', baseUrl: '', model: DEFAULT_GEMINI_MODEL };
  }
  // OpenAI 兼容协议是绝大多数第三方站点的形态（xAI、DeepSeek、Groq 等）。
  if (type === 'openai' || type === 'openai-compatible' || type === 'custom') {
    return { provider: 'openai', baseUrl: '', model: DEFAULT_OPENAI_MODEL };
  }
  return null;
}

export async function listTtsPresets(): Promise<{ presets: TtsPreset[]; error: string | null }> {
  try {
    const result = await hostCall<{ providers: ListedProvider[] }>('host.model.listProviders');
    const presets: TtsPreset[] = [];
    for (const provider of result.providers) {
      if (!provider.enabled || provider.isPlugin) continue;
      const tts = presetFor(provider);
      if (!tts) continue;
      presets.push({
        providerId: provider.id,
        providerName: provider.name,
        tts,
        hasKey: provider.hasKey
      });
    }
    return { presets, error: null };
  } catch (error) {
    return { presets: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 探测某个地址是否真的提供语音接口。
 *
 * 有些 OpenAI 兼容服务只有 /v1/chat/completions（例如本地聚合网关），
 * 拿对话模型去合成语音只会得到 404。这里只发一次极小的请求，看路由是否存在。
 */
export async function probeTtsEndpoint(baseUrl: string, protocol: 'openai' | 'gemini'): Promise<{ ok: boolean; reason?: string }> {
  try {
    const base = baseUrlOf({ provider: protocol, baseUrl });
    const url = protocol === 'gemini' ? `${base}/models` : `${base}/audio/speech`;
    const result = await hostCall<{ status?: number; body?: string }>('host.http.request', {
      url,
      method: protocol === 'gemini' ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: protocol === 'gemini' ? undefined : JSON.stringify({ model: 'probe', voice: 'alloy', input: '.' }),
      timeout: 15
    });
    const status = result?.status ?? 0;
    // 401/403 说明路由存在、只是没鉴权；404 才是根本没有这个接口。
    if (status === 404) return { ok: false, reason: '该地址没有语音接口（404）' };
    if (!status || status >= 500) return { ok: false, reason: '语音服务暂时不可用' };
    return { ok: true };
  } catch {
    return { ok: false, reason: '请检查语音服务地址及网络' };
  }
}
