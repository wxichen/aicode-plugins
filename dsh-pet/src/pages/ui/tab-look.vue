<template>
  <div>
    <div class="sp-block">
      <h2>显示 <small>浮层：{{ overlayText }}</small></h2>
      <SwitchRow v-model="enabled" title="启用桌宠" subtitle="关闭会移除系统悬浮窗，配置保留" @update:model-value="emitSave" />
      <SwitchRow v-model="autoStart" title="随 App 启动" subtitle="打开 AiCode 时自动创建桌宠浮层" @update:model-value="emitSave" />
      <SwitchRow v-model="alwaysOnTop" title="始终置顶" subtitle="关闭后只在 AiCode 位于前台时显示" @update:model-value="emitSave" />
      <SwitchRow v-model="snap" title="贴边时自动转向" subtitle="左右贴边时面朝屏幕内侧。窗口吸附由 AiCode 控制" @update:model-value="emitSave" />
      <div class="sp-field">
        <label for="performance">性能模式</label>
        <select id="performance" class="sp-input" v-model="settings.performance" @change="emitSave">
          <option v-for="(mode, key) in PERFORMANCE" :key="key" :value="key">{{ mode.label }} · 动作 {{ mode.active }} / 待机 {{ mode.idle }} 帧</option>
        </select>
        <p class="sp-hint">每窗最多缓存 {{ PERFORMANCE[settings.performance].cache }} 段视频，同伴待机与睡眠时自动降帧。</p>
      </div>
      <SwitchRow v-model="clickSound" title="点击音效" subtitle="点一下桌宠时播放合成的提示音" @update:model-value="emitSave" />
    </div>

    <div class="sp-block">
      <h2>大小与取景 <button type="button" class="sp-reset-frame" @click="resetFraming">恢复默认</button></h2>
      <div class="pet-pills"><button v-for="bg in ['棋盘','浅色','深色','示意']" :key="bg" :aria-pressed="background === bg" @click="background = bg">{{ bg }}</button></div>
      <div class="sp-framing-preview">
        <ClipPreview v-if="background !== '示意'" :role-id="settings.roles.slots[preview.slot]" :settings="settings" :slot="preview.slot" :label="previewText" class="live-frame" :data-bg="background" />
        <svg v-else class="sp-frame-map" :viewBox="`0 0 ${mapWidth} ${mapHeight}`" role="img" :aria-label="previewText">
          <g :transform="`translate(${(mapWidth - frame.width) / 2} ${(mapHeight - frame.height) / 2})`">
            <rect :width="frame.width" :height="frame.height" fill="var(--sp-tint)" />
            <svg :width="frame.width" :height="frame.height" overflow="hidden">
              <g :transform="`translate(${frame.centerX} ${frame.footY}) scale(${frame.size / 100})`" fill="currentColor">
                <path d="M-22 -40 Q-27 -30 -28 -5 Q-28 0 -22 0 H-8 L-5 -6 H5 L8 0 H22 Q28 0 28 -5 Q27 -30 22 -40Z" />
                <path d="M-30 -71 L-28 -97 Q-27 -103 -20 -97 L-9 -87 Q0 -89 9 -87 L20 -97 Q27 -103 28 -97 L30 -71 C39 -23 -39 -23 -30 -71Z" />
                <g fill="var(--sp-surface)"><circle cx="-12" cy="-63" r="4"/><circle cx="12" cy="-63" r="4"/></g>
                <path d="M-5 -54 Q0 -49 5 -54" stroke="var(--sp-surface)" fill="none" stroke-width="3" stroke-linecap="round"/>
              </g>
            </svg>
            <rect :width="frame.width" :height="frame.height" fill="none" stroke="currentColor" stroke-dasharray="5 4" stroke-width="1.5" />
          </g>
        </svg>
        <div class="sp-preview-meta">
          <span>取景 · {{ frame.size }} dp</span>
          <button v-for="item in previews" :key="item.slot" type="button" :aria-pressed="item.slot === preview.slot" :disabled="previews.length === 1" @click="previewSlot = item.slot">
            {{ item.label }} <strong>{{ item.frame.width }} × {{ item.frame.height }} dp</strong>
          </button>
        </div>
      </div>
      <p class="sp-hint">大小默认共享，可在角色槽位单独设置。虚线为窗口边缘。{{ hasStatus ? '主桌宠另留状态文字空间。' : '' }}</p>
      <div class="sp-field">
        <div class="sp-slider-head"><span>角色大小</span><span class="sp-value">{{ size }} dp</span></div>
        <input v-model.number="size" aria-label="角色大小" class="sp-slider" type="range" :min="SIZE_MIN" :max="SIZE_MAX" step="1" @change="emitSave" />
      </div>
      <div class="sp-framing-presets" role="group" aria-label="取景预设">
        <button
          v-for="preset in framingPresets"
          :key="preset.label"
          type="button"
          :aria-pressed="!areaFineTune && areaPercent === preset.areaPercent"
          @click="applyFramingPreset(preset.areaPercent)"
        >{{ preset.label }}</button>
      </div>
      <div v-if="!areaFineTune" class="sp-field">
        <div class="sp-slider-head">
          <span>悬浮窗完整度</span>
          <span class="sp-value">{{ areaPercent }}%</span>
        </div>
        <input
          v-model.number="areaPercent"
          aria-label="悬浮窗完整度"
          class="sp-slider"
          type="range"
          min="0"
          max="100"
          step="1"
          @change="emitSaveArea"
        />
        <p class="sp-hint">只调窗口，不缩小角色。紧凑保留待机范围，完整容纳全部动作。</p>
      </div>

      <SwitchRow
        v-model="areaFineTune"
        title="精细调整四边"
        subtitle="以紧凑取景为起点，分别调整四边"
        @update:model-value="emitSaveArea"
      />

      <template v-if="areaFineTune">
        <div v-for="dir in INSET_DIRS" :key="dir.key" class="sp-field">
          <div class="sp-slider-head">
            <span>{{ dir.label }}</span>
            <span class="sp-value">{{ props.settings.pet.areaInset[dir.key] }} dp</span>
          </div>
          <!-- 直接 v-model 到 props 是非法的；用事件回写到父组件持有的对象。 -->
          <input
            :value="props.settings.pet.areaInset[dir.key]"
            :aria-label="dir.label"
            class="sp-slider"
            type="range"
            :min="INSET_MIN"
            :max="INSET_MAX"
            step="1"
            @input="onInset(dir.key, $event)"
            @change="emitSaveArea"
          />
        </div>
        <p class="sp-hint">正值增加留白，负值向内裁剪。窗口最小为 48 × 48 dp。</p>
      </template>

      <SwitchRow
        v-model="showAreaOutline"
        title="显示悬浮窗范围"
        subtitle="在悬浮窗边缘画一圈淡虚线，方便确认可点击区域"
        @update:model-value="emitSave"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 「外观」页签。
 *
 * 只读一份 `settings.pet` 的深拷贝并向上抛变更事件，落盘由父组件统一处理，
 * 避免每个字段各自算一份保存时机。
 */
import { computed, ref } from 'vue';
import ClipPreview from './clip-preview.vue';
import { slotFrame } from '../../framing';
import { PERFORMANCE, DEFAULT_SETTINGS, INSET_MAX, INSET_MIN, SIZE_MAX, SIZE_MIN, type PetSettings } from '../../core/settings';
import SwitchRow from './switch-row.vue';

const props = defineProps<{
  settings: PetSettings;
  overlayText: string;
  mood: number;
}>();

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'saveArea'): void;
}>();

/**
 * 每次都从 props 现取，不能缓存成局部引用。
 *
 * 父组件 save() 成功后会用 normalizeSettings() **整体替换** settings.value，
 * 缓存的 pet 会指向被丢弃的旧对象，之后的开关改动写进死对象、界面毫无反应
 * ——这正是「启用桌宠 / 点击音效开关点了没作用」的原因。
 */
/** 布尔开关：读写都直接作用于父组件持有的 settings 对象。 */
function flag(key: 'enabled' | 'autoStart' | 'alwaysOnTop' | 'snap' | 'clickSound' | 'showAreaOutline' | 'areaFineTune') {
  return computed({
    get: () => props.settings.pet[key],
    set: (value: boolean) => {
      props.settings.pet[key] = value;
    }
  });
}

const enabled = flag('enabled');
const autoStart = flag('autoStart');
const alwaysOnTop = flag('alwaysOnTop');
const snap = flag('snap');
const clickSound = flag('clickSound');
const showAreaOutline = flag('showAreaOutline');
const areaFineTune = flag('areaFineTune');

const background = ref('棋盘');
const previewSlot = ref(0);
const hasStatus = computed(() => props.settings.workStatusEnabled && props.settings.workStatus.textEnabled);
const previews = computed(() => props.settings.roles.slots.flatMap((role, slot) => role ? [{
  slot,
  label: slot === 0 ? '主桌宠' : `同伴 ${slot}`,
  frame: slotFrame(props.settings, slot)
}] : []));
const preview = computed(() => previews.value.find((item) => item.slot === previewSlot.value) ?? previews.value[0]);
const frame = computed(() => preview.value.frame);
const mapWidth = computed(() => Math.max(272, frame.value.width + 12));
const mapHeight = computed(() => Math.max(244, frame.value.height + 12));
const previewText = computed(() => `${preview.value.label}取景示意，角色 ${size.value} dp，窗口 ${frame.value.width} × ${frame.value.height} dp`);

const framingPresets = [
  { label: '紧凑', areaPercent: 0 },
  { label: '标准', areaPercent: 50 },
  { label: '完整', areaPercent: 100 }
] as const;

function applyFramingPreset(value: number): void {
  props.settings.pet.areaPercent = value;
  props.settings.pet.areaFineTune = false;
  emitSaveArea();
}

function resetFraming(): void {
  props.settings.pet.size = DEFAULT_SETTINGS.pet.size;
  props.settings.pet.areaPercent = DEFAULT_SETTINGS.pet.areaPercent;
  props.settings.pet.areaFineTune = DEFAULT_SETTINGS.pet.areaFineTune;
  props.settings.pet.areaInset = { ...DEFAULT_SETTINGS.pet.areaInset };
  props.settings.pet.showAreaOutline = DEFAULT_SETTINGS.pet.showAreaOutline;
  emitSaveArea();
}

const size = computed({
  get: () => props.settings.pet.size,
  set: (value: number) => {
    props.settings.pet.size = value;
  }
});

const areaPercent = computed({
  get: () => props.settings.pet.areaPercent,
  set: (value: number) => {
    props.settings.pet.areaPercent = value;
  }
});

const INSET_DIRS = [
  { key: 'top', label: '上边留白' },
  { key: 'bottom', label: '下边留白' },
  { key: 'left', label: '左边留白' },
  { key: 'right', label: '右边留白' }
] as const;

function onInset(key: 'top' | 'bottom' | 'left' | 'right', event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  props.settings.pet.areaInset[key] = value;
}

function emitSave(): void {
  emit('save');
}

function emitSaveArea(): void {
  emit('saveArea');
}
</script>
<style scoped>
.live-frame.clip-preview { width:100%; height:200px; border-radius:12px; background:repeating-conic-gradient(#dde2ec 0% 25%, #f7f9ff 0% 50%) 0/20px 20px; }
.live-frame[data-bg='深色'] { background:#202535; }
.live-frame[data-bg='浅色'] { background:#fafafd; }
</style>
