<template>
  <div class="page">
    <header>
      <svg class="page-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5zM8.5 12l2.5 2.5 4.5-5" />
      </svg>
      <h1>ARTEX Ops</h1>
      <p class="sub">对话式渗透编排</p>
      <span role="status" class="badge" :class="modeClass">{{ badgeText }}</span>
    </header>

    <section class="grid">
      <div class="card">
        <span class="k">执行环境</span>
        <span class="v">{{ modeLabel }}</span>
        <span class="note">网络模式：{{ networkModeLabel }}</span>
      </div>
      <div class="card">
        <span class="k">主机名 / 主目录</span>
        <span class="v">{{ status.hostname || '未知' }}</span>
        <span class="note mono">{{ status.home || '未知' }}</span>
      </div>
      <div class="card">
        <span class="k">Node</span>
        <span class="v">{{ status.nodeAvailable ? '可用' : '不可用' }}</span>
        <span class="note mono">{{ status.nodeVersion || (status.nodeAvailable ? '版本未知' : '未检测到 node') }}</span>
      </div>
      <div class="card">
        <span class="k">数据目录</span>
        <span class="path">{{ dataDir || '未知' }}</span>
      </div>
    </section>

    <div v-if="errorText" role="alert" class="alert error">{{ errorText }}</div>

    <section class="card-block">
      <h2>当前 mission</h2>
      <template v-if="status.mission">
        <div class="row">
          <span class="k">目标</span>
          <span class="row-value">{{ status.mission.goal || '（未填写）' }}</span>
        </div>
        <div class="row">
          <span class="k">阶段 / 状态</span>
          <span class="row-value">
            <code>{{ status.mission.phase || '未知' }}</code> · <code>{{ status.mission.state || '未知' }}</code>
          </span>
        </div>
        <div v-if="missionScope" class="row">
          <span class="k">范围</span>
          <span class="row-value">{{ missionScope }}</span>
        </div>
      </template>
      <p v-else class="empty">还没有进行中的 mission</p>
      <section class="counts">
        <div class="card"><span class="k">事实 facts</span><span class="v">{{ status.counts.facts }}</span></div>
        <div class="card"><span class="k">候选 candidates</span><span class="v">{{ status.counts.candidates }}</span></div>
        <div class="card"><span class="k">漏洞 findings</span><span class="v">{{ status.counts.findings }}</span></div>
        <div class="card"><span class="k">资产 assets</span><span class="v">{{ status.counts.assets }}</span></div>
        <div class="card"><span class="k">意图 intents</span><span class="v">{{ status.counts.intents }}</span></div>
      </section>
    </section>

    <section class="card-block">
      <h2>监听与桥</h2>
      <div class="row">
        <span class="k">OOB 监听</span>
        <span class="row-value">
          <template v-if="status.oob.listening">{{ oobText }}</template>
          <template v-else>未启动</template>
        </span>
      </div>
      <div v-if="status.mode === 'remote'" class="row">
        <span class="k">远程桥</span>
        <span class="row-value">
          <template v-if="status.bridge.running">运行中<template v-if="status.bridge.port !== undefined"> · 端口 {{ status.bridge.port }}</template><template v-if="status.bridge.version"> · v{{ status.bridge.version }}</template></template>
          <template v-else>未启动</template>
        </span>
      </div>
      <div v-if="status.bridge.forwardUrl" class="row">
        <span class="k">转发地址</span>
        <code>{{ status.bridge.forwardUrl }}</code>
      </div>
      <div v-if="status.bridge.error" class="row">
        <span class="k">桥错误</span>
        <span class="row-value err">{{ status.bridge.error }}</span>
      </div>
      <section class="actions">
        <button class="btn" :disabled="busy || restarting" @click="doRefresh">{{ busy ? '刷新中…' : '刷新状态' }}</button>
        <button class="btn primary" :disabled="busy || restarting" @click="restartBridge">{{ restarting ? '重启中…' : '重启网络桥/监听' }}</button>
      </section>
    </section>

    <section class="card-block">
      <h2>设置</h2>
      <div class="field">
        <label id="network-mode-label">网络模式</label>
        <div class="select" :class="{ open: modeOpen }">
          <button
            id="network-mode"
            type="button"
            class="select-trigger"
            aria-haspopup="listbox"
            :aria-expanded="modeOpen"
            aria-labelledby="network-mode-label"
            @click="modeOpen = !modeOpen"
          >
            <span>{{ modeOptions.find((o) => o.value === form.networkMode)?.label || '请选择' }}</span>
            <span class="select-arrow" aria-hidden="true"></span>
          </button>
          <ul v-if="modeOpen" class="select-menu" role="listbox" aria-labelledby="network-mode-label">
            <li v-for="option in modeOptions" :key="option.value">
              <button
                type="button"
                class="select-option"
                role="option"
                :aria-selected="form.networkMode === option.value"
                :class="{ active: form.networkMode === option.value }"
                @click="pickMode(option.value)"
              >
                <span class="select-option-label">{{ option.label }}</span>
                <span class="select-option-note">{{ option.note }}</span>
              </button>
            </li>
          </ul>
        </div>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="bind-host">OOB 绑定地址</label>
          <input id="bind-host" v-model="form.bindHost" class="text-input" placeholder="127.0.0.1" autocomplete="off" />
        </div>
        <div class="field">
          <label for="bind-port">OOB 端口（0 = 随机）</label>
          <input id="bind-port" v-model="form.port" class="text-input" inputmode="numeric" placeholder="0" autocomplete="off" />
        </div>
        <div class="field">
          <label for="public-host">公开地址（publicHost）</label>
          <input id="public-host" v-model="form.publicHost" class="text-input" placeholder="留空用本机网卡地址" autocomplete="off" />
          <p class="hint">目标可达的 IP/域名，留空则使用本机网卡地址。</p>
        </div>
        <div class="field">
          <label for="public-port">公开端口（publicPort，可空）</label>
          <input id="public-port" v-model="form.publicPort" class="text-input" inputmode="numeric" placeholder="留空表示不指定" autocomplete="off" />
        </div>
        <div class="field">
          <label for="dns-domain">DNS 域名（dnsDomain，可空）</label>
          <input id="dns-domain" v-model="form.dnsDomain" class="text-input" placeholder="例如 oob.example.com" autocomplete="off" />
        </div>
      </div>
      <section class="actions">
        <button class="btn primary" :disabled="busy || saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
      </section>
    </section>

    <section class="card-block help-block">
      <h2>用途</h2>
      <p class="purpose">按阶段推进的授权渗透测试编排：在对话里定目标、领任务、做探测、写回证据，最后出报告。适合多漏洞类型不要漏、盲漏洞要回连确证、长任务要跨会话续跑的场景；支持本地容器与 SSH 远程两种执行环境。</p>
      <h2>怎么用</h2>
      <ol class="steps">
        <li>在对话里说「用 ARTEX 方法测 &lt;目标&gt;」，并说明授权范围。</li>
        <li>每轮先看 <code>pt_next</code> 给的下一步，照它执行并写回结果。</li>
        <li>测完用 <code>pt_mission action=report</code> 生成报告。</li>
      </ol>
      <h2>工具（31）</h2>
      <div class="tool-groups">
        <div v-for="group in toolGroups" :key="group.name" class="tool-group">
          <span class="k">{{ group.name }}</span>
          <span class="tool-items">
            <span v-for="tool in group.items" :key="tool.name" class="tool-item">
              <span class="tool-label">{{ tool.label }}</span>
              <code class="tool-code">{{ tool.name }}</code>
            </span>
          </span>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';

type NetworkMode = 'auto' | 'local' | 'remote';
type Mode = 'local' | 'remote' | 'unknown';

interface OobConfig {
  bindHost: string;
  port: number;
  publicHost: string;
  publicPort: number | null;
  dnsDomain: string;
}

interface PluginConfig {
  networkMode: NetworkMode;
  oob: OobConfig;
}

interface OobStatus {
  listening: boolean;
  bindHost?: string;
  port?: number;
  publicHost?: string;
  baseUrl?: string;
}

interface BridgeStatus {
  running: boolean;
  version?: string;
  port?: number;
  forwardUrl?: string;
  error?: string;
}

interface MissionInfo {
  id: string;
  goal: string;
  scope: string[];
  phase: string;
  state: string;
}

interface Counts {
  facts: number;
  candidates: number;
  findings: number;
  assets: number;
  intents: number;
}

interface StatusPayload {
  mode: Mode;
  networkMode: NetworkMode;
  hostname: string;
  home: string;
  nodeAvailable: boolean;
  nodeVersion: string;
  dataDir: string;
  config: PluginConfig;
  bridge: BridgeStatus;
  oob: OobStatus;
  mission: MissionInfo | null;
  counts: Counts;
  error?: string;
}

interface AicodeBridge {
  invoke<T = unknown>(handler: string, args?: Record<string, unknown>): Promise<T>;
  context?: () => Promise<Record<string, unknown> | null>;
  toast?: (message: string) => Promise<unknown>;
}

const DEFAULT_CONFIG: PluginConfig = {
  networkMode: 'auto',
  oob: { bindHost: '127.0.0.1', port: 0, publicHost: '', publicPort: null, dnsDomain: '' }
};

function defaultStatus(): StatusPayload {
  return {
    mode: 'unknown',
    networkMode: 'auto',
    hostname: '',
    home: '',
    nodeAvailable: false,
    nodeVersion: '',
    dataDir: '',
    config: { networkMode: DEFAULT_CONFIG.networkMode, oob: { ...DEFAULT_CONFIG.oob } },
    bridge: { running: false },
    oob: { listening: false },
    mission: null,
    counts: { facts: 0, candidates: 0, findings: 0, assets: 0, intents: 0 }
  };
}

const status = ref<StatusPayload>(defaultStatus());
const form = reactive({
  networkMode: 'auto' as NetworkMode,
  bindHost: '127.0.0.1',
  port: '',
  publicHost: '',
  publicPort: '',
  dnsDomain: ''
});
interface ModeOption {
  value: NetworkMode;
  label: string;
  note: string;
}

interface ToolItem {
  name: string;
  label: string;
}

interface ToolGroup {
  name: string;
  items: ToolItem[];
}

const toolGroups: ToolGroup[] = [
  {
    name: '规划',
    items: [
      { name: 'pt_next', label: '下一步' },
      { name: 'pt_state', label: '全局态势' },
      { name: 'pt_mission', label: '任务' },
      { name: 'pt_phase', label: '阶段' },
      { name: 'pt_intent', label: '意图队列' },
      { name: 'pt_worker', label: '工作者' },
      { name: 'pt_goal', label: '子目标' },
      { name: 'pt_hint', label: '用户提示' }
    ]
  },
  {
    name: '记录',
    items: [
      { name: 'pt_asset', label: '资产' },
      { name: 'pt_fact_add', label: '记事实' },
      { name: 'pt_fact_list', label: '查事实' },
      { name: 'pt_trace', label: '过程' },
      { name: 'pt_graph', label: '图谱' },
      { name: 'pt_coverage', label: '覆盖矩阵' },
      { name: 'pt_cred', label: '凭据' },
      { name: 'pt_defense', label: '防护画像' },
      { name: 'pt_chain_plan', label: '建攻击链' },
      { name: 'pt_chain_advance', label: '推进链' }
    ]
  },
  {
    name: '验证',
    items: [
      { name: 'pt_probe', label: '主动探针' },
      { name: 'pt_authz', label: '越权差分' },
      { name: 'pt_bypass', label: '绕过' },
      { name: 'pt_oob_new', label: '建回连点' },
      { name: 'pt_oob_poll', label: '查回连' },
      { name: 'pt_oob_payload', label: '回连载荷' },
      { name: 'pt_candidate', label: '候选漏洞' },
      { name: 'pt_finding', label: '确认漏洞' },
      { name: 'pt_evidence_save', label: '存证据' },
      { name: 'pt_recon', label: '资产发现' },
      { name: 'pt_nuclei', label: 'nuclei 桥接' },
      { name: 'pt_biz', label: '业务逻辑' },
      { name: 'pt_record', label: '录制流量' }
    ]
  }
];

const modeOptions: ModeOption[] = [
  { value: 'auto', label: '自动检测', note: '按当前执行环境自动选择（本地容器 / SSH 远程）' },
  { value: 'local', label: '本地容器', note: '网络请求、OOB 监听与录制代理都在本机容器内进行' },
  { value: 'remote', label: 'SSH 远程桥', note: '部署桥进程到当前远程服务器，并从服务器发起请求' }
];
const modeOpen = ref(false);

function pickMode(value: NetworkMode): void {
  form.networkMode = value;
  modeOpen.value = false;
}

const busy = ref(false);
const saving = ref(false);
const restarting = ref(false);
const errorLine = ref('');
const contextDataDir = ref('');
let formLoaded = false;

function hostApi(): AicodeBridge | undefined {
  return (window as unknown as { aicode?: AicodeBridge }).aicode;
}

function requireApi(): AicodeBridge {
  const api = hostApi();
  if (!api) throw new Error('页面宿主接口不可用');
  return api;
}

function toast(message: string): void {
  try {
    const result = hostApi()?.toast?.(message);
    if (result && typeof result.catch === 'function') result.catch(() => undefined);
  } catch {
    // toast 只是反馈，失败不影响主流程。
  }
}

function describeError(value: unknown): string {
  if (value instanceof Error && value.message) return value.message;
  const text = String(value ?? '');
  return text || '未知错误';
}

function isNetworkMode(value: unknown): value is NetworkMode {
  return value === 'auto' || value === 'local' || value === 'remote';
}

function normalizeConfig(raw: unknown, fallback: PluginConfig): PluginConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<PluginConfig> & { oob?: Partial<OobConfig> };
  const oob = (input.oob && typeof input.oob === 'object' ? input.oob : {}) as Partial<OobConfig>;
  return {
    networkMode: isNetworkMode(input.networkMode) ? input.networkMode : fallback.networkMode,
    oob: {
      bindHost: typeof oob.bindHost === 'string' ? oob.bindHost : fallback.oob.bindHost,
      port: typeof oob.port === 'number' && Number.isFinite(oob.port) ? oob.port : fallback.oob.port,
      publicHost: typeof oob.publicHost === 'string' ? oob.publicHost : fallback.oob.publicHost,
      publicPort: typeof oob.publicPort === 'number' && Number.isFinite(oob.publicPort) ? oob.publicPort : null,
      dnsDomain: typeof oob.dnsDomain === 'string' ? oob.dnsDomain : fallback.oob.dnsDomain
    }
  };
}

function normalizeStatus(raw: Partial<StatusPayload> | null | undefined): StatusPayload {
  const base = defaultStatus();
  if (!raw || typeof raw !== 'object') return base;
  const mode: Mode = raw.mode === 'local' || raw.mode === 'remote' ? raw.mode : 'unknown';
  const networkMode = isNetworkMode(raw.networkMode) ? raw.networkMode : base.networkMode;
  return {
    mode,
    networkMode,
    hostname: typeof raw.hostname === 'string' ? raw.hostname : '',
    home: typeof raw.home === 'string' ? raw.home : '',
    nodeAvailable: raw.nodeAvailable === true,
    nodeVersion: typeof raw.nodeVersion === 'string' ? raw.nodeVersion : '',
    dataDir: typeof raw.dataDir === 'string' ? raw.dataDir : '',
    config: normalizeConfig(raw.config, base.config),
    bridge: { ...base.bridge, ...(raw.bridge && typeof raw.bridge === 'object' ? raw.bridge : {}) },
    oob: { ...base.oob, ...(raw.oob && typeof raw.oob === 'object' ? raw.oob : {}) },
    mission: raw.mission && typeof raw.mission === 'object' ? raw.mission : null,
    counts: { ...base.counts, ...(raw.counts && typeof raw.counts === 'object' ? raw.counts : {}) },
    error: typeof raw.error === 'string' ? raw.error : undefined
  };
}

function applyConfig(config: PluginConfig): void {
  form.networkMode = config.networkMode;
  form.bindHost = config.oob.bindHost;
  form.port = String(config.oob.port);
  form.publicHost = config.oob.publicHost;
  form.publicPort = config.oob.publicPort === null ? '' : String(config.oob.publicPort);
  form.dnsDomain = config.oob.dnsDomain;
}

function parsePort(text: string, label: string, allowEmpty: boolean): number | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    if (allowEmpty) return null;
    return 0;
  }
  if (!/^\d+$/.test(trimmed)) throw new Error(`${label} 必须是 0-65535 的整数`);
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 65535) {
    throw new Error(`${label} 必须在 0-65535 之间`);
  }
  return value;
}

function buildConfig(): PluginConfig {
  if (!isNetworkMode(form.networkMode)) throw new Error('网络模式无效');
  const port = parsePort(form.port, 'OOB 端口', false) ?? 0;
  const publicPort = parsePort(form.publicPort, '公开端口', true);
  return {
    networkMode: form.networkMode,
    oob: {
      bindHost: form.bindHost.trim() || '127.0.0.1',
      port,
      publicHost: form.publicHost.trim(),
      publicPort,
      dnsDomain: form.dnsDomain.trim()
    }
  };
}

async function refresh(): Promise<void> {
  const payload = await requireApi().invoke<Partial<StatusPayload>>('ui.status');
  const normalized = normalizeStatus(payload);
  status.value = normalized;
  if (!formLoaded) {
    applyConfig(normalized.config);
    formLoaded = true;
  }
}

async function doRefresh(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  errorLine.value = '';
  try {
    await refresh();
  } catch (error) {
    errorLine.value = describeError(error);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || busy.value) return;
  let config: PluginConfig;
  try {
    config = buildConfig();
  } catch (error) {
    const message = describeError(error);
    errorLine.value = message;
    toast(message);
    return;
  }
  saving.value = true;
  errorLine.value = '';
  try {
    const result = await requireApi().invoke<{ ok?: boolean; config?: unknown }>('ui.saveConfig', { config });
    const saved = normalizeConfig(result?.config ?? config, config);
    applyConfig(saved);
    status.value = { ...status.value, config: saved, networkMode: saved.networkMode };
    toast('配置已保存');
    await refresh();
  } catch (error) {
    const message = describeError(error);
    errorLine.value = `保存失败：${message}`;
    toast(`保存失败：${message}`);
  } finally {
    saving.value = false;
  }
}

async function restartBridge(): Promise<void> {
  if (restarting.value || busy.value) return;
  restarting.value = true;
  errorLine.value = '';
  try {
    const result = await requireApi().invoke<{ ok?: boolean; bridge?: BridgeStatus }>('ui.restartBridge');
    if (result?.ok === false) {
      const message = result.bridge?.error || '重启网络桥/监听失败';
      errorLine.value = message;
      toast(message);
    } else {
      toast(status.value.mode === 'remote' ? '远程桥已重启' : '监听已重启');
    }
    await refresh();
  } catch (error) {
    const message = describeError(error);
    errorLine.value = `重启失败：${message}`;
    toast(errorLine.value);
  } finally {
    restarting.value = false;
  }
}

const modeLabel = computed(() => {
  if (status.value.mode === 'local') return '本地容器';
  if (status.value.mode === 'remote') return 'SSH 远程';
  return '未知';
});

const modeClass = computed(() => (status.value.mode === 'unknown' ? '' : 'running'));

const badgeText = computed(() => (status.value.mode === 'unknown' ? '未就绪' : '运行中'));

const networkModeLabel = computed(() => {
  const mode = status.value.networkMode;
  if (mode === 'local') return '强制本机';
  if (mode === 'remote') return '强制远端桥';
  return '自动检测';
});

const dataDir = computed(() => status.value.dataDir || contextDataDir.value);

const errorText = computed(() => errorLine.value || status.value.error || '');

const missionScope = computed(() => {
  const scope = status.value.mission?.scope ?? [];
  return Array.isArray(scope) ? scope.filter(Boolean).join('、') : '';
});

const oobText = computed(() => {
  const oob = status.value.oob;
  if (oob.baseUrl) return oob.baseUrl;
  const host = oob.bindHost || oob.publicHost || '?';
  return oob.port === undefined ? host : `${host}:${oob.port}`;
});

function onDocumentPointerDown(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (!target || !target.closest('.select')) modeOpen.value = false;
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') modeOpen.value = false;
}

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  document.removeEventListener('keydown', onDocumentKeyDown);
});

onMounted(async () => {
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);
  try {
    const context = await hostApi()?.context?.();
    if (context && typeof context === 'object' && 'dataDir' in context) {
      contextDataDir.value = String((context as { dataDir?: unknown }).dataDir ?? '');
    }
  } catch {
    contextDataDir.value = '';
  }
  await doRefresh();
});
</script>
