/**
 * 动画引擎：按素材名常驻 video 的缓存池。
 *
 * 关键设计来自真机实测与各移植版的踩坑记录：
 *
 * 1. **每个素材保留自己的 <video>**。
 *    早先用两只元素轮换，超过两段的动作每次切换都要换源重新解码，
 *    表现为「第一次播某个动作要等」。现在按素材名缓存元素，用过一次就常驻，
 *    再次播放是零等待（只要还在缓存里）。
 *
 * 2. **复用元素必须把 currentTime 拨回 0**，否则新片一开播就到尾，
 *    ended 提前触发、动作被腰斩。
 *
 * 3. **requestVideoFrameCallback 在部分 WebView 存在但永不回调**，
 *    所以只等 canplay，并用超时兜底。
 *
 * 4. **画面用 canvas 逐帧绘制**，不把 <video> 叠在窗口上：
 *    透明浮层里原生媒体控件与合成行为都不可控。
 *
 * 5. **缓存有上限**（LRU），超出后释放最久未用的元素，
 *    避免把 106 段动画全部驻留内存。
 */

export interface ClipSource {
  /** 素材名，用作缓存键。 */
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

interface CacheEntry {
  video: HTMLVideoElement;
  name: string;
  url: string;
  loop: boolean;
  /** 最近一次被使用的时间，用于 LRU 淘汰。 */
  usedAt: number;
  ready: boolean;
}

const READY_TIMEOUT_MS = 4000;
/** 允许比素材时长更晚一点判定「真的结束」，吸收编码与时钟误差。 */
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
    if (video.readyState >= 2 && video.videoWidth > 0) finish(true);
  });
}

export class AnimationEngine {
  private page: HTMLElement;
  private cache = new Map<string, CacheEntry>();
  private current: ClipSource | null = null;
  private visible: CacheEntry | null = null;
  private mirror = false;
  private disposed = false;
  private hooks: EngineHooks;
  private seq = 0;
  private watchdog = 0;
  private preloadSeq = 0;
  private generation = 0;
  private limit = 8;
  private suspended = false;
  private speed = 1;

  setSpeed(rate: number) {
    this.speed = rate;
    if (this.visible && this.current) {
      this.visible.video.playbackRate = rate;
      this.armWatchdog(this.visible.video, this.current);
    }
  }

  trim() {
    for(const entry of this.cache.values()) if(entry!==this.visible && entry.ready)this.dropEntry(entry.name);
  }

  setCacheLimit(limit: number): void {
    this.limit = limit;
    this.evictIfNeeded(this.currentName);
  }

  clearRole(): void {
    this.generation++;
    this.seq++;
    this.preloadSeq++;
    window.clearTimeout(this.watchdog);
    this.visible = null;
    this.current = null;
    for (const name of this.cachedNames) this.dropEntry(name);
  }

  constructor(page: HTMLElement, hooks: EngineHooks = {}) {
    this.page = page;
    this.hooks = hooks;
  }

  get currentName(): string {
    return this.current?.name ?? '';
  }

  get isMirrored(): boolean {
    return this.mirror;
  }

  /** 已缓存的动作名，用于调试与日志。 */
  get cachedNames(): string[] {
    return [...this.cache.keys()];
  }

  setFacing(mirror: boolean): void {
    this.mirror = mirror;
  }

  /** 取或创建某个素材的缓存元素。 */
  private entryFor(source: ClipSource): CacheEntry {
    const existing = this.cache.get(source.name);
    if (existing && existing.url === source.url) {
      existing.usedAt = Date.now();
      existing.loop = source.loop;
      return existing;
    }

    // 素材地址变了（重新下载过），旧元素作废。
    if (existing) this.dropEntry(source.name);

    const video = createVideo();
    this.page.appendChild(video);
    const entry: CacheEntry = {
      video,
      name: source.name,
      url: source.url,
      loop: source.loop,
      usedAt: Date.now(),
      ready: false
    };
    video.addEventListener('ended', () => this.handleEnded(entry));
    this.cache.set(source.name, entry);
    this.evictIfNeeded(source.name);
    return entry;
  }

  /** LRU 淘汰：保留当前正在播的元素，其余按最久未用释放。 */
  private evictIfNeeded(keep: string): void {
    if (this.cache.size <= this.limit) return;
    const candidates = [...this.cache.values()]
      .filter((entry) => entry.name !== keep && entry !== this.visible)
      .sort((a, b) => a.usedAt - b.usedAt);
    let overflow = this.cache.size - this.limit;
    for (const entry of candidates) {
      if (overflow <= 0) break;
      this.dropEntry(entry.name);
      overflow -= 1;
    }
  }

  release(name: string): void {
    if (this.current?.name === name) {
      window.clearTimeout(this.watchdog);
      this.current = null;
      this.visible = null;
    }
    this.dropEntry(name);
  }

  private dropEntry(name: string): void {
    const entry = this.cache.get(name);
    if (!entry) return;
    this.cache.delete(name);
    try {
      entry.video.pause();
      entry.video.removeAttribute('src');
      entry.video.load();
    } catch {
      // 忽略：元素可能已被移除。
    }
    entry.video.remove();
  }

  /**
   * 加载并播放。素材已缓存且就绪时是同步级别的快（无需重新解码）。
   * `force` 为 true 时即使同名也从头开始。
   */
  async play(source: ClipSource, force = false): Promise<boolean> {
    if (this.disposed || this.suspended) return false;
    const seq = ++this.seq;
    const currentEntry = this.current ? this.cache.get(this.current.name) : null;
    if (!force && this.current?.name === source.name && this.current.loop === source.loop && currentEntry && !currentEntry.video.paused && !currentEntry.video.ended) {
      return true;
    }
    const entry = this.entryFor(source);

    if (!entry.ready) {
      // 首次加载：设置源并等待可播放。
      const video = entry.video;
      video.loop = source.loop;
      video.muted = true;
      if (video.src !== source.url) {
        video.src = source.url;
        video.load();
      }
      try {
        video.currentTime = 0;
      } catch {
        // 未完成加载时设置会抛错，canplay 后再补一次。
      }
      const ok = await waitReady(video);
      if (this.disposed || seq !== this.seq || this.cache.get(source.name) !== entry) return false;
      if (!ok) {
        this.dropEntry(source.name);
        this.hooks.onError?.(source.name, '素材加载失败');
        return false;
      }
      entry.ready = true;
    }

    if (this.disposed || seq !== this.seq) return false;

    const video = entry.video;
    video.loop = source.loop;
    video.muted = true;
    // 复用元素必须回到片头，否则会「一播就到尾」。
    try {
      video.currentTime = 0;
    } catch {
      // 忽略。
    }

    try {
      video.playbackRate=this.speed;
      await video.play();
      if (this.disposed || seq !== this.seq || this.cache.get(source.name) !== entry) {
        if (entry !== this.visible) video.pause();
        return false;
      }
    } catch {
      return false;
    }

    // 旧的可见元素延迟暂停，避免交换瞬间闪白；但元素本身保留在缓存里。
    const previous = this.visible;
    this.visible = entry;
    this.current = source;
    if (previous && previous !== entry) {
      window.setTimeout(() => {
        if (this.disposed) return;
        if (previous === this.visible) return;
        try {
          previous.video.pause();
        } catch {
          // 忽略。
        }
      }, 120);
    }

    this.armWatchdog(video, source);
    return true;
  }

  /** 当前可见 video，供 canvas 绘制。 */
  activeVideo(): HTMLVideoElement | null {
    const entry = this.visible;
    if (!entry) return null;
    return entry.video.readyState >= 2 && entry.video.videoWidth > 0 ? entry.video : null;
  }

  /**
   * 预加载到缓存：把素材读进它自己的 video 并等到可播放。
   * 之后正式播放时无需再解码，切过去几乎无延迟。
   */
  async preload(source: ClipSource): Promise<void> {
    if (this.disposed || this.cache.has(source.name)) return;
    const seq = ++this.preloadSeq;
    const entry = this.entryFor(source);
    if (entry.ready) return;
    const video = entry.video;
    video.loop = source.loop;
    video.muted = true;
    if (video.src !== source.url) {
      video.src = source.url;
      video.load();
    }
    const ok = await waitReady(video, 6000);
    if (this.disposed || seq !== this.preloadSeq || entry === this.visible || entry.ready) return;
    if (!ok) {
      this.dropEntry(source.name);
      return;
    }
    entry.ready = true;
    // 预加载的元素停在片头，等真正播放时再 play。
    try {
      video.pause();
      video.currentTime = 0;
    } catch {
      // 忽略。
    }
  }

  /** 批量预热；串行避免同时解码太多把 CPU 打满。 */
  async preloadMany(sources: ClipSource[]): Promise<void> {
    const generation = this.generation;
    for (const source of sources) {
      if (this.disposed || this.suspended || generation !== this.generation) return;
      try {
        await this.preload(source);
      } catch {
        // 单个失败不影响其它。
      }
    }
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
    }, Math.max(0,duration-video.currentTime) * 1000 / this.speed + 2000);
  }

  private handleEnded(entry: CacheEntry): void {
    if (this.disposed) return;
    // 只认当前可见的那一个；其它元素的迟到 ended 一律忽略。
    if (entry !== this.visible) return;
    if (!this.current || entry.name !== this.current.name) return;
    if (this.current.loop) return;

    const video = entry.video;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const currentTime = video.currentTime;
    // 距片尾还差得远就判结束，说明是复用元素没归零导致提前 ended，忽略。
    if (!video.ended && duration > 0.2 && currentTime < duration - END_SLACK_SEC) return;

    window.clearTimeout(this.watchdog);
    this.hooks.onEnded?.(this.current.name);
  }

  pause(): void {
    try {
      this.visible?.video.pause();
    } catch {
      // 忽略。
    }
  }

  resume(): void {
    if (this.disposed) return;
    try {
      void this.visible?.video.play().catch(() => {});
    } catch {
      // 忽略。
    }
  }

  /** 页面切到后台时彻底停解码，回来再恢复。 */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) {
      this.seq++;
      window.clearTimeout(this.watchdog);
      for (const entry of this.cache.values()) entry.video.pause();
    } else if (this.visible && this.current) {
      this.resume();
      this.armWatchdog(this.visible.video, this.current);
    }
  }

  dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.watchdog);
    for (const name of [...this.cache.keys()]) this.dropEntry(name);
    this.visible = null;
    this.current = null;
  }
}
