/**
 * 拖拽与抛掷物理。全部为纯函数，便于单测与跨端复用。
 *
 * 参数取自 dsh-pet 各移植版的实测值（FLT18355/dsh-pet-inAndroid 的 physics.py、
 * Tongyu3/dsh-pet-android 的 overlay 物理），数值经过真机调参，不要凭直觉改。
 */

/** 拖拽弹簧：过阻尼，ζ=c/(2√k)≈1.06，跟手且不来回晃。 */
export const SPRING_K = 200;
export const SPRING_C = 30;

/** 松手初速估算。 */
const TRAIL_KEEP_SEC = 0.15;
const RELEASE_WINDOW_SEC = 0.12;
const RELEASE_STALE_SEC = 0.15;
const MIN_SPAN_SEC = 0.02;
const SEG_MIN_DT = 0.008;
const DEAD_ZONE_SPEED = 500;
const MAX_THROW_SPEED = 3600;
const PEAK_WEIGHT = 0.5;
const ACCEL_REF = 8000;
const ACCEL_GAIN_MAX = 0.6;

/** 抛掷积分。 */
export const GRAVITY = 1400;
export const RESTITUTION = 0.78;
export const GROUND_FRICTION = 2.5;
const REST_VY = 40;
const REST_VX = 15;

export interface TrailSample {
  /** 秒 */
  t: number;
  x: number;
  y: number;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 软上限：cap*(1-e^(-s/cap))。硬截断会让快慢甩动分不出来，软膝曲线保留区分度。 */
export function softClampSpeed(speed: number, cap = MAX_THROW_SPEED): number {
  if (!(speed > 0)) return 0;
  return cap * (1 - Math.exp(-speed / cap));
}

/** 过阻尼弹簧单轴速度步进。调用方随即 x += v*dt。 */
export function springVelocity(
  v: number,
  x: number,
  target: number,
  dt: number,
  k = SPRING_K,
  c = SPRING_C
): number {
  return v + ((target - x) * k - v * c) * dt;
}

function windowSince(trail: TrailSample[], now: number, span: number): TrailSample[] {
  const cutoff = now - span;
  return trail.filter((sample) => sample.t >= cutoff);
}

/**
 * 由拖拽轨迹估算松手初速（px/s）。
 * 方向取窗口首末位移方向；大小在端点均值与峰值之间加权。
 */
export function estimateReleaseVelocity(trail: TrailSample[], now: number): { vx: number; vy: number } {
  if (trail.length === 0) return { vx: 0, vy: 0 };
  if (now - trail[trail.length - 1].t > RELEASE_STALE_SEC) return { vx: 0, vy: 0 };

  const win = windowSince(trail, now, RELEASE_WINDOW_SEC);
  if (win.length < 2) return { vx: 0, vy: 0 };

  const first = win[0];
  const last = win[win.length - 1];
  const span = last.t - first.t;
  if (span < MIN_SPAN_SEC) return { vx: 0, vy: 0 };

  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const baseVx = dx / span;
  const baseVy = dy / span;
  const baseSpeed = Math.hypot(baseVx, baseVy);

  const segments: Array<{ speed: number; t: number }> = [];
  let px = first.x;
  let py = first.y;
  let pt = first.t;
  for (let i = 1; i < win.length; i += 1) {
    const s = win[i];
    const dt = s.t - pt;
    if (dt >= SEG_MIN_DT) {
      segments.push({ speed: Math.hypot(s.x - px, s.y - py) / dt, t: s.t });
      px = s.x;
      py = s.y;
      pt = s.t;
    }
  }
  const peakSpeed = segments.length > 0 ? Math.max(...segments.map((seg) => seg.speed)) : baseSpeed;

  let accel = 0;
  if (segments.length >= 2) {
    const tail = segments[segments.length - 1];
    const head = segments[0];
    accel = (tail.speed - head.speed) / Math.max(tail.t - head.t, MIN_SPAN_SEC);
  }

  const blended = (1 - PEAK_WEIGHT) * baseSpeed + PEAK_WEIGHT * peakSpeed;
  const gain = 1 + Math.min(Math.max(accel, 0) / ACCEL_REF, 1) * ACCEL_GAIN_MAX;
  const speed = softClampSpeed(blended * gain);

  if (baseSpeed < 1e-6) return { vx: 0, vy: speed };
  if (speed < DEAD_ZONE_SPEED) return { vx: 0, vy: 0 };
  return { vx: (baseVx / baseSpeed) * speed, vy: (baseVy / baseSpeed) * speed };
}

export interface ThrowState {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ThrowStep extends ThrowState {
  bounced: boolean;
}

/** 抛掷单步积分 + 边界反弹。 */
export function throwStep(
  state: ThrowState,
  dt: number,
  bounds: Bounds,
  gravity = GRAVITY
): ThrowStep {
  let { x, y, vx, vy } = state;
  vy += gravity * dt;
  x += vx * dt;
  y += vy * dt;
  let bounced = false;

  if (x < bounds.left) {
    x = bounds.left;
    vx = Math.abs(vx) * RESTITUTION;
    bounced = true;
  } else if (x > bounds.right) {
    x = bounds.right;
    vx = -Math.abs(vx) * RESTITUTION;
    bounced = true;
  }

  if (y < bounds.top) {
    y = bounds.top;
    vy = Math.abs(vy) * RESTITUTION;
    bounced = true;
  } else if (y >= bounds.bottom) {
    y = bounds.bottom;
    vx *= Math.max(0, 1 - GROUND_FRICTION * dt);
    vy = Math.abs(vy) < REST_VY ? 0 : -Math.abs(vy) * RESTITUTION;
    bounced = true;
  }

  return { x, y, vx, vy, bounced };
}

/** 是否已经停稳：贴地且双轴低速，或碰边后整体低速。 */
export function isAtRest(state: ThrowState, bounds: Bounds, bounced: boolean): boolean {
  const onGround = state.y >= bounds.bottom - 1;
  if (onGround && Math.abs(state.vy) < 1 && Math.abs(state.vx) < REST_VX) return true;
  return bounced && Math.hypot(state.vx, state.vy) < REST_VY && Math.abs(state.vy) < 1;
}

/** 把坐标夹在屏幕内，窗口尺寸参与计算。 */
export function clampPosition(x: number, y: number, bounds: Bounds): { x: number; y: number } {
  return {
    x: Math.min(Math.max(x, bounds.left), Math.max(bounds.left, bounds.right)),
    y: Math.min(Math.max(y, bounds.top), Math.max(bounds.top, bounds.bottom))
  };
}

export { TRAIL_KEEP_SEC };
