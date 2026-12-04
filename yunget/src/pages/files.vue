<template>
  <div class="page">
    <header>
      <div>
        <h1>网盘文件</h1>
        <p class="sub">{{ subtitle }}</p>
      </div>
      <span class="badge" :class="badgeClass">{{ badgeText }}</span>
    </header>

    <section class="grid">
      <div class="card"><span class="k">当前平台</span><span class="v">{{ platformName }}</span></div>
      <div class="card"><span class="k">当前目录</span><span class="v">{{ currentPath || '根目录' }}</span></div>
      <div class="card"><span class="k">条目</span><span class="v">{{ files.length }}</span></div>
      <div class="card"><span class="k">下载中</span><span class="v">{{ activeJobs }}</span></div>
    </section>

    <section class="tabs">
      <button class="tab" :class="{ active: tab === 'drive' }" @click="switchTab('drive')">个人网盘</button>
      <button class="tab" :class="{ active: tab === 'share' }" @click="switchTab('share')">分享链接</button>
      <button class="tab" :class="{ active: tab === 'jobs' }" @click="switchTab('jobs')">下载任务</button>
    </section>

    <section v-if="tab !== 'jobs'" class="platform-grid">
      <button
        v-for="item in platforms"
        :key="item.platform"
        class="btn"
        :class="{ primary: item.platform === platform }"
        :disabled="busy"
        @click="switchPlatform(item.platform)"
      >
        {{ item.name }}<span v-if="!item.loggedIn" class="dot"> ·未登录</span>
      </button>
    </section>

    <p v-if="errorLine" class="hint err">{{ errorLine }}</p>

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
      </section>
    </section>

    <section v-if="tab !== 'jobs'" class="card-block">
      <div class="row" style="margin: 0 0 12px">
        <button v-if="parentId" class="mini" :disabled="busy" @click="goUp">上一级</button>
        <input v-model="keywordInput" class="text-input" style="flex: 1 1 140px" type="text" placeholder="搜索文件名" />
        <button class="mini" :disabled="busy" @click="load">搜索 / 刷新</button>
      </div>

      <div v-if="downloadable.length > 0" class="row" style="margin: 0 0 10px">
        <button class="mini" :disabled="busy" @click="toggleSelectAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
        <span class="file-meta">已选 {{ selectedCount }} 个</span>
        <button class="mini" :disabled="busy || selectedCount === 0" @click="downloadSelected">
          下载选中
        </button>
      </div>

      <div v-if="files.length === 0" class="empty">{{ busy ? '加载中…' : '这里没有文件' }}</div>
      <div v-else class="file-list">
        <div v-for="item in files" :key="item.id + item.name" class="file-row">
          <label v-if="!item.isDir" class="pick">
            <input
              type="checkbox"
              :checked="selected.has(item.id)"
              :disabled="busy"
              @change="toggleSelect(item)"
            />
          </label>
          <span v-else class="pick-placeholder"></span>
          <div class="file-main">
            <span class="file-name">{{ item.isDir ? '📁' : '📄' }} {{ item.name }}</span>
            <span class="file-meta">{{ item.isDir ? '文件夹' : item.sizeText }}</span>
          </div>
          <button v-if="item.isDir" class="mini" :disabled="busy" @click="openFolder(item)">打开</button>
          <button v-else class="mini" :disabled="busy" @click="download(item)">下载</button>
        </div>
      </div>
    </section>

    <section v-if="tab === 'jobs'" class="card-block">
      <h2>下载任务</h2>
      <div class="actions" style="margin: 0 0 12px">
        <button class="mini" :disabled="busy" @click="refreshJobs">刷新</button>
        <button class="mini" :disabled="busy" @click="clearJobs">清空已完成</button>
      </div>
      <div v-if="jobs.length === 0" class="empty">还没有下载任务</div>
      <div v-else class="file-list">
        <div v-for="job in jobs" :key="job.id" class="file-row" style="flex-direction: column; align-items: stretch">
          <div class="row" style="margin: 0">
            <div class="file-main">
              <span class="file-name">{{ job.name }}</span>
              <span class="file-meta">
                {{ stateText(job.state) }} · {{ formatSize(job.received) }}
                <template v-if="job.total > 0"> / {{ formatSize(job.total) }}</template>
                <template v-if="job.speed > 0"> · {{ formatSize(job.speed) }}/s</template>
              </span>
            </div>
            <button v-if="job.state === 'downloading'" class="mini" :disabled="busy" @click="cancel(job.id)">取消</button>
          </div>
          <div v-if="job.state === 'downloading'" class="progress" style="margin-top: 8px">
            <div class="bar"><i :style="{ width: progressOf(job) + '%' }"></i></div>
          </div>
          <p v-if="job.error" class="hint err">{{ job.error }}</p>
          <code v-if="job.state === 'done'">{{ job.targetPath }}</code>
        </div>
      </div>
    </section>

    <div class="toast" :class="{ show: toastVisible }">{{ toastText }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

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
  state: 'queued' | 'downloading' | 'done' | 'failed' | 'cancelled';
  total: number;
  received: number;
  speed: number;
  error: string;
  targetPath: string;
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
const shareContext = ref<{ shareId: string; password: string; trail: string[] } | null>(null);
/** 多选：存 id，选中状态与列表项一一对应。 */
const selected = ref<Set<string>>(new Set());
const keywordInput = ref('');
const linkInput = ref('');
const passwordInput = ref('');
const busy = ref(false);
const errorLine = ref('');
const toastText = ref('');
const toastVisible = ref(false);

const platformName = computed(
  () => platforms.value.find((item) => item.platform === platform.value)?.name ?? platform.value
);
const loggedIn = computed(
  () => platforms.value.find((item) => item.platform === platform.value)?.loggedIn === true
);
const currentPath = computed(() => breadcrumb.value.map((item) => item.name).join(' / '));
/** 当前列表里可下载的文件（文件夹不进多选）。 */
const downloadable = computed(() => files.value.filter((item) => !item.isDir));
const selectedCount = computed(() => selected.value.size);
const allSelected = computed(
  () => downloadable.value.length > 0 && selected.value.size === downloadable.value.length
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
const subtitle = computed(() => '浏览个人网盘、解析分享链接，或把取到的直链交给下载器');

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toast(text: string): void {
  toastText.value = text;
  toastVisible.value = true;
  window.setTimeout(() => {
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
  return { queued: '排队中', downloading: '下载中', done: '已完成', failed: '失败', cancelled: '已取消' }[state];
}

async function refreshStatus(): Promise<void> {
  const status = (await api.invoke('ui.status', {})) as { platforms: PlatformStatus[] };
  platforms.value = status.platforms;
  const first = status.platforms.find((item) => item.loggedIn);
  if (first && !status.platforms.find((item) => item.platform === platform.value)?.loggedIn) {
    platform.value = first.platform;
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
    busy.value = false;
  }
}

function switchTab(next: 'drive' | 'share' | 'jobs'): void {
  tab.value = next;
  if (next === 'drive') void load();
  else if (next === 'jobs') void refreshJobs();
}

function clearSelection(): void {
  selected.value = new Set();
}

async function switchPlatform(next: Platform): Promise<void> {
  platform.value = next;
  shareContext.value = null;
  parentId.value = '';
  breadcrumb.value = [];
  keywordInput.value = '';
  files.value = [];
  clearSelection();
  if (tab.value === 'drive') await load();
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
        link: linkInput.value.trim(),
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
    const back = context.trail.pop() ?? '0';
    busy.value = true;
    errorLine.value = '';
    try {
      const result = (await api.invoke('ui.resolve', {
        link: linkInput.value.trim(),
        password: context.password,
        parentId: back
      })) as { files: FileItem[] };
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
    const path = parentId.value;
    const cut = path.replace(/\/+$/, '').lastIndexOf('/');
    parentId.value = cut <= 0 ? '/' : path.slice(0, cut);
  } else {
    parentId.value = '0';
  }
  breadcrumb.value = breadcrumb.value.slice(0, -1);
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
    const result = (await api.invoke('ui.resolve', {
      link,
      password: passwordInput.value.trim()
    })) as { platform: Platform; files: FileItem[] };
    platform.value = result.platform;
    files.value = result.files;
    parentId.value = '';
    shareContext.value = { shareId: '', password: passwordInput.value.trim(), trail: [] };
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
    await refreshJobs();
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
  const targets = downloadable.value.filter((item) => selected.value.has(item.id));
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
    await refreshJobs();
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
  selected.value = new Set(downloadable.value.map((item) => item.id));
}

async function refreshJobs(): Promise<void> {
  try {
    const result = (await api.invoke('ui.jobs', {})) as { jobs: Job[] };
    jobs.value = result.jobs;
  } catch (error) {
    errorLine.value = message(error);
  }
}

async function cancel(id: string): Promise<void> {
  busy.value = true;
  try {
    await api.invoke('ui.cancelJob', { id });
    await refreshJobs();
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
    await refreshJobs();
  } catch (error) {
    toast('清理失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

let timer = 0;
onMounted(async () => {
  await refreshStatus();
  await refreshJobs();
  timer = window.setInterval(() => {
    if (tab.value === 'jobs') void refreshJobs();
  }, 2000);
});
onUnmounted(() => {
  if (timer) window.clearInterval(timer);
});
</script>
