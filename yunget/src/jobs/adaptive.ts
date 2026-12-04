/**
 * 自适应并发：慢启动 + 收敛。
 *
 * 思路参考 TurboDL 的慢启动语义，但实现方式不同——aria2 是一次性进程，
 * 无法中途改变并发数，所以这里用「观察一段时间 → 决定是否换一档重跑」的方式：
 * 每档跑一小段时间，量到平均速度，若比上一档提升明显就再翻倍，否则停在上一档。
 *
 * 这样做的代价是每爬一档都要重启一次下载；靠 aria2 的 `--continue=true`
 * 复用已有 `.part` 文件，不会重下已经拿到的字节。
 *
 * 纯状态机，不碰 IO，便于单测。
 */

/** 起始档位：用目标值的 1/4，但至少 1 条。 */
export function initialConnections(target: number): number {
  return Math.max(1, Math.ceil(target / 4));
}

/** 一次采样窗口的结论。 */
export type Verdict = 'ascend' | 'settle' | 'stop';

export interface ProbeSample {
  connections: number;
  /** 这段窗口内的平均速度（字节/秒）。 */
  bytesPerSecond: number;
}

/** 判定是否值得再往上爬：速度至少提升这个比例才算数。 */
export const IMPROVE_RATIO = 1.25;

/**
 * 根据前后两档速度判定下一步。
 *
 * - 速度提升 >= IMPROVE_RATIO：继续爬（ascend）
 * - 提升不明显：停在上一档（settle）——上一档才是最优
 * - 速度反而下降超过 20%：更激进地回退（stop，表示回退到上一档并放弃继续爬）
 */
export function judge(previous: ProbeSample, current: ProbeSample): Verdict {
  if (previous.bytesPerSecond <= 0) {
    // 上一档没量到数据，无法比较；继续试下一档。
    return 'ascend';
  }
  const ratio = current.bytesPerSecond / previous.bytesPerSecond;
  if (ratio >= IMPROVE_RATIO) return 'ascend';
  if (ratio < 0.8) return 'stop';
  return 'settle';
}

export interface AdaptivePlan {
  /** 每一档要用的连接数，按顺序依次尝试。 */
  steps: number[];
  /** 是否允许爬升（服务端不支持 Range 时不允许）。 */
  enabled: boolean;
}

/**
 * 生成爬升计划。
 *
 * 不做无限细分：最多 3 档（1/4 → 1/2 → 全量），因为每多一档就多一次重启与断链，
 * 对风控不友好，且实际收益递减很明显。
 */
export function planFor(target: number, supportsRange: boolean): AdaptivePlan {
  const capped = Math.max(1, Math.trunc(target));
  if (!supportsRange || capped <= 1) {
    return { steps: [capped], enabled: false };
  }
  const steps: number[] = [];
  let current = initialConnections(capped);
  while (current < capped && steps.length < 3) {
    if (!steps.includes(current)) steps.push(current);
    current = Math.min(capped, current * 2);
  }
  if (steps.length === 0 || steps[steps.length - 1] !== capped) steps.push(capped);
  // 只有一档时没有可比的，等于不做自适应。
  return { steps, enabled: steps.length > 1 };
}

export interface AdaptiveState {
  /** 计划里的下标。 */
  index: number;
  /** 上一档的采样，用于比较；null 表示还在第一档。 */
  previous: ProbeSample | null;
  /** 已经确定的最优连接数；null 表示还没定。 */
  settled: number | null;
  /** 是否已结束探察。 */
  done: boolean;
}

export function startAdaptive(plan: AdaptivePlan): AdaptiveState {
  return {
    index: 0,
    previous: null,
    settled: plan.enabled ? null : plan.steps[0] ?? 1,
    done: !plan.enabled
  };
}

export interface AdaptiveDecision {
  /** 下一步用多少连接；done 为 true 时表示这是最终值。 */
  connections: number;
  /** 是否需要重启一次下载以换档。 */
  restart: boolean;
  state: AdaptiveState;
}

/**
 * 提交一档的采样结果，得到下一步决策。
 *
 * 注意 `restart` 只表示「要用不同连接数再跑一次」；
 * 调用方负责用 `.part` 续传，避免重下。
 */
export function advance(
  plan: AdaptivePlan,
  state: AdaptiveState,
  sample: ProbeSample
): AdaptiveDecision {
  if (!plan.enabled || state.done) {
    return { connections: state.settled ?? sample.connections, restart: false, state };
  }

  const previous = state.previous;
  // 第一档没有对照，只能往上爬。
  const verdict: Verdict = previous ? judge(previous, sample) : 'ascend';

  if (verdict === 'ascend') {
    const nextIndex = state.index + 1;
    if (nextIndex >= plan.steps.length) {
      // 已经到顶，用它作为最终值。
      return {
        connections: plan.steps[state.index],
        restart: false,
        state: { ...state, settled: plan.steps[state.index], previous: sample, done: true }
      };
    }
    return {
      connections: plan.steps[nextIndex],
      restart: true,
      state: { ...state, index: nextIndex, previous: sample, settled: null }
    };
  }

  // settle 与 stop 都回到上一档：那一档的速度更好或与当前相当，
  // 但连接数更少，对平台风控更友好。
  const best = previous?.connections ?? sample.connections;
  return {
    connections: best,
    restart: best !== sample.connections,
    state: { ...state, settled: best, done: true }
  };
}
