/**
 * 角色包数据模型与选择逻辑（纯函数，可单测）。
 *
 * 角色来源：linyucion/dsh-pet-ai-sisters v4.3.0（MIT），16 位角色，每人 17 段
 * 640×360 @24fps 透明 webm。素材不随插件包分发（总量 156 MiB，远超包上限），
 * 由用户按角色下载到插件数据目录，文件名统一为 `<roleId>--<动画名>.webm`。
 *
 * 映射：上游每个角色都有同一套 17 个动画名，但语义按 `animations` 字段组织。
 * 页面按语义槽位（idle/turn/drag/click/随机/工作/睡眠）取素材，而不是硬编码角色名。
 */

/** 内置默认角色：沿用现有 catalog 的蓝毛小女仆。 */
export const DEFAULT_ROLE_ID = 'default';

export interface RoleAnimations {
  /** 待机循环动作名。 */
  idle: string[];
  /** 转向动作名。 */
  turn: string[];
  /** 拖拽/被拎起动作名。 */
  drag: string[];
  /** 点击回应候选。 */
  clicks: string[];
  /** 移动动作与默认移动参数。 */
  moves: { default: Record<string, number>; actions: string[] };
  /** 随机动作分组（id 为展示名、weight 为权重）。 */
  categories: Array<{ id: string; weight: number; actions: string[] }>;
  /** 事件动作池：balance / whisper / workStatus。 */
  events: Record<string, string[]>;
  /** 睡眠三段：start / loop / end。 */
  sleep: Array<{ start: string[]; loop: string[]; end: string[] }>;
}

export interface RoleEntry {
  id: string;
  name: string;
  /** 默认体型（dp），标准 462、小体型 440。 */
  size: number;
  /** 默认人设（用于 petName/persona）。 */
  persona: string;
  animations: RoleAnimations;
  /** 该角色的 17 个素材名（中文名，同时作为界面展示名）。 */
  assets: string[];
  /** 素材名 -> 字节数，用于展示与大小校验。 */
  bytes: Record<string, number>;
  /** 素材名 -> 逐帧 alpha 并集包围盒 [x, y, w, h]（源画布 640×360，构建期实测）。 */
  animationBoxes?: Record<string, [number, number, number, number]>;
  /** 素材名 -> 时长（毫秒）。 */
  animationMs?: Record<string, number>;
  /** 站姿角色本体高度（源像素），用待机动画的包围盒高度。 */
  charHeight?: number;
}

export interface RolePack {
  version: number;
  source: string;
  tag: string;
  license: string;
  roles: RoleEntry[];
}

/** 上游素材名中的「工作状态」映射：按权重池的顺序解释为语义。 */
const WORK_KEYS = ['thinking', 'working', 'result', 'waiting', 'success', 'error'] as const;

/**
 * 规整 roles.json：逐条容错，缺少关键字段的角色丢弃，避免坏数据让整个角色包不可用。
 * （roles.json 是构建产物，由上游 config 生成，这里防御手改与上游结构漂移。）
 */
export function normalizeRolePack(raw: unknown): RolePack {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(input.roles) ? input.roles : [];
  const roles: RoleEntry[] = [];
  const seen = new Set<string>();
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id) || id === DEFAULT_ROLE_ID) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : id;
    const assets = readStringList(item.assets);
    if (assets.length === 0) continue;
    seen.add(id);
    const anim = iRecord(item.animations);
    const moves = iRecord(anim.moves);
    const defaultMove = iRecord(moves.default);
    const categories: RoleEntry['animations']['categories'] = [];
    if (Array.isArray(anim.categories)) {
      for (const c of anim.categories) {
        if (!c || typeof c !== 'object') continue;
        const cat = c as Record<string, unknown>;
        const cid = typeof cat.id === 'string' ? cat.id : '';
        const actions = readStringList(cat.actions);
        if (!cid || actions.length === 0) continue;
        categories.push({ id: cid, weight: readFinite(cat.weight, 0), actions });
      }
    }
    const events: Record<string, string[]> = {};
    const rawEvents = iRecord(anim.events);
    for (const key of Object.keys(rawEvents)) {
      const arr = readStringList(rawEvents[key]);
      if (arr.length > 0) events[key] = arr;
    }
    const sleep: RoleEntry['animations']['sleep'] = [];
    if (Array.isArray(anim.sleep)) {
      for (const s of anim.sleep) {
        if (!s || typeof s !== 'object') continue;
        const seg = s as Record<string, unknown>;
        const start = readStringList(seg.start);
        const loop = readStringList(seg.loop);
        const end = readStringList(seg.end);
        if (start.length > 0 && loop.length > 0 && end.length > 0) sleep.push({ start, loop, end });
      }
    }
    roles.push({
      id,
      name,
      size: readFinite(item.size, 462),
      persona: typeof item.persona === 'string' ? item.persona.trim() : '',
      animations: {
        idle: readStringList(anim.idle),
        turn: readStringList(anim.turn),
        drag: readStringList(anim.drag),
        clicks: readStringList(anim.clicks),
        moves: {
          default: Object.fromEntries(
            Object.entries(defaultMove).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
          ) as Record<string, number>,
          actions: readStringList(moves.actions)
        },
        categories,
        events,
        sleep
      },
      assets,
      bytes: readBytes(item.bytes),
      animationBoxes: readBoxes(item.animationBoxes),
      animationMs: readNumMap(item.animationMs),
      charHeight: readFinite(item.charHeight, 267)
    });
  }
  return {
    version: readFinite(input.version, 1),
    source: typeof input.source === 'string' ? input.source : '',
    tag: typeof input.tag === 'string' ? input.tag : '',
    license: typeof input.license === 'string' ? input.license : '',
    roles
  };
}

function iRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readFinite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

function readBytes(value: unknown): Record<string, number> {
  const raw = iRecord(value);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function readNumMap(value: unknown): Record<string, number> {
  return readBytes(value);
}

function readBoxes(value: unknown): Record<string, [number, number, number, number]> {
  const raw = iRecord(value);
  const out: Record<string, [number, number, number, number]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      out[k] = [v[0], v[1], v[2], v[3]];
    }
  }
  return out;
}

/**
 * 「已下载素材名」的前缀规则：角色素材存为 `<roleId>--<动画名>.webm`。
 *
 * `--` 不会出现在角色 ID（上游均是小写字母与连字符）与动画名里，
 * 用它分隔避免重名（3 个角色素材名与默认角色核心动画同名）。
 */
export function roleAssetName(roleId: string, animation: string): string {
  return `${roleId}--${animation}`;
}

export function parseRoleAssetName(file: string): { roleId: string; animation: string } | null {
  const at = file.indexOf('--');
  if (at <= 0) return null;
  return { roleId: file.slice(0, at), animation: file.slice(at + 2) };
}

/** 某个角色还缺哪些素材（按 assets 顺序）。 */
export function missingRoleAssets(role: RoleEntry, downloaded: Set<string>): string[] {
  return role.assets.filter((name) => !downloaded.has(roleAssetName(role.id, name)));
}

/** 某个槽位应使用哪个角色：`''` 表示空槽位；`default` 表示内置默认角色。 */
export function resolveSlotRoleId(slots: string[], index: number): string {
  const value = slots[index];
  return typeof value === 'string' && value ? value : index === 0 ? DEFAULT_ROLE_ID : '';
}

/**
 * 角色素材转成与默认 catalog 兼容的条目形式，供页面与几何计算使用。
 *
 * box / char 取构建期实测值：box 是逐帧 alpha 并集包围盒，
 * char 以脚底锚点（角色中心、脚底边）与站姿高度推出，
 * 与默认角色的 catalog 同语义。
 * 缺实测数据时仍回退到整画布（保守不裁切）。
 */
export function roleAnimationEntries(role: RoleEntry): Array<{
  name: string;
  file: string;
  asset: string;
  cat: 'random' | 'idle' | 'turn' | 'drag' | 'click';
  core: false;
  noMirror: boolean;
  box: [number, number, number, number];
  char: [number, number, number];
  ms: number;
  bytes: number;
}> {
  const boxes = role.animationBoxes ?? {};
  const msMap = role.animationMs ?? {};
  const charH = role.charHeight ?? 267;
  return role.assets.map((name) => {
    const nameWithPrefix = roleAssetName(role.id, name);
    const box = boxes[name] ?? ([0, 0, 640, 360] as [number, number, number, number]);
    // 脚底中心 x = 包围盒中心；脚底 y = 包围盒底边；高度用站姿高度。
    const charX = Math.round(box[0] + box[2] / 2);
    const charY = box[1] + box[3];
    return {
      name: nameWithPrefix,
      file: nameWithPrefix,
      asset: nameWithPrefix,
      cat: classifyRoleAnimation(name),
      core: false as const,
      noMirror: false,
      box,
      char: [charX, charY, charH] as [number, number, number],
      ms: msMap[name] ?? 10000,
      bytes: 0
    };
  });
}

/** 由中文素材名推导分类，用于「动画清单」分组。 */
export function classifyRoleAnimation(name: string): 'random' | 'idle' | 'turn' | 'drag' | 'click' {
  if (name === '待机呼吸休闲') return 'idle';
  if (name === '东张西望') return 'turn';
  if (name.includes('拖拽')) return 'drag';
  if (name.includes('点击回应')) return 'click';
  return 'random';
}

/** 工作状态语义键顺序（与上游 workStatus 事件池一致）。 */
export function workPoolIndex(key: string): number {
  const idx = (WORK_KEYS as readonly string[]).indexOf(key);
  return idx < 0 ? 0 : idx;
}

export const ROLE_WORK_KEYS = WORK_KEYS;

/** 角色的全部可播素材名（带 `<roleId>--名` 前缀）。 */
function rolePool(role: RoleEntry): string[] {
  return role.assets.map((name) => roleAssetName(role.id, name));
}

/** 在候选池里取一个素材名（带前缀）：pool 里的名字先转成带前缀的形式。 */
function firstOf(role: RoleEntry, names: string[]): string | null {
  const known = new Set(role.assets);
  for (const name of names) {
    if (known.has(name)) return roleAssetName(role.id, name);
  }
  return null;
}

function randomOf(role: RoleEntry, names: string[], exclude?: string | null): string | null {
  const known = new Set(role.assets);
  const pool = names
    .filter((name) => known.has(name))
    .map((name) => roleAssetName(role.id, name));
  if (pool.length === 0) return null;
  const filtered = exclude ? pool.filter((name) => name !== exclude) : pool;
  const from = filtered.length > 0 ? filtered : pool;
  return from[Math.floor(Math.random() * from.length)] ?? null;
}

/**
 * 按角色映射选一个素材名（带 `<roleId>--` 前缀）。
 *
 * 与 `pickForPhase` 的默认角色逻辑对应：
 * - idle/turn/drag 直接取映射里的第一项；
 * - random 从 categories 随机；click 从 clicks 随机；
 * - 工作/事件类按 events.workStatus 的位置取（0 thinking、1 working、4 done、5 error）；
 * - 睡眠用 sleep[0].start/loop/end；睡眠醒来用 events 之外的约定名。
 */
export function pickRoleAnimation(
  role: RoleEntry,
  phase:
    | 'idle'
    | 'turn'
    | 'drag'
    | 'random'
    | 'click'
    | 'thinking'
    | 'working'
    | 'waiting'
    | 'result'
    | 'success'
    | 'error'
    | 'sleep'
    | 'sleepEnter'
    | 'sleepExit',
  exclude?: string | null,
  allowed: (name: string) => boolean = () => true
): string | null {
  const a = role.animations;
  const available = (names: string[]) => names.filter((name) => role.assets.includes(name) && allowed(roleAssetName(role.id, name)));
  const first = (names: string[]) => firstOf(role, available(names));
  switch (phase) {
    case 'idle':
      return first(a.idle);
    case 'turn':
      return first(a.turn);
    case 'drag':
      return first(a.drag);
    case 'click':
      return randomOf(role, available(a.clicks), exclude);
    case 'random': {
      const pool = a.categories.map(({ weight, actions }) => ({ weight, actions: available(actions) }))
        .filter((group) => group.weight > 0 && group.actions.length);
      const alternatives = pool.filter((group) => group.actions.some((name) => roleAssetName(role.id, name) !== exclude));
      const groups = alternatives.length ? alternatives : pool;
      let ticket = Math.random() * groups.reduce((sum, group) => sum + group.weight, 0);
      for (const group of groups) {
        ticket -= group.weight;
        if (ticket < 0) return randomOf(role, group.actions, exclude);
      }
      return null;
    }
    case 'thinking':
    case 'working':
    case 'waiting':
    case 'result':
    case 'success':
    case 'error': {
      const name = a.events.workStatus?.[workPoolIndex(phase)];
      return (name && first([name])) || first(a.idle);
    }
    case 'sleepEnter':
      return first(a.sleep[0]?.start ?? []);
    case 'sleep':
      return first(a.sleep[0]?.loop ?? []) ?? first(a.idle);
    case 'sleepExit':
      return first(a.sleep[0]?.end ?? []);
    default:
      return null;
  }
}

/** 角色可用素材名（带前缀）；设置页 / 调试用。 */
export function rolePlayableNames(role: RoleEntry): string[] {
  return rolePool(role).slice();
}
