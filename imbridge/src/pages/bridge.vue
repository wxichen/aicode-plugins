<template>
  <div class="page">
    <header class="head">
      <div class="head-main">
        <h1>桥接</h1>
        <p class="sub">{{ overviewText }}</p>
      </div>
      <span v-if="status.pendingApprovals > 0" class="pill warn">
        <span class="dot"></span>待审批 {{ status.pendingApprovals }}
      </span>
      <span v-else-if="status.error" class="pill warn"><span class="dot"></span>有异常</span>
    </header>

    <aicode-segmented
      v-model="tab"
      :options="tabs"
      class="tabbar"
    />

    <!-- ───────────────────────── 账号 ───────────────────────── -->
    <template v-if="tab === 'accounts'">
      <div class="list-head">
        <span class="list-title">机器人账号</span>
        <span class="list-actions">
          <aicode-button compact :disabled="busy" @click="addAccount('qq')">+ QQ</aicode-button>
          <aicode-button compact :disabled="busy" @click="addAccount('weixin')">+ 微信</aicode-button>
        </span>
      </div>

      <aicode-empty v-if="status.accounts.length === 0" text="还没有账号，加一个 QQ 或微信就能用" />

      <article v-for="account in status.accounts" :key="account.id" class="card">
        <div class="card-top">
          <span class="tag" :class="{ wx: account.kind === 'weixin' }">
            {{ account.kind === 'qq' ? 'QQ' : '微信' }}
          </span>
          <span class="name">{{ account.label }}</span>
          <span class="state" :class="stateClass(account)">
            <i></i>{{ stateText(account) }}
          </span>
          <aicode-switch
            :model-value="account.enabled"
            :disabled="busy"
            @update:model-value="(value: boolean) => toggleAccount(account.id, value)"
          />
        </div>

        <div class="meta">
          <span v-if="account.kind === 'qq' && account.externalId">AppID {{ account.externalId }}</span>
          <span v-if="account.botName">{{ account.botName }}</span>
          <span v-if="account.sessionTitle" class="bound">固定会话：{{ account.sessionTitle }}</span>
          <span v-else class="muted">按联系人各自建会话</span>
        </div>

        <p v-if="account.error" class="error-line">{{ account.error }}</p>

        <!-- 未配置凭证：直接引导扫码 -->
        <template v-if="!hasCredential(account)">
          <div v-if="isScanning(account)" class="qr-row">
            <img v-if="accountFlowImage(account)" :src="accountFlowImage(account)" alt="扫码" class="qr" />
            <p>{{ accountFlow(account).message || '用手机扫描二维码' }}</p>
          </div>
          <p v-else-if="accountFlow(account).phase === 'error'" class="error-line">
            {{ accountFlow(account).message }}
          </p>
          <p v-else-if="accountFlow(account).phase === 'starting'" class="muted-line">
            正在申请二维码…
          </p>

          <div class="actions">
            <aicode-button
              v-if="!isScanning(account)"
              variant="filled"
              compact
              :disabled="busy"
              @click="accountAction(account.id, 'login')"
            >
              {{ account.kind === 'qq' ? '扫码绑定' : '扫码登录' }}
            </aicode-button>
            <aicode-button v-else compact :disabled="busy" @click="accountAction(account.id, 'cancelLogin')">
              取消
            </aicode-button>
            <aicode-button compact @click="toggleDetail(account.id)">
              {{ expanded[account.id] ? '收起' : '详情' }}
            </aicode-button>
          </div>
        </template>

        <!-- 已配置凭证：只给一个主操作 -->
        <div v-else class="actions">
          <aicode-button
            variant="filled"
            compact
            :disabled="busy"
            @click="accountAction(account.id, account.connected ? 'connect' : 'connect')"
          >
            {{ account.connected ? '重新连接' : '连接' }}
          </aicode-button>
          <aicode-button v-if="account.connected" compact :disabled="busy" @click="accountAction(account.id, 'disconnect')">
            断开
          </aicode-button>
          <aicode-button compact @click="toggleDetail(account.id)">
            {{ expanded[account.id] ? '收起' : '详情' }}
          </aicode-button>
        </div>

        <!-- 详情：只在展开时出现 -->
        <div v-if="expanded[account.id]" class="details">
          <div class="detail-row">
            <span class="detail-label">固定会话</span>
            <span class="detail-right">
              <span class="detail-value">{{ account.sessionTitle || '未设置' }}</span>
              <aicode-button compact :disabled="busy" @click="openSessionPicker(account.id)">选择</aicode-button>
              <aicode-button
                v-if="account.sessionId"
                compact
                :disabled="busy"
                @click="bindSession(account.id, '')"
              >
                取消
              </aicode-button>
            </span>
          </div>

          <div v-if="pickerFor === account.id" class="session-picker">
            <p v-if="sessions.length === 0" class="muted-line">当前工作区还没有会话。</p>
            <button
              v-for="item in sessions"
              :key="item.id"
              class="session-item"
              :disabled="Boolean(item.occupied) || busy"
              @click="bindSession(account.id, item.id, item.title)"
            >
              <span>{{ item.title }}</span>
              <em>{{ item.occupied || '空闲' }}</em>
            </button>
            <div class="actions">
              <aicode-button compact @click="pickerFor = ''">收起</aicode-button>
              <aicode-button compact :disabled="busy" @click="refreshSessions">刷新</aicode-button>
            </div>
          </div>

          <div class="detail-row">
            <span class="detail-label">名称</span>
            <input
              class="rename-input"
              :value="account.label"
              :disabled="busy"
              @change="renameAccount(account.id, ($event.target as HTMLInputElement).value)"
            />
          </div>

          <template v-if="account.kind === 'qq'">
            <div class="field">
              <label>AppID</label>
              <input v-model="accountInputs[account.id].appId" class="input" placeholder="如 102012345" />
            </div>
            <div class="field">
              <label>AppSecret</label>
              <input
                v-model="accountInputs[account.id].appSecret"
                class="input"
                type="password"
                :placeholder="account.hasSecret ? '已保存，留空不改' : '开放平台里的 AppSecret'"
              />
            </div>
            <div class="actions">
              <aicode-button compact :disabled="busy" @click="saveAccountCredential(account.id)">保存凭证</aicode-button>
              <aicode-button compact :disabled="busy" @click="accountAction(account.id, 'logout')">退出登录</aicode-button>
            </div>
          </template>

          <div v-else class="actions">
            <aicode-button compact :disabled="busy" @click="accountAction(account.id, 'logout')">退出登录</aicode-button>
          </div>

          <div class="detail-row danger-row">
            <span class="detail-label">删除后凭证与绑定一起清掉</span>
            <aicode-button compact @click="removeAccount(account.id)">删除账号</aicode-button>
          </div>
        </div>
      </article>

      <p class="footnote">
        每个账号可以单独固定到一个会话，固定后这个号收到的消息都进那个会话。
        一个会话同时只能被一个账号或一个人占用。
      </p>
    </template>

    <!-- ───────────────────────── 设置 ───────────────────────── -->
    <template v-else>
      <div class="group">
        <button class="group-row" @click="toggle('reply')">
          <span class="group-main">
            <span class="group-title">回传方式</span>
            <span class="group-value">QQ {{ replyModeShort(config.replyMode.qq) }} · 微信 {{ replyModeShort(config.replyMode.weixin) }}</span>
          </span>
          <span class="chev" :class="{ open: open.reply }">›</span>
        </button>

        <div v-if="open.reply" class="group-body">
          <p class="muted-line">
            模型一轮任务里会有多段回复，下面是每条通道怎么把它们发出去。
          </p>

          <div v-for="channel in replyChannels" :key="channel.id" class="reply-group">
            <div class="reply-title">
              {{ channel.label }}<em v-if="channel.note">{{ channel.note }}</em>
            </div>
            <label
              v-for="mode in replyModes[channel.id]"
              :key="mode.id"
              class="opt"
              :class="{ active: config.replyMode[channel.id] === mode.id }"
            >
              <input v-model="config.replyMode[channel.id]" type="radio" :value="mode.id" @change="save" />
              <span>
                <strong>{{ mode.title }}</strong>
                <em>{{ mode.desc }}</em>
              </span>
            </label>
          </div>

          <div class="grid">
            <div class="field">
              <label>单条最大字数</label>
              <input
                class="input"
                type="number"
                :value="config.maxChunkChars"
                @change="onChunkChange(($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="field">
              <label>增量间隔（毫秒）</label>
              <input
                class="input"
                type="number"
                :value="config.streamIntervalMs"
                @change="onIntervalChange(($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="field">
              <label>长段落兜底字数</label>
              <input
                class="input"
                type="number"
                :value="config.streamMinChars"
                @change="onMinCharsChange(($event.target as HTMLInputElement).value)"
              />
            </div>
          </div>

          <div class="row-toggle">
            <span>
              收到消息先回「正在处理」
              <em>会占用一条回复额度，长任务时建议关闭</em>
            </span>
            <aicode-switch v-model="config.typingHint" @update:model-value="save" />
          </div>
        </div>
      </div>

      <div class="group">
        <button class="group-row" @click="toggle('allow')">
          <span class="group-main">
            <span class="group-title">来源白名单</span>
            <span class="group-value">
              {{ config.allowList.allowAll ? '允许所有来源' : `${qqUserCount} 个 QQ 用户` }}
            </span>
          </span>
          <span class="chev" :class="{ open: open.allow }">›</span>
        </button>

        <div v-if="open.allow" class="group-body">
          <p class="muted-line">
            只有名单里的 QQ 账号能让 AiCode 开工。微信不用名单：一个 bot 只有扫码人自己能聊。
          </p>

          <div class="row-toggle">
            <span>
              允许所有来源
              <em>危险：任何能私聊到机器人的账号都能驱动 AiCode</em>
            </span>
            <aicode-switch v-model="config.allowList.allowAll" @update:model-value="saveAllowList" />
          </div>

          <aicode-field label="QQ 用户 openid">
            <aicode-textarea v-model="qqUsers" placeholder="逗号或换行分隔" />
          </aicode-field>

          <div class="actions">
            <aicode-button compact :disabled="busy" @click="saveAllowList">保存白名单</aicode-button>
          </div>
        </div>
      </div>

      <div class="group">
        <button class="group-row" @click="toggle('groups')">
          <span class="group-main">
            <span class="group-title">QQ 群聊</span>
            <span class="group-value">
              {{ config.qqGroups.enabled ? `${config.qqGroups.groupIds.length} 个群` : '已关闭' }}
            </span>
          </span>
          <span class="chev" :class="{ open: open.groups }">›</span>
        </button>

        <div v-if="open.groups" class="group-body">
          <p class="muted-line">
            默认关闭。开启后，只有名单里的群里 @机器人 才会进会话；群里每个群各自一个会话，
            与私聊、群与群之间上下文互不相干。
          </p>

          <div class="row-toggle">
            <span>
              启用群聊
              <em>关闭时，所有群消息一律不响应</em>
            </span>
            <aicode-switch
              v-model="config.qqGroups.enabled"
              @update:model-value="saveGroups"
            />
          </div>

          <aicode-field label="允许的群 openid">
            <aicode-textarea v-model="qqGroupIds" placeholder="逗号或换行分隔，一行一个" />
          </aicode-field>

          <div v-if="recentGroups.length > 0" class="muted-line">
            最近收到过消息的群（点一下加进名单）：
            <button
              v-for="item in recentGroups"
              :key="item.groupId"
              class="linkish"
              @click="useRecentGroup(item.groupId)"
            >{{ item.label }}</button>
          </div>

          <div class="actions">
            <aicode-button compact :disabled="busy" @click="saveGroups">保存群聊设置</aicode-button>
          </div>
        </div>
      </div>

      <div class="group">
        <button class="group-row" @click="toggle('tools')">
          <span class="group-main">
            <span class="group-title">自动放行的工具</span>
            <span class="group-value">{{ config.autoAllowTools.length }} 项</span>
          </span>
          <span class="chev" :class="{ open: open.tools }">›</span>
        </button>

        <div v-if="open.tools" class="group-body">
          <p class="muted-line">
            这些工具不弹审批直接执行。其余工具会推到聊天里，等你回 /allow 或 /deny。
          </p>
          <aicode-textarea v-model="allowText" placeholder="readFile, list, search" />
          <div class="actions">
            <aicode-button compact :disabled="busy" @click="saveAllow">保存</aicode-button>
          </div>
        </div>
      </div>

      <div class="group">
        <button class="group-row" @click="toggle('commands')">
          <span class="group-main">
            <span class="group-title">可用指令</span>
            <span class="group-value">{{ commands.length }} 项</span>
          </span>
          <span class="chev" :class="{ open: open.commands }">›</span>
        </button>

        <div v-if="open.commands" class="group-body">
          <p class="muted-line">桥接指令由插件执行；AiCode 内置指令会原样转给当前会话。</p>
          <div class="cmd-group">
            <div class="cmd-title">桥接指令</div>
            <ul class="cmds">
              <li v-for="item in bridgeCommands" :key="item.cmd">
                <code>{{ item.cmd }}</code><span>{{ item.desc }}</span>
              </li>
            </ul>
          </div>
          <div class="cmd-group">
            <div class="cmd-title">AiCode 内置（转给会话）</div>
            <ul class="cmds">
              <li v-for="item in hostCommands" :key="item.cmd">
                <code>{{ item.cmd }}</code><span>{{ item.desc }}</span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <p class="footnote">
        插件自己不调用任何模型。所有收发都走本机，凭证存在宿主的加密键值库里。
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import qrcode from 'qrcode-generator';

interface QrFlow {
  active: boolean;
  qrcode: string;
  phase: string;
  message: string;
}

interface AllowList {
  allowAll: boolean;
  qqUsers: string[];
}

/** QQ 群聊白名单：只按群放行，不按人。 */
interface QQGroupConfig {
  enabled: boolean;
  groupIds: string[];
}

interface AccountView {
  id: string;
  kind: 'qq' | 'weixin';
  label: string;
  enabled: boolean;
  externalId: string;
  ownerId: string;
  botName: string;
  botId: string;
  sessionId: string;
  sessionTitle: string;
  running: boolean;
  connected: boolean;
  status: string;
  error: string;
  lastMessageAt: number;
  lastSenderId: string;
  /** 最近一次收到消息的群 openid，用来填群白名单。 */
  lastGroupId: string;
  hasSecret: boolean;
  hasCredential: boolean;
  weixinLogin: QrFlow;
  qqBind: QrFlow;
}

interface BridgeStatus {
  status: string;
  error: string;
  accounts: AccountView[];
  allowList: AllowList;
  qqGroups: QQGroupConfig;
  pendingApprovals: number;
}

interface BridgeConfig {
  allowList: AllowList;
  qqGroups: QQGroupConfig;
  replyMode: { qq: ReplyMode; weixin: ReplyMode };
  streamMinChars: number;
  autoAllowTools: string[];
  maxChunkChars: number;
  streamIntervalMs: number;
  typingHint: boolean;
}

type ReplyMode = 'complete' | 'stream' | 'summary';

interface SessionRow {
  id: string;
  title: string;
  /** 已被谁占用；空串表示空闲。 */
  occupied: string;
}

const status = reactive<BridgeStatus>({
  status: 'idle',
  error: '',
  accounts: [],
  allowList: { allowAll: false, qqUsers: [] },
  qqGroups: { enabled: false, groupIds: [] },
  pendingApprovals: 0
});

// 初值跟随后端默认，避免接口失败时把旧默认值显示成当前设置
const config = reactive<BridgeConfig>({
  allowList: { allowAll: false, qqUsers: [] },
  qqGroups: { enabled: false, groupIds: [] },
  // 与后端默认保持一致：QQ 受 4 条额度限制走整段，微信不限条数走增量
  replyMode: { qq: 'complete', weixin: 'stream' },
  streamMinChars: 200,
  autoAllowTools: [],
  maxChunkChars: 1800,
  streamIntervalMs: 2500,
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

/** 每个账号自己的扫码流程：QQ 是绑定，微信是登录。 */
function accountFlow(account: AccountView): QrFlow {
  return account.kind === 'qq' ? account.qqBind : account.weixinLogin;
}

function accountFlowImage(account: AccountView): string {
  return renderQr(accountFlow(account).qrcode ?? '');
}

/** 账号卡右上角的状态：一句短语 + 一个颜色点，不再堆徽标。 */
function stateText(account: AccountView): string {
  if (account.status === 'error') return account.kind === 'weixin' ? '需重新扫码' : '出错';
  if (account.connected) return '已连接';
  if (account.status === 'connecting') return '连接中';
  if (accountFlow(account).phase === 'confirmed') return '登录成功';
  if (!hasCredential(account)) return '未配置';
  return account.enabled ? '未连接' : '未启用';
}

function stateClass(account: AccountView): Record<string, boolean> {
  return {
    ok: account.connected,
    err: account.status === 'error',
    busy: account.status === 'connecting'
  };
}

/** 有没有可用的登录凭证；决定卡片显示「扫码引导」还是「连接操作」。 */
function hasCredential(account: AccountView): boolean {
  return account.kind === 'qq' ? account.hasSecret : account.hasCredential;
}

/** 二维码是否正在展示。 */
function isScanning(account: AccountView): boolean {
  return accountFlow(account).active;
}

/** 页面副标题：一行说完整体状况。 */
const overviewText = computed(() => {
  const total = status.accounts.length;
  if (total === 0) return '还没有机器人账号';
  const online = status.accounts.filter((account) => account.connected).length;
  const broken = status.accounts.filter((account) => account.status === 'error').length;
  const parts = [`${total} 个账号`, `${online} 个在线`];
  if (broken > 0) parts.push(`${broken} 个异常`);
  return parts.join(' · ');
});

const qqUserCount = computed(() => config.allowList.qqUsers.length);

/** 各 QQ 账号最近收到的群，供配置页一键加进白名单。 */
const recentGroups = computed(() =>
  status.accounts
    .filter((account) => account.lastGroupId)
    .map((account) => ({
      groupId: account.lastGroupId,
      label: `${account.label}：${account.lastGroupId.slice(0, 10)}…`
    }))
);

const qqUsers = ref('');

/** 群白名单同样用一段文本编辑，逗号或换行分隔。 */
const qqGroupIds = ref('');

const busy = ref(false);

/** 页面分两个 Tab：账号是主界面，设置收次要配置。 */
const tab = ref<'accounts' | 'settings'>('accounts');
const tabs = [
  { value: 'accounts', label: '账号' },
  { value: 'settings', label: '设置' }
];

/** 展开详情的账号 id；默认全部收起，扫码中才自动展开。 */
const expanded = reactive<Record<string, boolean>>({});

function toggleDetail(accountId: string): void {
  expanded[accountId] = !expanded[accountId];
}

const allowText = ref('');

/** 每个账号手填凭证的输入框，按账号 id 存放。 */
const accountInputs = reactive<Record<string, { appId: string; appSecret: string }>>({});

function ensureInput(accountId: string): { appId: string; appSecret: string } {
  if (!accountInputs[accountId]) accountInputs[accountId] = { appId: '', appSecret: '' };
  return accountInputs[accountId];
}

/** 固定会话的选择面板：只展开当前操作的那一个账号。 */
const pickerFor = ref('');
const sessions = ref<SessionRow[]>([]);

type ReplyModeOption = { id: ReplyMode; title: string; desc: string };

/** 每个通道各自的回传方式。 */
const replyChannels: Array<{ id: 'qq' | 'weixin'; label: string; note: string }> = [
  { id: 'qq', label: 'QQ', note: '受同一条消息最多 4 条回复的限制' },
  { id: 'weixin', label: '微信', note: '不限条数' }
];

/**
 * 选项说明按通道区分：QQ 受 4 条额度限制，边跑边推时过程最多占 3 条，
 * 第 4 条始终留给最终结论，这一点必须写在用户看得到的地方。
 */
const replyModes: Record<'qq' | 'weixin', ReplyModeOption[]> = {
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

const open = reactive({ reply: false, allow: false, groups: false, tools: false, commands: false });

function toggle(key: keyof typeof open): void {
  open[key] = !open[key];
}

const bridgeCommands = [
  { cmd: '直接发文字', desc: '交给当前绑定的会话执行' },
  { cmd: '/new [标题]', desc: '新建会话并绑定' },
  { cmd: '/list', desc: '列出会话、占用情况与各账号的固定会话' },
  { cmd: '/use <序号>', desc: '绑定到已有会话' },
  { cmd: '/bind <序号>', desc: '把这个机器人账号固定到某个会话' },
  { cmd: '/stop', desc: '停止当前执行' },
  { cmd: '/status', desc: '查看执行进度与待审批' },
  { cmd: '/allow [序号]', desc: '允许一次工具调用' },
  { cmd: '/deny [序号]', desc: '拒绝一次工具调用' },
  { cmd: '/plan', desc: '切到 PLAN 模式（只出方案）' },
  { cmd: '/build', desc: '切回 BUILD 模式（可改文件）' },
  { cmd: '/send <路径>', desc: '把工作区文件发回聊天' },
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
    for (const account of next.accounts ?? []) {
      const input = ensureInput(account.id);
      if (!input.appId) input.appId = account.externalId ?? '';
      // 二维码在卡片主体里，详情保持用户自己的展开状态，不因扫码被动弹开
      const flow = account.kind === 'qq' ? account.qqBind : account.weixinLogin;
      if (flow?.active && expanded[account.id] === undefined) expanded[account.id] = false;
    }
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error);
  }
}

async function loadConfig(): Promise<void> {
  try {
    const next = await invoke<BridgeConfig>('ui.getConfig');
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

    const list = next.allowList ?? { allowAll: false, qqUsers: [] };
    qqUsers.value = (list.qqUsers ?? []).join(', ');

    // 老版本没有 qqGroups 字段，缺省就是关闭
    const groups = next.qqGroups ?? { enabled: false, groupIds: [] };
    config.qqGroups = { enabled: groups.enabled === true, groupIds: groups.groupIds ?? [] };
    qqGroupIds.value = (groups.groupIds ?? []).join('\n');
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

function addAccount(kind: 'qq' | 'weixin'): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string; accountId?: string }>('ui.addAccount', { kind });
    aicode.toast(result.message);
    if (result.ok && result.accountId) ensureInput(result.accountId);
  });
}

function renameAccount(accountId: string, label: string): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.renameAccount', { accountId, label });
  });
}

function removeAccount(accountId: string): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.removeAccount', { accountId });
    aicode.toast(result.message);
  });
}

function toggleAccount(accountId: string, enabled: boolean): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.setAccountEnabled', { accountId, enabled });
    if (!result.ok && result.message) aicode.toast(result.message);
  });
}

function accountAction(accountId: string, action: string): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok?: boolean; message?: string }>('ui.account', { accountId, action });
    if (result?.message) aicode.toast(result.message);
  });
}

function saveAccountCredential(accountId: string): Promise<void> {
  return withBusy(async () => {
    const input = ensureInput(accountId);
    const result = await invoke<{ ok: boolean; message: string }>('ui.saveAccountCredential', {
      accountId,
      appId: input.appId,
      appSecret: input.appSecret
    });
    input.appSecret = '';
    aicode.toast(result.message);
  });
}

/** 列出会话并标注占用：已被别的账号或对端占着的不能选。 */
async function refreshSessions(): Promise<void> {
  try {
    const result = await invoke<{ sessions: Array<{ id: string; title: string; occupied: string }> }>(
      'ui.sessions'
    );
    sessions.value = result.sessions ?? [];
  } catch {
    sessions.value = [];
  }
}

function openSessionPicker(accountId: string): Promise<void> {
  return withBusy(async () => {
    pickerFor.value = pickerFor.value === accountId ? '' : accountId;
    if (pickerFor.value) await refreshSessions();
  });
}

function bindSession(accountId: string, sessionId: string, sessionTitle = ''): Promise<void> {
  return withBusy(async () => {
    const result = await invoke<{ ok: boolean; message: string }>('ui.bindAccountSession', {
      accountId,
      sessionId,
      sessionTitle
    });
    aicode.toast(result.message);
    if (result.ok) pickerFor.value = '';
  });
}

function saveAllowList(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.saveConfig', {
      allowAll: config.allowList.allowAll,
      qqUsers: qqUsers.value
    });
    aicode.toast('白名单已保存');
  });
}

function saveGroups(): Promise<void> {
  return withBusy(async () => {
    await invoke('ui.saveConfig', {
      qqGroupsEnabled: config.qqGroups.enabled,
      qqGroupIds: qqGroupIds.value
    });
    aicode.toast('群聊设置已保存');
  });
}

/** 把某个账号最近收到的群 openid 填进输入框，省得手抄。 */
function useRecentGroup(groupId: string): void {
  if (!groupId) return;
  const list = qqGroupIds.value
    .split(/[,，\s\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (list.includes(groupId)) return;
  qqGroupIds.value = [...list, groupId].join('\n');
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

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  background: var(--aicode-page-bg, var(--aicode-bg));
  color: var(--aicode-on-surface);
  font-family: var(--aicode-font-sans, system-ui, -apple-system, 'Segoe UI', sans-serif);
  -webkit-font-smoothing: antialiased;
}

.page {
  max-width: 720px;
  margin: 0 auto;
  padding: 14px 14px 40px;
}

/* ── 页头 ─────────────────────────────────────── */

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 2px 12px;
}

.head-main {
  min-width: 0;
}

.head h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
  line-height: 1.5;
}

.pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--aicode-surface);
  color: var(--aicode-on-surface-variant);
}

.pill.warn {
  color: var(--aicode-warning);
  background: color-mix(in srgb, var(--aicode-warning) 11%, var(--aicode-surface));
}

.pill .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.tabbar {
  margin-bottom: 14px;
}

/* ── 列表头 ───────────────────────────────────── */

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 2px 9px;
}

.list-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aicode-subtle-text);
  letter-spacing: 0.01em;
}

.list-actions {
  display: flex;
  gap: 7px;
}

/* ── 账号卡 ───────────────────────────────────── */

.card {
  background: var(--aicode-card-surface, var(--aicode-surface));
  border-radius: var(--aicode-radius-md-large, 14px);
  padding: 13px 14px;
  margin-bottom: 10px;
}

.card-top {
  display: flex;
  align-items: center;
  gap: 9px;
}

.tag {
  flex: none;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--aicode-surface-variant);
  color: var(--aicode-on-surface-variant);
}

.tag.wx {
  background: color-mix(in srgb, var(--aicode-success) 13%, transparent);
  color: var(--aicode-success);
}

.name {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.state {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--aicode-subtle-text);
}

.state i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.state.ok {
  color: var(--aicode-success);
}

.state.err {
  color: var(--aicode-error);
}

.state.busy {
  color: var(--aicode-warning);
}

.meta {
  margin-top: 5px;
  display: flex;
  flex-wrap: wrap;
  gap: 3px 11px;
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
  line-height: 1.5;
}

.meta .bound {
  color: var(--aicode-primary);
}

.meta .muted {
  opacity: 0.8;
}

.actions {
  margin-top: 11px;
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

/* ── 二维码：缩小并排，不再占满屏 ─────────────── */

.qr-row {
  margin-top: 11px;
  display: flex;
  align-items: center;
  gap: 13px;
}

.qr {
  width: 140px;
  height: 140px;
  flex: none;
  border-radius: 8px;
  display: block;
  background: #fff;
}

.qr-row p {
  margin: 0;
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
  line-height: 1.6;
}

/* ── 折叠详情 ─────────────────────────────────── */

.details {
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px solid var(--aicode-subtle-border);
}

.detail-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  font-size: 13.5px;
}

.detail-row + .detail-row {
  border-top: 1px solid var(--aicode-subtle-border);
}

.detail-label {
  color: var(--aicode-on-surface-variant);
  font-size: 13px;
}

.detail-right {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.detail-value {
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rename-input {
  flex: 1;
  max-width: 55%;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid var(--aicode-text-field-border);
  background: var(--aicode-surface);
  color: inherit;
  font-family: inherit;
  font-size: 13.5px;
  text-align: right;
}

.session-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  margin: 6px 0 4px;
  border-radius: 10px;
  background: var(--aicode-surface-variant);
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 9px;
  background: var(--aicode-surface);
  color: inherit;
  font-family: inherit;
  font-size: 13px;
  text-align: left;
}

.session-item em {
  flex: none;
  font-style: normal;
  font-size: 11.5px;
  color: var(--aicode-subtle-text);
}

.session-item:disabled {
  opacity: 0.5;
}

.field {
  margin-top: 10px;
}

.field label {
  display: block;
  margin-bottom: 6px;
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
}

.input {
  width: 100%;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--aicode-text-field-border);
  background: var(--aicode-surface);
  color: inherit;
  font-family: inherit;
  font-size: 14px;
}

.error-line {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--aicode-error);
  background: color-mix(in srgb, var(--aicode-error) 9%, transparent);
}

.muted-line {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--aicode-subtle-text);
}

/* 最近群号：长得像链接，点一下加进白名单输入框 */
.linkish {
  display: inline;
  margin: 0 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--aicode-primary, var(--aicode-on-surface));
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.danger-row {
  margin-top: 10px;
  padding-top: 11px;
  border-top: 1px solid var(--aicode-subtle-border);
}

.danger-row .detail-label {
  font-size: 12.5px;
  color: var(--aicode-subtle-text);
}

.footnote {
  margin: 14px 2px 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--aicode-subtle-text);
}

/* ── 设置分组 ─────────────────────────────────── */

.group {
  background: var(--aicode-card-surface, var(--aicode-surface));
  border-radius: var(--aicode-radius-md-large, 14px);
  margin-bottom: 9px;
  overflow: hidden;
}

.group-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 14px;
  border: none;
  background: none;
  color: inherit;
  font-family: inherit;
  text-align: left;
}

.group-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-title {
  font-size: 14px;
  font-weight: 500;
}

.group-value {
  font-size: 12px;
  color: var(--aicode-subtle-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chev {
  flex: none;
  font-size: 17px;
  color: var(--aicode-subtle-text);
  transition: transform 0.15s;
}

.chev.open {
  transform: rotate(90deg);
}

.group-body {
  padding: 0 14px 14px;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--aicode-on-surface-variant);
}

.reply-group + .reply-group {
  margin-top: 12px;
}

.reply-title {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 550;
  color: var(--aicode-on-surface);
}

.reply-title em {
  font-style: normal;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--aicode-subtle-text);
}

.opt {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--aicode-subtle-border);
  margin-bottom: 6px;
}

.opt.active {
  border-color: color-mix(in srgb, var(--aicode-primary) 45%, transparent);
  background: color-mix(in srgb, var(--aicode-primary) 7%, transparent);
}

.opt input {
  margin: 3px 0 0;
  accent-color: var(--aicode-primary);
}

.opt span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.opt strong {
  font-size: 13.5px;
  font-weight: 500;
}

.opt em {
  font-style: normal;
  font-size: 12px;
  color: var(--aicode-subtle-text);
  line-height: 1.55;
}

.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.row-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  font-size: 13.5px;
}

.row-toggle em {
  display: block;
  margin-top: 2px;
  font-style: normal;
  font-size: 11.5px;
  color: var(--aicode-subtle-text);
  line-height: 1.5;
}

.cmd-group + .cmd-group {
  margin-top: 14px;
}

.cmd-title {
  margin-bottom: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aicode-subtle-text);
}

.cmds {
  margin: 0;
  padding: 0;
  list-style: none;
}

.cmds li {
  display: flex;
  align-items: baseline;
  gap: 9px;
  padding: 5px 0;
  font-size: 12.5px;
}

.cmds li + li {
  border-top: 1px solid var(--aicode-subtle-border);
}

.cmds code {
  flex: none;
  max-width: 46%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--aicode-font-mono, ui-monospace, monospace);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--aicode-surface-variant);
}

.cmds span {
  color: var(--aicode-subtle-text);
  line-height: 1.5;
}

@media (max-width: 420px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
