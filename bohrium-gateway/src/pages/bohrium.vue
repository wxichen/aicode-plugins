<template>
  <div class="page">
    <header class="head">
      <div class="head-main">
        <h1>Bohrium 网关（修）</h1>
        <p class="sub">账号池 · 本地 OpenAI 兼容网关 · 光子福利与任务</p>
      </div>
      <span class="pill" :class="overallPillClass">
        <span class="dot"></span>{{ overallText }}
      </span>
    </header>

    <div v-if="showNotice" class="notice-banner" role="note">
      <div class="notice-text">
        <strong>官方调整公告：</strong>Bohrium 官方近期调整了接口与活动策略：官方当前只保留新人赠送额度，
        每日任务、Windows 客户端 10000 光子、7 项新手任务与邀请活动均已关闭。
        官方模型网关 API Key 现仅能使用账户余额（插件已改为用网页登录态直连会话模型）。
        本插件不提供邀请码绑定；请等待官方后续恢复或更新。
      </div>
      <button class="notice-close" aria-label="关闭官方公告" title="关闭公告" @click="dismissNotice">×</button>
    </div>

    <p v-if="pageError" class="error-line" role="alert">{{ pageError }}</p>

    <aicode-segmented v-model="tab" :options="tabs" class="tabbar" />

    <!-- ───────────── 账号 ───────────── -->
    <template v-if="tab === 'accounts'">
      <section class="card login-card">
        <div class="card-title">添加账号</div>
        <p class="muted login-desc">
          支持微信扫码、手机号/邮箱验证码、账号密码登录，也可导入旧版凭证。登录会带上官方 Windows 客户端渠道，新号可领取 10000 光子。
        </p>
        <p class="muted login-desc">
          说明：Bohrium 官方已限制验证码登录，网页端与官方客户端同样会提示“账号或密码错误”或验证码错误，与插件无关；官方限制期间建议改用微信扫码登录、浏览器登录或凭证导入。
        </p>
        <div class="login-buttons">
          <button class="btn primary" :disabled="qr.starting" @click="startQr">
            {{ qr.active ? '刷新二维码' : '微信扫码登录' }}
          </button>
          <button class="btn" :disabled="browserLogin.starting" @click="startBrowserLogin">
            手机号验证码登录
          </button>
        </div>

        <div v-if="qr.active" class="qr-box">
          <div class="qr-main">
            <img v-if="qr.qrCode" class="qr-img" :src="qr.qrCode" alt="微信登录二维码" />
            <div v-else class="qr-placeholder">{{ qr.message || '正在获取二维码…' }}</div>
            <div class="qr-side">
              <p class="qr-title">{{ qrTitle }}</p>
              <p class="muted">请使用微信扫一扫登录 Bohrium。扫码并登录即表示同意 Bohrium 用户服务协议与隐私政策。</p>
              <p v-if="qr.message" class="qr-msg" :class="{ err: qr.status === 'error' || qr.status === 'expired' || qr.status === 'binding' }">
                {{ qr.message }}
              </p>
              <div class="actions">
                <button class="btn" :disabled="qr.starting" @click="startQr">刷新</button>
                <button class="btn ghost" @click="cancelQr">关闭</button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="browserLogin.active" class="qr-box">
          <p class="qr-title">{{ browserLoginTitle }}</p>
          <p class="muted">已在系统浏览器打开 Bohrium 登录页，支持微信扫码、账号密码登录（官方已限制验证码登录，验证码失败与插件无关）。完成登录后这里会自动同步并刷新账号列表。</p>
          <p v-if="browserLogin.url" class="muted mono url-line">{{ browserLogin.url }}</p>
          <p v-if="browserLogin.message" class="qr-msg" :class="{ err: browserLogin.status === 'error' || browserLogin.status === 'missing' }">
            {{ browserLogin.message }}
          </p>
          <div class="actions">
            <button class="btn primary" :disabled="browserLogin.starting || !browserLogin.url" @click="openBrowserLogin">重新打开登录页</button>
            <button class="btn" :disabled="!browserLogin.url" @click="copyBrowserLogin">复制登录链接</button>
            <button class="btn ghost" @click="cancelBrowserLogin">关闭</button>
          </div>
        </div>

        <div class="import-toggle-row">
          <button class="link-btn" @click="showImport = !showImport">
            {{ showImport ? '收起导入旧版凭证' : '导入旧版凭证（Token / 导出 JSON）' }}
          </button>
        </div>
        <template v-if="showImport">
          <div class="divider"></div>
          <p class="muted">
            支持粘贴 brmToken、旧版 BohriumGateway 导出的账号 JSON（单个或数组）。凭证只保存在本机加密存储中。
          </p>
          <textarea
            v-model="importText"
            class="textarea"
            rows="3"
            :disabled="importing"
            placeholder="粘贴 brmToken 或旧版导出的账号 JSON…"
          ></textarea>
          <div class="actions">
            <button class="btn primary" :disabled="importing || !importText.trim()" @click="doImport">
              {{ importing ? '导入中…' : '导入账号' }}
            </button>
            <button class="btn ghost" :disabled="importing" @click="importText = ''">清空</button>
          </div>
        </template>
      </section>

      <aicode-empty v-if="state.accounts.length === 0" text="还没有账号，扫码登录或导入凭证即可开始" />

      <section v-if="state.accounts.length > 0" class="card batch-card">
        <div class="card-title">全部账号</div>
        <div class="muted">{{ batchText }}</div>
        <div class="batch-actions">
          <button class="btn primary" :disabled="state.batch.running || usableCount === 0" @click="runAllAccounts('all')">
            {{ state.batch.running ? `执行中 ${state.batch.done}/${state.batch.total}` : '一键执行全部账号' }}
          </button>
          <button class="btn" :disabled="state.batch.running || usableCount === 0" @click="runAllAccounts('daily')">
            全部每日任务
          </button>
        </div>
      </section>

      <article v-for="account in state.accounts" :key="account.id" class="card account-card">
        <div class="card-row">
          <div class="account-head">
            <span class="account-name">{{ account.nickname || account.uid || account.id }}</span>
            <span v-if="account.uid" class="chip">UID {{ account.uid }}</span>
            <span v-if="account.disabled" class="chip muted-chip">已停用</span>
            <span v-if="account.expired" class="chip warn-chip">登录已过期</span>
          </div>
          <button class="btn ghost small" :disabled="busyId === account.id" @click="toggleDisabled(account)">
            {{ account.disabled ? '启用' : '停用' }}
          </button>
        </div>

        <div class="stat-grid">
          <div class="stat"><span>光子</span><b>{{ formatNumber(account.photon) }}</b></div>
          <div class="stat"><span>有效期</span><b>{{ account.expired ? '已过期' : account.daysLeft + ' 天' }}</b></div>
          <div class="stat"><span>模型直连</span><b :class="account.expired ? 'bad' : 'ok'">{{ account.expired ? '不可用' : '登录态直调' }}</b></div>
        </div>

        <div class="status-lines">
          <span class="status-item" :class="claimClass(account)">
            10000 光子：{{ claimText(account) }}
          </span>
          <span class="status-item" :class="account.dailyDate === today ? 'ok' : ''">
            每日任务：{{ dailyText(account) }}
          </span>
          <span class="status-item" :class="account.noviceOpen === false ? 'warn' : ''">
            新手任务：{{ noviceText(account) }}
          </span>
        </div>

        <p v-if="account.lastError" class="error-line">{{ account.lastError }}</p>

        <template v-if="detailOf(account.id)">
          <div class="divider"></div>
          <div class="detail-block">
            <div class="detail-line">
              <span>领取状态：{{ claimDetailText(detailOf(account.id)?.claim ?? null) }}</span>
            </div>
            <template v-if="detailOf(account.id)?.daily">
              <div class="detail-sub">
                今日任务 {{ detailOf(account.id)!.daily!.date }} · {{ detailOf(account.id)!.daily!.done }}/{{ detailOf(account.id)!.daily!.tasks.length }} · 已到账 {{ detailOf(account.id)!.daily!.rewardDone }} 光子
              </div>
              <div v-for="task in detailOf(account.id)!.daily!.tasks" :key="task.key" class="task-line">
                <span :class="task.status === 1 ? 'ok' : ''">{{ task.status === 1 ? '✓' : '○' }} {{ task.title }}</span>
                <span class="muted">+{{ task.reward }} 光子 · {{ taskStateText(task.status) }}</span>
              </div>
            </template>
            <template v-if="detailOf(account.id)?.novice">
              <div class="detail-sub">
                新手任务：
                <template v-if="!detailOf(account.id)!.novice!.isShow || detailOf(account.id)!.novice!.tasks.length === 0">
                  官方暂时关闭，等待重新开放
                </template>
                <template v-else>
                  {{ detailOf(account.id)!.novice!.done }}/{{ detailOf(account.id)!.novice!.tasks.length }} 项
                </template>
              </div>
              <template v-if="detailOf(account.id)!.novice!.isShow">
                <div v-for="task in detailOf(account.id)!.novice!.tasks" :key="task.key" class="task-line">
                  <span :class="task.status !== 0 ? 'ok' : ''">{{ task.status !== 0 ? '✓' : '○' }} {{ task.name }}</span>
                  <span class="muted">{{ taskStateText(task.status === 0 ? -1 : task.status) }}</span>
                </div>
                <div v-for="stage in detailOf(account.id)!.novice!.stages" :key="stage.stageId" class="task-line">
                  <span :class="stage.received ? 'ok' : ''">{{ stage.completed ? '✓' : '○' }} 阶段 {{ stage.stageId }} · {{ stage.rewardText || '奖励' }}</span>
                  <span class="muted">{{ stage.done }}/{{ stage.total }}{{ stage.received ? ' · 已到账' : '' }}</span>
                </div>
              </template>
            </template>
          </div>
        </template>

        <div v-if="jobOf(account.id)" class="job-box" :class="{ running: jobOf(account.id)!.running }">
          <div class="job-head">
            <span>{{ jobOf(account.id)!.running ? '任务执行中…' : '最近任务' }}</span>
            <span class="muted">{{ formatTime(jobOf(account.id)!.startedAt) }}</span>
          </div>
          <div class="job-steps">
            <span v-for="step in jobOf(account.id)!.steps" :key="step.key" class="job-step" :class="step.status">
              {{ step.label }}：{{ stepText(step) }}
            </span>
          </div>
          <div v-if="jobOf(account.id)!.lines.length" class="job-lines">
            <div v-for="(line, index) in jobOf(account.id)!.lines.slice(-12)" :key="index" class="job-line">{{ line }}</div>
          </div>
        </div>

        <div v-if="!jobOf(account.id)?.running && account.lastTaskSummary" class="last-summary">
          上次任务（{{ account.lastTaskAt ? formatTime(account.lastTaskAt) : '—' }}）：{{ account.lastTaskSummary }}
          <button v-if="account.lastTaskLines?.length" class="link-btn" @click="toggleLines(account.id)">
            {{ expandedLines[account.id] ? '收起' : '明细' }}
          </button>
          <div v-if="expandedLines[account.id]" class="job-lines">
            <div v-for="(line, index) in account.lastTaskLines" :key="index" class="job-line">{{ line }}</div>
          </div>
        </div>

        <div class="action-grid">
          <button class="btn primary span-2" :disabled="isRunning(account.id) || account.expired" @click="runAction(account, 'all')">
            一键执行全部任务
          </button>
          <button class="btn" :disabled="isRunning(account.id) || account.expired" @click="runAction(account, 'claim')">
            领取 10000 光子
          </button>
          <button class="btn" :disabled="isRunning(account.id) || account.expired" @click="runAction(account, 'daily')">
            每日任务
          </button>
          <button class="btn" :disabled="isRunning(account.id) || account.expired" @click="runAction(account, 'novice')">
            新手任务
          </button>
          <button class="btn" :disabled="busyId === account.id" @click="refreshAccountDetail(account)">
            {{ busyId === account.id ? '检查中…' : '刷新状态' }}
          </button>
        </div>
        <div class="danger-row">
          <template v-if="confirmDelete !== account.id">
            <button class="link-btn danger-link" :disabled="isRunning(account.id)" @click="confirmDelete = account.id">删除账号</button>
          </template>
          <template v-else>
            <span class="muted">删除后本机保存的凭证会一并清除</span>
            <button class="btn danger small" :disabled="busyId === account.id" @click="deleteAccount(account.id)">确认删除</button>
            <button class="btn ghost small" @click="confirmDelete = ''">取消</button>
          </template>
        </div>
      </article>
    </template>

    <!-- ───────────── 任务与日志 ───────────── -->
    <template v-else-if="tab === 'tasks'">
      <section class="card">
        <div class="card-title">任务执行记录</div>
        <p class="muted">每个账号仅保留最近一次任务记录（单次最多 80 行）；页面展示最近 40 条已完成记录，日志最多保留 200 条。</p>
        <aicode-empty v-if="state.jobs.length === 0" text="暂无任务执行记录" />
        <div v-for="job in state.jobs" :key="job.accountId + ':' + job.startedAt" class="job-record">
          <div class="job-head">
            <span>
              <b>{{ accountName(job.accountId) }}</b> · {{ actionLabel(job.action) }}
              <span class="chip" :class="job.running ? '' : 'muted-chip'">{{ job.running ? '执行中' : '已结束' }}</span>
            </span>
            <span class="muted">{{ formatTime(job.startedAt) }}</span>
          </div>
          <div class="job-steps">
            <span v-for="step in job.steps" :key="step.key" class="job-step" :class="step.status">
              {{ step.label }}：{{ stepText(step) }}
            </span>
          </div>
          <div v-if="job.summary" class="job-summary">{{ job.summary }}</div>
          <div v-if="job.lines.length" class="job-lines">
            <div v-for="(line, index) in job.lines.slice(-40)" :key="index" class="job-line">{{ line }}</div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-title">最近模型请求</div>
        <aicode-empty v-if="state.calls.length === 0" text="还没有模型请求" />
        <div v-for="(call, index) in state.calls" :key="index" class="call-line">
          <span class="call-time">{{ formatTime(call.at) }}</span>
          <span class="call-model">{{ call.model }}</span>
          <span class="muted">{{ call.account }} · {{ call.status }} · {{ call.ms }}ms{{ call.stream ? ' · 流式' : '' }}</span>
          <span v-if="call.error" class="call-error">{{ call.error }}</span>
        </div>
      </section>

      <section class="card">
        <div class="card-title">运行日志</div>
        <aicode-empty v-if="state.logs.length === 0" text="暂无日志" />
        <div v-for="(item, index) in state.logs.slice(0, 60)" :key="index" class="log-line" :class="item.level">
          <span class="call-time">{{ formatTime(item.at) }}</span>
          <span>{{ item.message }}</span>
        </div>
      </section>
    </template>

    <!-- ───────────── 设置 ───────────── -->
    <template v-else>
      <section class="card">
        <div class="card-title">本地模型网关</div>
        <div class="kv">
          <span class="kv-key">服务地址</span>
          <span class="kv-val mono">{{ state.server.baseUrl }}</span>
        </div>
        <div class="kv">
          <span class="kv-key">服务状态</span>
          <span class="kv-val" :class="state.server.running ? 'ok' : 'bad'">
            {{ state.server.running ? '运行中' : '未运行' }}
            <template v-if="state.server.error"> · {{ state.server.error }}</template>
          </span>
        </div>
        <div class="kv">
          <span class="kv-key">提供商配置</span>
          <span class="kv-val" :class="state.server.providerReady ? 'ok' : 'bad'">
            {{ state.server.providerReady ? '已同步到 AiCode 提供商' : '未同步' }}
            <template v-if="state.server.providerError"> · {{ state.server.providerError }}</template>
          </span>
        </div>
        <div class="kv">
          <span class="kv-key">模型目录</span>
          <span class="kv-val">
            {{ state.models.count }} 个对话模型
            <template v-if="state.models.updatedAt"> · {{ formatTime(state.models.updatedAt) }}</template>
            <template v-if="state.models.syncing"> · 同步中…</template>
          </span>
        </div>
        <div v-if="hostVersion" class="kv">
          <span class="kv-key">AiCode 版本</span>
          <span class="kv-val" :class="metadataSupported ? 'ok' : 'bad'">{{ hostVersion }}<template v-if="!metadataSupported">（版本过旧）</template></span>
        </div>
        <p v-if="state.models.error" class="error-line">{{ state.models.error }}</p>
        <p class="muted">
          在「设置 → 提供商」中选择「Bohrium 网关」即可使用；官方模型网关 API Key 现仅能使用账户余额，
          插件已改为用网页登录态直连会话模型（scix/llm）；模型目录会自动同步。
        </p>
        <p v-if="hostInfoLoaded && metadataSupported" class="muted">
          模型元数据已支持：模型目录里的输入/输出窗口与思考档位（含最高档 max）会按官方数据生效。
        </p>
        <p v-else-if="hostInfoLoaded && hostInfoFailed" class="muted">
          无法读取当前 AiCode 版本，无法判断模型窗口与思考档位是否生效；可在「设置 → 关于」查看版本。
        </p>
        <p v-else-if="hostInfoLoaded" class="error-line reasoning-warn" role="alert">
          模型思考强度与窗口提示：当前 AiCode 版本（{{ hostVersion || '未知' }}）过旧，不支持插件写入完整模型元数据。
          模型输入/输出窗口会回退为默认值，思考档位只有 low/medium/high 三档，选「最高」也会按 high 发送。
          请升级到包含插件模型元数据支持的 AiCode 版本后自动生效，无需重装插件。
        </p>
        <div class="actions">
          <button class="btn primary" :disabled="syncingModels" @click="syncModels">
            {{ syncingModels ? '同步中…' : '同步模型目录' }}
          </button>
          <button class="btn" :disabled="syncingProvider" @click="syncProvider">
            {{ syncingProvider ? '同步中…' : '同步提供商配置' }}
          </button>
        </div>
      </section>

      <section class="card">
        <div class="card-title">自动任务</div>
        <div class="setting-row">
          <div>
            <div>每天自动执行</div>
            <div class="muted">领取 10000 光子（如未领）→ 每日任务 → 新手任务（若已开放）</div>
          </div>
          <aicode-switch :model-value="autoEnabled" @update:model-value="onToggleAuto" />
        </div>
        <div class="setting-row">
          <div>
            <div>执行时间（北京时间）</div>
            <div class="muted">24 小时制 HH:mm；错过时间会在当天启动后补跑</div>
          </div>
          <input v-model="autoTime" class="input time-input" placeholder="09:05" maxlength="5" @input="settingsDirty = true" />
        </div>
        <div class="actions">
          <button class="btn primary" :disabled="savingSettings" @click="saveSettings">
            {{ savingSettings ? '保存中…' : '保存自动任务设置' }}
          </button>
        </div>
      </section>

      <section class="card">
        <div class="card-title">说明与隐私</div>
        <p class="muted">
          登录凭证（brmToken）仅保存在本机插件的加密存储中，只在请求 Bohrium 官方接口时使用。
          本地网关只监听 127.0.0.1，不对局域网或外网开放。
        </p>
        <p class="muted">
          Bohrium 官方近期调整策略：当前只保留新人赠送额度，每日任务、Windows 客户端 10000 光子、
          7 项新手任务与邀请活动均已关闭；官方模型网关 API Key 现仅能使用账户余额（插件已改为登录态直调会话模型）。
          本插件不包含邀请码绑定。
        </p>
        <button v-if="!showNotice" class="link-btn" @click="restoreNotice">重新显示官方公告</button>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';

interface PublicAccount {
  id: string;
  uid: string;
  orgId: string;
  nickname: string;
  disabled: boolean;
  expiresAt: number;
  daysLeft: number;
  expired: boolean;
  addedAt: number;
  photon?: number;
  claimState?: string;
  claimNote?: string;
  dailyDate?: string;
  dailyDone?: number;
  dailyTotal?: number;
  noviceOpen?: boolean;
  noviceDone?: number;
  noviceTotal?: number;
  lastStatusAt?: number;
  lastTaskAt?: number;
  lastTaskSummary?: string;
  lastTaskLines?: string[];
  lastAutoDate?: string;
  lastError?: string;
}

interface JobStep {
  key: string;
  label: string;
  status: string;
  message?: string;
}

interface JobState {
  accountId: string;
  action: string;
  running: boolean;
  startedAt: number;
  finishedAt?: number;
  steps: JobStep[];
  lines: string[];
  summary?: string;
  error?: string;
}

interface CallEntry {
  at: number;
  account: string;
  model: string;
  stream: boolean;
  status: number;
  ms: number;
  error: string;
}

interface LogEntry {
  at: number;
  level: string;
  message: string;
}

interface AppState {
  server: {
    running: boolean;
    baseUrl: string;
    error: string;
    providerReady: boolean;
    providerError: string;
  };
  models: { count: number; updatedAt: number; syncing: boolean; error: string };
  settings: { autoDailyEnabled: boolean; autoDailyTime: string };
  accounts: PublicAccount[];
  jobs: JobState[];
  batch: { running: boolean; action: string; done: number; total: number };
  calls: CallEntry[];
  logs: LogEntry[];
  notice: { inviteClosed: boolean; noviceClosed: boolean };
}

interface ClaimStatus {
  eligible: boolean;
  received: boolean;
  oldActivityLogin: boolean;
}

interface DailyTask {
  key: string;
  title: string;
  desc: string;
  reward: number;
  status: number;
}

interface DailyStatus {
  date: string;
  tasks: DailyTask[];
  done: number;
  rewardTotal: number;
  rewardDone: number;
}

interface NoviceTask {
  key: string;
  name: string;
  desc: string;
  reward: number;
  status: number;
}

interface NoviceStage {
  stageId: number;
  done: number;
  total: number;
  completed: boolean;
  received: boolean;
  rewardText: string;
}

interface NoviceList {
  tasks: NoviceTask[];
  allDone: boolean;
  taskDays: number;
  isShow: boolean;
  stages: NoviceStage[];
  done: number;
}

interface RefreshResult {
  account: PublicAccount;
  claim: ClaimStatus | null;
  daily: DailyStatus | null;
  novice: NoviceList | null;
  error?: string;
}

function defaultState(): AppState {
  return {
    server: { running: false, baseUrl: 'http://127.0.0.1:18980/v1', error: '', providerReady: false, providerError: '' },
    models: { count: 0, updatedAt: 0, syncing: false, error: '' },
    settings: { autoDailyEnabled: true, autoDailyTime: '09:05' },
    accounts: [],
    jobs: [],
    batch: { running: false, action: '', done: 0, total: 0 },
    calls: [],
    logs: [],
    notice: { inviteClosed: true, noviceClosed: true }
  };
}

const state = reactive<AppState>(defaultState());
const pageError = ref('');
const hostVersion = ref('');
const hostVersionCode = ref(0);
const hostInfoLoaded = ref(false);
const hostInfoFailed = ref(false);
/** 支持插件写入完整模型元数据（inputTokens/outputTokens/reasoningLevels）的最低宿主 versionCode（即 e018b57a 的提交数）。 */
const MIN_METADATA_VERSION_CODE = 1443;
const metadataSupported = computed(() => hostVersionCode.value >= MIN_METADATA_VERSION_CODE);
const tab = ref<'accounts' | 'tasks' | 'settings'>('accounts');
const tabs = [
  { value: 'accounts', label: '账号' },
  { value: 'tasks', label: '任务记录' },
  { value: 'settings', label: '设置' }
];
const busyId = ref('');
const importing = ref(false);
const importText = ref('');
const showImport = ref(false);
const NOTICE_KEY = 'bohrium-gateway-notice-dismissed-v1';
function readNoticeHidden(): boolean {
  try {
    return localStorage.getItem(NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}
const showNotice = ref(!readNoticeHidden());
function dismissNotice(): void {
  showNotice.value = false;
  try {
    localStorage.setItem(NOTICE_KEY, '1');
  } catch {
    // 忽略本地存储不可用
  }
}
function restoreNotice(): void {
  showNotice.value = true;
  try {
    localStorage.removeItem(NOTICE_KEY);
  } catch {
    // 忽略本地存储不可用
  }
}
const confirmDelete = ref('');
const expandedLines = reactive<Record<string, boolean>>({});
const details = reactive<Record<string, RefreshResult>>({});
const autoEnabled = ref(true);
const autoTime = ref('09:05');
const settingsDirty = ref(false);
const savingSettings = ref(false);
const syncingModels = ref(false);
const syncingProvider = ref(false);

const qr = reactive({
  active: false,
  starting: false,
  sceneId: '',
  qrCode: '',
  status: '',
  message: ''
});
const browserLogin = reactive({
  active: false,
  starting: false,
  sessionId: '',
  url: '',
  status: '',
  message: ''
});
let qrTimer: number | undefined;
let browserTimer: number | undefined;
let pollTimer: number | undefined;

const today = computed(() => {
  const shifted = new Date(Date.now() + 8 * 3600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
});

const overallText = computed(() => {
  if (!state.server.running) return '网关未运行';
  if (!state.server.providerReady) return '提供商未同步';
  return `运行中 · ${state.accounts.length} 个账号`;
});

const overallPillClass = computed(() => (state.server.running ? '' : 'warn'));

const usableCount = computed(() => state.accounts.filter((a) => !a.disabled && !a.expired).length);

const batchText = computed(() => {
  if (state.batch.running) {
    return `正在执行${actionLabel(state.batch.action)}：${state.batch.done}/${state.batch.total}（按顺序逐个账号执行）`;
  }
  if (usableCount.value === 0) return '没有可用账号；每日自动任务可在「设置」中调整';
  return `${usableCount.value} 个可用账号 · 每日任务会在「设置」中的设定时间自动完成`;
});

const qrTitle = computed(() => {
  if (qr.status === 'expired') return '二维码已过期';
  if (qr.status === 'logged_in') return '登录成功';
  if (qr.status === 'binding') return '需要绑定手机号';
  if (qr.status === 'error') return '登录失败';
  return '请用微信扫码登录';
});

const browserLoginTitle = computed(() => {
  if (browserLogin.status === 'logged_in') return '登录成功';
  if (browserLogin.status === 'missing') return '登录会话已过期';
  if (browserLogin.status === 'error') return '登录未完成';
  if (browserLogin.status === 'code_sent') return '请输入验证码完成登录';
  return '请在浏览器中完成 Bohrium 登录';
});

function invoke<T>(handler: string, args?: Record<string, unknown>): Promise<T> {
  return aicode.invoke(handler, args ?? {}) as Promise<T>;
}

function formatNumber(value: number | undefined): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  return Math.round(value).toLocaleString('zh-CN');
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function accountName(accountId: string): string {
  const account = state.accounts.find((a) => a.id === accountId);
  return account ? account.nickname || account.uid || account.id : accountId;
}

function actionLabel(action: string): string {
  if (action === 'all') return '一键执行';
  if (action === 'claim') return '领取 10000 光子';
  if (action === 'daily') return '每日任务';
  if (action === 'novice') return '新手任务';
  return action;
}

function taskStateText(status: number): string {
  if (status === 1) return '已完成';
  if (status === 0) return '已领取';
  if (status === -1) return '待领取';
  return '待完成';
}

function claimText(account: PublicAccount): string {
  if (account.claimState === 'received') return '已领取';
  if (account.claimState === 'eligible') return '可领取';
  if (account.claimState === 'ineligible') return '不符合资格';
  return '未检查';
}

function claimClass(account: PublicAccount): string {
  if (account.claimState === 'received') return 'ok';
  if (account.claimState === 'eligible') return 'warn';
  if (account.claimState === 'ineligible') return 'muted';
  return '';
}

function dailyText(account: PublicAccount): string {
  if (account.dailyDone === undefined || account.dailyTotal === undefined) return '未检查';
  const progress = `${account.dailyDone}/${account.dailyTotal}`;
  if (account.dailyDate && account.dailyDate !== today.value) {
    return `上次 ${account.dailyDate.slice(5)} · ${progress}`;
  }
  return progress;
}

function onToggleAuto(value: boolean): void {
  autoEnabled.value = value;
  settingsDirty.value = true;
}

function noviceText(account: PublicAccount): string {
  if (account.noviceOpen === false) return '官方暂时关闭';
  if (account.noviceDone === undefined || account.noviceTotal === undefined) return '未检查';
  return `${account.noviceDone}/${account.noviceTotal}`;
}

function claimDetailText(claim: ClaimStatus | null): string {
  if (!claim) return '读取失败';
  if (claim.received) return '已领取过客户端注册 10000 光子';
  if (claim.eligible) return '可领取 10000 光子';
  if (claim.oldActivityLogin) return '已参加老活动，不符合资格';
  return '不符合客户端首次登录资格';
}

function jobOf(accountId: string): JobState | undefined {
  return state.jobs.find((job) => job.accountId === accountId);
}

function isRunning(accountId: string): boolean {
  return Boolean(jobOf(accountId)?.running);
}

function stepText(step: JobStep): string {
  if (step.status === 'pending') return '等待';
  if (step.status === 'running') return '执行中';
  if (step.status === 'ok') return step.message || '完成';
  if (step.status === 'skip') return step.message || '跳过';
  return step.message || '失败';
}

function detailOf(accountId: string): RefreshResult | undefined {
  return details[accountId];
}

function toggleLines(accountId: string): void {
  expandedLines[accountId] = !expandedLines[accountId];
}

async function refresh(): Promise<void> {
  try {
    const next = await invoke<AppState>('page.state');
    Object.assign(state, next);
    if (!settingsDirty.value) {
      autoEnabled.value = next.settings.autoDailyEnabled;
      autoTime.value = next.settings.autoDailyTime;
    }
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  }
}

async function startQr(): Promise<void> {
  stopQrTimer();
  qr.starting = true;
  qr.active = true;
  qr.status = 'starting';
  qr.message = '正在获取二维码…';
  qr.qrCode = '';
  try {
    const result = await invoke<{ sceneId: string; qrCode: string }>('page.loginQrCreate');
    qr.sceneId = result.sceneId;
    qr.qrCode = result.qrCode;
    qr.status = 'waiting';
    qr.message = '请用微信扫码，等待确认…';
    scheduleQrPoll();
  } catch (error) {
    qr.status = 'error';
    qr.message = error instanceof Error ? error.message : String(error);
  } finally {
    qr.starting = false;
  }
}

function scheduleQrPoll(): void {
  stopQrTimer();
  qrTimer = window.setTimeout(() => {
    void pollQrOnce();
  }, 2500);
}

function stopQrTimer(): void {
  if (qrTimer !== undefined) {
    window.clearTimeout(qrTimer);
    qrTimer = undefined;
  }
}

async function pollQrOnce(): Promise<void> {
  if (!qr.active || !qr.sceneId) return;
  try {
    const result = await invoke<{ status: string; message?: string; account?: PublicAccount }>('page.loginQrPoll', {
      sceneId: qr.sceneId
    });
    qr.status = result.status;
    if (result.status === 'waiting') {
      qr.message = '请用微信扫码，等待确认…';
      scheduleQrPoll();
      return;
    }
    if (result.status === 'expired') {
      qr.message = result.message || '二维码已过期，请点击刷新';
      qr.active = true;
      return;
    }
    if (result.status === 'logged_in') {
      qr.message = '登录成功，正在自动领取 10000 光子并执行任务…';
      qr.active = false;
      qr.qrCode = '';
      aicode.toast(`已登录 ${result.account?.nickname || result.account?.uid || ''}`).catch(() => undefined);
      await refresh();
      return;
    }
    qr.message = result.message || `登录状态：${result.status}`;
    qr.status = result.status === 'binding' ? 'binding' : 'error';
  } catch (error) {
    qr.status = 'error';
    qr.message = error instanceof Error ? error.message : String(error);
  }
}

function cancelQr(): void {
  stopQrTimer();
  qr.active = false;
  qr.sceneId = '';
  qr.qrCode = '';
  qr.message = '';
}

function stopBrowserTimer(): void {
  if (browserTimer !== undefined) {
    window.clearTimeout(browserTimer);
    browserTimer = undefined;
  }
}

function scheduleBrowserPoll(): void {
  stopBrowserTimer();
  browserTimer = window.setTimeout(() => {
    void pollBrowserLoginOnce();
  }, 2000);
}

async function startBrowserLogin(): Promise<void> {
  if (browserLogin.starting) return;
  stopBrowserTimer();
  browserLogin.starting = true;
  browserLogin.active = true;
  browserLogin.sessionId = '';
  browserLogin.url = '';
  browserLogin.status = 'pending';
  browserLogin.message = '正在准备登录页…';
  try {
    const result = await invoke<{ sessionId: string; url: string }>('page.phoneLoginStart');
    browserLogin.sessionId = result.sessionId;
    browserLogin.url = result.url;
    browserLogin.message = '请在浏览器中完成登录（手机号验证码 / 邮箱验证码 / 账号密码）…';
    try {
      await aicode.ui.openUrl(result.url);
    } catch (error) {
      browserLogin.message = '无法自动打开浏览器，请复制登录链接到浏览器打开：' + (error instanceof Error ? error.message : String(error));
    }
    scheduleBrowserPoll();
  } catch (error) {
    browserLogin.status = 'error';
    browserLogin.message = error instanceof Error ? error.message : String(error);
  } finally {
    browserLogin.starting = false;
  }
}

async function pollBrowserLoginOnce(): Promise<void> {
  if (!browserLogin.active || !browserLogin.sessionId) return;
  try {
    const result = await invoke<{
      status: string;
      message?: string;
      error?: string;
      account?: { id: string; nickname: string; uid: string };
    }>('page.phoneLoginPoll', { sessionId: browserLogin.sessionId });
    browserLogin.status = result.status;
    if (result.status === 'logged_in') {
      stopBrowserTimer();
      browserLogin.active = false;
      browserLogin.sessionId = '';
      browserLogin.url = '';
      aicode.toast(`已登录 ${result.account?.nickname || result.account?.uid || ''}`).catch(() => undefined);
      await refresh();
      return;
    }
    if (result.status === 'pending' || result.status === 'code_sent') {
      browserLogin.message = result.message || '等待在浏览器中完成登录…';
      scheduleBrowserPoll();
      return;
    }
    browserLogin.message = result.error || result.message || '登录会话已失效，请重新发起';
  } catch (error) {
    browserLogin.status = 'error';
    browserLogin.message = error instanceof Error ? error.message : String(error);
  }
}

async function openBrowserLogin(): Promise<void> {
  if (!browserLogin.url) return;
  try {
    await aicode.ui.openUrl(browserLogin.url);
  } catch (error) {
    browserLogin.message = '打开浏览器失败：' + (error instanceof Error ? error.message : String(error));
  }
}

async function copyBrowserLogin(): Promise<void> {
  if (!browserLogin.url) return;
  try {
    await aicode.clipboard.write(browserLogin.url);
    aicode.toast('已复制登录链接').catch(() => undefined);
  } catch (error) {
    browserLogin.message = '复制失败：' + (error instanceof Error ? error.message : String(error));
  }
}

function cancelBrowserLogin(): void {
  stopBrowserTimer();
  browserLogin.active = false;
  browserLogin.sessionId = '';
  browserLogin.url = '';
  browserLogin.message = '';
}

async function doImport(): Promise<void> {
  if (importing.value || !importText.value.trim()) return;
  pageError.value = '';
  importing.value = true;
  try {
    const result = await invoke<{ imported: PublicAccount[]; errors: string[] }>('page.importAccounts', {
      text: importText.value
    });
    if (result.imported.length > 0) {
      importText.value = '';
      aicode.toast(`已导入 ${result.imported.length} 个账号${result.errors.length ? `，${result.errors.length} 个失败` : ''}`).catch(() => undefined);
    }
    if (result.errors.length > 0) {
      pageError.value = result.errors.join('；');
    } else {
      pageError.value = '';
    }
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    importing.value = false;
  }
}

async function refreshAccountDetail(account: PublicAccount): Promise<void> {
  if (busyId.value) return;
  busyId.value = account.id;
  try {
    const result = await invoke<RefreshResult>('page.refreshAccount', { accountId: account.id });
    details[account.id] = result;
    if (result.error) pageError.value = result.error;
    else pageError.value = '';
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}

async function runAction(account: PublicAccount, action: string): Promise<void> {
  try {
    await invoke('page.runAction', { accountId: account.id, action });
    aicode.toast('任务已开始').catch(() => undefined);
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  }
}

async function runAllAccounts(action: string): Promise<void> {
  try {
    const result = await invoke<{ count: number }>('page.runAll', { action });
    aicode.toast(`已开始执行 ${result.count} 个账号`).catch(() => undefined);
    pageError.value = '';
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  }
}

async function toggleDisabled(account: PublicAccount): Promise<void> {
  try {
    await invoke('page.toggleAccount', { accountId: account.id, disabled: !account.disabled });
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  }
}

async function deleteAccount(accountId: string): Promise<void> {
  busyId.value = accountId;
  try {
    await invoke('page.deleteAccount', { accountId });
    delete details[accountId];
    confirmDelete.value = '';
    aicode.toast('账号已删除').catch(() => undefined);
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}

async function saveSettings(): Promise<void> {
  if (savingSettings.value) return;
  const time = autoTime.value.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    pageError.value = '执行时间格式应为 HH:mm，例如 09:05';
    return;
  }
  savingSettings.value = true;
  try {
    await invoke('page.saveSettings', { autoDailyEnabled: autoEnabled.value, autoDailyTime: time });
    aicode.toast('自动任务设置已保存').catch(() => undefined);
    settingsDirty.value = false;
    pageError.value = '';
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    savingSettings.value = false;
  }
}

async function syncModels(): Promise<void> {
  if (syncingModels.value) return;
  syncingModels.value = true;
  try {
    const result = await invoke<{ count: number; added: number; total: number }>('page.syncModels');
    aicode.toast(`模型目录已同步：${result.count} 个模型`).catch(() => undefined);
    pageError.value = '';
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    syncingModels.value = false;
  }
}

async function syncProvider(): Promise<void> {
  if (syncingProvider.value) return;
  syncingProvider.value = true;
  try {
    const result = await invoke<{ providerReady: boolean; providerError: string }>('page.syncProvider');
    if (result.providerReady) {
      aicode.toast('提供商配置已同步').catch(() => undefined);
      pageError.value = '';
    } else {
      pageError.value = result.providerError || '提供商配置同步失败';
    }
    await refresh();
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : String(error);
  } finally {
    syncingProvider.value = false;
  }
}

onMounted(() => {
  void refresh();
  aicode.app
    .info()
    .then((info) => {
      hostVersion.value = info.versionName || '';
      hostVersionCode.value = typeof info.versionCode === 'number' ? info.versionCode : 0;
    })
    .catch(() => {
      hostInfoFailed.value = true;
    })
    .finally(() => {
      hostInfoLoaded.value = true;
    });
  pollTimer = window.setInterval(() => {
    void refresh();
  }, 2000);
});

onUnmounted(() => {
  stopQrTimer();
  stopBrowserTimer();
  if (pollTimer !== undefined) window.clearInterval(pollTimer);
});
</script>

<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--aicode-page-bg, var(--aicode-bg));
  color: var(--aicode-on-surface);
  font-family: var(--aicode-font-sans, system-ui, -apple-system, 'Segoe UI', sans-serif);
  -webkit-font-smoothing: antialiased;
}
.page { max-width: 760px; margin: 0 auto; padding: 12px 12px 48px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 2px 2px 8px; }
.head-main { min-width: 0; flex: 1 1 180px; }
.head h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.01em; }
.sub { margin: 3px 0 0; font-size: 12px; color: var(--aicode-subtle-text); line-height: 1.5; }
.pill { flex: none; display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 11.5px; background: var(--aicode-surface); color: var(--aicode-on-surface-variant); }
.pill.warn { color: var(--aicode-warning); background: color-mix(in srgb, var(--aicode-warning) 11%, var(--aicode-surface)); }
.pill .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.notice-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 10px;
  padding: 9px 8px 9px 11px;
  border-radius: 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--aicode-warning);
  background: color-mix(in srgb, var(--aicode-warning) 10%, var(--aicode-surface));
  border: 1px solid color-mix(in srgb, var(--aicode-warning) 26%, transparent);
}
.notice-text { flex: 1; min-width: 0; }
.notice-close {
  flex: none;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  padding: 0 4px;
  cursor: pointer;
  opacity: 0.7;
}
.tabbar { margin-bottom: 10px; }
.card {
  background: var(--aicode-card-surface, var(--aicode-surface));
  border-radius: var(--aicode-radius-md-large, 14px);
  padding: 14px;
  margin-bottom: 10px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}
.card-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.card-row > :first-child { flex: 1; min-width: 0; }
.card-title { font-size: 15px; font-weight: 650; margin-bottom: 8px; }
.card-title.small { font-size: 13.5px; margin-top: 2px; }
.account-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.account-name { font-size: 15.5px; font-weight: 650; }
.muted { color: var(--aicode-subtle-text); font-size: 12.5px; line-height: 1.55; margin: 0; }
.chip { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 11px; background: var(--aicode-surface-variant); color: var(--aicode-on-surface-variant); }
.muted-chip { opacity: 0.75; }
.warn-chip { color: var(--aicode-warning); background: color-mix(in srgb, var(--aicode-warning) 14%, transparent); }
.login-desc { margin-bottom: 0; }
.batch-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.batch-actions .btn { width: 100%; }
.stat-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.stat { min-width: 0; padding: 8px 9px; border-radius: 10px; background: var(--aicode-surface-variant); }
.stat span { display: block; margin-bottom: 2px; font-size: 11px; color: var(--aicode-subtle-text); }
.stat b { display: block; font-size: 13px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ok { color: var(--aicode-success); }
.bad { color: var(--aicode-error); }
.warn { color: var(--aicode-warning); }
.status-lines { display: flex; flex-direction: column; gap: 3px; margin-top: 10px; padding: 8px 10px; border-radius: 10px; background: var(--aicode-surface-variant); font-size: 12.5px; }
.status-item { color: var(--aicode-on-surface-variant); }
.status-item.ok { color: var(--aicode-success); }
.status-item.warn { color: var(--aicode-warning); }
.status-item.muted { color: var(--aicode-subtle-text); }
.error-line { margin: 8px 0 0; padding: 8px 10px; border-radius: 10px; font-size: 12.5px; color: var(--aicode-error); background: color-mix(in srgb, var(--aicode-error) 9%, transparent); }
.reasoning-warn { font-weight: 600; border: 1px solid color-mix(in srgb, var(--aicode-error) 35%, transparent); }
.divider { height: 1px; background: var(--aicode-subtle-border); margin: 12px 0; }
.actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.action-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }
.action-grid .btn { width: 100%; }
.action-grid .span-2 { grid-column: 1 / -1; }
.action-grid .btn.primary.span-2 { padding: 10px 12px; font-size: 14px; }
.danger-row { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 12px; }
.danger-link { color: var(--aicode-error); }
.import-toggle-row { margin-top: 12px; }
.import-toggle-row .link-btn { font-size: 12.5px; }
.btn {
  border: 1px solid var(--aicode-text-field-border);
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  border-radius: 10px;
  padding: 9px 12px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  line-height: 1.2;
}
.btn.primary { background: var(--aicode-primary); border-color: var(--aicode-primary); color: var(--aicode-on-primary, #fff); }
.btn.ghost { border-color: transparent; background: transparent; color: var(--aicode-primary); }
.btn.danger { border-color: var(--aicode-error); background: var(--aicode-error); color: #fff; }
.btn.small { padding: 5px 9px; font-size: 12px; }
.btn:disabled { opacity: 0.5; cursor: default; }
.link-btn { border: 0; background: transparent; color: var(--aicode-primary); font-size: 12px; cursor: pointer; padding: 0 2px; }
.link-btn:disabled { opacity: 0.5; cursor: default; }
.input, .textarea {
  width: 100%;
  border: 1px solid var(--aicode-text-field-border);
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  border-radius: 10px;
  padding: 9px 10px;
  font-size: 13px;
  font-family: inherit;
}
.textarea { margin-top: 8px; resize: vertical; line-height: 1.45; }
.time-input { width: 86px; text-align: center; }
.qr-box { margin-top: 12px; padding: 12px; border-radius: 12px; background: var(--aicode-surface-variant); }
.qr-main { display: flex; gap: 14px; align-items: center; }
.qr-img { width: 168px; height: 168px; border-radius: 10px; background: #fff; padding: 6px; flex: none; }
.qr-placeholder { width: 168px; height: 168px; border-radius: 10px; background: var(--aicode-surface); display: flex; align-items: center; justify-content: center; font-size: 12px; color: var(--aicode-subtle-text); flex: none; text-align: center; padding: 8px; }
.qr-side { min-width: 0; }
.login-buttons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.login-buttons .btn { width: 100%; padding: 10px 8px; font-size: 13.5px; }
.url-line { word-break: break-all; margin: 6px 0; }
.qr-title { margin: 0 0 6px; font-weight: 650; font-size: 14px; }
.qr-msg { margin: 8px 0 0; font-size: 12.5px; color: var(--aicode-primary); }
.qr-msg.err { color: var(--aicode-error); }
.detail-block { font-size: 12.5px; }
.detail-line { margin-bottom: 6px; }
.detail-sub { margin: 8px 0 4px; color: var(--aicode-subtle-text); font-size: 12px; }
.task-line { display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; }
.task-line .muted { font-size: 11.5px; }
.job-box { margin-top: 10px; padding: 10px; border-radius: 10px; background: var(--aicode-surface-variant); font-size: 12.5px; }
.job-box.running { border: 1px solid color-mix(in srgb, var(--aicode-primary) 30%, transparent); }
.job-head { display: flex; justify-content: space-between; gap: 10px; align-items: center; margin-bottom: 6px; }
.job-steps { display: flex; flex-wrap: wrap; gap: 6px; }
.job-step { padding: 3px 8px; border-radius: 999px; background: var(--aicode-surface); font-size: 11.5px; color: var(--aicode-on-surface-variant); }
.job-step.ok { color: var(--aicode-success); }
.job-step.skip { color: var(--aicode-subtle-text); }
.job-step.error { color: var(--aicode-error); }
.job-step.running { color: var(--aicode-primary); }
.job-lines { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--aicode-subtle-border); }
.job-line { font-size: 12px; line-height: 1.5; word-break: break-word; }
.job-summary { margin-top: 6px; font-weight: 600; }
.last-summary { margin-top: 10px; font-size: 12px; color: var(--aicode-subtle-text); line-height: 1.5; }
.job-record { padding: 10px 0; border-bottom: 1px solid var(--aicode-subtle-border); }
.job-record:last-child { border-bottom: 0; }
.call-line, .log-line { display: flex; flex-wrap: wrap; gap: 4px 8px; padding: 5px 0; border-bottom: 1px solid var(--aicode-subtle-border); font-size: 12px; line-height: 1.45; }
.call-line:last-child, .log-line:last-child { border-bottom: 0; }
.call-time { color: var(--aicode-subtle-text); flex: none; font-variant-numeric: tabular-nums; }
.call-model { font-weight: 600; }
.call-error { color: var(--aicode-error); width: 100%; }
.log-line.warn { color: var(--aicode-warning); }
.log-line.error { color: var(--aicode-error); }
.kv { display: grid; grid-template-columns: 86px minmax(0, 1fr); gap: 10px; padding: 7px 0; font-size: 13px; border-bottom: 1px solid var(--aicode-subtle-border); }
.kv:last-of-type { border-bottom: 0; }
.kv-key { color: var(--aicode-subtle-text); }
.kv-val { text-align: left; word-break: break-word; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.setting-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 8px 0; font-size: 13px; }
@media (max-width: 520px) {
  .qr-main { flex-direction: column; align-items: flex-start; }
  .qr-img, .qr-placeholder { width: 200px; height: 200px; }
}
@media (max-width: 340px) {
  .login-buttons { grid-template-columns: 1fr; }
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
