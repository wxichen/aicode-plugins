/**
 * 画面几何计算。
 *
 * 素材固定 640×360，角色在画面里只占中间一小块（见 catalog 的 char/box）。
 * 因此窗口尺寸必须以「角色高度」为基准反推，而不是把 size 直接当画布宽度
 * ——后者会让 200dp 的设置在真机上只有 86dp 的角色，看起来永远长不大。
 */

import { BODY_RATIO, CATALOG_CANVAS, type AnimationEntry } from './catalog';

/** 角色高度占 size 的比例：留出一点上下余量，避免顶到气泡。 */

/** 气泡区预留高度（dp）。实际高度由页面按内容决定，这里只用于初算窗口。 */
export const BUBBLE_MIN_DP = 34;
export const BUBBLE_MAX_DP = 76;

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
  bubbleHeight?: number;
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
  const bubble = clamp(
    Math.round(options.bubbleHeight ?? BUBBLE_MIN_DP),
    BUBBLE_MIN_DP,
    BUBBLE_MAX_DP
  );

  const bodyHeight = Math.round(size * BODY_RATIO);

  // 窗口必须容纳「所有可能播放的动作」，否则挥手、道具类的画面会被裁掉。
  // 素材里最宽的一段可见范围约 316 源像素宽、340 高，而角色本体高 272，
  // 因此按最宽比例预留，而不是按角色本体宽度。
  const scale = bodyHeight / 272;
  const widest = 340;   // 源像素：横向最大可见宽度（含挥手/道具）
  const tallest = 348;  // 源像素：纵向最大可见高度
  const stageWidth = Math.max(40, Math.round(widest * scale));
  const stageHeight = Math.max(40, Math.round(tallest * scale));

  // 120dp 是气泡的最小可读宽度。
  const width = clamp(stageWidth + 6, 120, 720);
  const height = clamp(stageHeight + bubble + 8, 120, 1200);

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
