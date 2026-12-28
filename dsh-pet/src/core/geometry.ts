/**
 * 画面几何计算。
 *
 * 素材固定 640×360，角色在画面里只占中间一小块（见 catalog 的 char/box）。
 * 因此窗口尺寸必须以「角色高度」为基准反推，而不是把 size 直接当画布宽度
 * ——后者会让 200dp 的设置在真机上只有 86dp 的角色，看起来永远长不大。
 */

import { BODY_RATIO, CATALOG_CANVAS, paintRect, type AnimationEntry } from './catalog';
import type { PetFraming } from './settings';

/** 角色高度占 size 的比例：留出一点上下余量，避免顶到气泡。 */

/** 气泡区预留高度（dp）。实际高度由页面按内容决定，这里只用于初算窗口。 */

export interface WindowBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function centeredPosition(box: WindowBox, width: number, height: number) {
  // 两边分别取整，奇偶尺寸往返时不会因两次 +0.5 而漂移 1 dp。
  return {
    x: box.x + Math.round(box.width / 2) - Math.round(width / 2),
    y: box.y + Math.round(box.height / 2) - Math.round(height / 2)
  };
}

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

export interface ActionFrame {
  width: number;
  height: number;
  size: number;
  centerX: number;
  footY: number;
}

/** 待机范围是紧凑取景的下限。所有动作共用一个脚底锚点，分别取脚上、脚下的最大需求。 */
export function maxActionSize(items: AnimationEntry[], options: PetFraming & { statusPad?: number }): ActionFrame {
  const { size, areaFineTune, areaInset: inset } = options;
  const idle = { half: size * 0.31, above: size, below: 0 };
  const full = { ...idle };
  for (const entry of items) {
    const [cx, foot, body] = entry.char;
    const [x, y, w, h] = entry.box;
    const scale = size / (body > 8 ? body : 272);
    const half = Math.max(cx - x, x + w - cx) * scale;
    const above = (foot - y) * scale;
    const below = (y + h - foot) * scale;
    full.half = Math.max(full.half, half);
    full.above = Math.max(full.above, above);
    full.below = Math.max(full.below, below);
    if (entry.cat === 'idle') {
      idle.half = Math.max(idle.half, half);
      idle.above = Math.max(idle.above, above);
      idle.below = Math.max(idle.below, below);
    }
  }
  const ratio = areaFineTune ? 0 : clamp(options.areaPercent, 0, 100) / 100;
  const edge = (key: keyof typeof idle) => Math.ceil(idle[key] + (full[key] - idle[key]) * ratio) + 1;
  const left = areaFineTune ? inset.left : 0;
  const right = areaFineTune ? inset.right : 0;
  const pad = options.statusPad ?? 0;
  const above = edge('above') + pad + (areaFineTune ? inset.top : 0);
  const below = edge('below') + pad + (areaFineTune ? inset.bottom : 0);
  const width = Math.max(48, edge('half') * 2 + left + right);
  const height = Math.max(48, above + below);
  return { width, height, size, centerX: (width + left - right) / 2, footY: (height + above - below) / 2 };
}

/** 只有宿主实际窗口小于目标时才等比缩放整个取景，不能随当前动作缩小角色。 */
export function framedRect(entry: AnimationEntry | null, frame: ActionFrame, width: number, height: number, dpr: number, mirror: boolean) {
  const scale = Math.min(dpr, width / frame.width, height / frame.height);
  const gap = (height - frame.height * scale) / 2 + (frame.height - frame.footY) * scale;
  const rect = paintRect(entry, width, height, frame.size * scale, gap);
  rect.dx += Math.round((frame.centerX - frame.width / 2) * scale * (mirror ? -1 : 1));
  return rect;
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
