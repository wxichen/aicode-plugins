/**
 * 左滑手势的判定。
 *
 * 抽成纯函数是因为这里有两个容易搞错的地方：
 * 一是必须区分「横向滑动」和「纵向滚动」，否则上下滚列表会误触删除；
 * 二是滑动之后不能把手势再当成一次点击，否则左滑会把文件夹打开。
 */

/** 判定为横向滑动的最小位移（CSS 像素）。 */
export const SWIPE_THRESHOLD = 30;

export type SwipeDirection = 'left' | 'right' | 'none';

/**
 * 根据一次触摸的位移判断方向。
 *
 * 只有当水平位移超过阈值、且明显大于垂直位移时才算滑动。
 */
export function swipeDirection(dx: number, dy: number): SwipeDirection {
  if (Math.abs(dx) < SWIPE_THRESHOLD) return 'none';
  if (Math.abs(dx) <= Math.abs(dy)) return 'none';
  return dx < 0 ? 'left' : 'right';
}

export interface SwipeState {
  /** 当前处于展开态的条目键；null 表示都收起。 */
  swiped: string | null;
}

/** 滑动结束后的新状态：左滑展开自己，右滑收起自己，其它不动。 */
export function applySwipe(state: SwipeState, key: string, direction: SwipeDirection): SwipeState {
  if (direction === 'left') return { swiped: key };
  if (direction === 'right' && state.swiped === key) return { swiped: null };
  return state;
}
