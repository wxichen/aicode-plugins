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


import { options, type Options } from './options';

export type VoiceMode = 'auto' | 'canned';
export type TtsProvider = 'none' | 'openai' | 'gemini' | 'custom' | 'mcp';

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
  /**
   * `provider = 'mcp'` 时调用的工具名。
   *
   * MCP 工具只收文本，返回也必须是文本，约定把音频 base64 放在结果里
   * （例如 WorkBuddy 的 `speak`）。参数名固定为 `input`，音色用 `voice`。
   */
  mcpTool: string;
  /** MCP 语音工具的音色名；留空表示工具默认。 */
  mcpVoice: string;
}

export interface VoiceSettings {
  mode: VoiceMode;
  providerId: string;
  model: string;
  speakAloud: boolean;
  tts: TtsSettings;
}

export interface PetFraming {
  size: number;
  areaPercent: number;
  areaFineTune: boolean;
  areaInset: { top: number; bottom: number; left: number; right: number };
}

import { studio, type Studio } from './studio';

export const PERFORMANCE = {
  saver: { label: '极致省电', active: 12, idle: 3, cache: 2 },
  hd: { label: '高清', active: 30, idle: 15, cache: 10 },
  eco: { label: '省电', active: 15, idle: 5, cache: 4 },
  balanced: { label: '均衡', active: 25, idle: 10, cache: 8 },
  smooth: { label: '流畅', active: 30, idle: 15, cache: 12 }
} as const;

export const SCENES = { daily: '日常陪伴', focus: '编程专注', quiet: '安静陪伴', night: '夜间模式', minimal: '极简模式' };
export const GESTURES = { menu: '快捷菜单', tap: '点击回应', sleep: '睡眠 / 唤醒', mute: '静音 15 分钟', mini:'迷你模式', feed:'喂点心', cheer:'求鼓励', focus:'专注计时', none: '不操作' };
export function quietNow(s: PetSettings, now = Date.now()) {
  const q = s.quietHours;
  const minute = Math.floor(now / 60000 - q.offset) % 1440;
  const start = Number(q.start.slice(0,2))*60 + Number(q.start.slice(3));
  const end = Number(q.end.slice(0,2))*60 + Number(q.end.slice(3));
  return s.scene === 'night' || (q.enabled && (start < end ? minute >= start && minute < end : minute >= start || minute < end));
}
export function muted(s: PetSettings, until: number, now = Date.now()) {
  return s.scene === 'quiet' || s.scene === 'focus' || until > now || quietNow(s, now);
}
export function forSlot(s: PetSettings, slot: number): PetSettings {
  const local = s.slots[slot];
  return {...s, workStatusEnabled:s.workStatusEnabled && local.follow,
    pet:{...s.pet, size:s.plus.profiles[s.roles.slots[slot]]?.size || local.size || s.pet.size,clickSound:local.sound==='inherit'?s.pet.clickSound:local.sound==='on'}};
}
export function customRandom<T extends {name:string; cat:string}>(items: T[], s: PetSettings, allowed: (item:T) => boolean, last: string | null, roll = Math.random()) {
  const selected = new Set(s.randomPool);
  const custom = items.filter(i => selected.has(i.name) && allowed(i));
  const pool = custom.length ? custom : items.filter(i => i.cat === 'random' && allowed(i));
  const weight = (item:T) => s.animationWeights[item.name] ?? (s.favorites.includes(item.name) ? s.favoriteWeight : 1);
  if (!custom.length && !pool.some(i => weight(i) !== 1)) return null;
  const candidates = pool.length > 1 ? pool.filter(i => i.name !== last) : pool;
  let ticket = roll * candidates.reduce((sum,i) => sum + weight(i), 0);
  return candidates.find(i => (ticket -= weight(i)) < 0) ?? null;
}
export function visibleSlots(s: PetSettings) {
  return s.scene === 'minimal' ? [s.roles.slots[0], '', ''] : s.roles.slots;
}
function choice<T extends object>(choices: T, value: unknown, fallback: keyof T): keyof T {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(choices, value) ? value as keyof T : fallback;
}
function timeOfDay(value: unknown, fallback: string) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
}

export interface PetSettings {
  plus: Options;
  studio: Studio;
  scene: keyof typeof SCENES;
  quietHours: { enabled: boolean; start: string; end: string; offset: number };
  gestures: { single: keyof typeof GESTURES; double: keyof typeof GESTURES; triple:keyof typeof GESTURES; swipe:keyof typeof GESTURES; long: keyof typeof GESTURES };
  workDetails: boolean;
  performance: keyof typeof PERFORMANCE;
  favoriteRoles: string[];
  favorites: string[];
  randomPool: string[];
  favoriteWeight: number;
  animationWeights: Record<string, number>;
  together: boolean;
  slots: Array<{size:number; sound:'inherit'|'on'|'off'; follow:boolean; frequency:number}>;
  pet: PetFraming & {
    enabled: boolean;
    autoStart: boolean;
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
  /** 桌宠身上显示的工作状态文字。 */
  workStatus: {
    /** 是否在桌宠头部或脚底显示当前工作状态。 */
    textEnabled: boolean;
    /**
     * 文字纵向位置：0 为窗口顶端，100 为底端（百分比）。
     * 连续可调，避免固定"头顶/脚底"时遮住脸或踩到动作。
     */
    textPosition: number;
    /** 文字大小（dp）。 */
    textSize: number;
    /**
     * 描边强度 0–100。
     *
     * 文字直接叠在角色与壁纸上，没有背景板，全靠描边保证可读；
     * 但描边重了会发脏。开成可调，让使用者自己找平衡。
     * 0 表示不要描边（只留很淡的投影）。
     */
    outline: number;
    /**
     * 投影强度 0–100。
     *
     * 描边负责“别被背景吃掉”，投影负责“浮在桌面上”的层次感。
     * 两者分开调，才能既要干净又要可读。
     */
    shadow: number;
    /** 是否常驻显示文字区域的虚线框（不只是拖动时）。 */
    outlineBox: boolean;
    /**
     * 文字颜色。
     *
     * 描边调小后白字会在浅色壁纸上“消失”，颜色可调才是根本解法：
     * 壁纸偏浅就选深色字。
     */
    color: string;
    /**
     * 描边颜色。
     *
     * 留空表示自动：根据文字颜色取反差色（亮字配黑边、暗字配白边）。
     * 想用品牌色或其他色可自行指定。
     */
    outlineColor: string;
    /** 各阶段显示的文字；留空则用该阶段的默认文案。 */
    texts: {
      /** 一轮对话开始（思考中）。 */
      thinking: string;
      /** 正在执行工具。`{tool}` 会被替换成工具名。 */
      tool: string;
      /** 工具执行失败。 */
      toolError: string;
      /** 一轮成功结束。 */
      done: string;
      /** 一轮失败或取消。 */
      failed: string;
    };
  };
  notifyOnRunFinished: boolean;
  notifyOnToolError: boolean;
  /** 素材包下载源；留空使用内置默认地址。 */
  assetSource: {
    provider: 'auto' | 'custom';
    baseUrl: string;
    /** 是否通过公共镜像加速 GitHub 下载；默认开启。 */
    mirror: boolean;
  };
  /**
   * 角色槽位：最多 3 个同屏（宿主每个插件最多 3 个浮层 surface）。
   * 槽位 0 是主桌宠；槽位 1/2 是同伴，空字符串表示不显示。
   * `default` 是内置蓝毛小女仆；其他值为 roles.json 里的角色 ID。
   */
  roles: { slots: [string, string, string] };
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

/** 工作状态文字字号范围（dp）。 */
export const WORK_STATUS_TEXT_MIN = 5;
export const WORK_STATUS_TEXT_MAX = 15;
/** 描边强度范围（0 = 不要描边）。 */
export const WORK_STATUS_OUTLINE_MIN = 0;
export const WORK_STATUS_OUTLINE_MAX = 100;
/** 投影强度范围（0 = 不要投影）。 */
export const WORK_STATUS_SHADOW_MIN = 0;
export const WORK_STATUS_SHADOW_MAX = 100;
/** 工作状态文字纵向位置范围（窗口高度的百分比）。 */
/**
 * 位置范围允许超出 0–100：窗口虽已为文字留白，
 * 但不同动作的包围盒高度差很大，留一点余量才能把文字推到角色之外。
 */
export const WORK_STATUS_POS_MIN = -30;
export const WORK_STATUS_POS_MAX = 130;

/**
 * 纵向位置。旧配置存的是 `'head'` / `'foot'` 字符串，这里按语义折算，
 * 否则升级后旧用户的位置会静默跳到默认值。
 */
function readWorkPosition(value: unknown, fallback: number): number {
  if (value === 'head') return 6;
  if (value === 'foot') return 88;
  return clamp(readNumber(value, fallback), WORK_STATUS_POS_MIN, WORK_STATUS_POS_MAX);
}

export const DEFAULT_SETTINGS: PetSettings = {
  plus: options(),
  studio: studio(),
  performance: 'balanced',
  favoriteRoles: [], favorites: [], randomPool: [], animationWeights: {}, favoriteWeight: 2, together: true,
  slots: Array.from({length:3},()=>({size:0,sound:'inherit',follow:true,frequency:1})),
  scene: 'daily', quietHours: { enabled: false, start: '23:00', end: '08:00', offset: 0 },
  gestures: { single: 'tap', double: 'menu', triple:'none', swipe:'none', long: 'none' }, workDetails: true,
  pet: {
    enabled: true,
    autoStart: true,
    size: 64,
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
      speed: 1,
      mcpTool: '',
      mcpVoice: ''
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
  workStatus: {
    textEnabled: false,
    textPosition: 88,
    textSize: 11,
    // 默认比上一版轻：旧版固定的满强度描边看着发脏。
    outline: 35,
    shadow: 45,
    outlineBox: false,
    color: '#000000',
    outlineColor: '',
    texts: {
      thinking: '',
      tool: '',
      toolError: '',
      done: '',
      failed: ''
    }
  },
  notifyOnRunFinished: true,
  notifyOnToolError: true,
  assetSource: {
    provider: 'auto',
    baseUrl: '',
    mirror: true
  },
  roles: {
    slots: ['default', '', '']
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

/** 只接受 `#rgb` / `#rrggbb`；其他一律回退，避免把脏值塞进 CSS。 */
function readColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(value.trim())
    ? value.trim()
    : fallback;
}

/** 可选颜色：空串或非法值都返回空串，表示「自动」。 */
function readOptionalColor(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(text) ? text : '';
}

function readText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * 工作状态文字：每个字段限 1–40 字，超长截断。
 * 留空表示用内置默认文案，不写死在配置里，便于以后改文案。
 */
const WORK_TEXT_KEYS = ['thinking', 'tool', 'toolError', 'done', 'failed'] as const;

function normalizeWorkTexts(raw: unknown): PetSettings['workStatus']['texts'] {
  const input = isRecord(raw) ? raw : {};
  const out = { ...DEFAULT_SETTINGS.workStatus.texts };
  for (const key of WORK_TEXT_KEYS) {
    const value = input[key];
    out[key] = typeof value === 'string' ? value.trim().slice(0, 40) : '';
  }
  return out;
}

function readTtsProvider(value: unknown, fallback: TtsProvider): TtsProvider {
  return value === 'openai' ||
    value === 'gemini' ||
    value === 'custom' ||
    value === 'mcp' ||
    value === 'none'
    ? value
    : fallback;
}

export function normalizeTts(raw: unknown): TtsSettings {
  const input = isRecord(raw) ? raw : {};
  return {
    provider: readTtsProvider(input.provider, DEFAULT_SETTINGS.voice.tts.provider),
    providerId: typeof input.providerId === 'string' ? input.providerId : '',
    baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '',
    model: typeof input.model === 'string' ? input.model.trim() : '',
    voice: typeof input.voice === 'string' ? input.voice.trim() : '',
    hasKey: readBoolean(input.hasKey, false),
    speed: clamp(readNumber(input.speed, 1), 0.5, 2),
    mcpTool: typeof input.mcpTool === 'string' ? input.mcpTool.trim() : '',
    mcpVoice: typeof input.mcpVoice === 'string' ? input.mcpVoice.trim() : ''
  };
}

/**
 * 旧版把 size 当作画布宽度；新版当作角色高度。
 * 两套数值区间重叠，无法只凭数值判断来源，因此改由旧配置里的标志字段识别：
 * 旧版从未写过 `pet.snap`（新版才引入），有它说明已经是新格式；
 * 否则按旧语义折算。折算系数取 0.78（角色约占 640×360 画面的 78% 高）。
 */
function migrateSize(rawSize: unknown, alreadyNewFormat: boolean): number {
  const value = readNumber(rawSize, NaN);
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.pet.size;
  return Math.round(clamp(alreadyNewFormat ? value : value * 0.78, SIZE_MIN, alreadyNewFormat ? SIZE_MAX : 100));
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
  const quiet = isRecord(input.quietHours) ? input.quietHours : {};
  const gestures = isRecord(input.gestures) ? input.gestures : {};
  const voiceRaw = isRecord(input.voice) ? input.voice : {};
  const behaviorRaw = isRecord(input.behavior) ? input.behavior : {};
  const wsRaw = isRecord(input.workStatus) ? input.workStatus : {};
  const assetRaw = isRecord(input.assetSource) ? input.assetSource : {};
  const rolesRaw = isRecord(input.roles) ? input.roles : {};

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
    favoriteRoles: readStringArray(input.favoriteRoles),
    favorites: readStringArray(input.favorites), randomPool: readStringArray(input.randomPool),
    favoriteWeight: clamp(Math.round(readNumber(input.favoriteWeight,2)),1,5),
    animationWeights: Object.fromEntries(Object.entries(isRecord(input.animationWeights) ? input.animationWeights : {})
      .filter(([, weight]) => typeof weight === 'number' && Number.isFinite(weight))
      .map(([name, weight]) => [name, clamp(Math.round(Number(weight)), 1, 5)])),
    together: readBoolean(input.together,true),
    slots: [0,1,2].map(i => {
      const raw = Array.isArray(input.slots) && isRecord(input.slots[i]) ? input.slots[i] : {};
      const size = Math.round(readNumber(raw.size,0));
      return {size:size ? clamp(size,SIZE_MIN,SIZE_MAX) : 0, sound:raw.sound==='on'||raw.sound==='off'?raw.sound:'inherit',
        follow:readBoolean(raw.follow,true),frequency:clamp(readNumber(raw.frequency,1),0,3)};
    }),
    plus: options(input.plus),
    studio: studio(input.studio),
    scene: choice(SCENES,input.scene,'daily'),
    workDetails: readBoolean(input.workDetails,true),
    quietHours: { enabled: quiet.enabled === true, start: timeOfDay(quiet.start,'23:00'), end: timeOfDay(quiet.end,'08:00'), offset: clamp(readNumber(quiet.offset,0), -840,840) },
    gestures: { single: choice(GESTURES,gestures.single,'tap'), double: choice(GESTURES,gestures.double,'menu'), triple:choice(GESTURES,gestures.triple,'none'), swipe:choice(GESTURES,gestures.swipe,'none'), long: choice(GESTURES,gestures.long,'none') },
    performance: choice(PERFORMANCE,input.performance,'balanced'),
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
    workStatus: {
      textEnabled: readBoolean(wsRaw.textEnabled, DEFAULT_SETTINGS.workStatus.textEnabled),
      textPosition: readWorkPosition(wsRaw.textPosition, DEFAULT_SETTINGS.workStatus.textPosition),
      textSize: clamp(
        readNumber(wsRaw.textSize, DEFAULT_SETTINGS.workStatus.textSize),
        WORK_STATUS_TEXT_MIN,
        WORK_STATUS_TEXT_MAX
      ),
      outline: clamp(
        readNumber(wsRaw.outline, DEFAULT_SETTINGS.workStatus.outline),
        WORK_STATUS_OUTLINE_MIN,
        WORK_STATUS_OUTLINE_MAX
      ),
      shadow: clamp(
        readNumber(wsRaw.shadow, DEFAULT_SETTINGS.workStatus.shadow),
        WORK_STATUS_SHADOW_MIN,
        WORK_STATUS_SHADOW_MAX
      ),
      outlineBox: readBoolean(wsRaw.outlineBox, DEFAULT_SETTINGS.workStatus.outlineBox),
      color: readColor(wsRaw.color, DEFAULT_SETTINGS.workStatus.color),
      // 空字符串保留为「自动反色」；非法值也当作自动。
      outlineColor: readOptionalColor(wsRaw.outlineColor),
      texts: normalizeWorkTexts(wsRaw.texts)
    },
    notifyOnRunFinished: readBoolean(input.notifyOnRunFinished, DEFAULT_SETTINGS.notifyOnRunFinished),
    notifyOnToolError: readBoolean(input.notifyOnToolError, DEFAULT_SETTINGS.notifyOnToolError),
    assetSource: {
      provider: assetRaw.provider === 'custom' ? 'custom' : 'auto',
      baseUrl: typeof assetRaw.baseUrl === 'string' ? assetRaw.baseUrl.trim() : '',
      // 缺省开启：这是体感差异最大的一项，用户可手动关掉。
      mirror: readBoolean(assetRaw.mirror, true)
    },
    roles: {
      slots: normalizeRoleSlots(rolesRaw.slots)
    }
  };
}

/** 角色 ID 只允许小写字母、数字与连字符；其它一律视为空槽位。 */
const ROLE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

function normalizeRoleSlots(raw: unknown): [string, string, string] {
  const list = Array.isArray(raw) ? raw : [];
  const pick = (index: number): string => {
    const value = typeof list[index] === 'string' ? list[index].trim() : '';
    if (!value) return index === 0 ? 'default' : '';
    if (value === 'default') return 'default';
    return ROLE_ID_RE.test(value) ? value : index === 0 ? 'default' : '';
  };
  return [pick(0), pick(1), pick(2)];
}

/** 工作状态文案的默认值；用户留空时用这里的。`{tool}` 会替换成工具名。 */
export const DEFAULT_WORK_TEXTS = {
  thinking: '思考中…',
  tool: '执行 {tool}',
  toolError: '出错了，正在处理…',
  done: '完成',
  failed: '已结束'
} as const;

export type WorkTextKey = keyof typeof DEFAULT_WORK_TEXTS;

/**
 * 取某个阶段实际要显示的文字。
 *
 * 用户配置优先，空字符串回退到默认；`tool` 文案支持 `{tool}` 占位符，
 * 没有占位符时直接显示用户写的那句（需不需要工具名由使用者决定）。
 */
export function resolveWorkText(
  settings: PetSettings,
  key: WorkTextKey,
  toolName?: string
): string {
  const configured = settings.workStatus.texts[key];
  const template = configured || DEFAULT_WORK_TEXTS[key];
  if (key === 'tool') {
    if (!template.includes('{tool}')) return template;
    return template.replace(/\{tool\}/g, toolName || '工具');
  }
  return template;
}

/**
 * 台词有没有出口。
 *
 * 气泡已移除，语音是台词的唯一通道：没配语音时，模型生成的台词与碎碎念
 * 都只是白花一次模型调用。设置页据此给提示，进程据此跳过生成。
 */
/**
 * 与文字颜色成反差的描边色。
 *
 * 描边负责把字从背景里“抠”出来，必须与字色反差：亮字配黑边、暗字配白边。
 * 页面渲染与设置页预览共用这一条，避免两处判断不一致。
 */
export function autoOutlineColor(textColor: string): string {
  const hex = textColor.replace('#', '');
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  // 返回 hex 而不是 rgba：设置页用 <input type="color"> 回显，它只吃 hex。
  return luminance > 0.55 ? '#000000' : '#ffffff';
}

export function voiceOutputReady(settings: PetSettings): boolean {
  const tts = settings.voice.tts;
  if (tts.provider === 'none') return false;
  if (tts.provider === 'mcp') return Boolean(tts.mcpTool);
  // `custom` 必须自己填地址，否则不知道该请求哪里。
  if (tts.provider === 'custom') return Boolean(tts.baseUrl) && tts.hasKey;
  // 直连靠配置里回的 hasKey 判断（密钥本身只有进程能读）。
  return tts.hasKey;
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
