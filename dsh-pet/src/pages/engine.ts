/**
 * 双缓冲动画引擎。
 *
 * 关键约束来自真机实测与各移植版的踩坑记录：
 * 1. 复用 <video> 换源时必须把 currentTime 拨回 0，否则新片一开播就到尾，
 *    ended 提前触发、动作被腰斩（gqpG10 的真机日志记录过这个 bug）。
 * 2. requestVideoFrameCallback 在部分 WebView 存在但永不回调，必须用 canplay
 *    加超时兜底，不能只等 rVFC。
 * 3. 切换用两个 video 元素交替，新片就绪后才交换可见层，避免黑场。
 * 4. 画面用 canvas 逐帧绘制，不把 <video> 直接叠在窗口上：透明浮层里原生
 *    媒体控件与合成行为都不可控。
 */

export type VideoFactory = () => HTMLVideoElement;

export interface ClipSource {
  /** 素材名，用于日志与去重。 */
  name: string;
  /** 可直接赋给 video.src 的地址。 */
  url: string;
  /** 是否循环播放。 */
  loop: boolean;
  /** 画面含文字，朝左时不镜像。 */
  noMirror?: boolean;
}

export interface EngineHooks {
  /** 一次性动画播到结尾。参数为素材名。 */
  onEnded?: (name: string) => void;
  /** 加载失败（解码错误、源不可用）。 */
  onError?: (name: string, reason: string) => void;
}

interface Layer {
  video: HTMLVideoElement;
  name: string;
  ready: boolean;
  loop: boolean;
}

const READY_TIMEOUT_MS = 4000;
/** 允许比素材时长更晚一点判定“真的结束”，吸收编码与时钟误差。 */
const END_SLACK_SEC = 0.25;

function createVideo(): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  // 内联属性兜底：部分 WebView 只认 attribute 不认 property。
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.style.position = 'fixed';
  video.style.left = '-4000px';
  video.style.top = '-4000px';
  video.style.width = '4px';
  video.style.height = '4px';
  video.style.opacity = '0';
  video.style.pointerEvents = 'none';
  return video;
}

/**
 * 等待画面可绘制。
 * 优先 canplay（实测可靠）；rVFC 只作为附加加速，绝不单独依赖。
 */
function waitReady(video: HTMLVideoElement, timeoutMs = READY_TIMEOUT_MS): Promise<boolean> {
  if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };
    const onReady = (): void => finish(true);
    const onError = (): void => finish(false);
    const timer = window.setTimeout(() => finish(video.readyState >= 2 && video.videoWidth > 0), timeoutMs);
    function cleanup(): void {
      window.clearTimeout(timer);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('error', onError);
    }
    video.addEventListener('canplay', onReady);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('error', onError);
    // 某些内核在 readyState 已够时不再补发事件。
    if (video.readyState >= 2 && video.videoWidth > 0) finish(true);
  });
}

export class AnimationEngine {
  private layers: Layer[] = [];
  private front = 0;
  private current: ClipSource | null = null;
  /** 镜像方向：-1 表示朝左。 */
  private mirror = false;
  private disposed = false;
  private hooks: EngineHooks;
  private seq = 0;
  private watchdog = 0;

  constructor(page: HTMLElement, hooks: EngineHooks = {}) {
    this.hooks = hooks;
    this.layers = [
      { video: createVideo(), name: '', ready: false, loop: true },
      { video: createVideo(), name: '', ready: false, loop: true }
    ];
    for (const layer of this.layers) {
      page.appendChild(layer.video);
      layer.video.addEventListener('ended', () => this.handleEnded(layer));
    }
  }

  get currentName(): string {
    return this.current?.name ?? '';
  }

  get currentSource(): ClipSource | null {
    return this.current;
  }

  get isMirrored(): boolean {
    return this.mirror;
  }

  /** 朝左/朝右。含文字的动画不镜像，由调用方通过 noMirror 决定。 */
  setFacing(mirror: boolean): void {
    this.mirror = mirror;
  }

  /**
   * 加载并播放。相同素材且已在播时直接复用，避免无谓重载。
   * `force` 为 true 时即使同名也重新开始。
   */
  async play(source: ClipSource, force = false): Promise<boolean> {
    if (this.disposed) return false;
    if (!force && this.current?.name === source.name && !this.layers[this.front].video.ended) {
      return true;
    }
    const seq = ++this.seq;

    const back = this.layers[1 - this.front];
    // 换源前先清掉上一次的监听状态，避免旧 ended 串到新片。
    back.name = source.name;
    back.loop = source.loop;
    back.ready = false;

    const video = back.video;
    video.loop = source.loop;
    video.muted = true;
    if (video.src !== source.url) {
      video.src = source.url;
      video.load();
    }
    // 复用元素必须回到片头，否则会“一播就到尾”。
    try {
      video.currentTime = 0;
    } catch {
      // 未完成加载时设置会抛错，canplay 后再补一次。
    }

    const ok = await waitReady(video);
    if (this.disposed || seq !== this.seq) return false;
    if (!ok) {
      this.hooks.onError?.(source.name, '素材加载失败');
      return false;
    }

    try {
      video.currentTime = 0;
      video.play().catch(() => {
        // 被系统拒绝时保持旧画面，不算致命错误。
      });
    } catch {
      return false;
    }

    // 交换可见层；旧层延迟暂停，避免交换瞬间闪白。
    const previous = this.front;
    this.front = 1 - this.front;
    this.current = source;
    back.ready = true;
    if (previous !== this.front) {
      const old = this.layers[previous];
      window.setTimeout(() => {
        if (!this.disposed && old !== this.layers[this.front]) {
          try {
            old.video.pause();
          } catch {
            // 忽略：元素可能已被销毁。
          }
        }
      }, 120);
    }
    this.armWatchdog(video, source);
    return true;
  }

  /** 当前可见 video，供 canvas 绘制。 */
  activeVideo(): HTMLVideoElement | null {
    const layer = this.layers[this.front];
    return layer.video.readyState >= 2 && layer.video.videoWidth > 0 ? layer.video : null;
  }

  private armWatchdog(video: HTMLVideoElement, source: ClipSource): void {
    window.clearTimeout(this.watchdog);
    if (source.loop) return;
    const duration = Number.isFinite(video.duration) && video.duration > 0.2 ? video.duration : 10;
    // ended 没触发时的兜底：按素材实际时长再多给 2 秒。
    this.watchdog = window.setTimeout(() => {
      if (this.disposed) return;
      if (this.current?.name !== source.name) return;
      this.hooks.onEnded?.(source.name);
    }, duration * 1000 + 2000);
  }

  private handleEnded(layer: Layer): void {
    if (this.disposed) return;
    // 只认当前可见层的事件；旧层的迟到 ended 一律忽略。
    if (layer !== this.layers[this.front]) return;
    if (!this.current || layer.name !== this.current.name) return;
    if (this.current.loop) return;

    const video = layer.video;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const currentTime = video.currentTime;
    // 距片尾还差得远就判结束，说明是复用元素没归零导致提前 ended，忽略。
    if (!video.ended && duration > 0.2 && currentTime < duration - END_SLACK_SEC) return;

    window.clearTimeout(this.watchdog);
    this.hooks.onEnded?.(this.current.name);
  }

  /**
   * 预加载下一段到空闲层，切换时只做交换。
   * 失败不影响当前播放。
   */
  async preload(source: ClipSource): Promise<void> {
    if (this.disposed) return;
    const back = this.layers[1 - this.front];
    if (back.name === source.name && back.ready) return;
    try {
      const ok = await waitReady(back.video, 1500);
      if (!ok) {
        back.video.src = source.url;
        back.video.load();
        back.name = source.name;
      }
    } catch {
      // 预加载失败交给正式播放时重试。
    }
  }

  pause(): void {
    try {
      this.layers[this.front].video.pause();
    } catch {
      // 忽略。
    }
  }

  resume(): void {
    if (this.disposed) return;
    try {
      void this.layers[this.front].video.play().catch(() => {});
    } catch {
      // 忽略。
    }
  }

  /** 页面切到后台时彻底停解码，回来再恢复。 */
  setSuspended(suspended: boolean): void {
    if (suspended) {
      this.pause();
      return;
    }
    this.resume();
  }

  dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.watchdog);
    for (const layer of this.layers) {
      try {
        layer.video.pause();
        layer.video.removeAttribute('src');
        layer.video.load();
      } catch {
        // 忽略。
      }
      layer.video.remove();
    }
    this.layers = [];
  }
}
