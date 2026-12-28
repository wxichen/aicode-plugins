<template>
  <div>
    <div class="sp-block">
      <h2>扩充动画</h2>
      <p class="sp-hint">
        插件包自带 {{ coreCount }} 个核心动画，保证开箱可用。其余 {{ missingCount }} 个可按需下载到本机，
        不会同步、不占插件包体积。
      </p>

      <div class="sp-progress">
        <div class="sp-progress-row">
          <span>已安装 {{ availableCount }} / {{ totalCount }}</span>
          <span v-if="downloading">{{ progress.done }} / {{ progress.total }} · {{ progress.current }}</span>
        </div>
        <div v-if="downloading" class="sp-bar"><i :style="{ width: progressPercent + '%' }"></i></div>
      </div>

      <div class="sp-actions">
        <button class="sp-btn primary" :disabled="downloading || missingCount === 0" @click="emitDownload">
          {{ missingCount === 0 ? '已全部安装' : downloading ? '下载中…' : '下载全部动画' }}
        </button>
        <button v-if="downloading" class="sp-btn ghost" :disabled="busy" @click="emitCancel">取消</button>
      </div>
      <p v-if="assetHint" class="sp-hint">{{ assetHint }}</p>

      <div class="sp-field">
        <label for="asset-source">下载源</label>
        <select id="asset-source" class="sp-input" :value="settings.assetSource.provider" @change="onSourcePick">
          <option v-for="item in assetSources" :key="item.value" :value="item.value">{{ item.label }}</option>
        </select>
      </div>
      <template v-if="settings.assetSource.provider === 'auto'">
        <SwitchRow
          v-model="settings.assetSource.mirror"
          title="镜像加速"
          subtitle="通过公共镜像下载，明显更快；失败会自动回退到 GitHub 原始地址"
          @update:model-value="emitSave"
        />
      </template>
      <div v-if="settings.assetSource.provider === 'custom'" class="sp-field">
        <label for="asset-url">自建地址</label>
        <input
          id="asset-url"
          v-model="baseUrlValue"
          class="sp-input"
          placeholder="https://example.com/pet-assets"
          @change="emitSave"
        />
        <p class="sp-hint">镜像目录结构与官方 Release 一致即可。</p>
      </div>
    </div>

    <div class="sp-block">
      <h2>动画清单</h2>
      <div class="anim-entry-row">
        <button class="sp-btn" :disabled="busy" @click="emit('openAnimations')">
          打开动画清单（预览 / 点播）
        </button>
        <span class="sp-hint">
          {{ totalCount }} 个默认角色动画（含扩充），已装 {{ availableCount }} 个；
          动画清单里还能切换查看其他角色自己的动画
        </span>
      </div>
    </div>

    <div class="sp-block">
      <h2>维护</h2>
      <div class="sp-actions">
        <button v-if="!confirmReset" class="sp-btn danger" :disabled="busy" @click="confirmReset = true">恢复默认设置</button>
        <template v-else>
          <p class="sp-hint">将重置外观、角色槽位、行为和语音设置，已下载素材和陪伴记录会保留。</p>
          <button class="sp-btn" @click="confirmReset = false">取消</button>
          <button class="sp-btn danger" :disabled="busy" @click="emitReset">确认恢复默认</button>
        </template>
        <button class="sp-btn ghost" :disabled="busy || !settings.pet.enabled" @click="emitHide">关闭浮层</button>
      </div>
      <div class="sp-row">
        <span class="sp-k">插件数据</span>
        <code class="sp-code">{{ dataDir || '加载中…' }}</code>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 「动画」页签：素材下载、下载源与动画开关。 */
import { computed, ref } from 'vue';
import type { PetSettings } from '../../core/settings';
import SwitchRow from './switch-row.vue';

export interface AssetProgress {
  total: number;
  done: number;
  ok: number;
  failed: number;
  current: string;
}

export interface AnimationRow {
  name: string;
  cat: string;
  core: boolean;
  noMirror: boolean;
  available: boolean;
  disabled: boolean;
  coresHint: string;
}

export interface AnimationGroup {
  cat: string;
  label: string;
  items: AnimationRow[];
}

const props = defineProps<{
  settings: PetSettings;
  downloading: boolean;
  progress: AssetProgress;
  assetHint: string;
  coreCount: number;
  availableCount: number;
  totalCount: number;
  missingCount: number;
  progressPercent: number;
  groups: AnimationGroup[];
  assetSources: Array<{ label: string; value: string }>;
  dataDir: string;
  busy: boolean;
}>();

const emit = defineEmits<{
  (event: 'download'): void;
  (event: 'cancel'): void;
  (event: 'save'): void;
  (event: 'openAnimations'): void;
  (event: 'reset'): void;
  (event: 'hide'): void;
}>();

const baseUrlValue = computed({
  get: () => props.settings.assetSource.baseUrl,
  set: (value: string) => {
    props.settings.assetSource.baseUrl = value;
  }
});

function onSourcePick(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  props.settings.assetSource.provider = value === 'custom' ? 'custom' : 'auto';
  emit('save');
}

function emitDownload(): void {
  emit('download');
}

function emitCancel(): void {
  emit('cancel');
}

function emitSave(): void {
  emit('save');
}

const confirmReset = ref(false);
function emitReset(): void {
  confirmReset.value = false;
  emit('reset');
}

function emitHide(): void {
  emit('hide');
}
</script>

<style>
/* 动画开关：与整体设计语言一致，但用 chip 表达「可开关的小格子」。 */
.anim-group + .anim-group {
  border-top: 1px solid var(--sp-line);
}

.anim-chip {
  min-height: 40px;
  padding: 7px 11px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: var(--sp-tint);
  color: var(--sp-accent);
  font-size: 0.8125rem;
}

.anim-chip.core {
  border-color: var(--sp-primary);
}

.anim-chip.off, .anim-chip.missing {
  border-color: var(--sp-border);
  color: var(--sp-muted);
  background: transparent;
}

.anim-chip.off { text-decoration: line-through; }
.anim-chip.missing { border-style: dashed; }

.anim-entry-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.anim-entry-row .sp-btn { flex-basis: 200px; }
.anim-entry-row .sp-hint { flex: 2 1 300px; }
</style>
