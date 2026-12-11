/**
 * 画面几何计算。
 *
 * 素材固定 640×360，角色在画面里只占中间一小块（见 catalog 的 char/box）。
 * 因此窗口尺寸必须以「角色高度」为基准反推，而不是把 size 直接当画布宽度
 * ——后者会让 200dp 的设置在真机上只有 86dp 的角色，看起来永远长不大。
 */

import { BODY_RATIO, BOTTOM_GAP_DP, CATALOG_CANVAS, type AnimationEntry } from './catalog';

/** 角色高度占 size 的比例：留出一点上下余量，避免顶到气泡。 */

/** 气泡区预留高度（dp）。实际高度由页面按内容决定，这里只用于初算窗口。 */

export interface StageGeometry {
  /** 窗口宽度（dp） */
  width: number;
  /** 窗口高度（dp） */
  height: number;
  /** 角色画布宽度（dp），即 drawImage 的目标宽 */
  stageWidth: number;
  /** 角色画布高度（dp） */
  stageHeight: number;
  /** 角色在本段动画里的大致视觉高度（dp），用于气泡定位 */
  bodyHeight: number;
  /** 源画布像素到窗口 dp 的缩放比 */
  scale: number;
}

export interface GeometryOptions {
  /** 设置里的桌宠尺寸（dp），表示角色希望多高。 */
  size: number;
  /** 当前动画；缺省按待机比例估算。 */
  entry?: AnimationEntry | null;
  /** 气泡区高度（dp）。 */
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * 计算窗口与画布尺寸。
 *
 * 思路：先由 size 定出角色高度，再用 charHeight/360 反推整个 640×360 画布要多大，
 * 最后把可见像素并集（box）的上下留白裁掉，窗口就不必为透明区域付尺寸。
 */
/**
 * 计算窗口尺寸。
 *
 * 关键约束：窗口必须只由 `size` 决定，不能随当前动画变化。
 * 早先按每段动画的可见包围盒算窗口，切换动画时窗口就跟着涨缩，
 * 表现为「没有气泡时桌宠突然变大」。这里改用固定参考：角色本体高度
 * 直接由 size 决定，窗口按角色宽度 + 少量边距 + 气泡/菜单预留得出。
 */
export function computeGeometry(options: GeometryOptions): StageGeometry {
  const size = clamp(Math.round(options.size), 32, 720);
  const bodyHeight = Math.round(size * BODY_RATIO);

  // 窗口必须容纳「所有可能播放的动作」，否则挥手、道具类的画面会被裁掉。
  // 素材里最宽的一段可见范围约 316 源像素宽、340 高，而角色本体高 272，
  // 因此按最宽比例预留，而不是按角色本体宽度。
  const scale = bodyHeight / 272;
  const widest = 340;   // 源像素：横向最大可见宽度（含挥手/道具）
  const tallest = 348;  // 源像素：纵向最大可见高度
  const stageWidth = Math.max(40, Math.round(widest * scale));
  const stageHeight = Math.max(40, Math.round(tallest * scale));

  const width = clamp(stageWidth + 6, 48, 720);
  const height = clamp(stageHeight + 8, 48, 1200);

  return {
    width,
    height,
    stageWidth,
    stageHeight,
    // 角色本体的目标高度（dp）：绘制时按它反推缩放，保证与设置一致。
    bodyHeight,
    scale: bodyHeight / 272
  };
}

/**
 * 计算把源画面画进画布时的参数。
 * 只绘制 box 区域并等比缩放到 stageWidth × stageHeight。
 */
export function drawParams(entry: AnimationEntry | null): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
} {
  if (!entry) return { sx: 0, sy: 0, sw: CATALOG_CANVAS[0], sh: CATALOG_CANVAS[1] };
  const [x, y, w, h] = entry.box;
  return {
    sx: Math.max(0, x),
    sy: Math.max(0, y),
    sw: Math.max(1, Math.min(CATALOG_CANVAS[0] - Math.max(0, x), w)),
    sh: Math.max(1, Math.min(CATALOG_CANVAS[1] - Math.max(0, y), h))
  };
}

/**
 * 按当前设置与素材清单算出「所有动作都能完整放下」的窗口尺寸（dp）。
 *
 * 必须取所有动作的最大需求：画布是统一坐标系，窗口只要小于某个动作的需求，
 * 那个动作就会被裁或被迫偏移，出现「某些动作脚部被裁」「切换时跳位」。
 *
 * 放在 core 是为了让**进程侧创建浮层时就能用正确尺寸**。
 * 早先创建窗口用固定 240×300，再靠页面发 resize 纠正；
 * 一旦 resize 没能及时生效（插件更新后尤其常见），画面就是被裁的。
 */
export function maxActionSize(
  items: AnimationEntry[],
  options: {
    size: number;
    areaPercent: number;
    areaFineTune: boolean;
    areaInset: { top: number; bottom: number; left: number; right: number };
    /**
     * 上下各额外留的空白（dp），用于把状态文字放在角色之外。
     *
     * 窗口高度原本紧贴角色包围盒，头顶就是 0%、脚底就是 100%，
     * 所以文字拖到两头也只能压在角色身上。留出这段空白后，
     * 0% 在角色头顶上方、100% 在脚底下方。
     */
    statusPad?: number;
  }
): { width: number; height: number } {
  const size = Math.max(32, Math.round(options.size));
  const pct = Math.max(0, Math.min(100, options.areaPercent));
  const ratio = pct / 100;
  const inset = options.areaInset;

  let maxW = 0;
  let maxH = 0;
  let baseW = 0;
  let baseH = 0;
  for (const entry of items) {
    const charH = entry.char[2] > 8 ? entry.char[2] : 272;
    const sc = size / charH;
    const box = entry.box;

    // 角色本体最小窗口：按身高估算的窄框，作为面积 0% 的基准。
    const bodyW = charH * sc * 0.62;
    baseW = Math.max(baseW, bodyW);
    baseH = Math.max(baseH, size);

    // 完整动作范围（角色中心居中、脚底贴底）
    const dw = box[2] * sc;
    const shift = (box[0] + box[2] / 2 - entry.char[0]) * sc;
    maxW = Math.max(maxW, dw + Math.abs(shift) * 2);

    const footOffset = (entry.char[1] - box[1]) * sc;
    const dh = box[3] * sc;
    maxH = Math.max(maxH, Math.max(footOffset + BOTTOM_GAP_DP, dh + BOTTOM_GAP_DP));
  }

  if (maxW === 0) {
    const fallback = computeGeometry({ size });
    maxW = fallback.width;
    maxH = fallback.height;
  }

  // 角色本体基准：只按真实尺寸留 4dp 边距。
  baseW = Math.max(baseW, 40) + 4;
  baseH = Math.max(baseH, 40) + 4;

  let w: number;
  let h: number;
  if (options.areaFineTune) {
    // 精细调整：窗口 = 角色本体 + 四边留白。
    //
    // 关键是**必须装得下本体**：早先按 size*0.62 算宽度，
    // size=36、留白 10 时得到 48×56——比角色本体还小，
    // 绘制时只能被迫缩小，表现就是「桌宠变得很小」。
    // 角色本体的宽高比约 0.62，这里按「宁可略宽也不缩小」给足空间。
    const bodyW = Math.max(32, size * 0.62);
    const insetL = Math.max(0, inset.left);
    const insetR = Math.max(0, inset.right);
    const insetT = Math.max(0, inset.top);
    const insetB = Math.max(0, inset.bottom);
    // 留白是「角色到窗口边缘的距离」，窗口 = 本体 + 两侧留白。
    // 但本体宽度不足以容纳挥手/道具，横向额外给 40% 余量。
    w = Math.round(bodyW * 1.4 + insetL + insetR);
    h = Math.round(size + insetT + insetB);
  } else {
    w = Math.round(baseW + (Math.ceil(maxW) + 16 - baseW) * ratio);
    h = Math.round(baseH + (Math.ceil(maxH) + 16 - baseH) * ratio);
  }
  const pad = Math.max(0, Math.round(options.statusPad ?? 0));
  return { width: Math.max(48, w), height: Math.max(48, h + pad * 2) };
}

/**
 * 状态文字需要额外预留的上下留白（dp）。
 *
 * 窗口原本紧贴角色包围盒，文字只能在角色身上移动。要让 0% 落在头顶上方、
 * 100% 落在脚底下方，就得按文字自身高度预先留出两段空白；
 * 同时允许位置取负值或超过 100，进一步把文字挪到窗口之外。
 *
 * 留白随字号变化，保证「字号调大也不会压到角色」。
 */
export function workStatusPad(textSize: number, lineHeight = 1.3): number {
  const size = Math.max(5, textSize);
  // 文字自身高度 + 一点呼吸空间；上下各一份。
  return Math.ceil(size * lineHeight) + 4;
}
