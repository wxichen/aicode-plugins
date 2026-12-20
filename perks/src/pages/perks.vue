<template>
  <div id="app" class="aicode-page">
    <header class="aicode-page-header">
      <aicode-icon-button v-if="view === 'detail'" label="返回" @click="handleBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12"></line>
          <polyline points="12 19 5 12 12 5"></polyline>
        </svg>
      </aicode-icon-button>
      <h1 class="aicode-page-title">{{ pageTitle }}</h1>
      <aicode-icon-button v-if="view === 'list'" :label="refreshing ? '刷新中' : '刷新'" :disabled="refreshing" @click="refresh">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" :class="{ 'spin': refreshing }">
          <polyline points="23 4 23 10 17 10"></polyline>
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
        </svg>
      </aicode-icon-button>
      <aicode-icon-button v-if="view === 'detail'" :label="refreshing ? '刷新中' : '刷新'" :disabled="refreshing" @click="refresh">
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
        <p v-if="syncingText" class="sync-note">{{ syncingText }}</p>

        <div class="list-head">
          <span class="list-summary">{{ refreshing ? '正在刷新…' : summaryText }}</span>
          <span v-if="fetchedText" class="list-updated">{{ fetchedText }}</span>
        </div>

        <aicode-segmented v-model="filter" :options="filterOptions" class="filter" />

        <div v-if="activeItems.length === 0 && expiredItems.length === 0" class="empty-wrap">
          <aicode-empty text="暂无福利条目" />
        </div>

        <div v-for="item in activeItems" :key="item.id" class="perk-card" role="button" tabindex="0"
          @click="openItem(item)" @keydown.enter="openItem(item)">
          <div class="card-head">
            <div class="card-title-wrap">
              <span class="card-title">{{ item.title }}</span>
              <span v-if="item.vendor" class="card-vendor">{{ item.vendor }}</span>
            </div>
            <span class="badge" :class="'badge-' + toneOf(item)">{{ timeBadge(item) }}</span>
          </div>
          <p v-if="item.summary" class="card-summary">{{ item.summary }}</p>

          <div v-if="item.steps.length" class="card-section">
            <span class="section-label">获取方法</span>
            <ol class="card-steps">
              <li v-for="(step, index) in item.steps.slice(0, 3)" :key="index">{{ step }}</li>
            </ol>
            <span v-if="item.steps.length > 3" class="section-more">+{{ item.steps.length - 3 }} 步，点卡片查看</span>
          </div>

          <div v-if="item.modelGroups.length" class="card-section">
            <span class="section-label">可用模型</span>
            <div v-for="group in item.modelGroups" :key="group.name" class="chip-group">
              <span class="chip-group-name">{{ group.name }}</span>
              <span v-for="model in previewModels(group.models)" :key="model" class="chip">{{ model }}</span>
              <span v-if="group.models.length > 3" class="chip chip-more">+{{ group.models.length - 3 }}</span>
            </div>
          </div>
          <div v-else-if="item.models.length" class="card-section">
            <span class="section-label">可用模型</span>
            <div class="chip-wrap">
              <span v-for="model in previewModels(item.models)" :key="model" class="chip">{{ model }}</span>
              <span v-if="item.models.length > 4" class="chip chip-more">+{{ item.models.length - 4 }}</span>
            </div>
          </div>

          <div v-if="item.expireAt" class="card-section card-deadline">
            <span class="section-label">截止时间</span>
            <span class="deadline-value">{{ beijingFull(item.expireAt) }}</span>
          </div>

          <div class="card-actions">
            <span class="card-cta">{{ actionLabel(item) }}</span>
            <aicode-button v-if="item.kind === 'api' && item.importable" compact variant="primary"
              :disabled="importingId === item.id" @click.stop="importItem(item)">
              {{ importingId === item.id ? '导入中…' : '导入到提供商' }}
            </aicode-button>
          </div>
        </div>

        <aicode-group v-if="expiredItems.length" class="expired-group" :collapsible="true"
          v-model:expanded="expiredOpen" :title="`已结束（${expiredItems.length}）`">
          <div v-for="(item, index) in expiredItems" :key="item.id">
            <div v-if="index > 0" class="aicode-divider"></div>
            <div class="perk-card perk-card-expired" role="button" tabindex="0"
              @click="openDetail(item)" @keydown.enter="openDetail(item)">
              <div class="card-head">
                <div class="card-title-wrap">
                  <span class="card-title">{{ item.title }}</span>
                  <span v-if="item.vendor" class="card-vendor">{{ item.vendor }}</span>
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
          <h2 class="detail-title">{{ current.title }}</h2>
          <p v-if="current.vendor || current.summary" class="detail-sub">
            {{ current.vendor }}<template v-if="current.vendor && current.summary"> · </template>{{ current.summary }}
          </p>
        </div>

        <aicode-group title="状态" :collapsible="false">
          <aicode-info-row label="类型" :value="kindLabel(current.kind)" />
          <template v-if="current.expireAt">
            <aicode-info-row label="截止时间" :value="beijingFull(current.expireAt)" />
            <aicode-info-row label="剩余" :value="remainingText(current)" />
          </template>
          <aicode-info-row v-else label="截止时间" value="长期有效" />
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

        <aicode-group v-if="current.steps.length" title="获取方法" :collapsible="false">
          <ol class="steps">
            <li v-for="(step, index) in current.steps" :key="index">{{ step }}</li>
          </ol>
        </aicode-group>

        <aicode-group v-if="current.kind === 'api' && current.importable && current.providerId"
          title="快速导入" :collapsible="false">
          <aicode-info-row label="提供商" :value="providerName" />
          <aicode-info-row label="已同步模型" :value="String(importedModels.length)" />
          <aicode-info-row v-if="current.apiKey" label="API Key" :value="showKey ? current.apiKey : maskKey(current.apiKey)" />
          <div class="detail-actions">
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

        <aicode-group v-if="current.links.length" title="链接" :collapsible="false">
          <div v-for="link in current.links" :key="link.url" class="link-row">
            <span class="link-label">{{ link.label }}</span>
            <span class="link-url">{{ link.url }}</span>
          </div>
          <div class="detail-actions">
            <aicode-button v-for="link in current.links" :key="link.url" compact @click="askOpenUrl(current, link.url)">
              {{ link.label }}
            </aicode-button>
            <aicode-button compact @click="copyLinks(current)">复制全部链接</aicode-button>
          </div>
        </aicode-group>

        <p v-if="current.note" class="detail-note detail-note-block">{{ current.note }}</p>
        <p v-if="notice" class="detail-note detail-note-block" role="status">{{ notice }}</p>
      </template>
    </div>

    <aicode-dialog
      v-model="confirmOpen"
      title="打开网站？"
      :message="confirmMessage"
      confirm-text="打开"
      cancel-text="取消"
      @confirm="confirmOpenSite"
      @cancel="pendingUrl = ''"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { badgeText, computeTime, formatBeijing, formatRemaining, type PerkTime } from '../core/model';
import type { PerkItem } from '../core/types';
import {
  currentProviderModels,
  importToProvider,
  loadInitialState,
  refreshRemote,
  type LoadedState
} from './bridge';

type View = 'list' | 'detail';
type Filter = 'all' | 'web' | 'api' | 'magpie';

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
const confirmOpen = ref(false);
const pendingUrl = ref('');
const pendingTitle = ref('');
let timer: ReturnType<typeof setInterval> | null = null;
let backStop: (() => void) | null = null;
let cleanupEvents: (() => void) | null = null;

const providerName = '免费模型聚合';

const filterOptions = [
  { value: 'all', label: '全部' },
  { value: 'web', label: '网站' },
  { value: 'api', label: 'API' },
  { value: 'magpie', label: '插件' }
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
  return '网站';
}

function previewModels(models: string[]): string[] {
  return models.slice(0, 3);
}

function maskKey(key: string): string {
  if (key.length <= 8) return '*'.repeat(key.length);
  return key.slice(0, 4) + '*'.repeat(16) + key.slice(-4);
}

/** 卡片右下角提示：点了会做什么。 */
function actionLabel(item: PerkItem): string {
  if (item.kind === 'magpie') return '点卡片查看安装步骤';
  if (item.links.length > 0) return `点卡片打开 ${hostOf(item.links[0].url)}`;
  if (item.kind === 'api') return '点卡片查看导入';
  return '点卡片查看详情';
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const confirmMessage = computed(() => {
  if (!pendingUrl.value) return '';
  return `${pendingTitle.value}\n将用系统浏览器打开：${pendingUrl.value}`;
});

/**
 * 列表里点卡片：一律进入详情页；详情页里再点「打开网站」按钮弹确认框后打开浏览器。
 */
function openItem(item: PerkItem): void {
  openDetail(item);
}

/** 详情页里点链接按钮：先弹确认框，确认后再打开浏览器。 */
function askOpenUrl(item: PerkItem, url: string): void {
  pendingUrl.value = url;
  pendingTitle.value = item.title;
  confirmOpen.value = true;
}

function confirmOpenSite(): void {
  const url = pendingUrl.value;
  pendingUrl.value = '';
  confirmOpen.value = false;
  if (url) openUrl(url);
}

function openDetail(item: PerkItem): void {
  currentId.value = item.id;
  view.value = 'detail';
  notice.value = '';
  showKey.value = false;
  if (item.providerId) void loadProviderModels(item.providerId);
}

function backToList(): void {
  view.value = 'list';
  notice.value = '';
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
  importedModels.value = await currentProviderModels(providerId);
}

async function refresh(): Promise<void> {
  if (refreshing.value || !state.value) return;
  refreshing.value = true;
  try {
    const before = state.value.manifest;
    const cache = state.value.fetchedAt > 0
      ? { manifest: state.value.manifest, fetchedAt: state.value.fetchedAt, source: state.value.source }
      : null;
    const outcome = await refreshRemote(cache, state.value.settings);
    state.value = outcome.state;
    if (!outcome.ok) {
      aicode.toast('刷新失败，已保留当前清单').catch(() => {});
    } else {
      const beforeIds = before.items.map((item) => item.id).join(',');
      const afterIds = outcome.state.manifest.items.map((item) => item.id).join(',');
      aicode.toast(beforeIds === afterIds ? '已是最新' : '已更新福利清单').catch(() => {});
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
    notice.value = outcome.message;
    if (outcome.ok) void loadProviderModels(item.providerId);
  } finally {
    importingId.value = '';
  }
}

function openUrl(url: string): void {
  aicode.ui.openUrl(url).catch((error: Error) => {
    aicode.toast(`无法打开链接：${error.message}`).catch(() => {});
  });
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
  state.value = await loadInitialState();
  timer = setInterval(tick, 60000);
  backStop = await aicode.ui.onBack(() => handleBack());
  cleanupEvents = aicode.events.on((event) => {
    if (event.name === 'ui.lifecycle' && event.payload && typeof event.payload === 'object'
      && (event.payload as { reason?: string }).reason === 'resumed') {
      tick();
    }
  });
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  backStop?.();
  cleanupEvents?.();
});
</script>

<style scoped>
/* 盒子模型统一 border-box：.page 有 width:100% + 左右内边距，content-box 会把页面撑出屏幕 */
*,
*::before,
*::after {
  box-sizing: border-box;
}

.page {
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 0 16px 24px;
}

.sync-note {
  margin: 0 0 8px;
  color: var(--aicode-success, #15803d);
  font-size: calc(13px * var(--aicode-font-scale));
}

.spin {
  animation: perk-spin 0.9s linear infinite;
}

@keyframes perk-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.list-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.list-summary {
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  font-weight: 500;
}

.list-updated {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
}

.filter {
  margin-bottom: 12px;
}

.empty-wrap {
  margin-top: 16px;
}

.perk-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--aicode-card-surface);
  cursor: pointer;
}

.perk-card-expired {
  opacity: 0.7;
  margin-bottom: 0;
  border-radius: 0;
}

.perk-card-expired .card-actions {
  display: none;
}

.expired-group {
  margin-top: 8px;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.card-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.card-title {
  color: var(--aicode-on-surface);
  font-size: calc(16px * var(--aicode-font-scale));
  font-weight: 600;
  line-height: 1.35;
}

.card-vendor {
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
}

.badge {
  flex: none;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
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
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.5;
}

.card-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.section-label {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
  font-weight: 500;
}

.card-steps {
  margin: 0;
  padding-left: 18px;
  color: var(--aicode-on-surface);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.55;
}

.card-steps li {
  margin-bottom: 2px;
}

.section-more {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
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

.deadline-value {
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.4;
}

.card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}

.card-cta {
  color: var(--aicode-primary);
  font-size: calc(12px * var(--aicode-font-scale));
  line-height: 1.4;
}

.detail-head {
  padding: 4px 4px 12px;
}

.detail-title {
  margin: 0;
  font-size: calc(20px * var(--aicode-font-scale));
  line-height: 1.35;
}

.detail-sub {
  margin: 6px 0 0;
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.5;
}

:deep(.aicode-group) {
  margin-bottom: 12px;
}

.detail-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
}

.detail-chips {
  padding: 12px 16px;
}

.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 16px 12px;
}

.detail-note {
  margin: 0;
  padding: 0 16px 12px;
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
  line-height: 1.5;
}

.detail-note-block {
  padding: 0 4px 12px;
}

.link-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 16px 0;
}

.link-label {
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  font-weight: 500;
}

.link-url {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
  word-break: break-all;
}

.steps {
  margin: 0;
  padding: 12px 16px 12px 34px;
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  line-height: 1.6;
}

.steps li {
  margin-bottom: 4px;
}
</style>
