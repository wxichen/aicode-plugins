/**
 * 动画素材清单。
 *
 * 素材来自 PC2005-cloud/dsh-pet（MIT），包围盒与脚底锚点由逐帧 alpha 分析得出：
 * `box` 是整段动画所有可见像素的并集（气泡、道具都算），`char` 是角色本体
 * 的脚底中心与高度中位数。渲染时用 char 做尺寸归一，用 box 决定取景范围。
 */

export type AnimationCategory = 'idle' | 'turn' | 'drag' | 'click' | 'move' | 'random';

/** 素材包内相对 `assets/animations/` 的路径。 */
export interface AnimationEntry {
  name: string;
  /** 例如 `random/写代码.webm` */
  file: string;
  /**
   * 素材包里的资产名（ASCII）。
   * Release 资产名不能含中文（实测会被 GitHub 截断成 default.webm），
   * 因此素材包统一用 `<分类>-<序号>.webm`，这里保存映射。
   */
  asset: string;
  cat: AnimationCategory;
  /** 随插件包分发；非核心素材需要先下载。 */
  core: boolean;
  /** 画面内含文字，朝左时不能水平镜像。 */
  noMirror: boolean;
  /** 可见像素并集 [x, y, w, h]，源画布 640×360。 */
  box: [number, number, number, number];
  /** 角色本体 [脚底中心 x, 脚底 y, 高度]，源画布坐标系。 */
  char: [number, number, number];
  /** 编码时长（毫秒），运行时读不到真实时长时兜底。 */
  ms: number;
  bytes: number;
}

export interface AnimationCatalog {
  version: number;
  source: { canvas: [number, number]; credit: string; license: string };
  items: AnimationEntry[];
}

export const CATALOG_CANVAS: [number, number] = [640, 360];

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function readRect(value: unknown, fallback: [number, number, number, number]): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(isFiniteNumber)) return fallback;
  return [value[0], value[1], value[2], value[3]];
}

function readTriple(value: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(isFiniteNumber)) return fallback;
  return [value[0], value[1], value[2]];
}

const CATEGORIES: AnimationCategory[] = ['idle', 'turn', 'drag', 'click', 'move', 'random'];

/**
 * 把 catalog.json 的原始内容规整成可用条目。
 * 素材清单是构建产物，损坏时整份丢弃会让桌宠没有动画，所以逐条容错。
 */
export function normalizeCatalog(raw: unknown): AnimationEntry[] {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(input.items) ? input.items : [];
  const out: AnimationEntry[] = [];
  const seen = new Set<string>();
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const file = typeof item.file === 'string' ? item.file.trim() : '';
    if (!name || !file || seen.has(name)) continue;
    if (file.includes('..') || file.startsWith('/')) continue;
    seen.add(name);
    const cat = CATEGORIES.includes(item.cat as AnimationCategory) ? (item.cat as AnimationCategory) : 'random';
    const asset = typeof item.asset === 'string' && /^[a-z]+-\d{3}\.webm$/.test(item.asset) ? item.asset : name + '.webm';
    out.push({
      name,
      file,
      asset,
      cat,
      core: item.core === true,
      noMirror: item.noMirror === true,
      box: readRect(item.box, [0, 0, 640, 360]),
      char: readTriple(item.char, [320, 340, 284]),
      ms: isFiniteNumber(item.ms) && item.ms > 0 ? item.ms : 10000,
      bytes: isFiniteNumber(item.bytes) ? item.bytes : 0
    });
  }
  return out;
}

/** 按名字查一条素材。 */
export function findEntry(items: AnimationEntry[], name: string): AnimationEntry | undefined {
  return items.find((item) => item.name === name);
}

/** 某分类下可用的素材名。 */
export function namesOf(items: AnimationEntry[], cat: AnimationCategory): string[] {
  return items.filter((item) => item.cat === cat).map((item) => item.name);
}

/** 已下载/内置的素材子集，用不到的名字会被过滤掉。 */
export function availableOf(items: AnimationEntry[], available: Set<string>): AnimationEntry[] {
  return items.filter((item) => available.has(item.name));
}

export interface PickOptions {
  /** 排除上一次播过的动画，避免连续重复。 */
  exclude?: string | null;
  /** 只在指定分类里挑。 */
  cat?: AnimationCategory;
  /** 该动画是否允许朝左镜像。 */
  allowMirror?: boolean;
  /** 返回 false 的条目会被跳过（例如未下载）。 */
  filter?: (entry: AnimationEntry) => boolean;
  random?: () => number;
}

/** 从候选池里随机挑一个；池子为空时返回 null。 */
export function pickAnimation(
  items: AnimationEntry[],
  options: PickOptions = {}
): AnimationEntry | null {
  const random = options.random ?? Math.random;
  let pool = items;
  if (options.cat) pool = pool.filter((item) => item.cat === options.cat);
  if (options.filter) pool = pool.filter(options.filter);
  if (options.allowMirror === false) pool = pool.filter((item) => !item.noMirror);
  if (pool.length === 0) return null;
  const excluded = options.exclude ? pool.filter((item) => item.name !== options.exclude) : pool;
  const final = excluded.length > 0 ? excluded : pool;
  return final[Math.min(final.length - 1, Math.floor(random() * final.length))];
}
