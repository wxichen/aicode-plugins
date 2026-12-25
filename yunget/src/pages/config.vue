<template>
  <div class="page">
    <header>
      <svg class="page-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M7 18H6a5 5 0 0 1-.5-10A7 7 0 0 1 19 9a4.5 4.5 0 0 1-.5 9H17M12 21V10m-4 4 4-4 4 4" />
      </svg>
      <h1>网盘</h1>
      <p class="sub">凭据仅保存在 AiCode 的加密存储中</p>
      <span class="badge" role="status" :class="badgeClass">{{ badgeText }}</span>
    </header>

    <section class="grid">
      <div class="card"><span class="k">已登录</span><span class="v">{{ loggedCount }} / {{ platforms.length }}</span></div>
      <div class="card"><span class="k">下载目录</span><span class="v path">{{ downloadDirInput || effectiveDir || '~/Downloads' }}</span></div>
      <div class="card"><span class="k">进行中</span><span class="v">{{ jobs.downloading ?? 0 }}</span></div>
      <div class="card"><span class="k">已完成</span><span class="v">{{ jobs.done ?? 0 }}</span></div>
    </section>

    <section class="actions">
      <button class="btn" :disabled="busy" @click="refresh">刷新状态</button>
      <button class="btn primary" :disabled="busy || !settingsReady" @click="saveSettings">保存设置</button>
    </section>

    <p v-if="errorLine" role="alert" class="hint err">{{ errorLine }}</p>

    <section class="card-block">
      <h2>账号</h2>
      <div v-for="item in platforms" :key="item.platform" class="setting-row account" :class="{ connected: item.loggedIn }">
        <span>
          {{ item.name }}
          <span class="hint">
            {{ item.loggedIn ? (item.label || '已登录') : '未登录' }}
          </span>
        </span>
        <span class="account-actions">
          <button class="mini" :disabled="busy" :aria-expanded="editing === item.platform" @click="openAccount(item.platform)">{{ item.loggedIn ? '更新' : '登录' }}</button>
          <button v-if="item.loggedIn" class="mini danger" :disabled="busy" @click="removeAccount(item.platform)">移除</button>
        </span>
      </div>
      <p class="hint">{{ cookieHint }}</p>
    </section>

    <section v-if="editing" ref="accountPanel" class="card-block" tabindex="-1" :aria-label="`${editingName} 账号`">
      <h2>{{ editingName }} 账号</h2>

      <section v-if="availableModes.length > 1" class="actions" style="margin: 0 0 14px">
        <button
          v-for="mode in availableModes"
          :key="mode.value"
          class="btn"
          :aria-pressed="loginMode === mode.value"
          :class="{ primary: loginMode === mode.value }"
          :disabled="busy"
          @click="switchMode(mode.value)"
        >
          {{ mode.label }}
        </button>
      </section>

      <template v-if="loginMode === 'cookie'">
        <div class="field">
          <label>{{ credentialLabel }}</label>
          <input
            v-model="credentialInput"
            class="text-input"
            type="password"
            autocomplete="off"
            :placeholder="credentialPlaceholder"
          />
        </div>
        <div class="field">
          <label>备注（可选）</label>
          <input v-model="labelInput" class="text-input" type="text" placeholder="例如：主账号" />
        </div>
        <p v-if="accountError" class="hint err" role="alert">{{ accountError }}</p>
        <section class="actions" style="margin: 10px 0 0">
          <button class="btn ghost" :disabled="busy" @click="editing = ''">取消</button>
          <button class="btn primary" :disabled="busy" @click="saveAccount">保存并校验</button>
        </section>
        <p class="hint">保存前会先用它读一次根目录，读不通就不写入。</p>
      </template>

      <template v-else-if="loginMode === 'password'">
        <div class="field">
          <label>账号</label>
          <input v-model="accountInput" class="text-input" type="text" autocomplete="username" placeholder="手机号或邮箱" />
        </div>
        <div class="field">
          <label>密码</label>
          <input v-model="passwordInput" class="text-input" type="password" autocomplete="current-password" />
        </div>
        <p v-if="accountError" class="hint err" role="alert">{{ accountError }}</p>
        <section class="actions" style="margin: 10px 0 0">
          <button class="btn ghost" :disabled="busy" @click="editing = ''">取消</button>
          <button class="btn primary" :disabled="busy" @click="passwordLogin">登录</button>
        </section>
        <p class="hint">登录成功后会自动保存令牌；若平台要求安全验证，请改用粘贴 Cookie / 令牌。</p>
      </template>

      <template v-else>
        <div class="field">
          <label>手机号</label>
          <input v-model="phoneInput" class="text-input" type="tel" autocomplete="tel" placeholder="11 位手机号" />
        </div>
        <section class="actions" style="margin: 0 0 14px">
          <button class="btn" :disabled="busy || countdown > 0" @click="sendSms">
            {{ countdown > 0 ? `${countdown}s 后重发` : '发送验证码' }}
          </button>
        </section>
        <div class="field">
          <label>验证码</label>
          <input v-model="smsCodeInput" class="text-input" type="text" inputmode="numeric" placeholder="收到的短信验证码" />
        </div>
        <p v-if="smsHint" class="hint">{{ smsHint }}</p>
        <p v-if="accountError" class="hint err" role="alert">{{ accountError }}</p>
        <section class="actions" style="margin: 10px 0 0">
          <button class="btn ghost" :disabled="busy" @click="editing = ''">取消</button>
          <button class="btn primary" :disabled="busy" @click="verifySms">登录</button>
        </section>
      </template>
    </section>

    <section class="card-block" :inert="!settingsReady" @input="settingsRevision++">
      <h2>下载与上传</h2>
      <div class="field">
        <label>下载目录（容器或服务器上的绝对路径）</label>
        <input
          v-model="downloadDirInput"
          class="text-input"
          type="text"
          :placeholder="effectiveDir || '~/Downloads'"
        />
      </div>
      <div class="actions" style="margin: 0 0 12px">
        <button class="mini" :disabled="busy" @click="useDefaultDir">用默认目录</button>
      </div>
      <p class="hint">
        留空时自动落到 <code>{{ effectiveDir || '~/Downloads' }}</code>，目录不存在会自动创建。
        想换位置再填绝对路径。
      </p>

      <div class="setting-row">
        <span>上传完成后发送通知</span>
        <label class="switch">
          <input v-model="notifyInput" type="checkbox" aria-label="上传完成后发送通知" />
          <span class="slider"></span>
        </label>
      </div>

      <h3>下载引擎</h3>
      <div class="engine-picker">
        <label
          v-for="opt in enginePickerOptions"
          :key="opt.value"
          class="engine-option"
          :class="{ active: engineInput === opt.value, disabled: !opt.available }"
        >
          <input
            v-model="engineInput"
            type="radio"
            :value="opt.value"
            :disabled="!opt.available"
          />
          <div class="engine-option-main">
            <span class="engine-option-title">
              {{ opt.title }}
              <span v-if="opt.tag" class="engine-tag">{{ opt.tag }}</span>
            </span>
            <span class="engine-option-desc">{{ opt.desc }}</span>
          </div>
          <span v-if="!opt.available" class="engine-missing">未安装</span>
        </label>
      </div>
      <p v-if="engineInfo && engineInfo.error" class="hint warn">{{ engineInfo.error }}</p>
      <p v-else class="hint">
        gopeed 的命令行版本<strong>不支持自定义请求头</strong>，需 Referer/UA/Cookie 的网盘直链会自动绕开它。
      </p>

      <details v-if="missingEngines.length > 0" class="install-guide">
        <summary>怎么安装缺失的引擎（{{ missingEngines.join('、') }}）</summary>
        <div class="guide-body">
          <p class="hint">
            引擎装在<strong>执行环境</strong>里（SSH 模式下是那台服务器，不是手机）。
            装完不用重启插件，重新打开本页就会重新探测（探测结果缓存 5 分钟）。
          </p>

          <p class="guide-title">方式一：自己执行命令</p>
          <pre># aria2c（推荐，支持请求头与多线程）
apt install aria2        # Debian / Ubuntu
apk add aria2            # Alpine
brew install aria2       # macOS

# gopeed（可选，需先有 Go 环境）
go install github.com/GopeedLab/gopeed/cmd/gopeed@latest</pre>

          <p class="guide-title">方式二：让 AI 帮你装</p>
          <p class="hint">
            直接对新开一个对话说：<br />
            <code>在这个执行环境里安装 aria2，装好后告诉我执行 aria2c --version 的输出</code>
          </p>
          <p class="hint">
            也可以让我直接写进插件设置：装完用 <code>configure</code> 工具把引擎切过去，
            它会先检测到引擎确实存在才允许保存。
          </p>
        </div>
      </details>

      <h3>下载线程</h3>
      <div class="field">
        <label>全局并发上限（1–{{ effectiveMaxThreads }}）</label>
        <input
          v-model.number="globalThreadsInput"
          class="text-input"
          type="number"
          min="1"
          :max="effectiveMaxThreads"
        />
      </div>
      <p v-if="threadWarningText" class="hint warn">{{ threadWarningText }}</p>
      <p v-else class="hint">
        并发不是越高越快：部分网盘会对高并发限速或直接拒绝（429/503），
        甚至触发账号风控。默认值已按平台做了保守限制。
      </p>

      <div v-if="threadInfo" class="thread-list">
        <div v-for="item in platforms" :key="item.platform" class="thread-row">
          <span class="thread-name">{{ item.name }}</span>
          <span class="file-meta">建议上限 {{ threadInfo.safeCaps[item.platform] }}</span>
          <input
            class="text-input thread-input"
            :aria-label="`${item.name} 下载线程`"
            type="number"
            min="1"
            :max="threadInfo.maxConfigurable"
            :placeholder="`跟随全局 ${globalThreadsInput || threadInfo.global}`"
            :value="platformThreadInput[item.platform] ?? ''"
            @input="onPlatformThreadInput(item.platform, $event)"
          />
        </div>
      </div>
      <p class="hint">单个平台留空表示跟随全局值；填了则优先使用填的值，但仍受该平台建议上限约束。</p>

      <section class="actions" style="margin: 18px 0 0">
        <button class="btn primary" :disabled="busy || !settingsReady" @click="saveSettings">保存设置</button>
      </section>
    </section>

    <section class="card-block">
      <h2>给 AI 的能力</h2>
      <div v-for="item in abilities" :key="item.label" class="ability">
        <span class="k">{{ item.label }}</span>
        <span class="ability-text">{{ item.text }}</span>
      </div>
      <p class="hint">把分享链接或「把某个文件传到网盘」直接告诉 AI 即可，它会调用这些能力。</p>
    </section>

    <div class="toast" role="status" :class="{ show: toastVisible }">{{ toastVisible ? toastText : '' }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';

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

type LoginMode = 'cookie' | 'password' | 'sms';

interface PlatformStatus {
  platform: Platform;
  name: string;
  loggedIn: boolean;
  label: string;
  modes: { cookie: boolean; password: boolean; sms: boolean };
}

interface Status {
  platforms: PlatformStatus[];
  settings: {
    downloadDir: string;
    notifyOnFinish: boolean;
    effectiveDownloadDir?: string;
    globalThreads?: number;
    threadsByPlatform?: Partial<Record<Platform, number>>;
    downloadEngine?: 'auto' | 'aria2' | 'gopeed' | 'curl';
  };
  jobs: { total: number; downloading: number; done: number; failed: number };
  threads?: {
    global: number;
    byPlatform: Partial<Record<Platform, number>>;
    maxConfigurable: number;
    maxPerServer: number;
    maxGopeed?: number;
    maxForEngine?: number;
    warning: string;
    safeCaps: Partial<Record<Platform, number>>;
  };
  engine?: {
    engine: string;
    label: string;
    choice: string;
    available: string[];
    items: Array<{ engine: string; label: string; available: boolean; note: string }>;
    suggestAria2: boolean;
    error: string;
  };
}

const api = (window as unknown as { aicode: any }).aicode;

const platforms = ref<PlatformStatus[]>([]);
const jobs = ref<Status['jobs']>({ total: 0, downloading: 0, done: 0, failed: 0 });
const downloadDirInput = ref('');
/** 留空时实际会用的目录，由插件算好回传。 */
const effectiveDir = ref('');
const notifyInput = ref(true);
const busy = ref(false);
const errorLine = ref('');
const editing = ref<Platform | ''>('');
/** 并发设置：全局值与每平台覆盖值。 */
const globalThreadsInput = ref(16);
const platformThreadInput = ref<Partial<Record<Platform, number | ''>>>({});
const threadInfo = ref<Status['threads'] | null>(null);
const engineInfo = ref<Status['engine'] | null>(null);
const engineInput = ref<'auto' | 'aria2' | 'gopeed' | 'curl'>('auto');
/** 引擎选择卡片：标题与说明分开，不再把长说明塞进下拉选项。 */
const enginePickerOptions = computed(() => {
  const items = engineInfo.value?.items ?? [];
  const find = (name: string) => items.find((item) => item.engine === name);
  const aria2 = find('aria2');
  const gopeed = find('gopeed');
  const curl = find('curl');
  return [
    {
      value: 'auto' as const,
      title: '自动',
      tag: '',
      desc: '按 aria2c → gopeed → curl 的顺序选第一个可用的',
      available: true
    },
    {
      value: 'aria2' as const,
      title: 'aria2c',
      tag: '推荐',
      desc: '支持自定义请求头，最多 16 条连接',
      available: aria2?.available ?? false
    },
    {
      value: 'gopeed' as const,
      title: 'gopeed',
      tag: '',
      desc: '连接更多（实测约 35），但不能发自定义请求头',
      available: gopeed?.available ?? false
    },
    {
      value: 'curl' as const,
      title: 'curl',
      tag: '兜底',
      desc: '始终单连接，任何环境基本都有',
      available: curl?.available ?? false
    }
  ];
});

/** 缺失的引擎名，用于展示安装引导。 */
const missingEngines = computed(() =>
  (engineInfo.value?.items ?? [])
    .filter((item) => !item.available)
    .map((item) => (item.engine === 'aria2' ? 'aria2c' : item.engine))
);

/** 越界提示放在页面上，而不是保存时才报错。 */
const threadWarningText = computed(() => {
  const info = threadInfo.value;
  if (!info) return '';
  const value = Number(globalThreadsInput.value);
  const max = effectiveMaxThreads.value;
  if (!Number.isFinite(value) || value < 1 || value > max) {
    return `全局并发需在 1 到 ${max} 之间`;
  }
  if (engineInput.value === 'curl') {
    return 'curl 不分片并发，无论设多少都只用 1 条连接。';
  }
  if (value >= max) {
    return engineInput.value === 'gopeed'
      ? `已到 gopeed 实测上限 ${max} 条。并发过高时部分平台会限速。`
      : `已到 aria2 单服务器上限 ${max} 条。并发过高时部分平台会限速或直接拒绝。`;
  }
  return '';
});

/** 当前引擎允许的最大并发：aria2 16、gopeed 35、curl 1。 */
const effectiveMaxThreads = computed(() => {
  if (engineInput.value === 'gopeed') return threadInfo.value?.maxGopeed ?? 35;
  if (engineInput.value === 'curl') return 1;
  return threadInfo.value?.maxConfigurable ?? 16;
});
const loginMode = ref<LoginMode>('cookie');
const accountInput = ref('');
const passwordInput = ref('');
const phoneInput = ref('');
const smsCodeInput = ref('');
const smsHint = ref('');
const countdown = ref(0);
let countdownTimer = 0;
let toastTimer = 0;
let disposed = false;
let statusRequest: symbol | null = null;
const settingsReady = ref(false);
const settingsRevision = ref(0);
let savedRevision = 0;
const credentialInput = ref('');
const labelInput = ref('');
const accountError = ref('');
const toastText = ref('');
const toastVisible = ref(false);

const abilities = [
  { label: '解析分享', text: '10 家网盘都能识别，支持提取码，也能从「提取码: xxxx」这类文本里自动取' },
  { label: '浏览目录', text: '列出个人网盘目录，或按文件名搜索' },
  { label: '文件管理', text: '建文件夹、改名、移动、删除；删除前 AI 会先复述条目名与数量' },
  { label: '分享与转存', text: '为文件建分享链接；蓝奏优享没有建分享接口，蓝奏云没有转存接口' },
  { label: '上传', text: '按平台走各自的通道：OSS 分片、预签名、S3 直传或单次表单' },
  { label: '下载', text: '交给执行环境的 aria2c 多线程，不可用时退回 curl，都支持断点续传' },
  { label: '登录', text: '123 支持账号密码，迅雷与光鸭支持短信验证码，其余粘贴 Cookie' }
];

const loggedCount = computed(() => platforms.value.filter((item) => item.loggedIn).length);
const badgeText = computed(() => {
  if (busy.value) return '处理中';
  if (loggedCount.value === 0) return '未配置账号';
  return `${loggedCount.value} 个账号`;
});
const badgeClass = computed(() => {
  if (busy.value) return 'busy';
  return loggedCount.value > 0 ? 'running' : '';
});

const editingName = computed(
  () => platforms.value.find((item) => item.platform === editing.value)?.name ?? ''
);
/** 各平台的凭据形态不同，提示按平台给，避免填错。 */
const CREDENTIAL_HINT: Record<string, { label: string; placeholder: string }> = {
  pan123: { label: '123 网盘令牌', placeholder: '粘贴 access_token（也可用上面的账号密码登录）' },
  baidu: { label: '百度 Cookie', placeholder: '必须包含 BDUSS=...' },
  xunlei: { label: '迅雷访问令牌', placeholder: '粘贴 access_token，或使用短信验证码登录' },
  pan115: { label: '115 Cookie', placeholder: '需含 UID / CID / SEID / KID' },
  c139: { label: '139 Cookie', placeholder: '需含 authorization 或 auth_token' },
  lanzou: { label: '蓝奏云 Cookie', placeholder: '需含 ylogin 与 phpdisk_info' },
  ilanzou: { label: '蓝奏优享凭据', placeholder: '{"appToken":"...","uuid":"..."} 或直接粘 appToken' },
  guangya: { label: '光鸭访问令牌', placeholder: '粘贴 access_token，或使用短信验证码登录' }
};

const credentialLabel = computed(
  () => CREDENTIAL_HINT[editing.value]?.label ?? 'Cookie 串'
);
const credentialPlaceholder = computed(
  () => CREDENTIAL_HINT[editing.value]?.placeholder ?? '从浏览器开发者工具复制 Cookie 请求头'
);
const cookieHint = computed(
  () =>
    '取法：电脑浏览器登录对应网盘后，开发者工具 → 网络 → 任一接口请求 → 复制 Cookie 请求头全部内容。' +
    '灰底按钮支持已验证的登录方式（如短信验证码），不可用时才需要手动粘贴。'
);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 每平台输入框：空串表示跟随全局，其余转成数字。 */
function onPlatformThreadInput(platform: Platform, event: Event): void {
  const raw = (event.target as HTMLInputElement).value.trim();
  const next = { ...platformThreadInput.value };
  if (!raw) {
    delete next[platform];
  } else {
    const num = Number(raw);
    next[platform] = Number.isFinite(num) ? Math.trunc(num) : '';
  }
  platformThreadInput.value = next;
}

function toast(text: string): void {
  if (disposed) return;
  toastText.value = text;
  toastVisible.value = true;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastVisible.value = false;
  }, 2200);
}

function applyStatus(status: Status): void {
  platforms.value = status.platforms;
  jobs.value = status.jobs;
  effectiveDir.value = status.settings.effectiveDownloadDir || '';
  if (status.threads) {
    threadInfo.value = status.threads;
  }
  if (status.engine) {
    engineInfo.value = status.engine;
  }
  if (settingsRevision.value === savedRevision) {
    downloadDirInput.value = status.settings.downloadDir;
    notifyInput.value = status.settings.notifyOnFinish;
    globalThreadsInput.value = status.threads?.global ?? status.settings.globalThreads ?? 16;
    platformThreadInput.value = { ...(status.threads?.byPlatform ?? status.settings.threadsByPlatform ?? {}) };
    engineInput.value = status.settings.downloadEngine ?? 'auto';
  }
}

async function refresh(): Promise<void> {
  if (disposed) return;
  const request = Symbol();
  statusRequest = request;
  try {
    const status = (await api.invoke('ui.status', {})) as Status;
    if (statusRequest !== request) return;
    applyStatus(status);
    settingsReady.value = true;
    errorLine.value = '';
  } catch (error) {
    if (statusRequest === request) errorLine.value = '读取状态失败：' + message(error);
  } finally {
    if (statusRequest === request) statusRequest = null;
  }
}

async function saveSettings(): Promise<void> {
  if (busy.value || !settingsReady.value) return;
  const revision = settingsRevision.value;
  busy.value = true;
  try {
    // 空串表示清除覆盖，回到跟随全局值；界面用 0 表达。
    const byPlatform: Record<string, number> = {};
    for (const [platform, value] of Object.entries(platformThreadInput.value)) {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) byPlatform[platform] = Math.trunc(num);
    }
    const result = (await api.invoke('ui.saveSettings', {
      downloadDir: downloadDirInput.value.trim(),
      notifyOnFinish: notifyInput.value,
      globalThreads: Number(globalThreadsInput.value),
      threadsByPlatform: byPlatform,
      downloadEngine: engineInput.value
    })) as { settings: Status['settings'] };
    savedRevision = revision;
    if (settingsRevision.value === revision) downloadDirInput.value = result.settings.downloadDir;
    await refresh();
    toast(settingsRevision.value === revision ? '设置已保存' : '上次提交已保存，新的修改尚未保存');
  } catch (error) {
    toast('保存失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

const availableModes = computed(() => {
  const item = platforms.value.find((entry) => entry.platform === editing.value);
  if (!item) return [{ value: 'cookie' as LoginMode, label: '粘贴凭据' }];
  const modes: Array<{ value: LoginMode; label: string }> = [];
  if (item.modes.cookie) modes.push({ value: 'cookie', label: '粘贴凭据' });
  if (item.modes.password) modes.push({ value: 'password', label: '账号密码' });
  if (item.modes.sms) modes.push({ value: 'sms', label: '短信验证码' });
  return modes;
});

function useDefaultDir(): void {
  // 清空即回到默认目录，不在输入框里写死一个可能不存在的路径。
  settingsRevision.value++;
  downloadDirInput.value = '';
}

const accountPanel = ref<HTMLElement | null>(null);

function openAccount(platform: Platform): void {
  editing.value = platform;
  const item = platforms.value.find((entry) => entry.platform === platform);
  // 优先用能自动完成的登录方式，粘 Cookie 作为兜底。
  loginMode.value = item?.modes.sms ? 'sms' : item?.modes.password ? 'password' : 'cookie';
  credentialInput.value = '';
  labelInput.value = '';
  accountInput.value = '';
  passwordInput.value = '';
  phoneInput.value = '';
  smsCodeInput.value = '';
  smsHint.value = '';
  stopCountdown();
  accountError.value = '';
  void nextTick(() => {
    accountPanel.value?.focus({ preventScroll: true });
    accountPanel.value?.scrollIntoView({ block: 'start' });
  });
}

function switchMode(mode: LoginMode): void {
  loginMode.value = mode;
  accountError.value = '';
}

function stopCountdown(): void {
  window.clearInterval(countdownTimer);
  countdown.value = 0;
}

function startCountdown(): void {
  stopCountdown();
  countdown.value = 60;
  countdownTimer = window.setInterval(() => {
    if (--countdown.value <= 0) stopCountdown();
  }, 1000);
}

async function passwordLogin(): Promise<void> {
  busy.value = true;
  accountError.value = '';
  try {
    await api.invoke('ui.passwordLogin', {
      platform: editing.value,
      account: accountInput.value.trim(),
      password: passwordInput.value,
      label: labelInput.value.trim()
    });
    stopCountdown();
    editing.value = '';
    toast('已登录');
    await refresh();
  } catch (error) {
    accountError.value = message(error);
  } finally {
    busy.value = false;
  }
}

async function sendSms(): Promise<void> {
  busy.value = true;
  accountError.value = '';
  try {
    const result = (await api.invoke('ui.sendSmsCode', {
      platform: editing.value,
      phone: phoneInput.value.trim()
    })) as { message: string };
    if (disposed) return;
    smsHint.value = result.message;
    startCountdown();
  } catch (error) {
    accountError.value = message(error);
  } finally {
    busy.value = false;
  }
}

async function verifySms(): Promise<void> {
  busy.value = true;
  accountError.value = '';
  try {
    await api.invoke('ui.verifySmsCode', {
      platform: editing.value,
      code: smsCodeInput.value.trim(),
      label: labelInput.value.trim()
    });
    stopCountdown();
    editing.value = '';
    toast('已登录');
    await refresh();
  } catch (error) {
    accountError.value = message(error);
  } finally {
    busy.value = false;
  }
}

async function saveAccount(): Promise<void> {
  busy.value = true;
  accountError.value = '';
  try {
    await api.invoke('ui.saveAccount', {
      platform: editing.value,
      credential: credentialInput.value.trim(),
      label: labelInput.value.trim()
    });
    stopCountdown();
    editing.value = '';
    toast('账号已保存');
    await refresh();
  } catch (error) {
    accountError.value = message(error);
  } finally {
    busy.value = false;
  }
}

async function removeAccount(platform: Platform): Promise<void> {
  busy.value = true;
  try {
    await api.invoke('ui.removeAccount', { platform });
    toast('已移除');
    await refresh();
  } catch (error) {
    toast('移除失败：' + message(error));
  } finally {
    busy.value = false;
  }
}

let timer = 0;
onMounted(() => {
  void refresh();
  timer = window.setInterval(() => {
    if (!document.hidden && !busy.value && !statusRequest) void refresh();
  }, 8000);
});
onUnmounted(() => {
  disposed = true;
  statusRequest = null;
  stopCountdown();
  window.clearTimeout(toastTimer);
  if (timer) window.clearInterval(timer);
});
</script>
