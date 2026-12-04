<template>
  <div>
    <div class="sp-block">
      <h2>身份</h2>
      <div class="sp-field">
        <label>桌宠名字</label>
        <input v-model="nameValue" class="sp-input" placeholder="蓝毛小女仆" @change="emitSave" />
        <p class="sp-hint">没有文字气泡，名字只用于通知与语音的自我介绍。</p>
      </div>
      <div class="sp-field">
        <label>人设</label>
        <textarea
          v-model="personaValue"
          class="sp-input"
          rows="4"
          placeholder="决定桌宠用什么口吻说话"
          @change="emitSave"
        ></textarea>
        <p class="sp-hint">模型生成台词时按这段描述决定语气，越具体越稳定。</p>
      </div>
    </div>

    <div class="sp-block">
      <h2>台词</h2>
      <SwitchRow
        :model-value="settings.voice.mode === 'auto'"
        title="用模型生成台词"
        subtitle="按人设生成状态反馈；关闭后只用内置语料"
        @update:model-value="emitToggleVoice"
      />

      <template v-if="settings.voice.mode === 'auto'">
        <div class="sp-field">
          <label>供应商</label>
          <select class="sp-input" :value="voiceProviderId" @change="onProviderPick">
            <option v-for="item in providerOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </div>
        <div class="sp-field">
          <label>模型</label>
          <select class="sp-input" :value="voiceModel" @change="onModelPick">
            <option v-for="item in modelOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </div>
        <p v-if="voiceHint" class="sp-hint">{{ voiceHint }}</p>
      </template>

      <div class="sp-actions">
        <button class="sp-btn" :disabled="saving" @click="emitSayHello">让它说句话</button>
      </div>
    </div>

    <div class="sp-block">
      <h2>语音（说出台词）</h2>
      <p class="sp-hint">桌宠没有文字气泡，台词一律用语音念出来。不配置语音时桌宠只会做动作，不会说话。</p>

      <div class="sp-field">
        <label>供应商</label>
        <select class="sp-input" :value="ttsDraft.providerId" @change="onTtsProviderPick">
          <option v-for="item in ttsProviderOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
        </select>
      </div>
      <div class="sp-field">
        <label>模型</label>
        <input v-model="ttsDraft.model" class="sp-input" placeholder="gpt-4o-mini-tts" />
      </div>
      <div class="sp-field">
        <label>音色</label>
        <input v-model="ttsDraft.voice" class="sp-input" placeholder="alloy" />
      </div>
      <div class="sp-field">
        <label>API 地址（可留空）</label>
        <input v-model="ttsDraft.baseUrl" class="sp-input" placeholder="https://api.openai.com/v1" />
      </div>
      <div class="sp-field">
        <label>API Key</label>
        <input
          v-model="ttsKeyInputValue"
          class="sp-input"
          type="password"
          :placeholder="ttsHasKey ? '已保存，留空则不修改' : '填入后保存'"
        />
        <p class="sp-hint">{{ ttsHasKey ? '已保存密钥，不会在界面上回显。' : '未保存密钥。' }}</p>
      </div>

      <div class="sp-actions">
        <button class="sp-btn primary" :disabled="saving" @click="emitSaveTts">保存语音设置</button>
        <button class="sp-btn" :disabled="busy" @click="emitPreviewTts">试听</button>
      </div>
      <p v-if="ttsHint" class="sp-hint">{{ ttsHint }}</p>
    </div>

    <div class="sp-block">
      <h2>快捷操作</h2>
      <div class="sp-actions">
        <button class="sp-btn" :disabled="busy" @click="emitInteract('headpat')">摸摸头</button>
        <button class="sp-btn" :disabled="busy" @click="emitInteract('feed')">喂点心</button>
        <button class="sp-btn" :disabled="busy" @click="emitToggleSleep">{{ sleeping ? '叫醒桌宠' : '哄它睡觉' }}</button>
        <button v-if="enabled" class="sp-btn ghost" :disabled="busy" @click="emitHide">隐藏桌宠</button>
        <button v-else class="sp-btn primary" :disabled="busy" @click="emitShow">显示桌宠</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 「台词」页签。
 *
 * 表单状态与保存逻辑都留在父组件：TTS 需要先存密钥再存设置，
 * 两步顺序不能被打乱，放在父组件能保证一次点击只有一条保存链。
 */
import { computed } from 'vue';
import type { PetSettings } from '../../core/settings';
import SwitchRow from './switch-row.vue';

export interface ProviderOption {
  label: string;
  value: string;
}

export interface TtsDraft {
  provider: 'none' | 'openai' | 'gemini';
  providerId: string;
  baseUrl: string;
  model: string;
  voice: string;
  hasKey: boolean;
  speed: number;
}

const props = defineProps<{
  settings: PetSettings;
  providerOptions: ProviderOption[];
  modelOptions: ProviderOption[];
  ttsProviderOptions: ProviderOption[];
  ttsDraft: TtsDraft;
  ttsKeyInput: string;
  ttsHasKey: boolean;
  voiceHint: string;
  ttsHint: string;
  saving: boolean;
  busy: boolean;
  sleeping: boolean;
}>();

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'toggleVoice', enabled: boolean): void;
  (event: 'pickProvider', value: string): void;
  (event: 'pickModel', value: string): void;
  (event: 'saveTts'): void;
  (event: 'previewTts'): void;
  (event: 'sayHello'): void;
  (event: 'interact', kind: 'headpat' | 'feed'): void;
  (event: 'toggleSleep'): void;
  (event: 'hide'): void;
  (event: 'show'): void;
  (event: 'update:ttsKeyInput', value: string): void;
}>();

/** 名字与人设直接写回设置对象，失焦时保存一次。 */
const nameValue = computed({
  get: () => props.settings.petName,
  set: (value: string) => {
    props.settings.petName = value;
  }
});

const personaValue = computed({
  get: () => props.settings.persona,
  set: (value: string) => {
    props.settings.persona = value;
  }
});

const ttsKeyInputValue = computed({
  get: () => props.ttsKeyInput,
  set: (value: string) => emit('update:ttsKeyInput', value)
});

const voiceProviderId = computed(() => props.settings.voice.providerId);
const voiceModel = computed(() => props.settings.voice.model);

const enabled = computed(() => props.settings.pet.enabled !== false);

function emitSave(): void {
  emit('save');
}

function emitToggleVoice(value: boolean): void {
  emit('toggleVoice', value);
}

function emitSaveTts(): void {
  emit('saveTts');
}

function emitPreviewTts(): void {
  emit('previewTts');
}

function emitSayHello(): void {
  emit('sayHello');
}

function emitInteract(kind: 'headpat' | 'feed'): void {
  emit('interact', kind);
}

function emitToggleSleep(): void {
  emit('toggleSleep');
}

function emitHide(): void {
  emit('hide');
}

function emitShow(): void {
  emit('show');
}

function onProviderPick(event: Event): void {
  emit('pickProvider', (event.target as HTMLSelectElement).value);
}

function onModelPick(event: Event): void {
  emit('pickModel', (event.target as HTMLSelectElement).value);
}

function onTtsProviderPick(event: Event): void {
  // 供应商切换走同一套草稿，父组件负责把它落进设置。
  const value = (event.target as HTMLSelectElement).value;
  props.ttsDraft.providerId = value;
}
</script>
