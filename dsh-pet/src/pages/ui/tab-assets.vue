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
        <label>下载源</label>
        <select class="sp-input" :value="settings.assetSource.provider" @change="onSourcePick">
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
        <label>自建地址</label>
        <input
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
      <div v-for="group in groups" :key="group.cat" class="anim-group">
        <div class="anim-title">{{ group.label }}（{{ group.items.length }}）</div>
        <div class="anim-list">
          <button
            v-for="item in group.items"
            :key="item.name"
            type="button"
            class="anim-chip"
            :class="{ off: item.disabled, core: item.core, missing: !item.available }"
            :title="item.coresHint"
            @click="emitToggleAnimation(item.name)"
          >{{ item.name }}</button>
        </div>
      </div>
      <p class="sp-hint">点击可禁用某个动画；灰色空心表示尚未下载。</p>
    </div>

    <div class="sp-block">
      <h2>维护</h2>
      <div class="sp-actions">
        <button class="sp-btn" :disabled="busy" @click="emitReset">恢复默认设置</button>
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
import { computed } from 'vue';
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
  (event: 'toggleAnimation', name: string): void;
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

function emitToggleAnimation(name: string): void {
  emit('toggleAnimation', name);
}

function emitReset(): void {
  emit('reset');
}

function emitHide(): void {
  emit('hide');
}
</script>

<style>
/* 动画开关：与整体设计语言一致，但用 chip 表达「可开关的小格子」。 */
.anim-group {
  padding: 8px 0;
}

.anim-title {
  font-size: 0.76rem;
  opacity: 0.6;
  margin-bottom: 6px;
}

.anim-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.anim-chip {
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(120, 120, 120, 0.28);
  background: transparent;
  color: inherit;
  font-size: 0.74rem;
  font-family: inherit;
  line-height: 1.2;
  cursor: pointer;
}

.anim-chip.core {
  border-color: var(--aicode-primary, #4a5bd6);
}

.anim-chip.off {
  opacity: 0.4;
  text-decoration: line-through;
}

.anim-chip.missing {
  border-style: dashed;
  opacity: 0.65;
}
</style>
