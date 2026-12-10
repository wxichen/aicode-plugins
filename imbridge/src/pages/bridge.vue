<template>
  <div class="page">
    <header class="hero">
      <div>
        <h1>QQ / 微信桥接</h1>
        <p class="sub">在 QQ 或微信里发消息，让 AiCode 执行任务并把结果发回来。两个通道可以同时连。</p>
      </div>
      <span class="badge" :class="statusClass">
        <span class="dot"></span>{{ statusLabel }}
      </span>
    </header>

    <section class="statusbar">
      <div class="stat" :class="channelValueClass('qq')">
        <span class="stat-label">QQ</span>
        <span class="stat-value">{{ channelValueText('qq') }}</span>
      </div>
      <div class="stat" :class="channelValueClass('weixin')">
        <span class="stat-label">微信</span>
        <span class="stat-value">{{ channelValueText('weixin') }}</span>
      </div>
      <div class="stat">
        <span class="stat-label">待审批</span>
        <span class="stat-value" :class="{ hot: status.pendingApprovals > 0 }">
          {{ status.pendingApprovals }}
        </span>
      </div>
    </section>

    <p v-if="status.error" class="error">{{ status.error }}</p>

    <section class="card">
      <h2>通道</h2>
      <p class="hint">
        两个通道各自独立，可以同时在线。开启后会立刻连接，也可以在下面单独断开。
      </p>

      <div class="channel-row">
        <div class="channel-info">
          <strong>QQ 官方机器人</strong>
          <em>{{ qqSummary }}</em>
        </div>
        <button
          class="btn small"
          :disabled="busy"
          @click="toggleChannel('qq')"
        >
          {{ status.channels.qq.enabled ? '关闭' : '开启' }}
        </button>
      </div>

      <div class="channel-row">
        <div class="channel-info">
          <strong>微信</strong>
          <em>{{ weixinSummary }}</em>
        </div>
        <button
          class="btn small"
          :disabled="busy"
          @click="toggleChannel('weixin')"
        >
          {{ status.channels.weixin.enabled ? '关闭' : '开启' }}
        </button>
      </div>
    </section>

    <section class="card">
      <h2>来源白名单</h2>
      <p class="hint">
        只有名单里的账号能让 AiCode 开工。默认是空的，也就是谁都不放行——
        这个插件能让聊天那头的人直接操作你的设备。
      </p>

      <div class="row-toggle">
        <span>
          允许所有来源
          <em class="row-note">危险：任何能私聊到机器人的账号都能驱动 AiCode</em>
        </span>
        <label class="switch">
          <input v-model="allowAll" type="checkbox" @change="saveAllowList" />
          <span class="switch-track"><span class="switch-thumb"></span></span>
        </label>
      </div>

      <aicode-field label="QQ 用户 openid">
        <aicode-textarea v-model="qqUsers" class="id-input" placeholder="逗号或换行分隔" />
      </aicode-field>
      <aicode-field label="微信用户 id">
        <aicode-textarea v-model="weixinUsers" class="id-input" placeholder="逗号或换行分隔" />
      </aicode-field>

      <div class="actions">
        <button class="btn" :disabled="busy" @click="saveAllowList">保存白名单</button>
      </div>

      <p v-if="lastSenderHint" class="hint">{{ lastSenderHint }}</p>
    </section>

    <section class="card">
      <h2>QQ 机器人</h2>

      <template v-if="status.channels.qq.hasSecret && status.channels.qq.appId">
        <p class="hint">
          已绑定 <span class="mono">{{ status.channels.qq.appId }}</span>
          <span v-if="status.channels.qq.botName">（{{ status.channels.qq.botName }}）</span>。
        </p>
        <div class="actions">
          <button class="btn primary" :disabled="busy" @click="connect('qq')">
            {{ qqConnected ? '重新连接' : '连接' }}
          </button>
          <button v-if="qqConnected" class="btn ghost" :disabled="busy" @click="disconnect('qq')">
            断开
          </button>
          <button class="btn" :disabled="busy" @click="logoutQq">退出登录</button>
        </div>
      </template>

      <template v-else>
        <button class="card-head inline" @click="toggle('guideQQ')">
          <span class="head-left">
            <span class="guide-title">第一次用？看这里的步骤</span>
            <span class="head-state">约 3 分钟</span>
          </span>
          <span class="chev" :class="{ open: open.guideQQ }">›</span>
        </button>

        <div v-if="open.guideQQ" class="guide">
          <ol class="steps">
            <li>
              <span class="step-title">在 QQ 开放平台建一个机器人</span>
              <span class="step-body">
                浏览器打开 <code>q.qq.com</code>，用手机 QQ 扫码登录，进「我的机器人」→「创建机器人」，
                填个昵称就行。个人账号可以建 5 个。
              </span>
            </li>
            <li>
              <span class="step-title">点下面的「扫码绑定机器人」</span>
              <span class="step-body">
                插件会生成一张绑定二维码，用手机 QQ 扫码并确认授权。
                AppSecret 由插件自动解密保存，不用手抄。
              </span>
            </li>
            <li>
              <span class="step-title">配置沙箱（否则收不到消息）</span>
              <span class="step-body">
                新机器人默认只能用沙箱环境。到「沙箱配置」→「消息列表配置」，
                把你的 QQ 号加为测试成员，然后扫码进入对话。
              </span>
            </li>
            <li>
              <span class="step-title">回本页打开开关，在 QQ 里发一句话</span>
              <span class="step-body">
                上面的「通道」里把 QQ 打开，状态变成「已连接」后，
                在 QQ 私聊里发一条消息试试。
              </span>
              <span class="step-warn">
                第一次发消息会被白名单拦下——这是故意的。本页「来源白名单」会显示你的 openid，
                把它填进 QQ 那一栏再保存，或者用扫码绑定（会自动加进去）。
              </span>
            </li>
          </ol>
          <div class="actions">
            <button class="btn" @click="openGuide('https://q.qq.com/qqbot')">打开 QQ 开放平台</button>
          </div>
        </div>

        <p class="hint">
          不用手抄 AppSecret。点下面的按钮生成二维码，用手机 QQ 扫码就能把机器人绑过来，
          AppSecret 会由插件自己解密保存。
        </p>

        <div v-if="qqQrImage" class="qr-wrap">
          <img :src="qqQrImage" alt="QQ 绑定二维码" class="qr" />
          <p class="hint center">{{ status.qqBind?.message || '用手机 QQ 扫描二维码' }}</p>
        </div>
        <p v-else-if="qqBindPhase === 'starting'" class="hint">正在向 QQ 申请绑定二维码…</p>
        <p v-else-if="qqBindPhase === 'error'" class="error">{{ status.qqBind?.message }}</p>

        <div class="actions">
          <button v-if="!status.qqBind?.active" class="btn primary" :disabled="busy" @click="startQqBind">
            {{ qqBindPhase === 'expired' ? '重新生成二维码' : '扫码绑定机器人' }}
          </button>
          <button v-else class="btn ghost" :disabled="busy" @click="cancelQqBind">取消</button>
        </div>

        <div class="divider">或者手填凭证</div>

        <aicode-field label="AppID">
          <aicode-input v-model="appId" placeholder="如 102012345" />
        </aicode-field>
        <aicode-field :label="status.channels.qq.hasSecret ? 'AppSecret（已保存，留空不改）' : 'AppSecret'">
          <aicode-input
            v-model="appSecret"
            type="password"
            placeholder="开放平台「开发设置」里的 AppSecret"
          />
        </aicode-field>
        <div class="actions">
          <button class="btn" :disabled="busy" @click="saveConnection">保存凭证</button>
        </div>

        <p class="hint">
          扫码绑定走 q.qq.com 的官方绑定页，不需要公网 IP。手填的话 AppSecret 只显示一次，务必当场保存。
        </p>
        <div class="actions">
          <button class="btn" @click="openGuide('https://q.qq.com/qqbot')">打开开放平台</button>
        </div>
      </template>
    </section>

    <section class="card">
      <h2>微信</h2>

      <template v-if="status.channels.weixin.hasCredential">
        <p class="hint">
          已登录为 <span class="mono">{{ status.channels.weixin.botId || '—' }}</span>。
          用微信私聊这个号即可开始。
        </p>
        <div class="actions">
          <button class="btn primary" :disabled="busy" @click="connect('weixin')">
            {{ weixinConnected ? '重新连接' : '连接' }}
          </button>
          <button v-if="weixinConnected" class="btn ghost" :disabled="busy" @click="disconnect('weixin')">
            断开
          </button>
          <button class="btn" :disabled="busy" @click="logoutWeixin">退出登录</button>
        </div>
      </template>

      <template v-else>
        <button class="card-head inline" @click="toggle('guideWeixin')">
          <span class="head-left">
            <span class="guide-title">第一次用？看这里的步骤</span>
            <span class="head-state">约 1 分钟</span>
          </span>
          <span class="chev" :class="{ open: open.guideWeixin }">›</span>
        </button>

        <div v-if="open.guideWeixin" class="guide">
          <ol class="steps">
            <li>
              <span class="step-title">点下面的「生成登录二维码」</span>
              <span class="step-body">
                不需要去开放平台申请任何东西，也不需要公网 IP。
              </span>
            </li>
            <li>
              <span class="step-title">用手机微信扫码并确认授权</span>
              <span class="step-body">
                二维码指向 <code>liteapp.weixin.qq.com</code>，是在微信里完成授权的官方页面。
                扫码后状态会依次变成「已扫码」「登录成功」。
              </span>
              <span class="step-warn">
                如果提示已经绑定过其它客户端，先在手机上解除绑定，再来重新生成二维码。
              </span>
            </li>
            <li>
              <span class="step-title">回本页把微信开关打开，发一句话试试</span>
              <span class="step-body">
                状态变成「已连接」后，在微信里私聊那个机器人即可。
                登录成功后你自己的 id 会自动进白名单，不需要手动填。
              </span>
            </li>
          </ol>
        </div>

        <p class="hint">
          不需要开放平台申请，也不需要公网 IP。点下面的按钮生成二维码，
          用手机微信扫码授权，插件就能收发消息。
        </p>

        <div v-if="weixinQrImage" class="qr-wrap">
          <img :src="weixinQrImage" alt="微信登录二维码" class="qr" />
          <p class="hint center">{{ status.weixinLogin?.message || '用手机微信扫描二维码' }}</p>
        </div>
        <p v-else-if="weixinLoginPhase === 'starting'" class="hint">正在向微信申请二维码…</p>
        <p v-else-if="weixinLoginPhase === 'error'" class="error">{{ status.weixinLogin?.message }}</p>

        <div class="actions">
          <button v-if="!status.weixinLogin?.active" class="btn primary" :disabled="busy" @click="startWeixinLogin">
            {{ weixinLoginPhase === 'expired' ? '重新生成二维码' : '生成登录二维码' }}
          </button>
          <button v-else class="btn ghost" :disabled="busy" @click="cancelWeixinLogin">取消</button>
        </div>
        <p class="hint">
          扫码后如果提示已经绑定过其它客户端，先在手机上解除绑定再来。
        </p>
      </template>
    </section>


    <section class="card">
      <button class="card-head" @click="toggle('reply')">
        <span class="head-left">
          <h2>回传与提示</h2>
          <span class="head-tags">
            <span class="head-tag">QQ {{ replyModeShort(config.replyMode.qq) }}</span>
            <span class="head-tag">微信 {{ replyModeShort(config.replyMode.weixin) }}</span>
          </span>
        </span>
        <span class="chev" :class="{ open: open.reply }">›</span>
      </button>

      <div v-if="open.reply" class="body">
        <p class="hint">
          模型在一轮任务里会有多段回复（「我先看一下」「找到问题了」这种），
          下面是每条通道各自怎么把它们发出去。
        </p>

        <div v-for="ch in replyChannels" :key="ch.id" class="reply-group">
          <div class="reply-group-title">
            {{ ch.label }}
            <em v-if="ch.note">{{ ch.note }}</em>
          </div>

          <label
            v-for="mode in replyModes[ch.id]"
            :key="mode.id"
            class="opt"
            :class="{ active: config.replyMode[ch.id] === mode.id }"
          >
            <input
              v-model="config.replyMode[ch.id]"
              type="radio"
              :value="mode.id"
              @change="save"
            />
            <span>
              <strong>{{ mode.title }}</strong>
              <em>{{ mode.desc }}</em>
            </span>
          </label>
        </div>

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
          <aicode-field label="长段落兜底字数（增量模式）">
            <aicode-input
              :model-value="String(config.streamMinChars)"
              type="number"
              @update:model-value="onMinCharsChange"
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
        <aicode-textarea v-model="allowText" placeholder="readFile, list, search" />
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
import qrcode from 'qrcode-generator';

interface ChannelRuntimeView {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  status: string;
  error: string;
  lastMessageAt: number;
  lastSenderId: string;
}

interface QqRuntimeView extends ChannelRuntimeView {
  appId: string;
  botName: string;
  botId: string;
  hasSecret: boolean;
}

interface WeixinRuntimeView extends ChannelRuntimeView {
  botId: string;
  userId: string;
  hasCredential: boolean;
}

interface QrFlow {
  active: boolean;
  qrcode: string;
  phase: string;
  message: string;
}

interface AllowList {
  allowAll: boolean;
  qqUsers: string[];
  weixinUsers: string[];
}

interface BridgeStatus {
  status: string;
  error: string;
  channels: {
    qq: QqRuntimeView;
    weixin: WeixinRuntimeView;
  };
  weixinLogin: QrFlow;
  qqBind: QrFlow;
  allowList: AllowList;
  pendingApprovals: number;
}

interface BridgeConfig {
  channels: { qq: boolean; weixin: boolean };
  allowList: AllowList;
  replyMode: { qq: ReplyMode; weixin: ReplyMode };
  streamMinChars: number;
  autoAllowTools: string[];
  maxChunkChars: number;
  streamIntervalMs: number;
  typingHint: boolean;
}

function emptyChannelView(): ChannelRuntimeView {
  return {
    enabled: false,
    running: false,
    connected: false,
    status: 'idle',
    error: '',
    lastMessageAt: 0,
    lastSenderId: ''
  };
}

function emptyQrFlow(): QrFlow {
  return { active: false, qrcode: '', phase: '', message: '' };
}

const status = reactive<BridgeStatus>({
  status: 'idle',
  error: '',
  channels: {
    qq: { ...emptyChannelView(), appId: '', botName: '', botId: '', hasSecret: false },
    weixin: { ...emptyChannelView(), botId: '', userId: '', hasCredential: false }
  },
  weixinLogin: emptyQrFlow(),
  qqBind: emptyQrFlow(),
  allowList: { allowAll: false, qqUsers: [], weixinUsers: [] },
  pendingApprovals: 0
});

// 初值跟随后端默认，避免接口失败时把旧默认值显示成当前设置
const config = reactive<BridgeConfig>({
  channels: { qq: false, weixin: false },
  allowList: { allowAll: false, qqUsers: [], weixinUsers: [] },
  // 与后端默认保持一致：QQ 受 4 条额度限制走整段，微信不限条数走增量
  replyMode: { qq: 'complete', weixin: 'stream' },
  streamMinChars: 200,
  autoAllowTools: [],
  maxChunkChars: 1800,
  streamIntervalMs: 1200,
  typingHint: false
});

/** 二维码在页面内本地生成，不把登录/绑定链接发给任何第三方服务。 */
function renderQr(url: string): string {
  if (!url) return '';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createDataURL(6, 8);
  } catch {
    return '';
  }
}

const weixinQrImage = computed(() => renderQr(status.weixinLogin?.qrcode ?? ''));
const qqQrImage = computed(() => renderQr(status.qqBind?.qrcode ?? ''));
const weixinLoginPhase = computed(() => status.weixinLogin?.phase ?? '');
const qqBindPhase = computed(() => status.qqBind?.phase ?? '');

const qqConnected = computed(() => status.channels.qq.status === 'connected');
const weixinConnected = computed(() => status.channels.weixin.status === 'connected');

const qqSummary = computed(() => {
  if (!status.channels.qq.enabled) return '未开启';
  if (status.channels.qq.appId) return `AppID ${status.channels.qq.appId}`;
  return '已开启，但还没绑定机器人';
});

const weixinSummary = computed(() => {
  if (!status.channels.weixin.enabled) return '未开启';
  if (status.channels.weixin.botId) return `已登录 ${status.channels.weixin.botId}`;
  return '已开启，但还没扫码登录';
});

function channelValueText(kind: 'qq' | 'weixin'): string {
  const view = status.channels[kind];
  if (!view || !view.enabled) return '未开启';
  if (view.status === 'connected') return '已连接';
  if (view.status === 'connecting') return '连接中';
  if (view.status === 'error') return '出错';
  return '未连接';
}

function channelValueClass(kind: 'qq' | 'weixin'): Record<string, boolean> {
  const view = status.channels[kind];
  return { ok: view?.status === 'connected', warn: view?.status === 'error' };
}

const allowAll = ref(false);
const qqUsers = ref('');
const weixinUsers = ref('');

/** 把最近来源展示成可以直接抄进白名单的 id。 */
const lastSenderHint = computed(() => {
  const parts: string[] = [];
  if (status.channels.qq.lastSenderId) parts.push(`QQ 最近来源：${status.channels.qq.lastSenderId}`);
  if (status.channels.weixin.lastSenderId) parts.push(`微信最近来源：${status.channels.weixin.lastSenderId}`);
  if (parts.length === 0) return '';
  return `${parts.join('\n')}\n把上面的 id 填进对应白名单就能放行。`;
});

const appId = ref('');
const appSecret = ref('');
const busy = ref(false);
const allowText = ref('');
type ReplyMode = 'complete' | 'stream' | 'summary';

/** 每个通道各自的回传方式。 */
const replyChannels: Array<{ id: 'qq' | 'weixin'; label: string; note: string }> = [
  { id: 'qq', label: 'QQ', note: '受同一条消息最多 4 条回复的限制' },
  { id: 'weixin', label: '微信', note: '不限条数' }
];

/**
 * 选项说明按通道区分：QQ 受 4 条额度限制，边跑边推时过程最多占 3 条，
 * 第 4 条始终留给最终结论，这一点必须写在用户看得到的地方。
 */
const replyModes: Record<'qq' | 'weixin', Array<{ id: ReplyMode; title: string; desc: string }>> = {
  qq: [
    {
      id: 'stream',
      title: '边跑边推',
      desc: '过程立刻发出，最多占 3 条；第 4 条始终留给最终结论'
    },
    { id: 'complete', title: '结束后整段回传', desc: '等任务跑完，把这一轮所有回复拼起来发' },
    { id: 'summary', title: '只发最后结论', desc: '只看最后一段回复，过程不发' }
  ],
  weixin: [
    { id: 'stream', title: '边跑边推', desc: '模型每段回复都立刻发出，说完一句就推一句' },
    { id: 'complete', title: '结束后整段回传', desc: '等任务跑完，把这一轮所有回复拼起来发' },
    { id: 'summary', title: '只发最后结论', desc: '只看最后一段回复，过程不发' }
  ]
};

/** 卡片头上只用两三个字，避免把标题挤成竖排。 */
const replyModeShort = (mode: ReplyMode): string =>
  mode === 'stream' ? '边跑边推' : mode === 'summary' ? '只发结论' : '整段回传';

const open = reactive({ guideQQ: false, guideWeixin: false, reply: false, allow: false, commands: false });

function openGuide(url: string): void {
  aicode.ui.openUrl(url);
}

function toggle(key: keyof typeof open): void {
  open[key] = !open[key];
}

const statusLabel = computed(() => {
  const s = status.status;
  if (s === 'connected') return '已连接';
  if (s === 'partial') return '部分连接';
  if (s === 'connecting') return '连接中';
  if (s === 'error') return '连接失败';
  if (s === 'stopped') return '已断开';
  return '未连接';
});

const statusClass = computed(() => {
  if (status.status === 'connected') return 'ok';
  if (status.status === 'partial') return 'warn';
  if (status.status === 'error') return 'warn';
  return 'muted';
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
        hasSecret?: boolean;
        hasWeixinCredential?: boolean;
      }
    >('ui.getConfig');
    Object.assign(config, next);
    // 老版本存的是单个字符串，这里兜底成按通道对象
    const legacyMode = (next as unknown as { replyMode?: unknown }).replyMode;
    if (typeof legacyMode === 'string') {
      const mode = legacyMode as ReplyMode;
      config.replyMode = { qq: mode, weixin: mode };
    }
    if (!config.replyMode || typeof config.replyMode !== 'object') {
      config.replyMode = { qq: 'complete', weixin: 'stream' };
    }
    allowText.value = (next.autoAllowTools ?? []).join(', ');
    appId.value = next.qqbot?.appId ?? '';

    const list = next.allowList ?? { allowAll: false, qqUsers: [], weixinUsers: [] };
    allowAll.value = list.allowAll === true;
    qqUsers.value = (list.qqUsers ?? []).join(', ');
    weixinUsers.value = (list.weixinUsers ?? []).join(', ');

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
    await invoke('ui.saveConfig', payload);
    appSecret.value = '';
    aicode.toast('凭证已保存');
  });
}

function connect(kind: 'qq' | 'weixin'): Promise<void> {
  return withBusy(async () => {
    if (kind === 'qq') {
      const payload: Record<string, unknown> = { appId: appId.value };
      if (appSecret.value.trim()) payload.appSecret = appSecret.value.trim();
      await invoke('ui.saveConfig', payload);
      appSecret.value = '';
    }
    const result = await invoke<{ ok: boolean; message: string }>('ui.connect', { channel: kind });
    aicode.toast(result.message);
  });
}

function disconnect(kind: 'qq' | 'weixin'): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.disconnect', { channel: kind });
    aicode.toast(result.message);
  });
}

/** 开/关一个通道；两个通道互不影响。 */
function toggleChannel(kind: 'qq' | 'weixin'): Promise<void> {
  return withBusy(async () => {
    const enabled = !status.channels[kind].enabled;
    const result = await invoke<{ ok: boolean; message: string }>('ui.setChannelEnabled', {
      channel: kind,
      enabled
    });
    if (!result.ok && result.message) aicode.toast(result.message);
    await loadConfig();
  });
}

function saveAllowList(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.saveConfig', {
      allowAll: allowAll.value,
      qqUsers: qqUsers.value,
      weixinUsers: weixinUsers.value
    });
    aicode.toast('白名单已保存');
  });
}

function startWeixinLogin(): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.startWeixinLogin');
    aicode.toast(result.message);
  });
}

function cancelWeixinLogin(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.cancelWeixinLogin');
  });
}

function startQqBind(): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.startQqBind');
    aicode.toast(result.message);
  });
}

function cancelQqBind(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.cancelQqBind');
  });
}

function logoutQq(): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.logoutQq');
    aicode.toast(result.message);
  });
}

function logoutWeixin(): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.logoutWeixin');
    aicode.toast(result.message);
  });
}

function onChunkChange(value: string): void {
  const next = Number.parseInt(value, 10);
  if (Number.isFinite(next)) {
    config.maxChunkChars = next;
    void save();
  }
}

function onMinCharsChange(value: string): void {
  const next = Number.parseInt(value, 10);
  if (Number.isFinite(next)) {
    config.streamMinChars = next;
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
      streamMinChars: config.streamMinChars,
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
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  /* 与 .card 保持一致的外观：同一配色、圆角与边框，避免看起来像另一套控件 */
  background: rgba(128, 128, 128, 0.12);
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid rgba(128, 128, 128, 0.12);
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 11px 13px;
  background: var(--aicode-surface);
  min-width: 0;
  /* 用左侧描边表示状态，不依赖纯文字；未连接时保持中性 */
  border-left: 2px solid transparent;
}

.stat.ok {
  border-left-color: var(--aicode-success);
}

.stat.warn {
  border-left-color: var(--aicode-warning);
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

.stat.ok .stat-value {
  color: var(--aicode-success);
}

/* 窄屏三列会挤，降成两列；待审批自适应剩余宽度 */
@media (max-width: 360px) {
  .statusbar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .stat:last-child {
    grid-column: 1 / -1;
  }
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

.tabs {
  display: flex;
  gap: 8px;
}

.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
  text-align: left;
  padding: 11px 13px;
  border-radius: 11px;
  border: 1px solid rgba(128, 128, 128, 0.28);
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.tab strong {
  font-size: 13.5px;
  font-weight: 600;
}

.tab em {
  font-style: normal;
  font-size: 11.5px;
  opacity: 0.6;
}

.tab.active {
  border-color: var(--aicode-primary, #4d6bfe);
  background: color-mix(in srgb, var(--aicode-primary, #4d6bfe) 10%, transparent);
}

.tab:disabled {
  opacity: 0.5;
  cursor: default;
}

.qr-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
}

.qr {
  width: 220px;
  height: 220px;
  border-radius: 12px;
  background: #fff;
  padding: 10px;
}

.center {
  text-align: center;
}

.channel-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 11px;
  background: rgba(128, 128, 128, 0.06);
}

/* 教程折叠块 */
.card-head.inline {
  border: none;
  background: transparent;
  padding: 0;
  margin: 0;
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
  color: inherit;
  font: inherit;
}

.guide-title {
  font-size: 13px;
  font-weight: 600;
}

.guide {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 11px;
  background: rgba(128, 128, 128, 0.06);
}

.steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.steps li {
  font-size: 12.5px;
  line-height: 1.6;
}

.step-title {
  display: block;
  font-weight: 600;
  margin-bottom: 2px;
}

.step-body {
  display: block;
  opacity: 0.72;
}

.step-body code {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.16);
  font-size: 11.5px;
}

.step-warn {
  display: block;
  margin-top: 4px;
  padding: 6px 8px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--aicode-warning);
  background: color-mix(in srgb, var(--aicode-warning) 10%, transparent);
}

/* 卡片头左侧允许收缩，但标题本身绝不折行 */
.head-left {
  flex-wrap: wrap;
  row-gap: 4px;
}

.card-head h2,
.head-left h2 {
  flex: none;
  white-space: nowrap;
}

.head-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.head-tag {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 1.5;
  white-space: nowrap;
  background: rgba(128, 128, 128, 0.12);
  opacity: 0.85;
}

.reply-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.reply-group + .reply-group {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid rgba(128, 128, 128, 0.16);
}

.reply-group-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
  opacity: 0.85;
}

.reply-group-title em {
  font-style: normal;
  font-weight: 400;
  font-size: 11px;
  opacity: 0.55;
}

/* 宿主的 aicode-field 自带 margin: 8px 16px 12px，和 .card 的 14px 内边距叠加后
   会让输入框比标题和按钮多缩进一截，看起来没对齐。去掉它的横向 margin。 */
.card aicode-field,
.card .aicode-outlined-field {
  margin-left: 0;
  margin-right: 0;
}

/* 纵向也收紧一点，两个输入框之间不留太大的缝 */
.card .aicode-outlined-field + .aicode-outlined-field {
  margin-top: -2px;
}

/* 多行输入限制在 2 行高，避免长名单把卡片拉得很长。
   min-height 必须一起覆盖：组件库设了 min-height，只改 height 压不下去。 */
.card .id-input {
  height: 62px;
  min-height: 62px;
  resize: none;
}

.channel-row + .channel-row {
  margin-top: 8px;
}

.channel-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.channel-info strong {
  font-size: 13.5px;
  font-weight: 600;
}

.channel-info em {
  font-style: normal;
  font-size: 11.5px;
  opacity: 0.62;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btn.small {
  padding: 6px 12px;
  font-size: 12.5px;
  flex-shrink: 0;
}

.divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 0 10px;
  font-size: 11.5px;
  opacity: 0.5;
}

.divider::before,
.divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: rgba(128, 128, 128, 0.24);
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
