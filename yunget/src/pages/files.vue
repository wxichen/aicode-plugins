<template>
  <div class="page">
    <header>
      <svg class="page-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2.5 6a2 2 0 0 1 2-2H9l3 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2zM3 10h18" />
      </svg>
      <h1>网盘文件</h1>
      <p class="sub">{{ subtitle }}</p>
      <span role="status" class="badge" :class="badgeClass">{{ badgeText }}</span>
    </header>

    <section class="grid">
      <div class="card"><span class="k">当前平台</span><span class="v">{{ platformName }}</span></div>
      <div class="card"><span class="k">当前目录</span><span class="v path">{{ currentPath || '根目录' }}</span></div>
      <div class="card"><span class="k">条目</span><span class="v">{{ files.length }}</span></div>
      <div class="card"><span class="k">下载中</span><span class="v">{{ activeJobs }}</span></div>
    </section>

    <section class="tabs">
      <button class="tab" :disabled="busy" :aria-pressed="tab === 'drive'" :class="{ active: tab === 'drive' }" @click="switchTab('drive')">个人网盘</button>
      <button class="tab" :disabled="busy" :aria-pressed="tab === 'share'" :class="{ active: tab === 'share' }" @click="switchTab('share')">分享链接</button>
      <button class="tab" :disabled="busy" :aria-pressed="tab === 'jobs'" :class="{ active: tab === 'jobs' }" @click="switchTab('jobs')">下载任务</button>
    </section>

    <section v-if="tab !== 'jobs'" class="platform-grid">
      <button
        v-for="item in platforms"
        :key="item.platform"
        class="btn"
        :class="{ connected: item.loggedIn }"
        :aria-pressed="item.platform === platform"
        :disabled="busy"
        @click="switchPlatform(item.platform)"
      >
        <span>{{ item.name }}</span><span class="platform-status">{{ item.loggedIn ? '已登录' : '未登录' }}</span>
      </button>
    </section>

    <p v-if="errorLine" role="alert" class="hint err">{{ errorLine }}</p>

    <section v-if="clipHint" class="card-block clip-hint">
      <div class="row" style="margin: 0">
        <div class="file-main">
          <span class="file-name">剪贴板里有{{ clipHint.platformName }}分享链接</span>
          <span class="file-meta">{{ clipHint.url }}</span>
        </div>
        <button class="mini" :disabled="busy" @click="useClipboardLink">用这个链接</button>
        <button class="mini" :disabled="busy" @click="dismissClipHint">忽略</button>
      </div>
    </section>

    <section v-if="tab === 'share'" class="card-block">
      <h2>解析分享</h2>
      <div class="field">
        <label>分享链接（可带「提取码: xxxx」）</label>
        <input v-model="linkInput" class="text-input" type="text" placeholder="https://pan.quark.cn/s/xxxx 提取码: abcd" />
      </div>
      <div class="field">
        <label>提取码（链接里没有时填这里）</label>
        <input v-model="passwordInput" class="text-input" type="text" placeholder="可选" />
      </div>
      <section class="actions" style="margin: 10px 0 0">
        <button class="btn primary" :disabled="busy" @click="resolveShare">解析并列文件</button>
        <button class="mini" :disabled="busy" @click="readClipboard(false)">读剪贴板</button>
      </section>
    </section>

    <section v-if="tab !== 'jobs'" class="card-block">
      <div class="row" style="margin: 0 0 12px">
        <button v-if="parentId" class="mini" :disabled="busy" @click="goUp">上一级</button>
        <input v-if="tab === 'drive'" v-model="keywordInput" class="text-input" style="flex: 1 1 140px" type="text" placeholder="搜索文件名" />
        <button v-if="tab === 'drive'" class="mini" :disabled="busy" @click="load">搜索 / 刷新</button>
      </div>

      <div v-if="tab === 'drive' && ops.mkdir && !shareContext" class="row" style="margin: 0 0 10px">
        <input
          v-model="newFolderInput"
          class="text-input"
          style="flex: 1 1 140px"
          type="text"
          placeholder="新建文件夹名称"
          @keyup.enter="createFolder"
        />
        <button class="mini" :disabled="busy || !newFolderInput.trim()" @click="createFolder">
          新建文件夹
        </button>
      </div>

      <div v-if="downloadable.length > 0" class="selection-bar">
        <button class="mini" :disabled="busy" @click="toggleSelectAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
        <span class="file-meta">已选 {{ selectedCount }} 个</span>
        <button class="mini" :disabled="busy || selectedCount === 0" @click="downloadSelected">
          下载选中
        </button>
        <button
          v-if="ops.delete && !shareContext"
          class="mini danger"
          :disabled="busy || selectedCount === 0"
          @click="deleteSelected"
        >
          删除选中
        </button>
      </div>

      <div v-if="files.length === 0" class="empty">{{ busy ? '加载中…' : '这里没有文件' }}</div>
      <div v-else class="file-list">
        <div
          v-for="item in files"
          :key="item.id + item.name"
          class="file-row swipe-row"
          :class="{ swiped: swipedKey === itemKey(item) }"
          @touchstart.passive="onTouchStart"
          @touchend="onTouchEnd(item, $event)"
        >
          <div class="file-row-body">
            <label class="pick" @click.stop>
              <input
                type="checkbox"
                :aria-label="`选择 ${item.name}`"
                :checked="selected.has(item.id)"
                :disabled="busy"
                @change="toggleSelect(item)"
              />
            </label>
            <div
              class="file-main"
              :class="{ tappable: item.isDir && !renamingKey }"
              @click="onRowClick(item)"
            >
              <template v-if="renamingKey === itemKey(item)">
                <input
                  v-model="renameInput"
                  aria-label="文件新名称"
                  class="text-input"
                  style="width: 100%"
                  type="text"
                  @click.stop
                  @keyup.enter="commitRename(item)"
                  @keyup.esc="cancelRename"
                />
              </template>
              <template v-else>
                <span class="file-name-row">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                    <path v-if="item.isDir" d="M3 5h7l3 3h8v11H3z" />
                    <path v-else d="M5 3h9l5 5v13H5zM14 3v6h5" />
                  </svg>
                  <span class="file-name" :title="item.name">{{ item.name }}</span>
                  <button
                    v-if="ops.rename && !shareContext"
                    class="rename-icon"
                    :disabled="busy"
                    title="改名"
                    :aria-label="`改名 ${item.name}`"
                    @click.stop="startRename(item)"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
                      <path d="m4 15 12-12 5 5-12 12-6 1zM13 6l5 5" />
                    </svg>
                  </button>
                </span>
                <span class="file-meta">{{ item.isDir ? '文件夹' : item.sizeText }}</span>
              </template>
            </div>
            <template v-if="renamingKey === itemKey(item)">
              <button class="mini" :disabled="busy" @click.stop="commitRename(item)">确定</button>
              <button class="mini" :disabled="busy" @click.stop="cancelRename">取消</button>
            </template>
            <button
              v-else-if="!item.isDir"
              class="mini"
              :disabled="busy"
              @click.stop="download(item)"
            >
              下载
            </button>
          </div>

          <button
            v-if="ops.delete && !shareContext && renamingKey !== itemKey(item)"
            class="swipe-delete"
            :aria-label="`删除 ${item.name}`"
            :disabled="busy || swipedKey !== itemKey(item)"
            title="删除"
            @click.stop="deleteOne(item)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18" />
              <path d="M8 6V4h8v2" />
              <path d="M19 6l-1 14H6L5 6" />
              <path d="M10 11v5M14 11v5" />
            </svg>
            <span>删除</span>
          </button>
        </div>
      </div>
    </section>

    <section v-if="tab === 'jobs'" class="card-block">
      <h2>下载任务</h2>
      <div class="actions" style="margin: 0 0 12px">
        <button class="mini" :disabled="busy" @click="refreshJobs()">刷新</button>
        <button class="mini" :disabled="busy" @click="clearJobs">清空已完成</button>
      </div>
      <p v-if="engine" class="hint" :class="{ warn: engine.suggestAria2 }">
        <template v-if="engine.error">
          下载引擎：{{ engine.label }}。{{ engine.error }}，请先装好 curl 或 aria2c。
        </template>
        <template v-else-if="engine.suggestAria2">
          下载引擎：{{ engine.label }}。执行环境里没有 aria2c，大文件会慢很多；
          装上 aria2c 后重新打开本页即可自动启用多线程。
        </template>
        <template v-else>
          下载引擎：{{ engine.label }}。
        </template>
      </p>
      <div v-if="jobs.length === 0" class="empty">还没有下载任务</div>
      <div v-else class="file-list">
        <div v-for="job in jobs" :key="job.id" class="file-row" style="flex-direction: column; align-items: stretch">
          <div class="row" style="margin: 0">
            <div class="file-main">
              <span class="file-name">{{ job.name }}</span>
              <span class="file-meta">
                {{ stateText(job.state) }} · 已接收 {{ formatSize(job.received) }}
                <template v-if="job.total > 0"> / {{ formatSize(job.total) }}</template>
                <template v-else-if="job.state === 'downloading' || job.state === 'verifying'"> · 等待总量</template>
                <template v-if="job.speed > 0"> · {{ formatSize(job.speed) }}/s</template>
                <template v-if="job.engine"> · {{ job.engine }}</template>
                <template v-if="job.connections"> · {{ job.connections }} 连接</template>
              </span>
              <span v-if="job.queuedReason" class="file-meta warn-text">
                排队中：{{ job.queuedReason }}
              </span>
            </div>
            <button
              v-if="job.state === 'downloading' || job.state === 'queued' || job.state === 'preparing' || job.state === 'cancelling'"
              class="mini"
              :disabled="busy"
              @click="cancel(job.id)"
            >
              取消
            </button>
          </div>
          <div v-if="job.state === 'downloading' && job.total > 0" class="progress" style="margin-top: 8px">
            <div class="bar"><i :style="{ width: progressOf(job) + '%' }"></i></div>
          </div>
          <p v-if="job.error" class="hint err">{{ job.error }}</p>
          <code v-if="job.state === 'done'">{{ job.targetPath }}</code>
        </div>
      </div>
    </section>

    <div class="toast" role="status" :class="{ show: toastVisible }">{{ toastVisible ? toastText : '' }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { parentIdOf, parentPathOf } from './nav';
import { applySwipe, swipeDirection } from './swipe';

type Platform =
  | 'quark'
  | 'uc'
  | 'xunlei'
  | 'pan123'
  | 'pan115'
  | 'c139'
  | 'guangya'
  | 'lanzou'
  | 'ilanzou'
  | 'baidu';

interface PlatformStatus {
  platform: Platform;
  name: string;
  loggedIn: boolean;
  label: string;
  modes: { cookie: boolean; password: boolean; sms: boolean };
}

interface EngineStatus {
  engine: 'aria2' | 'curl';
  label: string;
  suggestAria2: boolean;
  error: string;
}

interface FileItem {
  id: string;
  name: string;
  size: number;
  sizeText: string;
  isDir: boolean;
  path: string;
  token: string;
  shareId: string;
  shareToken: string;
  userId: string;
}

interface Job {
  id: string;
  name: string;
  platform: string;
  state: 'preparing' | 'queued' | 'downloading' | 'verifying' | 'cancelling' | 'done' | 'failed' | 'cancelled';
  total: number;
  received: number;
  speed: number;
  error: string;
  targetPath: string;
  engine?: string;
  connections?: number;
  /** 排队原因：并发预算不足时为非空。 */
  queuedReason?: string;
}

const api = (window as unknown as { aicode: any }).aicode;

const tab = ref<'drive' | 'share' | 'jobs'>('share');
const platforms = ref<PlatformStatus[]>([]);
const platform = ref<Platform>('quark');
const files = ref<FileItem[]>([]);
const jobs = ref<Job[]>([]);
const parentId = ref('');
/** 从根到当前目录的路径，供「当前目录」显示名字而不是内部 id。 */
const breadcrumb = ref<Array<{ id: string; name: string }>>([]);
/** 当前浏览的是分享时，记住分享 id 与提取码，进子目录要复用。 */
const shareContext = ref<{ link: string; password: string; trail: string[] } | null>(null);
/** 多选：存 id，选中状态与列表项一一对应。 */
const selected = ref<Set<string>>(new Set());
const keywordInput = ref('');
const linkInput = ref('');
const passwordInput = ref('');
const busy = ref(false);
const errorLine = ref('');
const toastText = ref('');
const toastVisible = ref(false);
/** 剪贴板里识别到的分享链接；用户点「用这个链接」才真正去解析。 */
const clipHint = ref<{
  platform: Platform;
  platformName: string;
  shareId: string;
  password: string;
  url: string;
} | null>(null);
/** 当前执行环境的下载引擎，显示在下载任务页。 */
const engine = ref<EngineStatus | null>(null);
/** 当前平台支持哪些写操作；不支持的不显示按钮，避免点了才报错。 */
const ops = ref({
  mkdir: false,
  rename: false,
  delete: false,
  move: false,
  share: false,
  transfer: false
});
const newFolderInput = ref('');
/** 正在改名的条目（`id` + 名称的复合键），null 表示没在改名。 */
const renamingKey = ref<string | null>(null);
const renameInput = ref('');
/** 当前左滑露出删除按钮的条目；同一时刻只允许一个。 */
const swipedKey = ref<string | null>(null);
/** 一次触摸的起点，用来区分「点了一下」还是「左滑」。 */
let touchStartX = 0;
let touchStartY = 0;
let touchMoved = false;

const platformName = computed(
  () => platforms.value.find((item) => item.platform === platform.value)?.name ?? platform.value
);
const loggedIn = computed(
  () => platforms.value.find((item) => item.platform === platform.value)?.loggedIn === true
);
const currentPath = computed(() => breadcrumb.value.map((item) => item.name).join(' / '));
/** 当前列表里可下载的文件（文件夹不进多选）。 */
const downloadable = computed(() => files.value.filter((item) => !item.isDir));
/** 选中集合覆盖文件与文件夹：下载只用其中的文件，删除两者都能选。 */
const selectedItems = computed(() => files.value.filter((item) => selected.value.has(item.id)));
const selectedFiles = computed(() => selectedItems.value.filter((item) => !item.isDir));
const selectedCount = computed(() => selected.value.size);
const allSelected = computed(
  () => files.value.length > 0 && selected.value.size === files.value.length
);
const activeJobs = computed(() => jobs.value.filter((job) => job.state === 'downloading').length);
const badgeText = computed(() => {
  if (busy.value) return '处理中';
  return loggedIn.value ? '已登录' : '未登录';
});
const badgeClass = computed(() => {
  if (busy.value) return 'busy';
  return loggedIn.value ? 'running' : 'error';
});
const subtitle = computed(() => '浏览网盘、解析分享链接与管理下载');

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let toastTimer = 0;
function toast(text: string): void {
  if (disposed) return;
  toastText.value = text;
  toastVisible.value = true;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastVisible.value = false;
  }, 2200);
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function progressOf(job: Job): number {
  if (job.total <= 0) return 0;
  return Math.min(100, Math.round((job.received / job.total) * 100));
}

function stateText(state: Job['state']): string {
  return {
    preparing: '准备中',
    queued: '排队中',
    downloading: '下载中',
    verifying: '正在校验',
    cancelling: '正在取消',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消'
  }[state];
}

async function refreshStatus(): Promise<void> {
  const status = (await api.invoke('ui.status', {})) as {
    platforms: PlatformStatus[];
    engine?: EngineStatus;
  };
  platforms.value = status.platforms;
  if (status.engine) engine.value = status.engine;
  const first = status.platforms.find((item) => item.loggedIn);
  if (!shareContext.value && first && !status.platforms.find((item) => item.platform === platform.value)?.loggedIn) {
    platform.value = first.platform;
  }
  await refreshOps();
}

/** 先问平台支持哪些写操作，再决定按钮显不显示。 */
async function refreshOps(): Promise<void> {
  try {
    ops.value = (await api.invoke('ui.ops', { platform: platform.value })) as typeof ops.value;
  } catch {
    // 取不到就一律隐藏，宁少不错。
    ops.value = { mkdir: false, rename: false, delete: false, move: false, share: false, transfer: false };
  }
}

async function load(): Promise<void> {
  if (!loggedIn.value) {
    errorLine.value = `${platformName.value}还没有登录，先去设置页填写凭据`;
    return;
  }
  busy.value = true;
  errorLine.value = '';
  try {
    const result = (await api.invoke('ui.list', {
      platform: platform.value,
      parentId: parentId.value || undefined,
      keyword: keywordInput.value.trim()
    })) as { files: FileItem[] };
    files.value = result.files;
    if (!parentId.value) parentId.value = platform.value === 'baidu' ? '/' : '0';
  } catch (error) {
    errorLine.value = message(error);
    files.value = [];
  } finally {
    if (renamingKey.value && !files.value.some((item) => itemKey(item) === renamingKey.value)) cancelRename();
    if (selected.value.size) selected.value = new Set(selectedItems.value.map((item) => item.id));
    busy.value = false;
  }
}

function switchTab(next: 'drive' | 'share' | 'jobs'): void {
  if (busy.value) return;
  tab.value = next;
  if (next === 'jobs') {
    void refreshJobs();
    return;
  }
  if ((next === 'drive') === Boolean(shareContext.value)) resetDirectory();
  if (next === 'drive') void load();
}

function clearSelection(): void {
  selected.value = new Set();
}

function resetDirectory(): void {
  shareContext.value = null;
  swipedKey.value = null;
  errorLine.value = '';
  parentId.value = '';
  breadcrumb.value = [];
  keywordInput.value = '';
  files.value = [];
  newFolderInput.value = '';
  cancelRename();
  clearSelection();
}

async function switchPlatform(next: Platform): Promise<void> {
  if (busy.value) return;
  platform.value = next;
  resetDirectory();
  busy.value = true;
  try {
    await refreshOps();
    if (tab.value === 'drive') await load();
  } finally {
    busy.value = false;
  }
}

/** 列表项的复合键：不同层的条目可能同名，不能只用 name。 */
function itemKey(item: FileItem): string {
  return `${item.id}\u0000${item.name}`;
}

/**
 * 点击行主体的行为。
 *
 * 文件夹点击即进入（不再单设「打开」按钮）；文件不下发操作，
 * 因为下载要明确点按钮，避免浏览时误触。
 * 有引左滑展开时，第一次点击只负责收起。
 */
function onRowClick(item: FileItem): void {
  // 滑动不算点击，否则左滑会把目录打开。
  if (touchMoved) {
    touchMoved = false;
    return;
  }
  if (swipedKey.value === itemKey(item)) {
    swipedKey.value = null;
    return;
  }
  if (swipedKey.value) {
    swipedKey.value = null;
    return;
  }
  if (!busy.value && item.isDir && !renamingKey.value) {
    void openFolder(item);
  }
}

/** 点左滑行以外的位置时收起展开态。 */
function onDocumentClick(event: MouseEvent): void {
  if (!swipedKey.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('.swipe-row')) return;
  swipedKey.value = null;
}

/** 记录触摸起点，用于区分点击与滑动。 */
function onTouchStart(event: TouchEvent): void {
  const point = event.touches[0];
  if (!point) return;
  touchStartX = point.clientX;
  touchStartY = point.clientY;
  touchMoved = false;
}

/**
 * 左滑展开删除按钮。
 *
 * 方向判定交给 swipe.ts 的纯函数，这里只负责同步状态。
 */
function onTouchEnd(item: FileItem, event: TouchEvent): void {
  const point = event.changedTouches[0];
  if (!point) return;
  const dx = point.clientX - touchStartX;
  const dy = point.clientY - touchStartY;
  const direction = swipeDirection(dx, dy);
  if (direction === 'none') return;

  // 手势发生了，后续的 click 不能再当作点击。
  touchMoved = true;
  const next = applySwipe({ swiped: swipedKey.value }, itemKey(item), direction);
  swipedKey.value = next.swiped;
}

/** 新建文件夹。成功后清空输入并刷新目录。 */
async function createFolder(): Promise<void> {
  if (busy.value) return;
  const name = newFolderInput.value.trim();
  if (!name) {
    toast('先填写文件夹名');
    return;
  }
  busy.value = true;
  errorLine.value = '';
  try {
    await api.invoke('ui.mkdir', {
      platform: platform.value,
      parentId: parentId.value || undefined,
      name
    });
    newFolderInput.value = '';
    toast(`已新建「${name}」`);
    await load();
  } catch (error) {
    errorLine.value = message(error);
  } finally {
    busy.value = false;
  }
}

function startRename(item: FileItem): void {
  renamingKey.value = itemKey(item);
  renameInput.value = item.name;
  // 改名时收起左滑，避免两个状态叠在一起。
  swipedKey.value = null;
}

function cancelRename(): void {
  renamingKey.value = null;
  renameInput.value = '';
}

async function commitRename(item: FileItem): Promise<void> {
  if (busy.value) return;
  const next = renameInput.value.trim();
  if (!next) {
    toast('名字不能为空');
    return;
  }
  if (next === item.name) {
    cancelRename();
    return;
  }
  busy.value = true;
  errorLine.value = '';
  try {
    await api.invoke('ui.rename', {
      platform: platform.value,
      id: item.id,
      name: item.name,
      isDir: item.isDir,
      path: item.path || undefined,
      newName: next
    });
    cancelRename();
    toast(`已改名为「${next}」`);
    await load();
  } catch (error) {
    errorLine.value = message(error);
  } finally {
    busy.value = false;
  }
}

/**
 * 删除确认。
 *
 * 删除不可逆（多数平台只是进回收站，但不该依赖能恢复），
 * 所以不论单个还是批量都先弹框，并复述条目名与数量。
 */
function confirmDelete(items: FileItem[]): boolean {
  if (items.length === 0) return false;
  const names = items.map((item) => `· ${item.name}${item.isDir ? '（文件夹）' : ''}`).join('\n');
  const body =
    items.length === 1
      ? `确定删除这个条目吗？\n\n${names}`
      : `确定删除这 ${items.length} 个条目吗？\n\n${names}`;
  return window.confirm(body);
}

async function deleteItems(items: FileItem[]): Promise<void> {
  if (!confirmDelete(items)) return;
  busy.value = true;
  errorLine.value = '';
  try {
    const result = (await api.invoke('ui.delete', {
      platform: platform.value,
      items: items.map((item) => ({
        id: item.id,
        name: item.name,
        size: item.size,
        isDir: item.isDir,
        path: item.path || undefined
      }))
    })) as { deleted: number };
    toast(`已删除 ${result.deleted} 个条目`);
    clearSelection();
    await load();
  } catch (error) {
    errorLine.value = message(error);
  } finally {
    busy.value = false;
  }
}

function deleteOne(item: FileItem): void {
  // 删除完把左滑状态收起，否则刷新后新条目会继承旧的展开态。
  swipedKey.value = null;
  void deleteItems([item]);
}

function deleteSelected(): void {
  void deleteItems(selectedItems.value);
}

async function openFolder(item: FileItem): Promise<void> {
  keywordInput.value = '';
  if (shareContext.value) {
    // 分享内进子目录：用文件夹自己的 id 重新解析这一层。
    const context = shareContext.value;
    busy.value = true;
    errorLine.value = '';
    try {
      const result = (await api.invoke('ui.resolve', {
        link: context.link,
        password: context.password,
        parentId: item.id
      })) as { files: FileItem[] };
      context.trail.push(parentId.value || '0');
      parentId.value = item.id;
      breadcrumb.value = [...breadcrumb.value, { id: item.id, name: item.name }];
      files.value = result.files;
      clearSelection();
    } catch (error) {
      errorLine.value = message(error);
    } finally {
      busy.value = false;
    }
    return;
  }
  parentId.value = platform.value === 'baidu' ? item.path || '/' : item.id;
  breadcrumb.value = [...breadcrumb.value, { id: parentId.value, name: item.name }];
  clearSelection();
  void load();
}

async function goUp(): Promise<void> {
  if (shareContext.value) {
    const context = shareContext.value;
    const back = context.trail[context.trail.length - 1] ?? '0';
    busy.value = true;
    errorLine.value = '';
    try {
      const result = (await api.invoke('ui.resolve', {
        link: context.link,
        password: context.password,
        parentId: back
      })) as { files: FileItem[] };
      context.trail.pop();
      parentId.value = back === '0' ? '' : back;
      breadcrumb.value = breadcrumb.value.slice(0, -1);
      files.value = result.files;
      clearSelection();
    } catch (error) {
      errorLine.value = message(error);
    } finally {
      busy.value = false;
    }
    return;
  }
  if (platform.value === 'baidu') {
    parentId.value = parentPathOf(parentId.value);
  } else {
    parentId.value = parentIdOf(breadcrumb.value);
  }
  breadcrumb.value = breadcrumb.value.slice(0, -1);
  cancelRename();
  clearSelection();
  void load();
}

async function resolveShare(): Promise<void> {
  const link = linkInput.value.trim();
  if (!link) {
    errorLine.value = '先粘贴一个分享链接';
    return;
  }
  busy.value = true;
  errorLine.value = '';
  try {
    const password = passwordInput.value.trim();
    const result = (await api.invoke('ui.resolve', { link, password })) as { platform: Platform; files: FileItem[] };
    platform.value = result.platform;
    files.value = result.files;
    parentId.value = '';
    shareContext.value = { link, password, trail: [] };
    breadcrumb.value = [];
    clearSelection();
    await refreshStatus();
    toast(`解析到 ${result.files.length} 个条目`);
  } catch (error) {
    errorLine.value = message(error);
    files.value = [];
  } finally {
    busy.value = false;
  }
}

/** 一次下载请求的参数，单个与批量共用。 */
function downloadArgs(item: FileItem): Record<string, unknown> {
  return {
    platform: platform.value,
    id: item.id,
    name: item.name,
    size: item.size,
    path: item.path || undefined,
    token: item.token || undefined,
    shareId: item.shareId || undefined,
    shareToken: item.shareToken || undefined,
    userId: item.userId || undefined
  };
}

async function download(item: FileItem): Promise<void> {
  busy.value = true;
  try {
    await api.invoke('ui.download', downloadArgs(item));
    toast('已创建下载任务');
    await refreshJobs(true);
  } catch (error) {
    toast('下载失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

/**
 * 批量下载选中的文件。
 *
 * 逐个取链是有意的：平台对同一账号的并发取链通常有限制，
 * 而且某个文件失败不应该中断其余文件。最后统一汇报成功与失败数量。
 */
async function downloadSelected(): Promise<void> {
  // 只下载选中项里的文件；文件夹需要先打开。
  const targets = selectedFiles.value;
  if (targets.length === 0) {
    toast('先勾选要下载的文件');
    return;
  }
  busy.value = true;
  let ok = 0;
  const failures: string[] = [];
  try {
    for (const item of targets) {
      try {
        await api.invoke('ui.download', downloadArgs(item));
        ok += 1;
      } catch (error) {
        failures.push(`${item.name}：${message(error)}`);
      }
    }
    clearSelection();
    await refreshJobs(true);
    if (failures.length === 0) {
      toast(`已创建 ${ok} 个下载任务`);
    } else {
      toast(`${ok} 个已开始，${failures.length} 个失败`);
      errorLine.value = failures.join('；');
    }
  } finally {
    busy.value = false;
  }
}

function toggleSelect(item: FileItem): void {
  const next = new Set(selected.value);
  if (next.has(item.id)) next.delete(item.id);
  else next.add(item.id);
  selected.value = next;
}

function toggleSelectAll(): void {
  if (allSelected.value) {
    clearSelection();
    return;
  }
  // 全选覆盖文件与文件夹，下载时自动只取文件。
  selected.value = new Set(files.value.map((item) => item.id));
}

let disposed = false;
let jobsRequest: symbol | null = null;

async function refreshJobs(afterChange = false): Promise<void> {
  // 任务变更后必须重新取快照，之前的轮询结果即使晚到也已失效。
  if (disposed || (jobsRequest && !afterChange)) return;
  const request = Symbol();
  jobsRequest = request;
  try {
    const result = (await api.invoke('ui.jobs', {})) as { jobs: Job[] };
    if (jobsRequest === request) jobs.value = result.jobs;
  } catch (error) {
    if (jobsRequest === request) errorLine.value = message(error);
  } finally {
    if (jobsRequest === request) jobsRequest = null;
  }
}

async function cancel(id: string): Promise<void> {
  busy.value = true;
  try {
    await api.invoke('ui.cancelJob', { id });
    await refreshJobs(true);
  } catch (error) {
    toast('取消失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

async function clearJobs(): Promise<void> {
  busy.value = true;
  try {
    const result = (await api.invoke('ui.clearJobs', {})) as { removed: number };
    toast(`已清理 ${result.removed} 条记录`);
    await refreshJobs(true);
  } catch (error) {
    toast('清理失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

/**
 * 读剪贴板并识别分享链接。
 * `silent` 为 true 时（页面打开自动读）读不到就静默，不弹提示；
 * 用户主动点按钮时则要给一句反馈，否则看起来像没反应。
 */
async function readClipboard(silent: boolean): Promise<void> {
  let raw = '';
  try {
    const result = (await api.clipboard.read()) as { text?: string };
    raw = typeof result?.text === 'string' ? result.text : '';
  } catch {
    // 没有剪贴板权限或读不到内容：自动路径静默，手动路径告知。
    if (!silent) toast('读不到剪贴板内容');
    return;
  }
  if (!raw.trim()) {
    if (!silent) toast('剪贴板是空的');
    return;
  }

  try {
    const detected = (await api.invoke('ui.detectLink', { text: raw })) as {
      matched: boolean;
      platform?: Platform;
      platformName?: string;
      shareId?: string;
      password?: string;
      url?: string;
    };
    if (!detected.matched) {
      if (!silent) toast('剪贴板里没有支持的分享链接');
      return;
    }
    clipHint.value = {
      platform: detected.platform!,
      platformName: detected.platformName ?? '',
      shareId: detected.shareId ?? '',
      password: detected.password ?? '',
      url: detected.url ?? ''
    };
  } catch (error) {
    if (!silent) toast('识别失败：' + message(error));
  }
}

/** 把剪贴板识别到的链接填进输入框，留在「分享链接」页让用户确认后再解析。 */
function useClipboardLink(): void {
  const hint = clipHint.value;
  if (!hint) return;
  switchTab('share');
  linkInput.value = hint.password ? `${hint.url}\n提取码: ${hint.password}` : hint.url;
  passwordInput.value = hint.password;
  dismissClipHint();
  toast('已填入，确认后点解析');
}

function dismissClipHint(): void {
  clipHint.value = null;
}

let timer = 0;
onMounted(async () => {
  busy.value = true;
  try {
    await refreshStatus();
  } catch (error) {
    errorLine.value = message(error);
  } finally {
    busy.value = false;
  }
  await refreshJobs();
  if (disposed) return;
  // 打开页面时读一次剪贴板，只做本地链接识别，不自动发起解析。
  void readClipboard(true);
  // 点列表以外的区域收起左滑，否则删除按钮会一直露着。
  document.addEventListener('click', onDocumentClick);
  timer = window.setInterval(() => {
    if (!document.hidden && tab.value === 'jobs' && !busy.value) void refreshJobs();
  }, 2000);
});
onUnmounted(() => {
  disposed = true;
  jobsRequest = null;
  window.clearTimeout(toastTimer);
  if (timer) window.clearInterval(timer);
  document.removeEventListener('click', onDocumentClick);
});
</script>
