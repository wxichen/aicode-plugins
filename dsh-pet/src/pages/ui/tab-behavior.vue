<template>
  <div>
    <div class="sp-block">
      <h2>AI 运行联动</h2>
      <SwitchRow v-model="workStatusEnabled" title="跟随运行状态" subtitle="思考、执行工具、完成或出错时切换动作" @update:model-value="emitSave" />
      <SwitchRow v-model="notifyOnRunFinished" title="完成时通知" subtitle="一轮对话成功结束后发送系统通知" @update:model-value="emitSave" />
      <SwitchRow v-model="notifyOnToolError" title="异常时通知" subtitle="失败或取消时发送系统通知" @update:model-value="emitSave" />
    </div>

    <div class="sp-block">
      <h2>空闲行为</h2>
      <SwitchRow v-model="randomActions" title="随机小动作" subtitle="空闲时随机播放一段动作，关闭后只播待机循环" @update:model-value="emitSave" />

      <div class="sp-field">
        <label>动作间隔（秒）</label>
        <div class="sp-pair">
          <input v-model.number="idleMinSec" class="sp-input num" type="number" min="2" max="600" @change="emitSave" />
          <span class="sp-dash">~</span>
          <input v-model.number="idleMaxSec" class="sp-input num" type="number" min="2" max="900" @change="emitSave" />
        </div>
        <p class="sp-hint">两次随机动作之间的等待区间，实际间隔在这个范围内随机。</p>
      </div>

      <SwitchRow v-model="idleWhisper" title="自动碎碎念" subtitle="空闲时按固定间隔说一句话" @update:model-value="emitSave" />

      <div v-if="idleWhisper" class="sp-field">
        <label>碎碎念间隔（分钟）</label>
        <input v-model.number="whisperIntervalMinutes" class="sp-input num" type="number" min="1" max="720" @change="emitSave" />
      </div>

      <div class="sp-field">
        <label>自动入睡（分钟）</label>
        <input
          v-model.number="autoSleepMinutes"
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
        <input v-model.number="tapQuietSec" class="sp-input num" type="number" min="0" max="60" @change="emitSave" />
        <p class="sp-hint">点一下之后这段时间内不抽随机动作，避免刚点完就自己跑开。</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 「行为」页签：AI 联动、空闲节奏与手感。 */
import { computed } from 'vue';
import type { PetSettings } from '../../core/settings';
import SwitchRow from './switch-row.vue';

const props = defineProps<{ settings: PetSettings }>();
const emit = defineEmits<{ (event: 'save'): void }>();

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
const randomActions = bflag('randomActions');
const idleWhisper = bflag('idleWhisper');
const whisperIntervalMinutes = bnum('whisperIntervalMinutes');
const autoSleepMinutes = bnum('autoSleepMinutes');

/** 秒与毫秒的换算放在组件里，设置模型统一存毫秒。 */
const idleMinSec = computed({
  get: () => Math.round(props.settings.behavior.idleMinMs / 1000),
  set: (value: number) => {
    const seconds = Math.max(2, Math.min(600, Number(value) || 18));
    props.settings.behavior.idleMinMs = seconds * 1000;
    if (props.settings.behavior.idleMaxMs < props.settings.behavior.idleMinMs) {
      props.settings.behavior.idleMaxMs = props.settings.behavior.idleMinMs;
    }
  }
});

const idleMaxSec = computed({
  get: () => Math.round(props.settings.behavior.idleMaxMs / 1000),
  set: (value: number) => {
    const seconds = Math.max(2, Math.min(900, Number(value) || 45));
    props.settings.behavior.idleMaxMs = Math.max(seconds * 1000, props.settings.behavior.idleMinMs);
  }
});

const tapQuietSec = computed({
  get: () => Math.round(props.settings.behavior.tapQuietMs / 1000),
  set: (value: number) => {
    props.settings.behavior.tapQuietMs = Math.max(0, Math.min(60, Number(value) || 0)) * 1000;
  }
});

function emitSave(): void {
  emit('save');
}
</script>
