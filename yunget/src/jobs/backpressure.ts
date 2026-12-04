/**
 * 按账号的并发背压。
 *
 * 同一个人可能有多个任务同时在跑，但平台算的是「这个账号的总并发」，
 * 不是「每个任务多少并发」。所以两个任务各开 16 条，对该账号就是 32 条——
 * 这正好是触发风控的典型场景。
 *
 * 这里的做法是把「总并发」当成预算：同一账号的所有活动任务共享一份上限，
 * 启动新任务前先扣掉已占用的部分，扣不够就不启动（排队），
 * 而不是让所有任务都按满并发冲上去。
 *
 * 纯逻辑，不碰 IO，便于单测。
 */

export interface RunningTask {
  jobId: string;
  /** 背压分组：同一账号归一组。 */
  group: string;
  /** 该任务当前申请到的连接数。 */
  connections: number;
}

export interface AdmissionRequest {
  /** 本任务期望的连接数（已按平台上限截过）。 */
  desired: number;
  /** 该账号的总预算。 */
  budget: number;
  /** 同组已在跑的任务。 */
  running: RunningTask[];
  /** 本任务所属的背压分组（通常是平台名）。 */
  group: string;
}

export interface Admission {
  /** 实际分配到的连接数；0 表示预算不足，应排队。 */
  granted: number;
  /** 排队原因，供界面与日志说明。 */
  reason: string;
}

/** 同组已占用的连接数。 */
export function usedConnections(running: RunningTask[], group: string): number {
  return running
    .filter((task) => task.group === group)
    .reduce((sum, task) => sum + task.connections, 0);
}

/**
 * 决定能给这个任务多少条连接。
 *
 * 两种取舍：
 * - 剩余预算够就按期望值给；
 * - 不够时**不给部分连接**，直接排队。
 *   给部分连接会让「4 条也能跑」的任务和「需要 16 条」的任务混在一起，
 *   速度不可预测；排队等前面的任务结束反而更好解释。
 */
export function admit(request: AdmissionRequest): Admission {
  if (request.desired <= 0) {
    return { granted: 0, reason: '并发数为 0，不启动' };
  }
  const used = usedConnections(request.running, request.group);
  const available = request.budget - used;
  if (available >= request.desired) {
    return { granted: request.desired, reason: '' };
  }
  return {
    granted: 0,
    reason:
      available <= 0
        ? `该账号已用满 ${request.budget} 条并发，排队等待`
        : `该账号只剩 ${available} 条，不够本次需要的 ${request.desired} 条，排队等待`
  };
}

/**
 * 同组任务同时跑太多会互相拖慢，也需要上限。
 *
 * 选 3 的依据：平台对「同时连几个任务」通常没硬限制，但连接数总量有；
 * 3 个任务已经能覆盖大多数批量下载场景，再多收益递减且难以观察。
 */
export const MAX_TASKS_PER_GROUP = 3;

/** 还能不能再加一个任务进这个组。 */
export function canAddTask(running: RunningTask[], group: string): boolean {
  return running.filter((task) => task.group === group).length < MAX_TASKS_PER_GROUP;
}

/**
 * 一组任务的总并发预算。
 *
 * 不能简单用「单任务上限 × 任务数」，因为平台限制的是总量。
 * 这里直接取平台安全上限（例如百度 4、夸克 32）作为该账号的总预算。
 */
export function groupBudget(platformCap: number, engineCap: number): number {
  // 引擎能力可能比平台上限低（aria2 16 < 夸克 32），取较小者。
  return Math.max(1, Math.min(platformCap, engineCap));
}

/**
 * 多个任务分享同一份预算时的均分建议。
 *
 * 不给「后来者插队」的语义：先到先服务，新任务只能拿剩下的。
 * 这样行为可预测，不会出现「下到一半被新任务抢走带宽」。
 */
export function suggestShare(budget: number, taskCount: number): number {
  if (taskCount <= 0) return budget;
  return Math.max(1, Math.floor(budget / taskCount));
}
