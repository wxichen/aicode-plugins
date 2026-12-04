<template>
  <div>
    <div class="sp-grid">
      <div class="sp-card">
        <span class="sp-k">角色大小</span>
        <span class="sp-v">{{ size }} dp</span>
      </div>
      <div class="sp-card">
        <span class="sp-k">显示面积</span>
        <span class="sp-v">{{ areaPercent }}%</span>
      </div>
      <div class="sp-card">
        <span class="sp-k">浮层</span>
        <span class="sp-v">{{ overlayText }}</span>
      </div>
      <div class="sp-card">
        <span class="sp-k">心情值</span>
        <span class="sp-v">{{ mood }} / 100</span>
      </div>
    </div>

    <div class="sp-block">
      <h2>显示</h2>
      <SwitchRow v-model="enabled" title="启用桌宠" subtitle="关闭会移除系统悬浮窗，配置保留" @update:model-value="emitSave" />
      <SwitchRow v-model="autoStart" title="随 App 启动" subtitle="打开 AiCode 时自动创建桌宠浮层" @update:model-value="emitSave" />
      <SwitchRow v-model="alwaysOnTop" title="始终置顶" subtitle="关闭后只在 AiCode 位于前台时显示" @update:model-value="emitSave" />
      <SwitchRow v-model="snap" title="贴边吸附" subtitle="拖到屏幕边缘 40dp 内自动贴边" @update:model-value="emitSave" />
      <SwitchRow v-model="clickSound" title="点击音效" subtitle="点一下桌宠时播放合成的提示音" @update:model-value="emitSave" />
    </div>

    <div class="sp-block">
      <h2>大小与取景</h2>
      <div class="sp-field">
        <div class="sp-slider-head">
          <span>角色大小</span>
          <span class="sp-value">{{ size }} dp</span>
        </div>
        <input
          v-model.number="sizeValue"
          class="sp-slider"
          type="range"
          :min="SIZE_MIN"
          :max="SIZE_MAX"
          step="4"
          @change="emitSave"
        />
        <p class="sp-hint">角色本体的大小（dp）。切换动作时保持不变。</p>
      </div>

      <div class="sp-field">
        <div class="sp-slider-head">
          <span>悬浮窗完整度</span>
          <span class="sp-value">{{ areaPercent }}%</span>
        </div>
        <input
          v-model.number="areaValue"
          class="sp-slider"
          type="range"
          min="0"
          max="100"
          step="5"
          @change="emitSaveArea"
        />
        <p class="sp-hint">100% 完整显示所有动作；0% 只保留角色本体，超出部分会被裁掉。</p>
      </div>

      <SwitchRow
        v-model="areaFineTune"
        title="精细调整四边"
        subtitle="关闭时用上面的完整度；打开后按角色本体单独设置上下左右留白"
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
            class="sp-slider"
            type="range"
            :min="INSET_MIN"
            :max="INSET_MAX"
            step="2"
            @input="onInset(dir.key, $event)"
            @change="emitSaveArea"
          />
        </div>
        <p class="sp-hint">以角色本体为基准向四个方向扩出留白；负值表示收进本体（会裁到本体边缘）。</p>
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
import { computed } from 'vue';
import { INSET_MAX, INSET_MIN, SIZE_MAX, SIZE_MIN, type PetSettings } from '../../core/settings';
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

const size = computed(() => props.settings.pet.size);
const areaPercent = computed(() => props.settings.pet.areaPercent);

const sizeValue = computed({
  get: () => props.settings.pet.size,
  set: (value: number) => {
    props.settings.pet.size = value;
  }
});

const areaValue = computed({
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
