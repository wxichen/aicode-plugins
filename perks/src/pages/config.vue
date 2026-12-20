<template>
  <div id="app" class="aicode-page">
    <header class="aicode-page-header">
      <h1 class="aicode-page-title">福利管理</h1>
      <aicode-icon-button :label="refreshing ? '刷新中' : '刷新'" :disabled="refreshing" @click="refresh">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" :class="{ 'spin': refreshing }">
          <polyline points="23 4 23 10 17 10"></polyline>
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
        </svg>
      </aicode-icon-button>
    </header>

    <div class="page">
      <div class="status-row">
        <span class="status-main">{{ refreshing ? '正在刷新…' : summaryText }}</span>
        <span class="status-sub">{{ fetchedText }}</span>
      </div>

      <aicode-group v-for="group in grouped" :key="group.kind" :title="group.title" :collapsible="false">
        <div v-for="(item, index) in group.items" :key="item.id">
          <div v-if="index > 0" class="aicode-divider"></div>
          <div class="config-item">
            <div class="item-head">
              <span class="item-title">{{ item.title }}</span>
              <span class="badge" :class="'badge-' + toneOf(item)">{{ badgeOf(item) }}</span>
            </div>
            <div class="item-row">
              <span class="row-label">获取方法</span>
              <span class="row-value">{{ methodText(item) }}</span>
            </div>
            <div class="item-row">
              <span class="row-label">结束时间</span>
              <span class="row-value">{{ deadlineText(item) }}</span>
            </div>
            <div v-if="item.links.length" class="item-row">
              <span class="row-label">网站</span>
              <span class="row-value link" @click="openUrl(item.links[0].url)">{{ item.links[0].url }}</span>
            </div>
          </div>
        </div>
      </aicode-group>

    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { badgeText, computeTime, formatBeijing, type PerkTime } from '../core/model';
import type { PerkItem, PerkKind } from '../core/types';
import { loadCache, loadInitialState, refreshRemote, type LoadedState } from './bridge';

type ViewState = LoadedState['source'];

const items = ref<PerkItem[]>([]);
const fetchedAt = ref(0);
const source = ref<ViewState>('builtin');
const refreshing = ref(false);
const now = ref(Date.now());

const KIND_TITLES: Record<PerkKind, string> = { web: '网站', api: 'API 直连', magpie: 'Magpie 插件' };

const grouped = computed(() => {
  const out: { kind: PerkKind; title: string; items: PerkItem[] }[] = [];
  for (const kind of ['web', 'api', 'magpie'] as PerkKind[]) {
    const list = items.value.filter((item) => item.kind === kind);
    if (list.length > 0) out.push({ kind, title: KIND_TITLES[kind], items: list });
  }
  return out;
});

const summaryText = computed(() => {
  const active = items.value.filter((item) => timeOf(item).status !== 'expired').length;
  return `${active} 个可用，共 ${items.value.length} 个`;
});

const fetchedText = computed(() => {
  if (fetchedAt.value > 0) return `更新于 ${formatBeijing(fetchedAt.value, true)}`;
  if (source.value === 'builtin') return '内置清单';
  return '';
});

function timeOf(item: PerkItem): PerkTime {
  return computeTime(item, now.value);
}

function badgeOf(item: PerkItem): string {
  return badgeText(timeOf(item), now.value);
}

function toneOf(item: PerkItem): string {
  const time = timeOf(item);
  if (time.status === 'expired') return 'expired';
  if (time.status === 'urgent') return 'urgent';
  if (time.status === 'unknown') return 'unknown';
  return 'active';
}

function methodText(item: PerkItem): string {
  if (item.steps.length > 0) return item.steps.join('；');
  if (item.kind === 'api' && item.providerId) return '点「导入到提供商」同步模型与 Key';
  return '打开网站按提示使用';
}

function deadlineText(item: PerkItem): string {
  if (item.expireAt) {
    const ms = Date.parse(item.expireAt);
    return Number.isFinite(ms) ? `${formatBeijing(ms, true)}（北京时间）` : item.expireAt;
  }
  return item.kind === 'api' ? '长期有效' : '未注明';
}

function openUrl(url: string): void {
  aicode.ui.openUrl(url).catch(() => {});
}

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const beforeIds = items.value.map((item) => item.id).join(',');
    const cache = await loadCache();
    const outcome = await refreshRemote(cache, { lastSyncOk: false, lastSyncAt: 0 });
    items.value = outcome.state.manifest.items;
    fetchedAt.value = outcome.state.fetchedAt;
    source.value = outcome.state.source;
    now.value = Date.now();
    if (!outcome.ok) {
      aicode.toast('刷新失败，已保留当前清单').catch(() => {});
    } else {
      const afterIds = outcome.state.manifest.items.map((item) => item.id).join(',');
      aicode.toast(beforeIds === afterIds ? '已是最新' : '已更新福利清单').catch(() => {});
    }
  } finally {
    refreshing.value = false;
  }
}

onMounted(async () => {
  const state = await loadInitialState();
  items.value = state.manifest.items;
  fetchedAt.value = state.fetchedAt;
  source.value = state.source;
  now.value = Date.now();
});
</script>

<style scoped>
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

.spin {
  animation: perk-spin 0.9s linear infinite;
}

@keyframes perk-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.status-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.status-main {
  color: var(--aicode-on-surface);
  font-size: calc(14px * var(--aicode-font-scale));
  font-weight: 500;
}

.status-sub {
  color: var(--aicode-subtle-text);
  font-size: calc(12px * var(--aicode-font-scale));
}

.config-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
}

.item-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.item-title {
  color: var(--aicode-on-surface);
  font-size: calc(15px * var(--aicode-font-scale));
  font-weight: 600;
  line-height: 1.4;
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

.item-row {
  display: flex;
  gap: 10px;
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.5;
}

.row-label {
  flex: none;
  width: 56px;
  color: var(--aicode-subtle-text);
}

.row-value {
  flex: 1;
  min-width: 0;
  color: var(--aicode-on-surface-variant);
  word-break: break-word;
}

.row-value.link {
  color: var(--aicode-primary);
  word-break: break-all;
}

</style>
