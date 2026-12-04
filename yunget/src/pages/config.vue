<template>
  <div class="page">
    <header>
      <div>
        <h1>网盘</h1>
        <p class="sub">10 家网盘 · 凭据只存在宿主的加密存储里</p>
      </div>
      <span class="badge" :class="badgeClass">{{ badgeText }}</span>
    </header>

    <section class="grid">
      <div class="card"><span class="k">已登录</span><span class="v">{{ loggedCount }} / {{ platforms.length }}</span></div>
      <div class="card"><span class="k">下载目录</span><span class="v">{{ downloadDirInput || effectiveDir || '~/Downloads' }}</span></div>
      <div class="card"><span class="k">进行中</span><span class="v">{{ jobs.downloading ?? 0 }}</span></div>
      <div class="card"><span class="k">已完成</span><span class="v">{{ jobs.done ?? 0 }}</span></div>
    </section>

    <section class="actions">
      <button class="btn primary" :disabled="busy" @click="refresh">刷新状态</button>
      <button class="btn ghost" :disabled="busy" @click="saveSettings">保存设置</button>
    </section>

    <p v-if="errorLine" class="hint err">{{ errorLine }}</p>

    <section class="card-block">
      <h2>账号</h2>
      <div v-for="item in platforms" :key="item.platform" class="setting-row">
        <span>
          {{ item.name }}
          <span class="hint" style="display: block; margin: 2px 0 0">
            {{ item.loggedIn ? (item.label || '已登录') : '未登录' }}
          </span>
        </span>
        <span style="display: flex; gap: 8px">
          <button class="mini" @click="openAccount(item.platform)">{{ item.loggedIn ? '更新' : '登录' }}</button>
          <button v-if="item.loggedIn" class="mini" @click="removeAccount(item.platform)">移除</button>
        </span>
      </div>
      <p class="hint">{{ cookieHint }}</p>
    </section>

    <section v-if="editing" class="card-block">
      <h2>{{ editingName }} 账号</h2>

      <section v-if="availableModes.length > 1" class="actions" style="margin: 0 0 14px">
        <button
          v-for="mode in availableModes"
          :key="mode.value"
          class="btn"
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
        <p v-if="accountError" class="hint err">{{ accountError }}</p>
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
        <p v-if="accountError" class="hint err">{{ accountError }}</p>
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
        <p v-if="accountError" class="hint err">{{ accountError }}</p>
        <section class="actions" style="margin: 10px 0 0">
          <button class="btn ghost" :disabled="busy" @click="editing = ''">取消</button>
          <button class="btn primary" :disabled="busy" @click="verifySms">登录</button>
        </section>
      </template>
    </section>

    <section class="card-block">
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
          <input v-model="notifyInput" type="checkbox" />
          <span class="slider"></span>
        </label>
      </div>

      <section class="actions" style="margin: 18px 0 0">
        <button class="btn primary" :disabled="busy" @click="saveSettings">保存设置</button>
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
  };
  jobs: { total: number; downloading: number; done: number; failed: number };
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
const loginMode = ref<LoginMode>('cookie');
const accountInput = ref('');
const passwordInput = ref('');
const phoneInput = ref('');
const smsCodeInput = ref('');
const smsHint = ref('');
const countdown = ref(0);
const credentialInput = ref('');
const labelInput = ref('');
const accountError = ref('');
const toastText = ref('');
const toastVisible = ref(false);

const abilities = [
  { label: '解析分享', text: '10 家网盘都能识别，支持提取码，也能从「提取码: xxxx」这类文本里自动取' },
  { label: '浏览目录', text: '列出个人网盘目录，或按文件名搜索' },
  { label: '上传', text: '按平台走各自的通道：OSS 分片、预签名、S3 直传或单次表单' },
  { label: '下载', text: '交给执行环境的 curl，支持断点续传，文件直接落在服务器上' },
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

function toast(text: string): void {
  toastText.value = text;
  toastVisible.value = true;
  window.setTimeout(() => {
    toastVisible.value = false;
  }, 2200);
}

function applyStatus(status: Status): void {
  platforms.value = status.platforms;
  jobs.value = status.jobs;
  effectiveDir.value = status.settings.effectiveDownloadDir || '';
  // 用户正在输入时不要抢输入框。
  if (document.activeElement?.tagName !== 'INPUT') {
    downloadDirInput.value = status.settings.downloadDir;
    notifyInput.value = status.settings.notifyOnFinish;
  }
}

async function refresh(): Promise<void> {
  try {
    const status = (await api.invoke('ui.status', {})) as Status;
    applyStatus(status);
    errorLine.value = '';
  } catch (error) {
    errorLine.value = '读取状态失败：' + message(error);
  }
}

async function saveSettings(): Promise<void> {
  busy.value = true;
  try {
    const result = (await api.invoke('ui.saveSettings', {
      downloadDir: downloadDirInput.value.trim(),
      notifyOnFinish: notifyInput.value
    })) as { settings: Status['settings'] };
    downloadDirInput.value = result.settings.downloadDir;
    toast('设置已保存');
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
  downloadDirInput.value = '';
}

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
  countdown.value = 0;
  accountError.value = '';
}

function switchMode(mode: LoginMode): void {
  loginMode.value = mode;
  accountError.value = '';
}

function startCountdown(): void {
  countdown.value = 60;
  const timer = window.setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0) window.clearInterval(timer);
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
  timer = window.setInterval(() => void refresh(), 8000);
});
onUnmounted(() => {
  if (timer) window.clearInterval(timer);
});
</script>
