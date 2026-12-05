<template>
  <div class="page">
    <header class="hero">
      <div>
        <h1>QQ 桥接</h1>
        <p class="sub">在 QQ 私聊里发消息，让 AiCode 执行任务并把结果发回来。</p>
      </div>
      <span class="badge" :class="statusClass">
        <span class="dot"></span>{{ statusLabel }}
      </span>
    </header>

    <section class="statusbar">
      <div class="stat">
        <span class="stat-label">机器人</span>
        <span class="stat-value">{{ status.botName || '—' }}</span>
      </div>
      <div class="stat">
        <span class="stat-label">待审批</span>
        <span class="stat-value" :class="{ hot: status.pendingApprovals > 0 }">
          {{ status.pendingApprovals }}
        </span>
      </div>
      <div class="stat wide">
        <span class="stat-label">最近来源</span>
        <span class="stat-value mono">{{ status.lastSenderOpenId || '—' }}</span>
      </div>
    </section>

    <p v-if="status.error" class="error">{{ status.error }}</p>

    <section class="card">
      <button class="card-head" @click="toggle('guide')">
        <span class="head-left">
          <h2>怎么弄到 AppID 和 AppSecret</h2>
          <span class="head-state">{{ status.hasSecret ? '已配置' : '约 3 分钟' }}</span>
        </span>
        <span class="chev" :class="{ open: open.guide }">›</span>
      </button>

      <div v-if="open.guide" class="body">
        <ol class="steps">
          <li>
            <span class="step-title">打开 QQ 开放平台</span>
            <span class="step-body">
              浏览器访问 <code>q.qq.com</code>，用手机 QQ 扫码登录。
              首次登录会自动完成注册并绑定你的 QQ 号。
            </span>
          </li>
          <li>
            <span class="step-title">创建机器人</span>
            <span class="step-body">
              进入「我的机器人」→ 点「创建机器人」→ 填头像、昵称、简介。
              个人账号可创建 5 个。
            </span>
          </li>
          <li>
            <span class="step-title">复制凭证</span>
            <span class="step-body">
              进机器人管理页 →「开发设置」，复制 <strong>AppID</strong> 和
              <strong>AppSecret</strong>，填到上面的输入框。
            </span>
            <span class="step-warn">
              AppSecret 只显示一次，关掉页面就看不到了，务必当场保存。
            </span>
          </li>
          <li>
            <span class="step-title">配置沙箱（否则收不到消息）</span>
            <span class="step-body">
              新机器人默认只有沙箱环境可用。到「沙箱配置」→「消息列表配置」→
              添加你的 QQ 号为测试成员，然后扫码进入对话。
            </span>
          </li>
          <li>
            <span class="step-title">连上并测试</span>
            <span class="step-body">
              回到这里点「连接」，状态变成「已连接」后，
              在 QQ 里给机器人发一句话试试。
            </span>
          </li>
        </ol>

        <p class="hint">
          收不到消息时先查两处：沙箱成员有没有加你自己；凭证是不是复制时带了空格。
        </p>
        <div class="actions">
          <button class="btn" @click="openGuide('https://q.qq.com/qqbot')">打开开放平台</button>
          <button class="btn" @click="openGuide('https://bot.q.qq.com/wiki')">官方文档</button>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>连接设置</h2>
      <p class="hint">
        在 QQ 开放平台（q.qq.com）创建机器人，填入 AppID 与 AppSecret。
        插件自己连网关，不需要其它程序，也不需要公网 IP。
      </p>
      <aicode-field label="AppID">
        <aicode-input v-model="appId" placeholder="如 102012345" />
      </aicode-field>
      <aicode-field :label="status.hasSecret ? 'AppSecret（已保存，留空不改）' : 'AppSecret'">
        <aicode-input
          v-model="appSecret"
          type="password"
          placeholder="开放平台「开发设置」里的 AppSecret"
        />
      </aicode-field>

      <div class="actions">
        <button class="btn primary" :disabled="busy" @click="connect">
          {{ isConnected ? '重新连接' : '连接' }}
        </button>
        <button class="btn" :disabled="busy" @click="saveConnection">仅保存</button>
        <button v-if="isConnected" class="btn ghost" :disabled="busy" @click="disconnect">
          断开
        </button>
      </div>
      <p class="hint">只处理私聊，群聊消息直接忽略。</p>
    </section>

    <section class="card">
      <button class="card-head" @click="toggle('router')">
        <span class="head-left">
          <h2>智能路由</h2>
          <span class="rec">推荐</span>
          <span class="head-state" :class="routerEnabled && routerReady ? 'on' : 'off'">
            {{ routerStateText }}
          </span>
        </span>
        <span class="chev" :class="{ open: open.router }">›</span>
      </button>

      <div v-if="open.router" class="body">
        <p class="hint">
          开启后消息先由插件模型判断：会话管理、问进度、闲聊直接处理，不写进会话上下文；
          真要干活才交给 AiCode。模型用你已在 AiCode 配置的供应商。
        </p>

        <div class="row-toggle">
          <span>启用智能路由</span>
          <label class="switch">
            <input v-model="routerEnabled" type="checkbox" @change="saveRouter" />
            <span class="switch-track"><span class="switch-thumb"></span></span>
          </label>
        </div>

        <div class="picker">
          <button class="picker-trigger" @click="togglePicker('provider')">
            <span class="picker-role">供应商</span>
            <span class="picker-value" :class="{ placeholder: !routerProvider }">
              {{ providerLabel }}
            </span>
            <span class="chev sm" :class="{ open: openPicker === 'provider' }">›</span>
          </button>
          <ul v-if="openPicker === 'provider'" class="picker-list">
            <li
              v-for="p in providers"
              :key="p.id"
              :class="{ active: p.id === routerProvider }"
              @click="pickProvider(p.id)"
            >
              <span>{{ p.name || p.id }}</span>
              <span v-if="p.id === routerProvider" class="tick">✓</span>
            </li>
            <li v-if="providers.length === 0" class="empty">没有可用供应商</li>
          </ul>
        </div>

        <div class="picker">
          <button
            class="picker-trigger"
            :class="{ disabled: models.length === 0 }"
            @click="models.length > 0 && togglePicker('model')"
          >
            <span class="picker-role">模型</span>
            <span class="picker-value" :class="{ placeholder: !routerModel }">
              {{ modelDisplay }}
            </span>
            <span class="chev sm" :class="{ open: openPicker === 'model' }">›</span>
          </button>
          <ul v-if="openPicker === 'model'" class="picker-list">
            <li
              v-for="m in models"
              :key="m.id"
              :class="{ active: m.id === routerModel }"
              @click="pickModel(m.id)"
            >
              <div class="opt-main">
                <span class="opt-title">{{ m.displayName || m.id }}</span>
                <span class="opt-sub">{{ modelMeta(m) }}</span>
              </div>
              <span v-if="m.id === routerModel" class="tick">✓</span>
            </li>
            <li v-if="models.length === 0" class="empty">请先选择供应商</li>
          </ul>
        </div>

        <div v-if="routerEnabled && routerReady" class="status-line ok">
          已生效：{{ providerLabel }} · {{ modelDisplay }}
        </div>
        <div v-else-if="routerEnabled" class="status-line warn">
          未生效：请选择供应商和模型
        </div>
        <p v-if="routerHint" class="hint">{{ routerHint }}</p>
      </div>
    </section>

    <section class="card">
      <button class="card-head" @click="toggle('reply')">
        <span class="head-left">
          <h2>回传与提示</h2>
          <span class="head-state">{{ config.replyMode === 'complete' ? '整段回传' : '增量回传' }}</span>
        </span>
        <span class="chev" :class="{ open: open.reply }">›</span>
      </button>

      <div v-if="open.reply" class="body">
        <p class="hint">
          QQ 官方机器人对同一条消息最多只能回 4 条。增量回传会把额度提前用光，
          长任务可能导致最终结果发不出去，所以推荐整段回传。
        </p>
        <label class="opt" :class="{ active: config.replyMode === 'complete' }">
          <input v-model="config.replyMode" type="radio" value="complete" @change="save" />
          <span>
            <strong>完成后整段回传</strong>
            <em>一轮结束后一次性发出完整结果</em>
          </span>
        </label>
        <label class="opt" :class="{ active: config.replyMode === 'stream' }">
          <input v-model="config.replyMode" type="radio" value="stream" @change="save" />
          <span>
            <strong>增量回传</strong>
            <em>边跑边推，消耗被动回复额度</em>
          </span>
        </label>

        <div class="grid">
          <aicode-field label="单条最大字数">
            <aicode-input
              :model-value="String(config.maxChunkChars)"
              type="number"
              @update:model-value="onChunkChange"
            />
          </aicode-field>
          <aicode-field label="增量间隔（毫秒）">
            <aicode-input
              :model-value="String(config.streamIntervalMs)"
              type="number"
              @update:model-value="onIntervalChange"
            />
          </aicode-field>
        </div>

        <div class="row-toggle">
          <span>
            收到消息先回「正在处理」
            <em class="row-note">会占用一条回复额度，长任务时建议关闭</em>
          </span>
          <label class="switch">
            <input v-model="config.typingHint" type="checkbox" @change="save" />
            <span class="switch-track"><span class="switch-thumb"></span></span>
          </label>
        </div>
      </div>
    </section>

    <section class="card">
      <button class="card-head" @click="toggle('allow')">
        <span class="head-left">
          <h2>自动放行的工具</h2>
          <span class="head-state">{{ config.autoAllowTools.length }} 项</span>
        </span>
        <span class="chev" :class="{ open: open.allow }">›</span>
      </button>

      <div v-if="open.allow" class="body">
        <p class="hint">
          这些工具不弹审批直接执行。其余工具（写文件、跑命令等）会推到 QQ，
          等你回 <code>/allow</code> 或 <code>/deny</code>。
        </p>
        <aicode-textarea v-model="allowText" :rows="3" placeholder="readFile, list, search" />
        <div class="actions">
          <button class="btn" :disabled="busy" @click="saveAllow">保存白名单</button>
        </div>
      </div>
    </section>

    <section class="card">
      <button class="card-head" @click="toggle('commands')">
        <span class="head-left">
          <h2>可用的指令</h2>
          <span class="head-state">{{ commands.length }} 项</span>
        </span>
        <span class="chev" :class="{ open: open.commands }">›</span>
      </button>

      <div v-if="open.commands" class="body">
        <p class="hint">
          桥接指令由插件自己执行；AiCode 内置指令会原样转给当前会话。
          不想记指令也行，用自然语言说就行。
        </p>
        <div class="cmd-group">
          <div class="cmd-group-title">桥接指令</div>
          <ul class="cmds">
            <li v-for="item in bridgeCommands" :key="item.cmd">
              <code>{{ item.cmd }}</code>
              <span>{{ item.desc }}</span>
            </li>
          </ul>
        </div>
        <div class="cmd-group">
          <div class="cmd-group-title">AiCode 内置（转给会话）</div>
          <ul class="cmds">
            <li v-for="item in hostCommands" :key="item.cmd">
              <code>{{ item.cmd }}</code>
              <span>{{ item.desc }}</span>
            </li>
          </ul>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';

interface BridgeStatus {
  running: boolean;
  status: string;
  error: string;
  appId: string;
  botName: string;
  botId: string;
  lastSenderOpenId?: string;
  connectedAt: number;
  lastMessageAt: number;
  pendingApprovals: number;
  hasSecret?: boolean;
}

interface BridgeConfig {
  replyMode: 'complete' | 'stream';
  autoAllowTools: string[];
  maxChunkChars: number;
  streamIntervalMs: number;
  typingHint: boolean;
}

const status = reactive<BridgeStatus>({
  running: false,
  status: 'idle',
  error: '',
  appId: '',
  botName: '',
  botId: '',
  lastSenderOpenId: '',
  connectedAt: 0,
  lastMessageAt: 0,
  pendingApprovals: 0
});

// 初值跟随后端默认，避免接口失败时把旧默认值显示成当前设置
const config = reactive<BridgeConfig>({
  replyMode: 'complete',
  autoAllowTools: [],
  maxChunkChars: 1800,
  streamIntervalMs: 2500,
  typingHint: false
});

const appId = ref('');
const appSecret = ref('');
const busy = ref(false);
const allowText = ref('');
const routerEnabled = ref(false);
const routerProvider = ref('');
const routerModel = ref('');
const routerHint = ref('');
const providers = ref<Array<{ id: string; name?: string }>>([]);
const openPicker = ref<'provider' | 'model' | null>(null);
const routerReady = computed(() => Boolean(routerProvider.value && routerModel.value));

interface ModelInfo {
  id: string;
  displayName?: string;
  contextTokens?: number | null;
  supportsTools?: boolean;
  inputCostUsdPerM?: number | null;
  outputCostUsdPerM?: number | null;
}
const models = ref<ModelInfo[]>([]);

const open = reactive({ guide: false, router: false, reply: false, allow: false, commands: false });

function openGuide(url: string): void {
  aicode.ui.openUrl(url);
}

function toggle(key: keyof typeof open): void {
  open[key] = !open[key];
}

const isConnected = computed(() => status.status === 'connected');

const statusLabel = computed(() => {
  if (status.status === 'connected') return '已连接';
  if (status.status === 'connecting') return '连接中';
  if (status.status === 'error') return '连接失败';
  if (status.status === 'disconnected') return '已断开';
  return '未连接';
});

const statusClass = computed(() => {
  if (status.status === 'connected') return 'ok';
  if (status.status === 'error' || status.status === 'disconnected') return 'warn';
  return 'muted';
});

const routerStateText = computed(() => {
  if (!routerEnabled.value) return '关闭';
  if (!routerReady.value) return '待配置';
  return '已开启';
});

const bridgeCommands = [
  { cmd: '直接发文字', desc: '交给当前绑定的会话执行' },
  { cmd: '/new [标题]', desc: '新建会话并绑定' },
  { cmd: '/list', desc: '列出当前工作区会话' },
  { cmd: '/use <序号>', desc: '绑定到已有会话' },
  { cmd: '/stop', desc: '停止当前执行' },
  { cmd: '/status', desc: '查看执行进度与待审批' },
  { cmd: '/allow [序号]', desc: '允许一次工具调用' },
  { cmd: '/deny [序号]', desc: '拒绝一次工具调用' },
  { cmd: '/plan', desc: '切到 PLAN 模式（只出方案）' },
  { cmd: '/build', desc: '切回 BUILD 模式（可改文件）' },
  { cmd: '/send <路径>', desc: '把工作区文件发回 QQ' },
  { cmd: '/answer <序号>', desc: '回答 AI 的提问' },
  { cmd: '/approve', desc: '批准 AI 的执行计划' },
  { cmd: '/refine', desc: '让 AI 继续调整计划' },
  { cmd: '/mode', desc: '查看或切换回复模式' },
  { cmd: '/unbind', desc: '解除绑定' },
  { cmd: '/help', desc: '显示用法说明' }
];

const hostCommands = [
  { cmd: '/compress', desc: '压缩当前会话上下文' },
  { cmd: '/init', desc: '分析代码库并生成项目规则' },
  { cmd: '/usage', desc: '查看调用次数与 token 用量' },
  { cmd: '/goal', desc: '查看或设定持续目标' },
  { cmd: '/技能名', desc: '触发已启用的技能' }
];

const commands = [...bridgeCommands, ...hostCommands];

const currentModel = computed(() => models.value.find((m) => m.id === routerModel.value));
const providerLabel = computed(() => {
  const p = providers.value.find((x) => x.id === routerProvider.value);
  return p ? p.name || p.id : '未选择';
});
const modelDisplay = computed(() => {
  if (!routerModel.value) return models.value.length === 0 ? '请先选择供应商' : '未选择';
  return currentModel.value?.displayName || routerModel.value;
});

let timer: number | undefined;

async function invoke<T>(handler: string, args?: Record<string, unknown>): Promise<T> {
  return (await aicode.invoke(handler, args ?? {})) as T;
}

async function refresh(): Promise<void> {
  try {
    const next = await invoke<BridgeStatus>('ui.status');
    Object.assign(status, next);
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error);
  }
}

async function loadConfig(): Promise<void> {
  try {
    const next = await invoke<
      BridgeConfig & {
        qqbot?: { appId?: string };
        modelRouter?: { enabled?: boolean; providerId?: string; model?: string };
        hasSecret?: boolean;
      }
    >('ui.getConfig');
    Object.assign(config, next);
    allowText.value = (next.autoAllowTools ?? []).join(', ');
    appId.value = next.qqbot?.appId ?? '';
    routerEnabled.value = next.modelRouter?.enabled === true;
    routerProvider.value = next.modelRouter?.providerId ?? '';
    routerModel.value = next.modelRouter?.model ?? '';
    status.hasSecret = Boolean(next.hasSecret);
    // 已保存过供应商时补加载模型列表，否则选择器会一直显示为不可用
    if (routerProvider.value) await loadModelsFor(routerProvider.value);
  } catch {
    // 首次安装还没写入时用默认值
  }
}

async function withBusy(fn: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await fn();
  } catch (error) {
    aicode.toast(error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = false;
    await refresh();
  }
}

async function saveConnection(): Promise<void> {
  await withBusy(async () => {
    const payload: Record<string, unknown> = { appId: appId.value };
    if (appSecret.value.trim()) payload.appSecret = appSecret.value.trim();
    const saved = await invoke<{ hasSecret?: boolean }>('ui.saveConfig', payload);
    status.hasSecret = Boolean(saved?.hasSecret);
    appSecret.value = '';
    aicode.toast('凭证已保存');
  });
}

function connect(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.saveConfig', {
      appId: appId.value,
      ...(appSecret.value.trim() ? { appSecret: appSecret.value.trim() } : {})
    });
    appSecret.value = '';
    const result = await invoke<{ ok: boolean; message: string }>('ui.connect');
    aicode.toast(result.message);
  });
}

function disconnect(): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.disconnect');
    aicode.toast(result.message);
  });
}

function togglePicker(which: 'provider' | 'model'): void {
  openPicker.value = openPicker.value === which ? null : which;
}

async function pickProvider(id: string): Promise<void> {
  routerProvider.value = id;
  openPicker.value = null;
  await onProviderChange();
}

async function pickModel(id: string): Promise<void> {
  routerModel.value = id;
  openPicker.value = null;
  await saveRouter();
}

function modelMeta(m: ModelInfo): string {
  const parts: string[] = [];
  const ctx = formatContext(m.contextTokens);
  if (ctx) parts.push(ctx);
  if (m.supportsTools) parts.push('支持工具');
  if (m.inputCostUsdPerM != null) parts.push(`入 $${m.inputCostUsdPerM}/M`);
  if (m.outputCostUsdPerM != null) parts.push(`出 $${m.outputCostUsdPerM}/M`);
  return parts.join(' · ');
}

function formatContext(tokens?: number | null): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M 上下文`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K 上下文`;
  return `${tokens} 上下文`;
}

async function loadProviders(): Promise<void> {
  try {
    const result = await invoke<{ providers: Array<{ id: string; name?: string }> }>(
      'ui.listProviders'
    );
    providers.value = result.providers ?? [];
    if (providers.value.length === 0) {
      routerHint.value = 'AiCode 里还没有配置任何模型供应商，请先在设置里添加。';
    }
  } catch (error) {
    routerHint.value = `读取供应商失败：${error instanceof Error ? error.message : ''}`;
  }
}

async function loadModelsFor(providerId: string): Promise<void> {
  try {
    const result = await invoke<{ models: ModelInfo[] }>('ui.listModels', { providerId });
    models.value = result.models ?? [];
    routerHint.value = models.value.length === 0 ? '该供应商下没有可用模型。' : '';
  } catch (error) {
    routerHint.value = `读取模型失败：${error instanceof Error ? error.message : ''}`;
  }
}

async function onProviderChange(): Promise<void> {
  routerModel.value = '';
  models.value = [];
  if (!routerProvider.value) {
    routerHint.value = '';
    await saveRouter();
    return;
  }
  await loadModelsFor(routerProvider.value);
  await saveRouter();
}

async function saveRouter(): Promise<void> {
  await withBusy(async () => {
    await invoke('ui.saveConfig', {
      modelRouterEnabled: routerEnabled.value,
      modelProviderId: routerProvider.value,
      modelName: routerModel.value
    });
    if (routerEnabled.value && (!routerProvider.value || !routerModel.value)) {
      routerHint.value = '已启用但还没选模型，此时不生效，消息仍直接进会话。';
    }
  });
}

function onChunkChange(value: string): void {
  const next = Number.parseInt(value, 10);
  if (Number.isFinite(next)) {
    config.maxChunkChars = next;
    void save();
  }
}

function onIntervalChange(value: string): void {
  const next = Number.parseInt(value, 10);
  if (Number.isFinite(next)) {
    config.streamIntervalMs = next;
    void save();
  }
}

async function save(): Promise<void> {
  try {
    await invoke('ui.saveConfig', {
      replyMode: config.replyMode,
      maxChunkChars: config.maxChunkChars,
      streamIntervalMs: config.streamIntervalMs,
      typingHint: config.typingHint
    });
  } catch (error) {
    aicode.toast(error instanceof Error ? error.message : String(error));
  }
}

async function saveAllow(): Promise<void> {
  await withBusy(async () => {
    const list = allowText.value
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    await invoke('ui.saveConfig', { autoAllowTools: list });
    allowText.value = list.join(', ');
    config.autoAllowTools = list;
    aicode.toast('白名单已保存');
  });
}

onMounted(async () => {
  await Promise.all([refresh(), loadConfig()]);
  await loadProviders();
  timer = window.setInterval(refresh, 3000);
});

onUnmounted(() => {
  if (timer) window.clearInterval(timer);
});
</script>

<style>
:root {
  color-scheme: light dark;
}

body {
  margin: 0;
  background: var(--aicode-bg);
  color: var(--aicode-on-surface);
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
}

.page {
  max-width: 720px;
  margin: 0 auto;
  padding: 18px 16px 40px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.hero h1 {
  margin: 0 0 5px;
  font-size: 21px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.sub {
  margin: 0;
  font-size: 13px;
  opacity: 0.62;
  line-height: 1.55;
}

.badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  background: var(--aicode-surface);
  border: 1px solid rgba(128, 128, 128, 0.22);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.badge.ok {
  color: var(--aicode-success);
  border-color: color-mix(in srgb, var(--aicode-success) 40%, transparent);
  background: color-mix(in srgb, var(--aicode-success) 10%, var(--aicode-surface));
}

.badge.warn {
  color: var(--aicode-warning);
  border-color: color-mix(in srgb, var(--aicode-warning) 40%, transparent);
  background: color-mix(in srgb, var(--aicode-warning) 10%, var(--aicode-surface));
}

.badge.muted {
  opacity: 0.75;
}

.statusbar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: rgba(128, 128, 128, 0.14);
  border-radius: 12px;
  overflow: hidden;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 11px 13px;
  background: var(--aicode-surface);
  min-width: 0;
}

.stat.wide {
  grid-column: 1 / -1;
}

.stat-label {
  font-size: 11.5px;
  opacity: 0.55;
}

.stat-value {
  font-size: 13.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-value.hot {
  color: var(--aicode-warning);
  font-weight: 600;
}

.card {
  background: var(--aicode-surface);
  border-radius: 14px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  border: 1px solid rgba(128, 128, 128, 0.12);
}

.card h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 24px;
  padding: 2px 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.head-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.head-state {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.14);
  opacity: 0.8;
  white-space: nowrap;
}

.head-state.on {
  color: var(--aicode-success);
  background: color-mix(in srgb, var(--aicode-success) 14%, transparent);
  opacity: 1;
}

.head-state.off {
  opacity: 0.6;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 11px;
}


.rec {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  padding: 2px 7px;
  border-radius: 999px;
  color: var(--aicode-primary);
  background: color-mix(in srgb, var(--aicode-primary) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--aicode-primary) 30%, transparent);
}

.steps {
  margin: 0;
  padding: 0 0 0 4px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 14px;
  counter-reset: step;
}

.steps li {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 30px;
  position: relative;
}

.steps li::before {
  counter-increment: step;
  content: counter(step);
  position: absolute;
  left: 0;
  top: 0;
  width: 21px;
  height: 21px;
  border-radius: 50%;
  font-size: 11.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--aicode-primary);
  background: color-mix(in srgb, var(--aicode-primary) 14%, transparent);
}

.step-title {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.5;
}

.step-body {
  font-size: 12.5px;
  opacity: 0.72;
  line-height: 1.62;
}

.step-warn {
  font-size: 12px;
  line-height: 1.55;
  color: var(--aicode-warning);
  background: color-mix(in srgb, var(--aicode-warning) 10%, transparent);
  border-radius: 8px;
  padding: 7px 10px;
  margin-top: 2px;
}

.hint {
  margin: 0;
  font-size: 12.5px;
  opacity: 0.68;
  line-height: 1.62;
}

.error {
  margin: 0;
  font-size: 12.5px;
  color: var(--aicode-error);
  padding: 9px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--aicode-error) 10%, transparent);
}

.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.btn {
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid rgba(128, 128, 128, 0.28);
  background: transparent;
  color: inherit;
  font-size: 13.5px;
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.btn:active {
  opacity: 0.7;
}

.btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.btn.primary {
  background: var(--aicode-primary);
  border-color: transparent;
  color: #fff;
  font-weight: 500;
}

.btn.ghost {
  opacity: 0.72;
}

.row-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  font-size: 13.5px;
  line-height: 1.5;
}

.row-note {
  display: block;
  font-style: normal;
  font-size: 11.5px;
  opacity: 0.55;
  margin-top: 2px;
}

.switch {
  position: relative;
  display: inline-flex;
  flex: none;
  cursor: pointer;
}

.switch input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.switch-track {
  display: block;
  width: 44px;
  height: 26px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.3);
  transition: background 0.18s ease;
  position: relative;
}

.switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  transition: transform 0.18s ease;
}

.switch input:checked + .switch-track {
  background: var(--aicode-primary);
}

.switch input:checked + .switch-track .switch-thumb {
  transform: translateX(18px);
}

.picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.picker-trigger {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 12px 14px;
  border-radius: 11px;
  border: 1px solid rgba(128, 128, 128, 0.22);
  background: var(--aicode-bg);
  color: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}

.picker-trigger:active {
  border-color: var(--aicode-primary);
}

.picker-trigger.disabled {
  opacity: 0.5;
  cursor: default;
}

.picker-role {
  flex: none;
  font-size: 12px;
  opacity: 0.5;
  min-width: 40px;
}

.picker-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-value.placeholder {
  opacity: 0.42;
}

.chev {
  flex: none;
  font-size: 18px;
  line-height: 1;
  opacity: 0.35;
  transform: rotate(90deg);
  transition: transform 0.16s ease;
}

.chev.open {
  transform: rotate(-90deg);
}

.chev.sm {
  font-size: 16px;
}

.picker-list {
  margin: 0;
  padding: 4px;
  list-style: none;
  border-radius: 12px;
  background: var(--aicode-surface);
  border: 1px solid rgba(128, 128, 128, 0.2);
  max-height: 320px;
  overflow-y: auto;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
}

.picker-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px;
  border-radius: 9px;
  font-size: 13.5px;
  cursor: pointer;
}

.picker-list li + li {
  border-top: 1px solid rgba(128, 128, 128, 0.09);
}

.picker-list li:active {
  background: rgba(128, 128, 128, 0.1);
}

.picker-list li.active {
  color: var(--aicode-primary);
}

.picker-list li.empty {
  opacity: 0.5;
  cursor: default;
  justify-content: center;
  font-size: 12.5px;
}

.opt-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.opt-title {
  font-size: 13.5px;
}

.opt-sub {
  font-size: 11.5px;
  opacity: 0.58;
  line-height: 1.4;
}

.tick {
  flex: none;
  color: var(--aicode-primary);
  font-weight: 700;
}

.status-line {
  font-size: 12.5px;
  padding: 9px 12px;
  border-radius: 10px;
  line-height: 1.5;
}

.status-line.ok {
  color: var(--aicode-success);
  background: color-mix(in srgb, var(--aicode-success) 10%, transparent);
}

.status-line.warn {
  color: var(--aicode-warning);
  background: color-mix(in srgb, var(--aicode-warning) 12%, transparent);
}

.opt {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 11px 13px;
  border-radius: 11px;
  border: 1px solid rgba(128, 128, 128, 0.2);
  cursor: pointer;
}

.opt.active {
  border-color: var(--aicode-primary);
  background: color-mix(in srgb, var(--aicode-primary) 6%, transparent);
}

.opt input {
  margin-top: 3px;
  accent-color: var(--aicode-primary);
}

.opt span {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.opt strong {
  font-size: 13.5px;
  font-weight: 600;
}

.opt em {
  font-style: normal;
  font-size: 12px;
  opacity: 0.62;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.cmd-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cmd-group-title {
  font-size: 11.5px;
  opacity: 0.5;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.cmds {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}

.cmds li {
  display: flex;
  gap: 10px;
  align-items: baseline;
}

.cmds code {
  flex: none;
  min-width: 108px;
  font-size: 12px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(128, 128, 128, 0.13);
}

.cmds span {
  opacity: 0.72;
  line-height: 1.5;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.94em;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(128, 128, 128, 0.13);
}

@media (max-width: 420px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
