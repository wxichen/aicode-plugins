<template>
  <div>
    <div class="sp-block">
      <h2>身份</h2>
      <div class="sp-field">
        <label for="pet-name">桌宠名字</label>
        <input id="pet-name" v-model="nameValue" class="sp-input" placeholder="蓝毛小女仆" @change="emitSave" />
        <p class="sp-hint">没有文字气泡，名字只用于通知与语音的自我介绍。</p>
      </div>
      <div class="sp-field">
        <label for="pet-persona">人设</label>
        <textarea
          id="pet-persona"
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

      <p v-if="!voiceReady" class="sp-warn">
        对话气泡已移除，台词只能靠语音念出来。当前尚未配置语音，开启后桌宠只会做动作、不会说话。
        请先在下方配置语音来源。
      </p>

      <template v-if="settings.voice.mode === 'auto'">
        <div class="sp-field">
          <label for="voice-provider">供应商</label>
          <select id="voice-provider" class="sp-input" :value="voiceProviderId" @change="onProviderPick">
            <option v-for="item in providerOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </div>
        <div class="sp-field">
          <label for="voice-model">模型</label>
          <select id="voice-model" class="sp-input" :value="voiceModel" @change="onModelPick">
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
        <label>语音来源</label>
        <div class="sp-choices">
          <button
            v-for="item in ttsProviderOptions"
            :key="item.value"
            class="sp-choice"
            :class="{ active: ttsDraft.provider === item.value }"
            :aria-pressed="ttsDraft.provider === item.value"
            @click="pickTtsKind(item.value as TtsProvider)"
          >
            <span class="sp-choice-title">{{ item.label }}</span>
            <span class="sp-choice-sub">{{ item.hint }}</span>
          </button>
        </div>
      </div>

      <template v-if="ttsDraft.provider === 'mcp'">
        <div class="sp-field">
          <label for="tts-mcp-tool">MCP 工具名</label>
          <input id="tts-mcp-tool" v-model="ttsDraft.mcpTool" class="sp-input" placeholder="speak" />
          <p class="sp-hint">
            需由已连接的 MCP 服务器提供「文字进、音频 base64 出」的工具，参数名按 <code>input</code> 与 <code>voice</code> 传递。
          </p>
        </div>
        <div class="sp-field">
          <label for="tts-mcp-voice">音色（可留空）</label>
          <input id="tts-mcp-voice" v-model="ttsDraft.mcpVoice" class="sp-input" placeholder="工具默认音色" />
        </div>
        <p class="sp-hint">
          MCP 单次回包上限 256 KiB，音频会以 base64 返回，因此每句台词要比直连 TTS 更短；超长的句子会被跳过朗读。
          首次调用可能需要你在确认框里批准该工具。
        </p>
      </template>

      <template v-else-if="ttsDraft.provider !== 'none'">
        <div class="sp-field">
          <label for="tts-model">模型</label>
          <input id="tts-model" v-model="ttsDraft.model" class="sp-input" placeholder="gpt-4o-mini-tts" />
        </div>
        <div class="sp-field">
          <label for="tts-voice">音色</label>
          <input id="tts-voice" v-model="ttsDraft.voice" class="sp-input" placeholder="alloy" />
        </div>
        <div class="sp-field">
          <label for="tts-url">API 地址{{ ttsDraft.provider === 'custom' ? '（必填）' : '（可留空）' }}</label>
          <input id="tts-url" v-model="ttsDraft.baseUrl" class="sp-input" placeholder="https://api.openai.com/v1" />
          <p v-if="ttsDraft.provider === 'custom'" class="sp-hint">
            填到 <code>/v1</code> 为止，请求会发到 <code>基址/audio/speech</code>。
          </p>
        </div>
        <div class="sp-field">
          <label for="tts-key">API Key</label>
          <input
            id="tts-key"
            v-model="ttsKeyInputValue"
            class="sp-input"
            type="password"
            :placeholder="ttsHasKey ? '已保存，留空则不修改' : '填入后保存'"
          />
          <p class="sp-hint">{{ ttsHasKey ? '已保存密钥，不会在界面上回显。' : '未保存密钥。' }}</p>
        </div>
      </template>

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
import type { PetSettings, TtsProvider } from '../../core/settings';
import { voiceOutputReady } from '../../core/settings';
import SwitchRow from './switch-row.vue';

export interface ProviderOption {
  label: string;
  value: string;
  /** 卡片式多选一时的一行说明。 */
  hint?: string;
}

export interface TtsDraft {
  provider: TtsProvider;
  providerId: string;
  baseUrl: string;
  model: string;
  voice: string;
  hasKey: boolean;
  speed: number;
  mcpTool: string;
  mcpVoice: string;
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

/** 语音能否出声；不能时台词与碎碎念都要给提示。 */
const voiceReady = computed(() => voiceOutputReady(props.settings));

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

/** 选择语音来源（不启用 / 直连 / 自定义服务 / MCP）。 */
function pickTtsKind(value: TtsProvider): void {
  props.ttsDraft.provider = value;
  // 切到自定义时给个可见的默认协议，否则用户不知道填哪种地址。
  if (value === 'custom' && !props.ttsDraft.baseUrl.trim()) {
    props.ttsDraft.baseUrl = 'https://api.openai.com/v1';
  }
}
</script>
