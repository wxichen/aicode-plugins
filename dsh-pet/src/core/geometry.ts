/**
 * 画面几何计算。
 *
 * 素材固定 640×360，角色在画面里只占中间一小块（见 catalog 的 char/box）。
 * 因此窗口尺寸必须以「角色高度」为基准反推，而不是把 size 直接当画布宽度
 * ——后者会让 200dp 的设置在真机上只有 86dp 的角色，看起来永远长不大。
 */

import { CATALOG_CANVAS, type AnimationEntry } from './catalog';

/** 角色高度占 size 的比例：留出一点上下余量，避免顶到气泡。 */
export const BODY_RATIO = 0.92;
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
export function computeGeometry(options: GeometryOptions): StageGeometry {
  const size = clamp(Math.round(options.size), 80, 720);
  const entry = options.entry ?? null;
  const bubble = clamp(
    Math.round(options.bubbleHeight ?? BUBBLE_MIN_DP),
    BUBBLE_MIN_DP,
    BUBBLE_MAX_DP
  );

  const [, canvasHeight] = CATALOG_CANVAS;
  // 角色本体高度；没有素材信息时按画布 78% 估一个稳妥值。
  const charHeight = entry && entry.char[2] > 8 ? entry.char[2] : canvasHeight * 0.78;
  const bodyTarget = size * BODY_RATIO;
  const scale = bodyTarget / charHeight;

  const bar = entry?.box ?? [0, 0, CATALOG_CANVAS[0], canvasHeight];
  const [, by, bw, bh] = bar;

  // 取景：横向以角色为中心裁到不超过 box 宽度，纵向保留 box 的上下界。
  const stageWidth = Math.max(48, Math.round(bw * scale));
  const stageHeight = Math.max(48, Math.round(bh * scale));
  const bodyHeight = Math.round(charHeight * scale);
  // 角色头顶到 box 顶部的留白（dp），气泡贴在这里，避免盖住角色。
  const headroom = Math.max(0, Math.round((entry ? Math.max(0, charHeight - (entry.char[1] - by)) : 0) * scale));
  const width = clamp(Math.round(stageWidth + 8), 96, 720);
  const height = clamp(Math.round(stageHeight + headroom + bubble), 96, 1200);

  return {
    width,
    height,
    stageWidth,
    stageHeight,
    bodyHeight,
    scale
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
