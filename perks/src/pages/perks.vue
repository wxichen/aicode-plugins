<template>
  <div class="aicode-page">
    <header class="aicode-page-header">
      <svg v-if="view === 'list'" class="page-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8C3 8 5 1 8.5 3S12 8 12 8Zm0 0c9 0 7-7 3.5-5S12 8 12 8Z" />
      </svg>
      <aicode-icon-button v-if="view === 'detail'" label="返回" @click="handleBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12"></line>
          <polyline points="12 19 5 12 12 5"></polyline>
        </svg>
      </aicode-icon-button>
      <div class="heading">
        <h1 class="aicode-page-title">{{ pageTitle }}</h1>
        <div v-if="view === 'list'" class="list-head" role="status">
          <span class="list-summary">{{ refreshing ? '正在刷新…' : summaryText }}</span>
          <span v-if="fetchedText" class="list-updated">{{ fetchedText }}</span>
        </div>
      </div>
      <aicode-icon-button class="refresh" :label="refreshing ? '刷新中' : '刷新'" :disabled="refreshing" @click="refresh()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" :class="{ 'spin': refreshing }">
          <polyline points="23 4 23 10 17 10"></polyline>
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
        </svg>
      </aicode-icon-button>
    </header>

    <div class="page">
      <!-- 列表 -->
      <template v-if="view === 'list'">
        <p v-if="syncingText" class="sync-note" role="status">{{ syncingText }}</p>

        <aicode-segmented v-model="filter" :options="filterOptions" class="filter" />

        <div v-if="state && !filteredItems.length" class="empty-wrap" role="status">
          <aicode-empty :text="filter === 'all' ? '暂无福利条目' : '该分类暂无福利，试试其他分类'" />
        </div>

        <div class="perk-list">
        <div v-for="item in activeItems" :key="item.id" class="perk-card" @click="openItem(item)">
          <div class="card-head">
            <div class="card-title-wrap">
              <span class="card-title">{{ item.title }}</span>
              <span class="card-vendor">{{ kindLabel(item.kind) }}<template v-if="item.vendor"> · {{ item.vendor }}</template></span>
            </div>
            <span class="badge" :class="'badge-' + toneOf(item)">{{ timeBadge(item) }}</span>
          </div>
          <p v-if="item.summary" class="card-summary">{{ item.summary }}</p>

          <div v-if="item.expireAt" class="card-line card-deadline">
            <span class="section-label">截止时间</span>
            <span class="deadline-value">{{ beijingFull(item.expireAt) }}</span>
          </div>

          <div class="card-actions">
            <div v-if="item.links.length || (item.kind === 'api' && item.importable)" class="action-grid"
              :class="{ 'action-grid-odd': buttonCount(item) > 1 && buttonCount(item) % 2 === 1 }">
              <aicode-button v-for="(link, index) in item.links" :key="link.url" compact
                :variant="index === 0 ? 'primary' : undefined" @click.stop="openUrl(link.url)">
                {{ link.label }}
              </aicode-button>
              <aicode-button v-if="item.links.length > 1" compact @click.stop="copyLinks(item)">复制链接</aicode-button>
              <aicode-button v-if="item.kind === 'api' && item.importable" compact
                :variant="item.links.length ? undefined : 'primary'"
                :disabled="importingId === item.id" @click.stop="importItem(item)">
                {{ importingId === item.id ? '导入中…' : '导入到提供商' }}
              </aicode-button>
            </div>
            <button class="card-cta" :aria-label="`查看${item.title}详情`" @click.stop="openItem(item)">
              点击卡片查看详情
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
            </button>
          </div>
        </div>
        </div>

        <aicode-group v-if="expiredItems.length" class="expired-group" :collapsible="true"
          v-model:expanded="expiredOpen" :title="`已结束（${expiredItems.length}）`">
          <div v-for="(item, index) in expiredItems" :key="item.id">
            <div v-if="index > 0" class="aicode-divider"></div>
            <div class="perk-card perk-card-expired" role="button" tabindex="0"
              @click="openDetail(item)" @keydown.enter="openDetail(item)" @keydown.space.prevent="openDetail(item)">
              <div class="card-head">
                <div class="card-title-wrap">
                  <span class="card-title">{{ item.title }}</span>
                  <span class="card-vendor">{{ kindLabel(item.kind) }}<template v-if="item.vendor"> · {{ item.vendor }}</template></span>
                </div>
                <span class="badge badge-expired">已结束</span>
              </div>
              <p v-if="item.summary" class="card-summary">{{ item.summary }}</p>
            </div>
          </div>
        </aicode-group>
      </template>

      <!-- 详情 -->
      <template v-else-if="current">
        <div class="detail-head">
          <p class="detail-vendor">{{ kindLabel(current.kind) }}<template v-if="current.vendor"> · {{ current.vendor }}</template></p>
          <p v-if="current.summary" class="detail-summary">{{ current.summary }}</p>
        </div>

        <div v-if="current.links.length" class="action-grid detail-links"
          :class="{ 'action-grid-odd': linkButtonCount(current) > 1 && linkButtonCount(current) % 2 === 1 }">
          <aicode-button v-for="(link, index) in current.links" :key="link.url" compact
            :variant="index === 0 ? 'primary' : undefined"
            @click="openUrl(link.url)">{{ link.label }}</aicode-button>
          <aicode-button v-if="current.links.length > 1" compact @click="copyLinks(current)">复制链接</aicode-button>
        </div>

        <aicode-group title="状态" :collapsible="false">
          <aicode-info-row label="类型" :value="kindLabel(current.kind)" />
          <template v-if="current.expireAt">
            <aicode-info-row label="截止时间" :value="beijingFull(current.expireAt)" />
            <aicode-info-row label="剩余" :value="remainingText(current)" />
          </template>
          <aicode-info-row v-else label="截止时间" value="长期有效" />
        </aicode-group>

        <aicode-group v-if="current.steps.length" title="获取方法" :collapsible="false">
          <ol class="steps">
            <li v-for="(step, index) in current.steps" :key="index">{{ step }}</li>
          </ol>
        </aicode-group>

        <template v-if="current.kind === 'gateway'">
          <aicode-group title="QuWork 账号" :collapsible="false">
            <template v-if="quworkAccounts.length">
              <div v-for="acc in quworkAccounts" :key="acc.id" class="qw-account">
                <div class="qw-account-head">
                  <span class="qw-account-name">{{ acc.phone || acc.uid }}</span>
                  <span class="qw-account-tag">{{ acc.active ? '当前网关' : '备用' }}</span>
                </div>
                <aicode-info-row label="积分" :value="acc.points ? String(acc.points.total) : '—'" />
                <aicode-info-row label="微信" :value="acc.wechatBound ? '已绑定' : '未绑定'" />
                <aicode-info-row label="签到" :value="checkinTextOf(acc)" />
                <aicode-info-row label="邀请码" :value="inviteTextOf(acc)" />
                <div class="action-grid detail-actions">
                  <aicode-button compact :disabled="quworkBusy || acc.checkedInToday" @click="quworkCheckin(acc.id)">
                    {{ acc.checkedInToday ? '今日已签' : '签到' }}
                  </aicode-button>
                  <aicode-button compact :disabled="quworkBusy" @click="quworkRefreshAccount(acc.id)">
                    刷新积分
                  </aicode-button>
                  <aicode-button compact :disabled="quworkBusy || acc.active" @click="quworkSetActive(acc.id)">
                    设为当前
                  </aicode-button>
                  <aicode-button v-if="!acc.wechatBound" compact :disabled="quworkBusy" @click="quworkWechatStart(acc.id)">
                    绑定微信
                  </aicode-button>
                  <aicode-button v-if="!acc.inviteBound" compact :disabled="quworkBusy" @click="quworkBindInvite(acc.id)">
                    绑定邀请码
                  </aicode-button>
                  <aicode-button compact variant="danger" :disabled="quworkBusy" @click="quworkLogout(acc.id)">
                    退出这个账号
                  </aicode-button>
                </div>
              </div>
              <aicode-info-row label="本地网关" :value="quworkState && quworkState.running ? quworkState.baseUrl : ((quworkState && quworkState.error) || '未启动')" />
              <aicode-info-row v-if="quworkState?.providerReady" label="网关口令" value="已写入 AiCode 提供商" />
              <div class="auto-checkin">
                <span>每日自动签到<small>每天 0 点后自动签（需已绑微信）</small></span>
                <aicode-switch aria-label="每日自动签到" :model-value="!!(quworkState && quworkState.autoCheckin)" :disabled="quworkBusy" @update:model-value="quworkSetAutoCheckin" />
              </div>
            </template>
            <template v-else>
              <aicode-field label="手机号">
                <aicode-input v-model="quworkPhone" :disabled="quworkBusy" placeholder="11 位手机号" />
              </aicode-field>
              <aicode-field label="验证码">
                <aicode-input v-model="quworkCode" :disabled="quworkBusy" placeholder="短信验证码" />
              </aicode-field>
              <div class="action-grid detail-actions">
                <aicode-button compact :disabled="quworkBusy || quworkSending" @click="quworkSendCode">
                  {{ quworkSending ? '发送中…' : '发送验证码' }}
                </aicode-button>
                <aicode-button compact variant="primary" :disabled="quworkBusy" @click="quworkLogin">
                  {{ quworkBusy ? '登录中…' : '登录 / 注册' }}
                </aicode-button>
              </div>
              <p class="detail-note">未注册的手机号登录后自动创建账号。新人先得 200 积分，绑定微信后再得 800 积分（共 1000）；绑定邀请码需先绑微信。</p>
            </template>
            <template v-if="quworkWechatUrl">
              <p class="detail-note">已打开微信扫码页；扫码后把浏览器地址栏整段粘到下面：</p>
              <aicode-field label="微信回调地址">
                <aicode-input v-model="quworkWechatCallback" :disabled="quworkBusy" placeholder="粘贴扫码完成后的地址栏" />
              </aicode-field>
              <div class="action-grid detail-actions">
                <aicode-button compact variant="primary" :disabled="quworkBusy" @click="quworkWechatFinish">
                  完成微信绑定
                </aicode-button>
                <aicode-button compact :disabled="quworkBusy" @click="quworkWechatCancel">取消</aicode-button>
              </div>
            </template>
            <p v-if="quworkState?.providerError" class="detail-note" role="alert">{{ quworkState.providerError }}</p>
            <p v-if="quworkState?.modelError" class="detail-note" role="alert">{{ quworkState.modelError }}</p>
            <p v-if="quworkMessage" class="detail-note" role="status">{{ quworkMessage }}</p>
            <div v-if="quworkAccounts.length" class="action-grid detail-actions">
              <aicode-button compact @click="quworkAddAccount">
                {{ quworkAdding ? '取消添加' : '添加账号' }}
              </aicode-button>
            </div>
            <template v-if="quworkAccounts.length && quworkAdding">
              <aicode-field label="手机号">
                <aicode-input v-model="quworkPhone" :disabled="quworkBusy" placeholder="11 位手机号" />
              </aicode-field>
              <aicode-field label="验证码">
                <aicode-input v-model="quworkCode" :disabled="quworkBusy" placeholder="短信验证码" />
              </aicode-field>
              <div class="action-grid detail-actions">
                <aicode-button compact :disabled="quworkBusy || quworkSending" @click="quworkSendCode">
                  {{ quworkSending ? '发送中…' : '发送验证码' }}
                </aicode-button>
                <aicode-button compact variant="primary" :disabled="quworkBusy" @click="quworkLogin">
                  {{ quworkBusy ? '登录中…' : '登录 / 注册' }}
                </aicode-button>
              </div>
            </template>
          </aicode-group>
        </template>

        <aicode-group v-if="current.kind === 'api' && current.importable && current.providerId"
          title="快速导入" :collapsible="false">
          <aicode-info-row label="提供商" :value="providerName" />
          <aicode-info-row label="已同步模型" :value="String(importedModels.length)" />
          <aicode-info-row v-if="current.apiKey" label="API Key" :value="showKey ? current.apiKey : maskKey(current.apiKey)" />
          <div class="action-grid detail-actions"
            :class="{ 'action-grid-odd': detailActionCount(current) > 1 }">
            <aicode-button variant="primary" compact :disabled="importingId === current.id" @click="importItem(current)">
              {{ importingId === current.id ? '导入中…' : '导入到提供商' }}
            </aicode-button>
            <aicode-button v-if="current.apiKey" compact @click="showKey = !showKey">
              {{ showKey ? '隐藏 Key' : '显示 Key' }}
            </aicode-button>
            <aicode-button v-if="current.apiKey" compact @click="copyText(current.apiKey, '已复制 Key')">复制 Key</aicode-button>
          </div>
          <p v-if="current.apiKey" class="detail-note">接口为 HTTP 明文，请勿用于敏感内容。</p>
        </aicode-group>

        <aicode-group v-if="current.modelGroups.length" title="可用模型" :collapsible="false">
          <div v-for="group in current.modelGroups" :key="group.name" class="detail-group">
            <span class="chip-group-name">{{ group.name }}</span>
            <div class="chip-wrap">
              <span v-for="model in group.models" :key="model" class="chip">{{ model }}</span>
            </div>
          </div>
        </aicode-group>
        <aicode-group v-else-if="current.models.length" title="可用模型" :collapsible="false">
          <div class="chip-wrap detail-chips">
            <span v-for="model in current.models" :key="model" class="chip">{{ model }}</span>
          </div>
        </aicode-group>

        <p v-if="current.note" class="detail-note detail-note-block">{{ current.note }}</p>
        <p v-if="notice" class="detail-note detail-note-block" role="status">{{ notice }}</p>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { badgeText, computeTime, formatBeijing, formatRemaining, type PerkTime } from '../core/model';
import type { PerkItem } from '../core/types';
import {
  addedPerkToast,
  currentProviderModels,
  importToProvider,
  loadInitialState,
  refreshRemote,
  type LoadedState
} from './bridge';

type View = 'list' | 'detail';
type Filter = 'all' | 'web' | 'api' | 'magpie' | 'gateway';

const view = ref<View>('list');
const filter = ref<Filter>('all');
const expiredOpen = ref(false);
const currentId = ref('');
const state = ref<LoadedState | null>(null);
const refreshing = ref(false);
const importingId = ref('');
const showKey = ref(false);
const notice = ref('');
const now = ref(Date.now());
const importedModels = ref<string[]>([]);
let modelsRequest = 0;
let quworkRequest = 0;
let detailVersion = 0;
let disposed = false;

interface QuworkPublicAccount {
  loggedIn: boolean;
  id: string;
  phone: string;
  uid: string;
  active: boolean;
  apiKeyMasked: string;
  inviteCode: string;
  inviteBound: boolean;
  inviteMessage: string;
  wechatBound: boolean;
  points: { total: string; permanent: string; limited: string } | null;
  expireAt: number;
  checkedInToday: boolean;
  consecutiveDays: number;
  checkinMessage: string;
}

interface QuworkState {
  running: boolean;
  baseUrl: string;
  error: string;
  providerReady: boolean;
  providerError: string;
  modelError: string;
  account: QuworkPublicAccount;
  accounts: QuworkPublicAccount[];
  models: Array<{ id: string; name: string }>;
  inviteTarget: string;
  autoCheckin: boolean;
}

const quworkState = ref<QuworkState | null>(null);
const quworkPhone = ref('');
const quworkCode = ref('');
const quworkMessage = ref('');
const quworkBusy = ref(false);
const quworkSending = ref(false);
const quworkAdding = ref(false);
const quworkWechatUrl = ref('');
const quworkWechatAccount = ref('');
const quworkWechatCallback = ref('');
let timer: ReturnType<typeof setInterval> | null = null;
let backStop: (() => void) | null = null;
let cleanupEvents: (() => void) | null = null;

const providerName = '免费模型聚合';

const filterOptions = [
  { value: 'all', label: '全部' },
  { value: 'web', label: '网站' },
  { value: 'api', label: 'API' },
  { value: 'magpie', label: '插件' },
  { value: 'gateway', label: '网关' }
];

const manifestItems = computed<PerkItem[]>(() => state.value?.manifest.items ?? []);
const current = computed<PerkItem | null>(() => manifestItems.value.find((item) => item.id === currentId.value) ?? null);

function timeOf(item: PerkItem): PerkTime {
  return computeTime(item, now.value);
}

function isExpired(item: PerkItem): boolean {
  return timeOf(item).status === 'expired';
}

const filteredItems = computed(() => {
  return manifestItems.value.filter((item) => filter.value === 'all' || item.kind === filter.value);
});

const activeItems = computed(() => filteredItems.value.filter((item) => !isExpired(item)));
const expiredItems = computed(() => filteredItems.value.filter((item) => isExpired(item)));

const pageTitle = computed(() => {
  if (view.value === 'detail' && current.value) return current.value.title;
  return '免费模型福利';
});

const summaryText = computed(() => {
  if (!state.value) return '加载中…';
  const active = manifestItems.value.filter((item) => !isExpired(item)).length;
  const total = manifestItems.value.length;
  return `${active} 个可用，共 ${total} 个`;
});

const fetchedText = computed(() => {
  if (!state.value) return '';
  return state.value.fetchedAt > 0 ? `更新于 ${formatBeijing(state.value.fetchedAt)}` : '内置清单';
});

const syncingText = computed(() => {
  if (!state.value) return '';
  if (state.value.source === 'remote' && state.value.justSynced) return '已同步最新福利';
  return '';
});

function toneOf(item: PerkItem): string {
  const time = timeOf(item);
  if (time.status === 'urgent') return 'urgent';
  if (time.status === 'unknown') return 'unknown';
  return 'active';
}

function timeBadge(item: PerkItem): string {
  return badgeText(timeOf(item), now.value);
}

function remainingText(item: PerkItem): string {
  const time = timeOf(item);
  if (time.status === 'unknown') return '长期有效';
  if (time.status === 'expired') return '已结束';
  return formatRemaining(time.remainingMs) || '即将结束';
}

function beijingFull(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return formatBeijing(ms, true) + '（北京时间）';
}

function kindLabel(kind: string): string {
  if (kind === 'api') return 'API';
  if (kind === 'magpie') return 'Magpie 插件';
  if (kind === 'gateway') return '本地网关';
  return '网站';
}

function maskKey(key: string): string {
  if (key.length <= 8) return '*'.repeat(key.length);
  return key.slice(0, 4) + '*'.repeat(16) + key.slice(-4);
}

/** 卡片上操作按钮数量：链接按钮 + 复制链接（多个链接时）+ 导入按钮。 */
function buttonCount(item: PerkItem): number {
  const copy = item.links.length > 1 ? 1 : 0;
  const imp = item.kind === 'api' && item.importable ? 1 : 0;
  return item.links.length + copy + imp;
}

/** 详情页顶部链接按钮数量：链接按钮 + 复制链接（多个链接时）。 */
function linkButtonCount(item: PerkItem): number {
  return item.links.length + (item.links.length > 1 ? 1 : 0);
}

/** 详情页快速导入按钮数量：导入 + 显示 Key + 复制 Key（有 Key 时）。 */
function detailActionCount(item: PerkItem): number {
  return 1 + (item.apiKey ? 2 : 0);
}

/**
 * 列表里点卡片：一律进入详情页；详情页里再点「打开网站」按钮弹确认框后打开浏览器。
 */
function openItem(item: PerkItem): void {
  openDetail(item);
}

const listScrollTop = ref(0);

/** 页面滚动容器是宿主 WebView 的 document 滚动，不是本地 .page 元素。 */
function scrollTopNow(): number {
  return window.scrollY || (document.documentElement ? document.documentElement.scrollTop : 0) || 0;
}

function scrollToY(y: number): void {
  if (typeof window.scrollTo === 'function') window.scrollTo(0, y);
  if (document.documentElement) document.documentElement.scrollTop = y;
  if (document.body) document.body.scrollTop = y;
}

function openDetail(item: PerkItem): void {
  detailVersion++;
  listScrollTop.value = scrollTopNow();
  currentId.value = item.id;
  importedModels.value = [];
  view.value = 'detail';
  notice.value = '';
  showKey.value = false;
  quworkMessage.value = '';
  quworkAdding.value = false;
  quworkWechatCancel();
  if (item.providerId) void loadProviderModels(item.providerId);
  if (item.kind === 'gateway' && !quworkBusy.value) void loadQuworkState();
  void nextTick(() => scrollToY(0));
}

function backToList(): void {
  detailVersion++;
  quworkRequest++;
  modelsRequest++;
  quworkWechatCancel();
  view.value = 'list';
  notice.value = '';
  const restore = listScrollTop.value;
  void nextTick(() => scrollToY(restore));
}

function handleBack(): boolean {
  if (view.value === 'detail') {
    backToList();
    return true;
  }
  aicode.ui.close().catch(() => {});
  return true;
}

async function loadProviderModels(providerId: string): Promise<void> {
  if (view.value !== 'detail' || current.value?.providerId !== providerId) return;
  const request = ++modelsRequest;
  const models = await currentProviderModels(providerId);
  if (request === modelsRequest && current.value?.providerId === providerId) importedModels.value = models;
}

async function refresh(automatic = false): Promise<void> {
  if (refreshing.value || !state.value) return;
  refreshing.value = true;
  try {
    const before = state.value.manifest;
    const cache = state.value.fetchedAt > 0
      ? { manifest: state.value.manifest, fetchedAt: state.value.fetchedAt, source: state.value.source }
      : null;
    const outcome = await refreshRemote(cache, state.value.settings);
    if (disposed) return;
    state.value = outcome.state;
    if (automatic && !outcome.added.length) return;
    if (!outcome.ok) {
      aicode.toast('刷新失败，已保留当前清单').catch(() => {});
    } else if (outcome.added.length > 0) {
      aicode.toast(addedPerkToast(outcome.added)).catch(() => {});
    } else {
      // 按完整内容判断，不只看 id：标题、链接、文案改了也算更新。
      const beforeText = JSON.stringify(before.items);
      const afterText = JSON.stringify(outcome.state.manifest.items);
      aicode.toast(beforeText === afterText ? '已是最新' : '已更新福利清单').catch(() => {});
    }
  } finally {
    refreshing.value = false;
  }
}

async function importItem(item: PerkItem): Promise<void> {
  if (importingId.value || !item.providerId) return;
  importingId.value = item.id;
  notice.value = '';
  try {
    const outcome = await importToProvider(item, item.providerId);
    if (currentId.value === item.id) notice.value = outcome.message;
    // 列表卡片和详情页都要立刻给出反馈；失败时说明原因，不再静默结束。
    aicode.toast(outcome.message).catch(() => {});
    if (outcome.ok) void loadProviderModels(item.providerId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `导入失败：${detail}`;
    if (currentId.value === item.id) notice.value = message;
    aicode.toast(message).catch(() => {});
  } finally {
    importingId.value = '';
  }
}

function openUrl(url: string): void {
  aicode.ui.openUrl(url).catch((error: Error) => {
    aicode.toast(`无法打开链接：${error.message}`).catch(() => {});
  });
}

const quworkInviteTarget = computed(() => quworkState.value?.inviteTarget || current.value?.inviteCode || '');
const quworkAccounts = computed<QuworkPublicAccount[]>(() => {
  const list = quworkState.value?.accounts ?? [];
  if (list.length > 0) return list;
  const one = quworkState.value?.account;
  return one && one.loggedIn ? [one] : [];
});

function inviteTextOf(account: QuworkPublicAccount): string {
  if (account.inviteBound) return account.inviteCode || quworkInviteTarget.value || '已绑定';
  return account.inviteMessage || '未绑定';
}

function checkinTextOf(account: QuworkPublicAccount): string {
  if (account.checkedInToday) {
    const days = account.consecutiveDays > 0 ? `，已连签 ${account.consecutiveDays} 天` : '';
    return `今日已签${days}`;
  }
  if (!account.wechatBound) return '未绑微信，签到要求先绑微信';
  return account.checkinMessage || '今日未签';
}

async function quworkCheckin(accountId: string): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  quworkMessage.value = '';
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string; state: QuworkState }>('quwork.checkin', { accountId });
    quworkState.value = result.state;
    quworkMessage.value = result.message;
  } catch (error) {
    quworkMessage.value = `签到失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkSetAutoCheckin(enabled: boolean): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  try {
    quworkState.value = await aicode.invoke<QuworkState>('quwork.setAutoCheckin', { enabled });
    quworkMessage.value = enabled ? '已开启每日自动签到' : '已关闭每日自动签到';
  } catch (error) {
    quworkMessage.value = `设置失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

function ensureQuwork(): void {
  if (quworkBusy.value) return;
  if (view.value === 'detail' && current.value?.kind === 'gateway') {
    void loadQuworkState(false);
  } else {
    void aicode.invoke('quwork.ensure', {}).catch(() => {});
  }
}

async function loadQuworkState(resyncProvider = true): Promise<void> {
  const request = ++quworkRequest;
  try {
    const state = await aicode.invoke<QuworkState>('quwork.state', { resyncProvider });
    if (request === quworkRequest) quworkState.value = state;
  } catch {
    if (request === quworkRequest) {
      quworkState.value = null;
      quworkMessage.value = '暂时无法读取 QuWork 网关状态，请重新打开福利详情重试';
    }
  }
}

async function quworkSendCode(): Promise<void> {
  if (quworkSending.value || quworkBusy.value) return;
  const phone = quworkPhone.value.trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    quworkMessage.value = '请输入正确的 11 位手机号';
    return;
  }
  quworkSending.value = true;
  quworkMessage.value = '';
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string }>('quwork.sendCode', { phone });
    quworkMessage.value = result.message || (result.ok ? '验证码已发送' : '发送失败');
  } catch (error) {
    quworkMessage.value = `发送失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkSending.value = false;
  }
}

async function quworkLogin(): Promise<void> {
  if (quworkBusy.value) return;
  const phone = quworkPhone.value.trim();
  const code = quworkCode.value.trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    quworkMessage.value = '请输入正确的 11 位手机号';
    return;
  }
  if (!code) {
    quworkMessage.value = '请输入短信验证码';
    return;
  }
  quworkRequest++;
  quworkBusy.value = true;
  quworkMessage.value = '';
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string }>('quwork.login', { phone, code });
    quworkMessage.value = result.message;
    if (result.ok) {
      quworkCode.value = '';
      quworkAdding.value = false;
    }
    await loadQuworkState();
  } catch (error) {
    quworkMessage.value = `登录失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkRefreshAccount(accountId: string): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  try {
    quworkState.value = await aicode.invoke<QuworkState>('quwork.refresh', { accountId });
    quworkMessage.value = '已刷新积分';
  } catch (error) {
    quworkMessage.value = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkLogout(accountId?: string): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  try {
    const result = await aicode.invoke<{ ok: boolean; state: QuworkState }>('quwork.logout', accountId ? { accountId } : {});
    quworkState.value = result.state;
    quworkMessage.value = '已退出登录';
  } catch (error) {
    quworkMessage.value = `退出失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkSetActive(accountId: string): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string; state: QuworkState }>('quwork.setActive', { accountId });
    quworkState.value = result.state;
    quworkMessage.value = result.message;
  } catch (error) {
    quworkMessage.value = `切换失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkBindInvite(accountId: string): Promise<void> {
  if (quworkBusy.value) return;
  quworkRequest++;
  quworkBusy.value = true;
  quworkMessage.value = '';
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string; state: QuworkState }>('quwork.bindInvite', { accountId });
    quworkState.value = result.state;
    quworkMessage.value = result.message;
  } catch (error) {
    quworkMessage.value = `绑定失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

async function quworkWechatStart(accountId: string): Promise<void> {
  if (quworkBusy.value) return;
  const version = detailVersion;
  quworkRequest++;
  quworkBusy.value = true;
  quworkMessage.value = '';
  try {
    const result = await aicode.invoke<{ ok: boolean; message?: string; url?: string }>('quwork.wechatStart', { accountId });
    if (version !== detailVersion) return;
    if (!result.ok || !result.url) {
      quworkMessage.value = result.message || '获取微信授权页失败';
      return;
    }
    quworkWechatUrl.value = result.url;
    quworkWechatAccount.value = accountId;
    quworkWechatCallback.value = '';
    await aicode.ui.openUrl(result.url);
    if (version !== detailVersion) return;
    quworkMessage.value = '已打开微信授权页，扫码后把地址栏整段粘回下面';
  } catch (error) {
    if (version !== detailVersion) return;
    quworkMessage.value = `打开授权页失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

function quworkWechatCancel(): void {
  quworkWechatUrl.value = '';
  quworkWechatAccount.value = '';
  quworkWechatCallback.value = '';
}

async function quworkWechatFinish(): Promise<void> {
  if (quworkBusy.value) return;
  const callbackUrl = quworkWechatCallback.value.trim();
  if (!callbackUrl) {
    quworkMessage.value = '请粘贴扫码完成后的回调地址';
    return;
  }
  quworkRequest++;
  quworkBusy.value = true;
  try {
    const result = await aicode.invoke<{ ok: boolean; message: string; state: QuworkState }>('quwork.wechatFinish', {
      callbackUrl,
      accountId: quworkWechatAccount.value || undefined
    });
    quworkState.value = result.state;
    quworkMessage.value = result.message;
    if (result.ok) quworkWechatCancel();
  } catch (error) {
    quworkMessage.value = `绑定微信失败：${error instanceof Error ? error.message : String(error)}`;
  } finally {
    quworkBusy.value = false;
  }
}

function quworkAddAccount(): void {
  quworkAdding.value = !quworkAdding.value;
  quworkMessage.value = '';
}

function copyText(text: string, message: string): void {
  aicode.clipboard.write(text).then(() => aicode.toast(message)).catch((error: Error) => {
    aicode.toast(`复制失败：${error.message}`).catch(() => {});
  });
}

function copyLinks(item: PerkItem): void {
  const text = item.links.map((link) => `${link.label}: ${link.url}`).join('\n');
  if (text) copyText(text, '已复制链接');
}

function tick(): void {
  now.value = Date.now();
}

onMounted(async () => {
  ensureQuwork();
  state.value = await loadInitialState();
  if (disposed) return;
  if (state.value.needsRefresh) void refresh(true);
  timer = setInterval(tick, 60000);
  backStop = await aicode.ui.onBack(() => handleBack());
  if (disposed) {
    backStop?.();
    return;
  }
  cleanupEvents = aicode.events.on((event) => {
    if (event.name === 'ui.lifecycle' && event.payload && typeof event.payload === 'object'
      && (event.payload as { reason?: string }).reason === 'resumed') {
      tick();
      ensureQuwork();
    }
  });
});

onBeforeUnmount(() => {
  disposed = true;
  detailVersion++;
  quworkRequest++;
  modelsRequest++;
  if (timer) clearInterval(timer);
  backStop?.();
  cleanupEvents?.();
});
</script>

<style scoped>
:global(body) { margin: 0; background: var(--aicode-page-bg); }
.aicode-page {
  --inset: clamp(12px, 4vw, 20px);
  --line: var(--aicode-outline-soft, var(--aicode-subtle-border));
  width: 100%; max-width: 860px; margin: 0 auto; overflow-wrap: anywhere;
}
.aicode-page-header { gap: 12px; padding: 16px var(--inset); }
.heading { flex: 1; min-width: 0; }
.aicode-page-title { font-size: calc(20px * var(--aicode-font-scale)); white-space: normal; text-wrap: balance; }
.page-mark { flex: none; width: 40px; height: 40px; padding: 9px; border-radius: 13px; color: var(--aicode-primary); background: var(--aicode-primary-soft); }
.refresh { color: var(--aicode-primary); border-radius: 14px; width: 44px; height: 44px; background: var(--aicode-card-surface); border: 1px solid var(--line); }
.aicode-page :deep(:focus-visible) { outline: 2px solid var(--aicode-primary); outline-offset: -2px; }
@media (max-width: 360px) {
  .aicode-page-header { gap: 8px; }
  .aicode-page-title { font-size: calc(18px * var(--aicode-font-scale)); }
}
*,
*::before,
*::after {
  box-sizing: border-box;
}

/* 页面统一用宿主注入的非衬线字体；WebView 默认字体在部分机型偏细 */
.aicode-page,
.page {
  font-family: var(--aicode-font-sans, system-ui, -apple-system, "Noto Sans CJK SC", sans-serif);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.page {
  width: 100%;
  padding: 0 var(--inset) calc(28px + env(safe-area-inset-bottom));
}

.sync-note {
  margin: 0 0 8px;
  color: var(--aicode-success, #15803d);
  font-size: calc(13px * var(--aicode-font-scale));
}

@media (prefers-reduced-motion: no-preference) {
  .spin { animation: perk-spin 0.9s linear infinite; }
}
@media (prefers-reduced-motion: reduce) {
  .page :deep(.aicode-segmented-thumb), .page :deep(.aicode-chevron) { transition: none; }
}

@keyframes perk-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.list-head {
  display: flex;
  gap: 0 12px;
  margin-top: 3px;
  flex-wrap: wrap;
  line-height: 1.5;
}

.list-summary {
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  font-weight: 500;
}

.list-updated {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
}

.filter { margin-bottom: 16px; height: auto; border-radius: 14px; }
.filter :deep(.aicode-segment) { height: auto; min-height: 42px; padding: 6px 2px; font-size: calc(13px * var(--aicode-font-scale)); }
.filter :deep([aria-pressed='true']) { color: var(--aicode-primary); }
.perk-list { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); }
.auto-checkin { display: flex; align-items: center; gap: 12px; justify-content: space-between; margin: 8px 16px 12px; font-size: calc(14px * var(--aicode-font-scale)); }
.auto-checkin small { display: block; color: var(--aicode-on-surface-variant); margin-top: 4px; }
.auto-checkin > :last-child { flex: none; }

/* 主按钮改为浅底主题色文字，避免大面积高饱和蓝的视觉冲击 */
:deep(.aicode-button-primary) {
  border-color: transparent;
  background: var(--aicode-primary-soft);
  color: var(--aicode-primary);
  font-weight: 600;
}

:deep(.aicode-button-primary:active) {
  filter: brightness(0.94);
}

.empty-wrap :deep(.aicode-empty) { text-align: center; padding: 36px 12px; border: 1px dashed var(--aicode-text-field-border); border-radius: 16px; background: var(--aicode-card-surface); }

.perk-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 16px 16px 8px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--aicode-card-surface);
  cursor: pointer;
}

.perk-card-expired {
  padding: 14px 16px;
  border: 0;
  border-radius: 0;
}

.expired-group {
  margin-top: 8px;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px 10px;
  flex-wrap: wrap;
}

.card-title-wrap {
  flex: 1 1 142px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.card-title {
  color: var(--aicode-on-surface);
  font-size: calc(16px * var(--aicode-font-scale));
  font-weight: 600;
  line-height: 1.4;
  word-break: break-word;
}

.card-vendor {
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.4;
}

.badge {
  flex: none;
  margin-top: 1px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.5;
  max-width: 100%;
  font-variant-numeric: tabular-nums;
}

.badge-active {
  background: var(--aicode-success-soft, rgba(22, 163, 74, 0.12));
  color: var(--aicode-success, #15803d);
}

.badge-urgent {
  background: var(--aicode-warning-soft, rgba(217, 119, 6, 0.14));
  color: var(--aicode-warning, #b45309);
}

.badge-unknown {
  background: var(--aicode-surface-variant);
  color: var(--aicode-on-surface-variant);
}

.badge-expired {
  background: var(--aicode-surface-variant);
  color: var(--aicode-subtle-text);
}

.card-summary {
  margin: 0;
  color: var(--aicode-on-surface);
  font-size: calc(13px * var(--aicode-font-scale));
  font-weight: 400;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.section-label {
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
}

.chip-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.chip-group-name {
  flex: none;
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 600;
}

.chip-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--aicode-surface-variant);
  color: var(--aicode-on-surface-variant);
  font-family: var(--aicode-font-mono);
  font-size: calc(12px * var(--aicode-font-scale));
  line-height: 1.5;
  word-break: break-all;
}

.chip-more {
  font-family: inherit;
}

.card-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.deadline-value {
  color: var(--aicode-on-surface);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.45;
  text-align: right;
}

.card-actions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  margin-top: auto;
  padding-top: 4px;
}

/* 操作按钮：两列等宽网格，按钮数奇数时第一个（主按钮）独占一行 */
.action-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.action-grid > * {
  min-width: 0;
}

.action-grid > :only-child,
.action-grid-odd > :first-child {
  grid-column: 1 / -1;
}

.action-grid :deep(.aicode-button) {
  width: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 42px;
  border-radius: 11px;
  padding: 7px 8px;
  white-space: normal;
  text-align: center;
}

.card-cta {
  display: flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer;
  min-height: 40px; font-family: inherit; background: transparent; border: none; border-radius: 10px;
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.45;
  text-align: center;
}

.card-cta svg { width: 14px; height: 14px; }
.detail-head {
  padding: 0 2px 14px;
}

.detail-vendor {
  margin: 0;
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.4;
}

.detail-summary {
  margin: 4px 0 0;
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  line-height: 1.55;
  word-break: break-word;
}

.page :deep(.aicode-group) { margin-bottom: 14px; }
.page :deep(.aicode-card) { border: 1px solid var(--line); border-radius: 16px; }
.page :deep(.aicode-info-row) { flex-wrap: wrap; gap: 4px 10px; }
.page :deep(.aicode-info-row > span:last-child) { margin-left: auto; }

:deep(.aicode-group-header) {
  padding: 12px 16px 6px;
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  font-weight: 500;
}

:deep(.aicode-info-row) {
  padding: 9px 16px;
  font-size: calc(13px * var(--aicode-font-scale));
}

:deep(.aicode-info-row > span:first-child) {
  flex: none;
  color: var(--aicode-on-surface-variant);
  font-weight: 500;
}

:deep(.aicode-info-row > span:last-child) {
  color: var(--aicode-on-surface);
}

.detail-links {
  margin-bottom: 12px;
}

.detail-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 16px 12px;
}

.detail-chips {
  padding: 4px 16px 12px;
}

.detail-actions {
  margin: 6px 0 12px;
  padding: 0 16px;
}

.detail-note {
  margin: 0;
  padding: 0 16px 12px;
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.55;
  word-break: break-word;
}

.qw-account {
  margin: 0 16px 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--aicode-surface-variant);
}

.qw-account-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.qw-account-name {
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  font-weight: 600;
  word-break: break-all;
}

.qw-account-tag {
  flex: none;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--aicode-primary-soft);
  color: var(--aicode-primary);
  font-size: calc(11px * var(--aicode-font-scale));
}

.qw-account :deep(.aicode-info-row) {
  padding: 4px 0;
}

.qw-account .detail-actions {
  padding: 0;
  margin: 8px 0 0;
}

.detail-note-block {
  margin: 0 16px 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--aicode-surface-variant);
}

/* 步骤用圆形序号，左对齐并与正文对齐 */
.steps {
  list-style: none;
  counter-reset: perk-step;
  margin: 0;
  padding: 4px 16px 12px;
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  line-height: 1.55;
}

.steps li {
  position: relative;
  margin-bottom: 8px;
  padding-left: 26px;
  word-break: break-word;
}

.steps li:last-child {
  margin-bottom: 0;
}

.steps li::before {
  content: counter(perk-step);
  counter-increment: perk-step;
  position: absolute;
  left: 0;
  top: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--aicode-primary-soft);
  color: var(--aicode-primary);
  font-size: calc(11px * var(--aicode-font-scale));
  font-weight: 600;
  line-height: 1;
}
</style>
