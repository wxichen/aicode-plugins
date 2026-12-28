/**
 * 桌宠行为状态机。
 *
 * 所有状态迁移集中在这里，页面与插件进程都只通过 `transition` 改状态，
 * 避免像旧实现那样把「睡觉时不能被点醒」「工作中不能被随机动作打断」
 * 这类规则散落在十几个 handler 里、互相打架。
 *
 * 纯函数：不碰 DOM、不碰宿主，可直接单测。
 */

export type PetPhase =
  | 'boot'
  | 'idle'
  | 'turn'
  | 'random'
  | 'move'
  | 'click'
  | 'drag'
  | 'fly'
  | 'sleep'
  | 'sleepEnter'
  | 'sleepExit'
  | 'thinking'
  | 'working'
  | 'result'
  | 'waiting'
  | 'success'
  | 'error'
  | 'speak';

export type PetEvent =
  | { type: 'ready' }
  | { type: 'clipEnd' }
  | { type: 'tap' }
  | { type: 'dragStart' }
  | { type: 'dragEnd'; settled: boolean }
  | { type: 'fly' }
  | { type: 'land' }
  | { type: 'sleep' }
  | { type: 'wake' }
  | { type: 'runStarted' }
  | { type: 'toolStarted' }
  | { type: 'toolFinished' }
  | { type: 'toolError' }
  | { type: 'resume'; sleeping: boolean; active: boolean; tools: number }
  | { type: 'runFinished'; status: 'success' | 'error' | 'cancelled' }
  | { type: 'notice'; phase: 'result' | 'waiting' }
  | { type: 'say' }
  | { type: 'idleTick' };

export interface PetMachine {
  phase: PetPhase;
  /** 当前进入 phase 的时间戳，用于最短驻留与看门狗。 */
  since: number;
  /** 本次是第几次运行；runId 变化后旧事件一律丢弃。 */
  runId: number;
  /** 正在执行的工具数。 */
  tools: number;
  /** 拖拽中禁止任何自动切换。 */
  frozen: boolean;
}

export const INITIAL: PetMachine = {
  phase: 'boot',
  since: 0,
  runId: 0,
  tools: 0,
  frozen: false
};

/** 工作态：这些阶段由 AI 运行驱动，不能被空闲随机动作抢占。 */
const WORK_PHASES: PetPhase[] = ['thinking', 'working', 'result', 'waiting'];
/** 一次性的收尾阶段：播完 clipEnd 就回 idle。 */
const ONESHOT_PHASES: PetPhase[] = ['click', 'success', 'error', 'turn', 'sleepExit', 'speak'];
/** 睡眠相关阶段：只有睡眠事件能离开。 */
const SLEEP_PHASES: PetPhase[] = ['sleep', 'sleepEnter'];

export function isWorking(machine: PetMachine): boolean {
  return WORK_PHASES.includes(machine.phase);
}

export function isSleeping(machine: PetMachine): boolean {
  return SLEEP_PHASES.includes(machine.phase);
}

export function isBusy(machine: PetMachine): boolean {
  return machine.frozen || machine.phase === 'drag' || machine.phase === 'fly';
}

/** 该阶段是否应当播放循环动画。 */
export function isLooping(phase: PetPhase): boolean {
  // 随机动作是一次性的：播完 clipEnd 回 idle，才会重新进入下一轮随机；
  // 若当成循环，每次抽到的动作会永远循环下去，看起来就是「待机总同一个动作」。
  return ['idle', 'drag', 'sleep', 'thinking', 'working', 'waiting'].includes(phase);
}

function enter(machine: PetMachine, phase: PetPhase, now: number): PetMachine {
  return { ...machine, phase, since: now };
}

/**
 * 计算迁移结果。返回 `null` 表示忽略该事件（当前阶段不允许）。
 *
 * `now` 由调用方注入，便于测试。
 */
export function transition(machine: PetMachine, event: PetEvent, now: number): PetMachine | null {
  const { phase } = machine;

  // 拖拽期间除了拖拽本身的结束事件，其它一律排队丢弃。
  if (machine.frozen && phase === 'drag' && event.type !== 'dragEnd') return null;

  switch (event.type) {
    case 'ready':
      return phase === 'boot' ? enter(machine, 'idle', now) : null;

    case 'dragStart':
      // 飞行中按住 = 接住：允许直接回到拖拽，否则一旦 fly 没落地就永久卡死。
      return { ...enter(machine, 'drag', now), frozen: true };

    case 'dragEnd':
      if (phase !== 'drag') return null;
      if (event.settled) return { ...enter(machine, 'idle', now), frozen: false };
      return { ...enter(machine, 'fly', now), frozen: true };

    case 'fly':
      return phase === 'drag' ? enter(machine, 'fly', now) : null;

    case 'land':
      if (phase !== 'fly') return null;
      return { ...enter(machine, 'random', now), frozen: false };

    case 'tap': {
      if (isSleeping(machine) || isBusy(machine)) return null;
      // 工作中点击只回应动作，不改变工作阶段的归属。
      return enter(machine, 'click', now);
    }

    case 'sleep': {
      if (isSleeping(machine) || isBusy(machine)) return null;
      return enter(machine, 'sleepEnter', now);
    }

    case 'wake': {
      if (!isSleeping(machine)) return null;
      return enter(machine, 'sleepExit', now);
    }

    case 'resume': {
      const target = event.sleeping ? 'sleep' : !event.active ? 'idle' : event.tools ? 'working' : 'thinking';
      return { ...enter(machine, target, now), tools: event.active ? event.tools : 0 };
    }

    case 'toolError':
      return isSleeping(machine) ? null : enter(machine, 'error', now);

    case 'runStarted': {
      if (isSleeping(machine)) return null;
      return {
        ...enter(machine, 'thinking', now),
        // runId 只在一轮结束时递增：它标识「本轮的完成事件是否已过期」，
        // 开始时就加会让正常的一轮开始时也误伤上一轮的收尾动画。
        tools: 0
      };
    }

    case 'toolStarted': {
      if (isSleeping(machine) || isBusy(machine)) return null;
      return { ...enter(machine, 'working', now), tools: machine.tools + 1 };
    }

    case 'toolFinished': {
      if (isSleeping(machine)) return null;
      return { ...machine, tools: Math.max(0, machine.tools - 1) };
    }

    case 'notice': {
      if (isSleeping(machine)) return null;
      return enter(machine, event.phase, now);
    }

    case 'runFinished': {
      if (isSleeping(machine)) {
        return { ...machine, runId: machine.runId + 1, tools: 0 };
      }
      const next: PetPhase =
        event.status === 'success' ? 'success' : event.status === 'cancelled' ? 'idle' : 'error';
      return { ...enter(machine, next, now), runId: machine.runId + 1, tools: 0 };
    }

    case 'say': {
      if (isSleeping(machine) || isBusy(machine)) return null;
      return enter(machine, 'speak', now);
    }

    case 'idleTick': {
      // 只有真正闲着的阶段才会被空闲计时器推进。
      if (phase !== 'idle') return null;
      return enter(machine, 'random', now);
    }

    case 'clipEnd': {
      if (phase === 'sleepEnter') return enter(machine, 'sleep', now);
      if (phase === 'success' || phase === 'error') return enter(machine, 'idle', now);
      if (isWorking(machine)) {
        // 工具都结束了但还在 result/waiting，就退回 idle 等下一轮。
        return machine.tools === 0 ? enter(machine, 'idle', now) : null;
      }
      if (ONESHOT_PHASES.includes(phase)) {
        return enter(machine, 'idle', now);
      }
      if (phase === 'random' || phase === 'move' || phase === 'turn') {
        return enter(machine, 'idle', now);
      }
      return null;
    }

    default:
      return null;
  }
}

/** 当前阶段对应的素材分类，未指定时返回 null 表示沿用当前动画。 */
export function categoryOf(phase: PetPhase): 'idle' | 'turn' | 'drag' | 'click' | 'move' | 'random' | null {
  switch (phase) {
    case 'idle':
      return 'idle';
    case 'turn':
      return 'turn';
    case 'drag':
    case 'fly':
      return 'drag';
    case 'click':
      return 'click';
    case 'random':
    case 'speak':
    case 'success':
    case 'error':
      return 'random';
    case 'move':
      return 'move';
    default:
      return null;
  }
}
