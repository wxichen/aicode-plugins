<template>
  <div>
    <div class="sp-block">
      <h2>场景与手势</h2>
      <select class="sp-input" aria-label="陪伴场景" v-model="settings.scene" @change="emitSave"><option v-for="(name,id) in SCENES" :key="id" :value="id">{{ name }}</option></select>
      <p class="sp-hint">{{ sceneHint[settings.scene] }} 切换场景会保留你的详细设置。</p>
      <SwitchRow v-model="settings.quietHours.enabled" title="定时免打扰" subtitle="按手机时间静音并暂停系统通知，起止相同表示全天" @update:model-value="saveHours" />
      <div v-if="settings.quietHours.enabled" class="sp-actions"><label>开始<input class="sp-input" type="time" v-model="settings.quietHours.start" @change="saveHours"></label><label>结束<input class="sp-input" type="time" v-model="settings.quietHours.end" @change="saveHours"></label></div>
      <details><summary>自定义手势</summary>
        <label v-for="(label,id) in gestureLabels" :key="id" class="sp-field">{{ label }}<select class="sp-input" v-model="settings.gestures[id]" @change="emitSave"><option v-for="(name,key) in GESTURES" :key="key" :value="key">{{ name }}</option></select></label>
      </details>
      <p class="sp-hint">默认双击桌宠打开快捷菜单，拖动可移动桌宠。</p>
    </div>
    <div class="sp-block">
      <h2>AI 运行联动</h2>
      <SwitchRow v-model="settings.workDetails" title="任务详情" subtitle="显示执行耗时、并行工具数和工作类型" @update:model-value="emitSave" />
      <SwitchRow v-model="workStatusEnabled" title="跟随运行状态" subtitle="思考、执行工具、完成或出错时切换动作" @update:model-value="emitSave" />
      <SwitchRow
        v-model="workStatusText"
        title="显示工作状态文字"
        subtitle="在桌宠身上显示当前在做什么，位置与字号可调；一轮结束显示「完成」，若开启点击音效会提醒你"
        @update:model-value="emitSave"
      />

      <div v-if="workStatusText" class="pet-pills">
        <button v-for="(preset,name) in styles" :key="name" @click="Object.assign(settings.workStatus,preset); emitSave()">{{ name }}</button>
        <button @click="workStatusPosition = 6; emitSave()">头顶</button>
        <button @click="workStatusPosition = 88; emitSave()">脚底</button>
      </div>
      <details v-if="workStatusText"><summary>高级样式与文案</summary>
      <div v-if="workStatusText" class="sp-field">
        <label>文字位置（{{ workStatusPosition }}%）</label>
        <input
          v-model.number="workStatusPosition"
          aria-label="文字位置"
          class="sp-slider"
          type="range"
          :min="WORK_STATUS_POS_MIN"
          :max="WORK_STATUS_POS_MAX"
          step="1"
          @input="emitPreview"
          @change="onSlideCommit"
        />
        <p class="sp-hint">
          0% 是窗口顶部，100% 是底部。窗口已为文字预留上下空间，可以用到负值或超过 100，把文字放到角色头顶之上或脚底之下。
        </p>
      </div>

      <SwitchRow
        v-if="workStatusText"
        v-model="outlineBox"
        title="显示文字区域虚线框"
        subtitle="在文字所占范围画一圈淡虚线，常驻显示，方便确认位置是否压到角色"
        @update:model-value="emitSave"
      />

      <div v-if="workStatusText" class="sp-field">
        <label>文字大小（{{ workStatusSize }}）</label>
        <input
          v-model.number="workStatusSize"
          aria-label="文字大小"
          class="sp-slider"
          type="range"
          :min="WORK_STATUS_TEXT_MIN"
          :max="WORK_STATUS_TEXT_MAX"
          step="1"
          @input="emitPreview"
          @change="onSlideCommit"
        />
        <p class="sp-hint">字号较小时建议把文字颜色改成深色，比加描边更容易看清。</p>
      </div>

      <div v-if="workStatusText" class="sp-field">
        <label>描边强度（{{ workStatusOutline }}）</label>
        <input
          v-model.number="workStatusOutline"
          aria-label="描边强度"
          class="sp-slider"
          type="range"
          :min="WORK_STATUS_OUTLINE_MIN"
          :max="WORK_STATUS_OUTLINE_MAX"
          step="1"
          @input="emitPreview"
          @change="onSlideCommit"
        />
        <p class="sp-hint">
          描边就是给文字周围描一圈反差色边。这个滑块只改<strong>粗细</strong>，不透明度不变；调到 0 就没有描边。
        </p>
      </div>

      <div v-if="workStatusText" class="sp-field">
        <label>文字颜色</label>
        <div class="sp-row">
          <input v-model="workStatusColor" aria-label="文字颜色" class="sp-color" type="color" @change="emitSave" />
          <span class="sp-color-value">{{ workStatusColor }}</span>
        </div>
        <p class="sp-hint">壁纸偏浅选深色字，偏深选浅色字。</p>
      </div>

      <div v-if="workStatusText" class="sp-field">
        <label>描边颜色</label>
        <div class="sp-row">
          <input
            :value="workStatusOutlineColor || autoOutlineColorValue"
            aria-label="描边颜色"
            class="sp-color"
            type="color"
            @input="onOutlineColorInput"
            @change="emitSave"
          />
          <span class="sp-color-value">{{ workStatusOutlineColor || '自动反差色' }}</span>
          <button
            v-if="workStatusOutlineColor"
            class="sp-toggle"
            type="button"
            @click="resetOutlineColor"
          >恢复自动</button>
        </div>
        <p class="sp-hint">
          默认自动：亮字配黑边、暗字配白边。也可以指定固定颜色。
        </p>
      </div>

      <div v-if="workStatusText" class="sp-field">
        <label>投影强度（{{ workStatusShadow }}）</label>
        <input
          v-model.number="workStatusShadow"
          aria-label="投影强度"
          class="sp-slider"
          type="range"
          :min="WORK_STATUS_SHADOW_MIN"
          :max="WORK_STATUS_SHADOW_MAX"
          step="1"
          @input="emitPreview"
          @change="onSlideCommit"
        />
        <p class="sp-hint">
          投影是一层向下偏移的柔化暗影，让字像浮在桌面上。它不描边，只负责让文字和背景分层；拖到 0 就不再投影。
        </p>
      </div>

      <div v-if="workStatusText" class="sp-field">
        <label>各阶段的文字</label>
        <p class="sp-hint">
          留空使用默认。执行工具那一项可用 <code>{tool}</code> 代表工具名。
        </p>
        <button class="sp-toggle" type="button" :aria-expanded="textsOpen" @click="textsOpen = !textsOpen">
          {{ textsOpen ? '收起' : '展开自定义' }}
        </button>
        <div v-if="textsOpen" class="sp-texts">
          <div v-for="item in workTextRows" :key="item.key" class="sp-row">
            <span class="sp-row-label">{{ item.label }}</span>
            <input
              v-model="item.model.value"
              :aria-label="item.label"
              class="sp-input"
              :placeholder="item.placeholder"
              maxlength="40"
              @change="emitSave"
            />
          </div>
        </div>
      </div>

      </details>
      <SwitchRow v-model="notifyOnRunFinished" title="完成时通知" subtitle="一轮对话成功结束后发送系统通知" @update:model-value="emitSave" />
      <SwitchRow v-model="notifyOnToolError" title="异常时通知" subtitle="任务失败时发送系统通知，主动取消不打扰" @update:model-value="emitSave" />
    </div>

    <div class="sp-block">
      <h2>空闲行为</h2>
      <SwitchRow v-model="randomActions" title="随机小动作" subtitle="空闲时随机播放一段动作，关闭后只播待机循环" @update:model-value="emitSave" />

      <div class="sp-field">
        <label>动作间隔（秒）</label>
        <div class="sp-pair">
          <input
            class="sp-input num"
            type="number"
            min="2"
            max="600"
            :value="idleMinText"
            aria-label="最短动作间隔（秒）"
            @input="onIdleMinInput(($event.target as HTMLInputElement).value)"
            @change="commitIdleMin"
          />
          <span class="sp-dash">~</span>
          <input
            class="sp-input num"
            type="number"
            min="2"
            max="900"
            :value="idleMaxText"
            aria-label="最长动作间隔（秒）"
            @input="onIdleMaxInput(($event.target as HTMLInputElement).value)"
            @change="commitIdleMax"
          />
        </div>
        <p class="sp-hint">两次随机动作之间的等待区间，实际间隔在这个范围内随机。</p>
      </div>

      <SwitchRow v-model="idleWhisper" title="自动碎碎念" subtitle="空闲时按固定间隔说一句话" @update:model-value="emitSave" />
      <p v-if="idleWhisper && !voiceReady" class="sp-warn">
        没有文字气泡，碎碎念靠语音念出来。当前未配置语音，开启后不会发出声音。
      </p>

      <div v-if="idleWhisper" class="sp-field">
        <label>碎碎念间隔（分钟）</label>
        <input v-model.number="whisperIntervalMinutes" aria-label="碎碎念间隔（分钟）" class="sp-input num" type="number" min="1" max="720" @change="emitSave" />
      </div>

      <div class="sp-field">
        <label>自动入睡（分钟）</label>
        <input
          v-model.number="autoSleepMinutes"
          aria-label="自动入睡（分钟）"
          class="sp-input num"
          type="number"
          min="0"
          max="600"
          placeholder="0 表示不自动"
          @change="emitSave"
        />
        <p class="sp-hint">无操作超过这个时长后自动入睡；0 表示不自动睡。</p>
      </div>
    </div>

    <div class="sp-block">
      <h2>手感</h2>
      <div class="sp-field">
        <label>点击后安静（秒）</label>
        <input v-model.number="tapQuietSec" aria-label="点击后安静（秒）" class="sp-input num" type="number" min="0" max="60" @change="emitSave" />
        <p class="sp-hint">点一下之后这段时间内不抽随机动作，避免刚点完就自己跑开。</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 「行为」页签：AI 联动、空闲节奏与手感。 */
import { computed, ref, watch } from 'vue';
import type { PetSettings, WorkTextKey } from '../../core/settings';
import {
  SCENES, GESTURES,
  DEFAULT_WORK_TEXTS,
  WORK_STATUS_OUTLINE_MAX,
  WORK_STATUS_OUTLINE_MIN,
  WORK_STATUS_POS_MAX,
  WORK_STATUS_POS_MIN,
  WORK_STATUS_SHADOW_MAX,
  WORK_STATUS_SHADOW_MIN,
  WORK_STATUS_TEXT_MAX,
  WORK_STATUS_TEXT_MIN,
  autoOutlineColor,
  voiceOutputReady
} from '../../core/settings';
import SwitchRow from './switch-row.vue';
const gestureLabels = {single:'单击',double:'双击',triple:'三击',long:'长按',swipe:'快速滑动松手'};
const sceneHint = {daily:'正常互动和提醒。',focus:'保留任务状态与系统通知，暂停随机动作和声音。',quiet:'保留动画，关闭语音和音效。',night:'降低活动频率，暂停声音和系统通知。',minimal:'仅保留主桌宠。'};
function saveHours() {
  props.settings.quietHours.offset = new Date().getTimezoneOffset();
  emitSave();
}
const styles = {
  简洁: { textSize: 10, outline: 0, shadow: 20 },
  清晰: { textSize: 13, outline: 75, shadow: 45 },
  柔和: { textSize: 11, outline: 25, shadow: 60 }
};

/** 工作状态文字的预览参数；不落盘，只给浮层渲染。 */
export interface WorkStatusPreview {
  textPosition: number;
  textSize: number;
  outline: number;
  shadow: number;
}

const props = defineProps<{ settings: PetSettings }>();
const emit = defineEmits<{
  (event: 'save'): void;
  /** 拖动中的实时位置/字号，用于浮层预览（不落盘）。 */
  (event: 'previewWorkStatus', payload: WorkStatusPreview): void;
  (event: 'endPreview'): void;
  /** 松手：保存但保留预览一段时间，让人看清刚调到哪。 */
  (event: 'settlePreview'): void;
}>();

/**
 * 不能缓存 props.settings / .behavior 的引用：
 * 父组件保存成功后会整体替换 settings.value，缓存会指向被丢弃的旧对象，
 * 改动写进死对象、界面无反应。
 *
 * 逐字段用 computed 代理，读写都作用在父组件当前持有的对象上。
 */
function flag(
  key:
    | 'workStatusEnabled'
    | 'notifyOnRunFinished'
    | 'notifyOnToolError'
) {
  return computed({
    get: () => props.settings[key],
    set: (value: boolean) => {
      props.settings[key] = value;
    }
  });
}

function bflag(key: 'randomActions' | 'idleWhisper') {
  return computed({
    get: () => props.settings.behavior[key],
    set: (value: boolean) => {
      props.settings.behavior[key] = value;
    }
  });
}

function bnum(key: 'whisperIntervalMinutes' | 'autoSleepMinutes') {
  return computed({
    get: () => props.settings.behavior[key],
    set: (value: number) => {
      props.settings.behavior[key] = value;
    }
  });
}

const workStatusEnabled = flag('workStatusEnabled');
const notifyOnRunFinished = flag('notifyOnRunFinished');
const notifyOnToolError = flag('notifyOnToolError');

/** 语音能否出声；没配时依赖台词的开关都要给提示。 */
const voiceReady = computed(() => voiceOutputReady(props.settings));

/** 两个开关都开着才有意义，但位置/字号只在文字开着时展示。 */
const workStatusText = computed({
  get: () => props.settings.workStatus.textEnabled,
  set: (value: boolean) => {
    props.settings.workStatus.textEnabled = value;
  }
});

const workStatusPosition = computed({
  get: () => props.settings.workStatus.textPosition,
  set: (value: number) => {
    props.settings.workStatus.textPosition = Math.max(
      WORK_STATUS_POS_MIN,
      Math.min(WORK_STATUS_POS_MAX, Math.round(Number(value) || 0))
    );
  }
});

const workStatusSize = computed({
  get: () => props.settings.workStatus.textSize,
  set: (value: number) => {
    props.settings.workStatus.textSize = Math.max(
      WORK_STATUS_TEXT_MIN,
      Math.min(WORK_STATUS_TEXT_MAX, Math.round(Number(value) || WORK_STATUS_TEXT_MIN))
    );
  }
});

const outlineBox = computed({
  get: () => props.settings.workStatus.outlineBox,
  set: (value: boolean) => {
    props.settings.workStatus.outlineBox = value;
  }
});

const workStatusColor = computed({
  get: () => props.settings.workStatus.color,
  set: (value: string) => {
    props.settings.workStatus.color = value;
  }
});

/**
 * 描边颜色。
 *
 * 空串表示自动反差色，但 `<input type="color">` 不能表示空值，
 * 所以没指定时回显一个占位色，改动才写入设置。
 */
const workStatusOutlineColor = computed({
  get: () => props.settings.workStatus.outlineColor,
  set: (value: string) => {
    props.settings.workStatus.outlineColor = value;
  }
});

function resetOutlineColor(): void {
  props.settings.workStatus.outlineColor = '';
  emitSave();
}

/** 自动反差色（用于占位显示，不是实际配置）。 */
const autoOutlineColorValue = computed(() => autoOutlineColor(props.settings.workStatus.color));

/**
 * 取色器不能表达“空值”，所以未指定时回显自动色；
 * 只有真正拖动才写入设置，避免一碰就固化成某个颜色。
 */
function onOutlineColorInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value;
  if (value) props.settings.workStatus.outlineColor = value;
}

const workStatusShadow = computed({
  get: () => props.settings.workStatus.shadow,
  set: (value: number) => {
    props.settings.workStatus.shadow = Math.max(
      WORK_STATUS_SHADOW_MIN,
      Math.min(WORK_STATUS_SHADOW_MAX, Math.round(Number(value) || 0))
    );
  }
});

/** 「各阶段文字」默认收起：多数人不改文案，展开占掉大半屏。 */
const textsOpen = ref(false);

const workStatusOutline = computed({
  get: () => props.settings.workStatus.outline,
  set: (value: number) => {
    props.settings.workStatus.outline = Math.max(
      WORK_STATUS_OUTLINE_MIN,
      Math.min(WORK_STATUS_OUTLINE_MAX, Math.round(Number(value) || 0))
    );
  }
});

/**
 * 各阶段文案的编辑行。
 *
 * 逐项建 computed 而不是用对象索引：父组件保存后会整体替换 settings，
 * 缓存下来的旧对象会变成死对象，改动写进去界面不动（与上方 flag 同理）。
 */
const workTextRows = [
  wtextRow('thinking', '思考中', DEFAULT_WORK_TEXTS.thinking),
  wtextRow('tool', '执行工具', DEFAULT_WORK_TEXTS.tool),
  wtextRow('toolError', '工具出错', DEFAULT_WORK_TEXTS.toolError),
  wtextRow('done', '完成', DEFAULT_WORK_TEXTS.done),
  wtextRow('failed', '失败/取消', DEFAULT_WORK_TEXTS.failed)
];

function wtextRow(key: WorkTextKey, label: string, placeholder: string) {
  return {
    key,
    label,
    placeholder,
    model: computed({
      get: () => props.settings.workStatus.texts[key],
      set: (value: string) => {
        props.settings.workStatus.texts[key] = String(value ?? '').slice(0, 40);
      }
    })
  };
}
const randomActions = bflag('randomActions');
const idleWhisper = bflag('idleWhisper');
const whisperIntervalMinutes = bnum('whisperIntervalMinutes');
const autoSleepMinutes = bnum('autoSleepMinutes');

/**
 * 秒与毫秒的换算放在组件里，设置模型统一存毫秒。
 *
 * 输入框必须用草稿文本：
 * 之前直接 v-model.number + setter 里 `Number(value) || 18`，
 * 删空输入框的瞬间值就变成 NaN → 立即被拉回 18，看起来就是「删完自己重置」。
 * 现在输入过程中只改草稿，失焦（change）时才把合法数字写回设置并保存；
 * 草稿空/非法时保持原值，不重置。
 */
const idleMinText = ref(String(Math.round(props.settings.behavior.idleMinMs / 1000)));
const idleMaxText = ref(String(Math.round(props.settings.behavior.idleMaxMs / 1000)));

watch(
  () => props.settings.behavior.idleMinMs,
  (value) => {
    idleMinText.value = String(Math.round(value / 1000));
  }
);
watch(
  () => props.settings.behavior.idleMaxMs,
  (value) => {
    idleMaxText.value = String(Math.round(value / 1000));
  }
);

function onIdleMinInput(text: string): void {
  idleMinText.value = text;
}

function onIdleMaxInput(text: string): void {
  idleMaxText.value = text;
}

/** 失焦/确认时把草稿收敛到合法区间并保存；空/非法则恢复当前值。 */
function commitIdleMin(): void {
  const parsed = Number(idleMinText.value);
  if (!Number.isFinite(parsed) || idleMinText.value.trim() === '') {
    idleMinText.value = String(Math.round(props.settings.behavior.idleMinMs / 1000));
    return;
  }
  const seconds = Math.max(2, Math.min(600, Math.round(parsed)));
  props.settings.behavior.idleMinMs = seconds * 1000;
  if (props.settings.behavior.idleMaxMs < props.settings.behavior.idleMinMs) {
    props.settings.behavior.idleMaxMs = props.settings.behavior.idleMinMs;
    idleMaxText.value = String(seconds);
  }
  idleMinText.value = String(seconds);
  emitSave();
}

function commitIdleMax(): void {
  const parsed = Number(idleMaxText.value);
  if (!Number.isFinite(parsed) || idleMaxText.value.trim() === '') {
    idleMaxText.value = String(Math.round(props.settings.behavior.idleMaxMs / 1000));
    return;
  }
  const seconds = Math.max(2, Math.min(900, Math.round(parsed)));
  props.settings.behavior.idleMaxMs = Math.max(seconds * 1000, props.settings.behavior.idleMinMs);
  idleMaxText.value = String(Math.round(props.settings.behavior.idleMaxMs / 1000));
  emitSave();
}

const tapQuietSec = computed({
  get: () => Math.round(props.settings.behavior.tapQuietMs / 1000),
  set: (value: number) => {
    props.settings.behavior.tapQuietMs = Math.max(0, Math.min(60, Number(value) || 0)) * 1000;
  }
});

function emitSave(): void {
  emit('save');
}

/** 滑块拖动中：把当前值推给浮层做预览。 */
function emitPreview(): void {
  emit('previewWorkStatus', {
    textPosition: props.settings.workStatus.textPosition,
    textSize: props.settings.workStatus.textSize,
    outline: props.settings.workStatus.outline,
    shadow: props.settings.workStatus.shadow
  });
}

/** 松手：保存，但先不关预览（否则一闪就没了）。 */
function onSlideCommit(): void {
  emit('settlePreview');
}
</script>
