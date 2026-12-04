/**
 * 桌宠设置模型。
 *
 * 与旧版（0.10.x）的差别：
 * - `pet.size` 的语义从「画布宽度」改为「角色高度」，旧值按区间映射过来，
 *   避免升级后角色突然变大或变小。
 * - 新增 `behavior`（空闲节奏、随机动作池）分组，
 *   把原先平铺在顶层的零散开关收进来。
 * - 旧字段仍然被 `normalizeSettings` 接受，读到旧配置不会丢设置。
 */


export type VoiceMode = 'auto' | 'canned';
export type TtsProvider = 'none' | 'openai' | 'gemini';

export interface TtsSettings {
  provider: TtsProvider;
  /** 语音合成用哪个供应商；空字符串表示自定义服务。 */
  providerId: string;
  baseUrl: string;
  model: string;
  voice: string;
  hasKey: boolean;
  /** 0.5–2.0，1.0 为正常语速。 */
  speed: number;
}

export interface VoiceSettings {
  mode: VoiceMode;
  providerId: string;
  model: string;
  speakAloud: boolean;
  tts: TtsSettings;
}

export interface PetSettings {
  pet: {
    enabled: boolean;
    autoStart: boolean;
    /** 角色大小（dp），即角色本体高度。 */
    size: number;
    /**
     * 悬浮窗显示面积：按动作包围盒的百分比。
     * 100 = 完整显示所有动作；越小窗口越紧凑，超出部分被裁。
     */
    areaPercent: number;
    /** 是否启用四方向精细调整（关闭时只用 areaPercent）。 */
    areaFineTune: boolean;
    /**
     * 精细调整：相对「角色本体」四边各留出多少 dp。
     * 负数表示窗口收到角色本体之内（会裁掉本体边缘）。
     */
    areaInset: { top: number; bottom: number; left: number; right: number };
    /** 是否绘制悬浮窗面积虚线（调试辅助）。 */
    showAreaOutline: boolean;
    alwaysOnTop: boolean;
    clickSound: boolean;
    /** 松手后是否吸附到屏幕边缘。 */
    snap: boolean;
  };
  petName: string;
  persona: string;
  voice: VoiceSettings;
  behavior: {
    /** 空闲多久后换一次随机动作（毫秒区间）。 */
    idleMinMs: number;
    idleMaxMs: number;
    /** 是否播放随机动作，关闭后只播待机循环。 */
    randomActions: boolean;
    /** 允许出现在随机池里的分类权重，键是素材名。 */
    disabledAnimations: string[];
    /** 空闲自动碎碎念。 */
    idleWhisper: boolean;
    whisperIntervalMinutes: number;
    /** 无操作多久后自动入睡（分钟，0 表示不自动睡）。 */
    autoSleepMinutes: number;
    /** 点一下之后的安静时间（毫秒），期间不抽随机动作。 */
    tapQuietMs: number;
  };
  /** AI 运行状态联动。 */
  workStatusEnabled: boolean;
  notifyOnRunFinished: boolean;
  notifyOnToolError: boolean;
  /** 素材包下载源；留空使用内置默认地址。 */
  assetSource: {
    provider: 'auto' | 'custom';
    baseUrl: string;
    /** 是否通过公共镜像加速 GitHub 下载；默认开启。 */
    mirror: boolean;
  };
}

export const MOOD_MIN = 0;
export const MOOD_MAX = 100;
export const MOOD_DEFAULT = 70;

/** 精细调整的每边内缩范围（dp）。 */
export const INSET_MIN = -16;
export const INSET_MAX = 48;

function readInset(raw: unknown): { top: number; bottom: number; left: number; right: number } {
  const d = DEFAULT_SETTINGS.pet.areaInset;
  if (!raw || typeof raw !== 'object') return { ...d };
  const o = raw as Record<string, unknown>;
  const pick = (k: keyof typeof d): number =>
    clamp(Math.round(readNumber(o[k], d[k])), INSET_MIN, INSET_MAX);
  return { top: pick('top'), bottom: pick('bottom'), left: pick('left'), right: pick('right') };
}

export const SIZE_MIN = 20;
export const SIZE_MAX = 100;

/** 显示面积下限：0 表示只保留角色本体，不再容纳任何特效范围。 */
export const AREA_MIN = 0;

export const DEFAULT_SETTINGS: PetSettings = {
  pet: {
    enabled: true,
    autoStart: true,
    size: 200,
    areaPercent: 100,
    areaFineTune: false,
    areaInset: { top: 8, bottom: 8, left: 8, right: 8 },
    showAreaOutline: false,
    alwaysOnTop: true,
    clickSound: false,
    snap: true
  },
  petName: '蓝毛小女仆',
  persona: '你是主人手机上的 Q 版蓝发小女仆桌宠。说话温柔、俏皮、简短，不提自己是 AI。',
  voice: {
    mode: 'auto',
    providerId: '',
    model: '',
    speakAloud: false,
    tts: {
      provider: 'none',
      providerId: '',
      baseUrl: '',
      model: '',
      voice: '',
      hasKey: false,
      speed: 1
    }
  },
  behavior: {
    idleMinMs: 18000,
    idleMaxMs: 45000,
    randomActions: true,
    disabledAnimations: [],
    idleWhisper: false,
    whisperIntervalMinutes: 30,
    autoSleepMinutes: 0,
    tapQuietMs: 8000
  },
  workStatusEnabled: true,
  notifyOnRunFinished: true,
  notifyOnToolError: true,
  assetSource: {
    provider: 'auto',
    baseUrl: '',
    mirror: true
  }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function readTtsProvider(value: unknown, fallback: TtsProvider): TtsProvider {
  return value === 'openai' || value === 'gemini' || value === 'none' ? value : fallback;
}

function normalizeTts(raw: unknown): TtsSettings {
  const input = isRecord(raw) ? raw : {};
  return {
    provider: readTtsProvider(input.provider, DEFAULT_SETTINGS.voice.tts.provider),
    providerId: typeof input.providerId === 'string' ? input.providerId : '',
    baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '',
    model: typeof input.model === 'string' ? input.model.trim() : '',
    voice: typeof input.voice === 'string' ? input.voice.trim() : '',
    hasKey: readBoolean(input.hasKey, false),
    speed: clamp(readNumber(input.speed, 1), 0.5, 2)
  };
}

/**
 * 旧版把 size 当作画布宽度（默认 200、范围 140–320）；新版当作角色高度（96–520）。
 * 两套数值区间重叠，无法只凭数值判断来源，因此改由旧配置里的标志字段识别：
 * 旧版从未写过 `pet.snap`（新版才引入），有它说明已经是新格式；
 * 否则按旧语义折算。折算系数取 0.78（角色约占 640×360 画面的 78% 高）。
 */
function migrateSize(rawSize: unknown, alreadyNewFormat: boolean): number {
  const value = readNumber(rawSize, DEFAULT_SETTINGS.pet.size);
  const mapped = alreadyNewFormat ? value : value * 0.78;
  return Math.round(clamp(mapped, SIZE_MIN, SIZE_MAX));
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !out.includes(item.trim())) out.push(item.trim());
  }
  return out.slice(0, 400);
}

export function normalizeSettings(raw: unknown): PetSettings {
  const input = isRecord(raw) ? raw : {};
  const petRaw = isRecord(input.pet) ? input.pet : {};
  const voiceRaw = isRecord(input.voice) ? input.voice : {};
  const behaviorRaw = isRecord(input.behavior) ? input.behavior : {};
  const assetRaw = isRecord(input.assetSource) ? input.assetSource : {};

  // 旧版把空闲设置平铺在顶层，这里兼容读取。
  const legacyWhisper = readBoolean(input.idleWhisper, DEFAULT_SETTINGS.behavior.idleWhisper);
  const legacyWhisperMinutes = readNumber(
    input.whisperIntervalMinutes,
    DEFAULT_SETTINGS.behavior.whisperIntervalMinutes
  );

  const idleMin = clamp(
    readNumber(behaviorRaw.idleMinMs, DEFAULT_SETTINGS.behavior.idleMinMs),
    2000,
    600000
  );
  const idleMax = clamp(
    readNumber(behaviorRaw.idleMaxMs, DEFAULT_SETTINGS.behavior.idleMaxMs),
    idleMin,
    900000
  );

  return {
    pet: {
      enabled: readBoolean(petRaw.enabled, DEFAULT_SETTINGS.pet.enabled),
      autoStart: readBoolean(petRaw.autoStart, DEFAULT_SETTINGS.pet.autoStart),
      size: migrateSize(petRaw.size, Object.prototype.hasOwnProperty.call(petRaw, 'snap')),
      areaPercent: clamp(Math.round(readNumber(petRaw.areaPercent, DEFAULT_SETTINGS.pet.areaPercent)), AREA_MIN, 100),
      areaFineTune: readBoolean(petRaw.areaFineTune, DEFAULT_SETTINGS.pet.areaFineTune),
      areaInset: readInset(petRaw.areaInset),
      showAreaOutline: readBoolean(petRaw.showAreaOutline, DEFAULT_SETTINGS.pet.showAreaOutline),
      alwaysOnTop: readBoolean(petRaw.alwaysOnTop, DEFAULT_SETTINGS.pet.alwaysOnTop),
      clickSound: readBoolean(petRaw.clickSound, DEFAULT_SETTINGS.pet.clickSound),
      snap: readBoolean(petRaw.snap, DEFAULT_SETTINGS.pet.snap)
    },
    petName: readText(input.petName, DEFAULT_SETTINGS.petName),
    persona: readText(input.persona, DEFAULT_SETTINGS.persona),
    voice: {
      mode: voiceRaw.mode === 'canned' ? 'canned' : 'auto',
      providerId: typeof voiceRaw.providerId === 'string' ? voiceRaw.providerId : '',
      model: typeof voiceRaw.model === 'string' ? voiceRaw.model : '',
      speakAloud: readBoolean(voiceRaw.speakAloud, DEFAULT_SETTINGS.voice.speakAloud),
      tts: normalizeTts(voiceRaw.tts)
    },
    behavior: {
      idleMinMs: idleMin,
      idleMaxMs: idleMax,
      randomActions: readBoolean(behaviorRaw.randomActions, DEFAULT_SETTINGS.behavior.randomActions),
      disabledAnimations: readStringArray(behaviorRaw.disabledAnimations),
      idleWhisper: readBoolean(behaviorRaw.idleWhisper, legacyWhisper),
      whisperIntervalMinutes: clamp(
        readNumber(behaviorRaw.whisperIntervalMinutes, legacyWhisperMinutes),
        1,
        720
      ),
      autoSleepMinutes: clamp(
        readNumber(behaviorRaw.autoSleepMinutes, DEFAULT_SETTINGS.behavior.autoSleepMinutes),
        0,
        600
      ),
      tapQuietMs: clamp(
        readNumber(behaviorRaw.tapQuietMs, DEFAULT_SETTINGS.behavior.tapQuietMs),
        0,
        60000
      )
    },
    workStatusEnabled: readBoolean(input.workStatusEnabled, DEFAULT_SETTINGS.workStatusEnabled),
    notifyOnRunFinished: readBoolean(input.notifyOnRunFinished, DEFAULT_SETTINGS.notifyOnRunFinished),
    notifyOnToolError: readBoolean(input.notifyOnToolError, DEFAULT_SETTINGS.notifyOnToolError),
    assetSource: {
      provider: assetRaw.provider === 'custom' ? 'custom' : 'auto',
      baseUrl: typeof assetRaw.baseUrl === 'string' ? assetRaw.baseUrl.trim() : '',
      // 缺省开启：这是体感差异最大的一项，用户可手动关掉。
      mirror: readBoolean(assetRaw.mirror, true)
    }
  };
}

export function clampMood(value: number): number {
  return Math.min(MOOD_MAX, Math.max(MOOD_MIN, Math.round(value)));
}

/** 推给浮层的运行态快照。 */
export interface PetState {
  sleeping: boolean;
  runActive: boolean;
  toolsActive: number;
  mood: number;
  lastAnimation: string | null;
  updatedAt: number;
}

/** 进程合成完成后推给浮层播放的语音。 */
export interface SpeechAudio {
  /** data URL，CSP 的 media-src 已允许 data:。 */
  url: string;
  mimeType: string;
  durationHintMs: number;
}
