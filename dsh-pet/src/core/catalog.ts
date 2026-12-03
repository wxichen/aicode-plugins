/**
 * 动画素材清单。
 *
 * 素材来自 PC2005-cloud/dsh-pet（MIT），包围盒与脚底锚点由逐帧 alpha 分析得出：
 * `box` 是整段动画所有可见像素的并集（气泡、道具都算），`char` 是角色本体
 * 的脚底中心与高度中位数。渲染时用 char 做尺寸归一，用 box 决定取景范围。
 */

export type AnimationCategory = 'idle' | 'turn' | 'drag' | 'click' | 'move' | 'random';

/** 角色视觉高度占 size 的比例：略小于 1，留出上下呼吸空间。 */
export const BODY_RATIO = 0.92;


/**
 * 脚底距画布底部的固定留白（dp）。
 *
 * 取 32dp：素材里「脚底到包围盒底部」最大约 15dp（阴影、道具），
 * 再留足余量覆盖 dp→px 取整与 dpr 换算。固定值保证所有动作脚底对齐，
 * 不随动作变化，切换时不会上下跳。
 */
export const BOTTOM_GAP_DP = 32;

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

/** 源画面到画布的绘制矩形。 */
export interface PaintRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * 计算一条素材在画布上的绘制参数。
 *
 * 只画 box 区域并等比缩放到可用区域，绝不拉伸——窗口尺寸来不及跟上时
 * 拉伸会把人偶拉扁，等比包含从根上避免。top/bottom inset 用于给气泡让位。
 */
export function paintRect(
  entry: AnimationEntry | null,
  canvasWidth: number,
  canvasHeight: number,
  /**
   * 角色本体在画布上的目标高度（设备像素）。
   * 角色大小只由它决定，画布大小不会反过来压缩角色。
   */
  bodyHeightPx?: number,
  /** 角色脚底距画布底部的留白（设备像素，与 canvasHeight 同单位）。 */
  bottomGapPx = 0
): PaintRect {
  const [canvasW, canvasH] = CATALOG_CANVAS;
  const box = entry?.box ?? [0, 0, canvasW, canvasH];
  const hasChar = Boolean(entry) && entry!.char[2] > 8;

  // 取景 = 完整包围盒。不做任何源裁剪：
  // 按「角色本体宽度」裁会切掉手臂、道具和特效，即使把显示面积调大也补不回来。
  const sx = Math.max(0, Math.min(canvasW - 1, box[0]));
  const sy = Math.max(0, Math.min(canvasH - 1, box[1]));
  const sw = Math.max(1, Math.min(canvasW - sx, box[2]));
  const sh = Math.max(1, Math.min(canvasH - sy, box[3]));

  const charH = hasChar ? entry!.char[2] : sh;
  const targetBody = bodyHeightPx && bodyHeightPx > 0 ? bodyHeightPx : charH;

  // 唯一决定角色大小的比例。画布尺寸不参与，避免「窗口变小→角色变小」。
  const scale = targetBody / charH;

  const dw = sw * scale;
  const dh = sh * scale;

  const gapPx = Math.max(0, bottomGapPx);
  // 按角色脚底贴底。窗口高度由 tightWindow 保证放得下整个绘制框，
  // 这里不再夹取：夹取会让不同动作的脚底落在不同高度，切换时上下跳。
  // 绘制框超出画布是「显示面积 < 100%」时的预期行为，交给 canvas 自然裁剪。
  const baseline = hasChar ? entry!.char[1] : sy + sh;
  const footOffset = (baseline - sy) * scale;
  // 固定 gap：脚底以下多出的部分（阴影、道具）由窗口统一预留。
  // 若在这里按动作自适应 gap，不同动作的脚底就会落在不同高度，
  // 切换动作时角色上下跳 —— 这正是「长按/拖动时角色变小下移」的来源。
  const dy = Math.round(canvasHeight - gapPx - footOffset);

  // 横向按角色本体中心对齐；同样不夹取，保持所有动作左右一致。
  const dx = hasChar
    ? Math.round(canvasWidth / 2 - (entry!.char[0] - sx) * scale)
    : Math.round((canvasWidth - dw) / 2);

  return { sx, sy, sw, sh, dx, dy, dw, dh };
}

/**
 * 当前动作真正占据的窗口区域（dp）。
 *
 * 浮层窗口是矩形，若按「最大动作」预留，小动作时四周会留下大片透明区，
 * 点击穿透到下面的内容就被挡住。这里按当前动作的实际可见范围给出最小矩形，
 * 由调用方据此收紧窗口。
 */
export function tightWindow(
  entry: AnimationEntry | null,
  options: { size: number; bubbleHeight?: number; minWidth?: number }
): { width: number; height: number; offsetX: number; offsetY: number } {
  const size = Math.max(32, Math.round(options.size));
  const bubble = Math.max(0, Math.round(options.bubbleHeight ?? 0));
  // 与 paintRect 用同一个基准：角色目标高度 = size（不含再乘 BODY_RATIO）。
  // 两处若用不同比例，窗口会按小比例算、绘制按大比例画，边缘必然被裁。
  const bodyHeight = Math.max(24, Math.round(size));
  const charH = entry && entry.char[2] > 8 ? entry.char[2] : 272;
  const scale = bodyHeight / charH;

  const box = entry?.box ?? [0, 0, CATALOG_CANVAS[0], CATALOG_CANVAS[1]];
  const hasChar = Boolean(entry) && entry!.char[2] > 8;

  // 绘制时会以角色中心横向居中，所以需要「画面宽 + 两侧偏移」。
  const drawW = box[2] * scale;
  const centerShift = hasChar ? (box[0] + box[2] / 2 - entry!.char[0]) * scale : 0;
  const needW = drawW + Math.abs(centerShift) * 2 + 8;

  // 纵向：按脚底贴底绘制时，框底位置 = 画布高 - 2 + (box底 - 脚底) × scale。
  // 因此画布高必须 >= (box底 - box顶) × scale + 2，且 >= (脚底 - box顶) × scale + 2。
  // 取两者较大者，保证框顶不为负、框底不越界。
  const footY = hasChar ? entry!.char[1] : box[1] + box[3];
  const boxBottom = box[1] + box[3];
  const totalH = box[3] * scale;
  const belowFoot = Math.max(0, (boxBottom - footY) * scale);
  // +8dp 余量：dp↔px 换算、向上取整与 bottomGap 合计会吃掉几 dp。
  const needH = Math.max(totalH, totalH - belowFoot) + 8;

  const minW = Math.max(48, Math.round(options.minWidth ?? 0));
  // +6dp 安全余量：dp 与设备像素来回换算会损失 1~4dp 精度。
  const width = Math.max(minW, 48, Math.min(720, Math.ceil(needW) + 6));
  const height = Math.max(48, Math.min(1200, Math.ceil(needH) + bubble + 6));
  return { width, height, offsetX: 0, offsetY: 0 };
}

