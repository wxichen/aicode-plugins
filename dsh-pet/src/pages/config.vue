<template>
  <div class="aicode-page">
    <header class="aicode-page-header">
      <h1 class="aicode-page-title">桌宠设置</h1>
      <aicode-badge :text="`v${version}`" kind="plugin" />
    </header>

    <aicode-segmented v-model="tab" :options="tabs" />

    <template v-if="tab === 'look'">
      <aicode-group title="显示">
        <setting-switch v-model="settings.pet.enabled" title="启用桌宠" subtitle="关闭会移除系统悬浮窗，配置保留" @update:model-value="save" />
        <aicode-divider />
        <setting-switch v-model="settings.pet.autoStart" title="随 App 启动" subtitle="打开 AiCode 时自动创建桌宠浮层" @update:model-value="save" />
        <aicode-divider />
        <setting-switch v-model="settings.pet.alwaysOnTop" title="始终置顶" subtitle="关闭后只在 AiCode 位于前台时显示" @update:model-value="save" />
        <aicode-divider />
        <setting-switch v-model="settings.pet.snap" title="贴边吸附" subtitle="拖到屏幕边缘 40dp 内自动贴边" @update:model-value="save" />

        <aicode-divider />
        <setting-switch v-model="settings.pet.clickSound" title="点击音效" subtitle="点一下桌宠时播放合成的提示音" @update:model-value="save" />
      </aicode-group>

      <aicode-group title="大小">
        <div class="slider-row">
          <div class="slider-head">
            <span>角色大小</span>
            <span class="value">{{ settings.pet.size }} dp</span>
          </div>
          <input v-model.number="settings.pet.size" type="range" :min="SIZE_MIN" :max="SIZE_MAX" step="4" @change="save" />
          <p class="hint">角色本体的大小（dp）。切换动作时保持不变。</p>
        </div>
      </aicode-group>

      <aicode-group title="显示面积">
        <div class="slider-row">
          <div class="slider-head">
            <span>悬浮窗完整度</span>
            <span class="value">{{ settings.pet.areaPercent }}%</span>
          </div>
          <input
            v-model.number="settings.pet.areaPercent"
            type="range"
            min="0"
            max="100"
            step="5"
            @change="saveArea"
          />
          <p class="hint">
            100% 完整显示所有动作；0% 只保留角色本体，超出部分会被裁掉。
          </p>
        </div>
        <aicode-divider />
        <setting-switch
          v-model="settings.pet.areaFineTune"
          title="精细调整四边"
          subtitle="关闭时用上面的完整度；打开后按角色本体单独设置上下左右留白"
          @update:model-value="saveArea"
        />
        <template v-if="settings.pet.areaFineTune">
          <aicode-divider />
          <div v-for="dir in INSET_DIRS" :key="dir.key" class="slider-row">
            <div class="slider-head">
              <span>{{ dir.label }}</span>
              <span class="value">{{ settings.pet.areaInset[dir.key] }} dp</span>
            </div>
            <input
              v-model.number="settings.pet.areaInset[dir.key]"
              type="range"
              :min="INSET_MIN"
              :max="INSET_MAX"
              step="2"
              @change="saveArea"
            />
          </div>
          <p class="hint">
            以角色本体为基准向四个方向扩出留白；负值表示收进本体（会裁到本体边缘）。
          </p>
        </template>
        <aicode-divider />
        <setting-switch
          v-model="settings.pet.showAreaOutline"
          title="显示悬浮窗范围"
          subtitle="在悬浮窗边缘画一圈淡虚线，方便确认可点击区域"
          @update:model-value="save"
        />
      </aicode-group>

      <aicode-group title="当前状态">
        <aicode-info-row label="浮层" :value="overlayText" />
        <aicode-divider />
        <aicode-info-row label="心情值" :value="`${state.mood} / 100`" />
        <aicode-divider />
        <aicode-info-row label="已安装素材" :value="`${availableCount} / ${totalCount}`" />
      </aicode-group>
    </template>

    <template v-else-if="tab === 'behavior'">
      <aicode-group title="AI 运行联动">
        <setting-switch v-model="settings.workStatusEnabled" title="跟随运行状态" subtitle="思考、执行工具、完成或出错时切换动作" @update:model-value="save" />
        <aicode-divider />
        <setting-switch v-model="settings.notifyOnRunFinished" title="完成时通知" subtitle="一轮对话成功结束后发送系统通知" @update:model-value="save" />
        <aicode-divider />
        <setting-switch v-model="settings.notifyOnToolError" title="异常时通知" subtitle="失败或取消时发送系统通知" @update:model-value="save" />
      </aicode-group>

      <aicode-group title="空闲行为">
        <setting-switch v-model="settings.behavior.randomActions" title="随机小动作" subtitle="空闲时随机播放一段动作，关闭后只播待机循环" @update:model-value="save" />
        <aicode-divider />
        <aicode-field label="动作间隔（秒）">
          <div class="dual-input">
            <input v-model.number="idleMinSec" class="num-input" type="number" min="2" max="600" @change="save" />
            <span class="dash">~</span>
            <input v-model.number="idleMaxSec" class="num-input" type="number" min="2" max="900" @change="save" />
          </div>
        </aicode-field>
        <aicode-divider />
        <setting-switch v-model="settings.behavior.idleWhisper" title="自动碎碎念" subtitle="空闲时按固定间隔说一句话" @update:model-value="save" />
        <template v-if="settings.behavior.idleWhisper">
          <aicode-divider />
          <aicode-field label="碎碎念间隔（分钟）">
            <input v-model.number="settings.behavior.whisperIntervalMinutes" class="num-input" type="number" min="1" max="720" @change="save" />
          </aicode-field>
        </template>
        <aicode-divider />
        <aicode-field label="自动入睡（分钟）">
          <input v-model.number="settings.behavior.autoSleepMinutes" class="num-input" type="number" min="0" max="600" placeholder="0 表示不自动" @change="save" />
        </aicode-field>
      </aicode-group>

      <aicode-group title="手感">
        <aicode-field label="点击后安静（秒）">
          <input v-model.number="tapQuietSec" class="num-input" type="number" min="0" max="60" @change="save" />
        </aicode-field>
      </aicode-group>
    </template>

    <template v-else-if="tab === 'voice'">
      <aicode-group title="身份">
        <aicode-field label="桌宠名字">
          <aicode-input v-model="settings.petName" placeholder="蓝毛小女仆" @blur="save" />
        </aicode-field>
        <aicode-divider />
        <aicode-field label="人设">
          <aicode-textarea v-model="settings.persona" placeholder="决定桌宠用什么口吻说话" @blur="save" />
        </aicode-field>
      </aicode-group>

      <aicode-group title="台词">
        <setting-switch
          :model-value="settings.voice.mode === 'auto'"
          title="用模型生成台词"
          subtitle="按人设生成状态反馈；关闭后只用内置语料"
          @update:model-value="toggleVoice"
        />
        <template v-if="settings.voice.mode === 'auto'">
          <aicode-divider />
          <aicode-field label="供应商">
            <aicode-select v-model="voiceDraft.providerId" :options="providerOptions" @update:model-value="onProviderChange" />
          </aicode-field>
          <aicode-divider />
          <aicode-field label="模型">
            <aicode-select v-model="voiceDraft.model" :options="modelOptions" />
          </aicode-field>
          <p v-if="voiceHint" class="hint">{{ voiceHint }}</p>
        </template>
        <div class="actions">
          <aicode-button :disabled="saving" @click="sayHello">让它说句话</aicode-button>
        </div>
      </aicode-group>

      <aicode-group title="语音（说出台词）">
        <p class="hint">
          桌宠没有文字气泡，台词一律用语音念出来。不配置语音时桌宠只会做动作，不会说话。
        </p>
        <aicode-divider />
        <template v-if="true">
          <aicode-field label="供应商">
            <aicode-select v-model="ttsDraft.providerId" :options="ttsProviderOptions" @update:model-value="onTtsProviderPick" />
          </aicode-field>
          <aicode-divider />
          <aicode-field label="模型">
            <aicode-input v-model="ttsDraft.model" placeholder="gpt-4o-mini-tts" />
          </aicode-field>
          <aicode-divider />
          <aicode-field label="音色">
            <aicode-input v-model="ttsDraft.voice" placeholder="alloy" />
          </aicode-field>
          <aicode-divider />
          <aicode-field label="API 地址（可留空）">
            <aicode-input v-model="ttsDraft.baseUrl" placeholder="https://api.openai.com/v1" />
          </aicode-field>
          <aicode-divider />
          <aicode-field label="API Key">
            <aicode-input v-model="ttsKeyInput" type="password" :placeholder="ttsHasKey ? '已保存，留空则不修改' : '填入后保存'" />
          </aicode-field>
          <div class="actions">
            <aicode-button :disabled="saving" @click="saveTts">保存语音设置</aicode-button>
            <aicode-button :disabled="busy" @click="previewTts">试听</aicode-button>
          </div>
          <p v-if="ttsHint" class="hint">{{ ttsHint }}</p>
        </template>
      </aicode-group>

      <aicode-group title="快捷操作">
        <div class="quick-actions">
          <aicode-button :disabled="busy" @click="interact('headpat')">摸摸头</aicode-button>
          <aicode-button :disabled="busy" @click="interact('feed')">喂点心</aicode-button>
          <aicode-button :disabled="busy" @click="toggleSleep">{{ state.sleeping ? '叫醒桌宠' : '哄它睡觉' }}</aicode-button>
          <aicode-button v-if="settings.pet.enabled" :disabled="busy" @click="hidePet">隐藏桌宠</aicode-button>
          <aicode-button v-else :disabled="busy" @click="showPet">显示桌宠</aicode-button>
        </div>
      </aicode-group>
    </template>

    <template v-else>
      <aicode-group title="扩充动画">
        <p class="hint">
          插件包自带 {{ coreCount }} 个核心动画，保证开箱可用。其余 {{ missingCount }} 个可按需下载到本机，
          不会同步、不占插件包体积。
        </p>
        <div class="progress-row">
          <span>已安装 {{ availableCount }} / {{ totalCount }}</span>
          <span v-if="downloading">{{ progress.done }} / {{ progress.total }}</span>
        </div>
        <div v-if="downloading" class="progress-bar">
          <span :style="{ width: progressPercent + '%' }"></span>
        </div>
        <div class="actions">
          <aicode-button variant="primary" :disabled="downloading || missingCount === 0" @click="downloadAssets">
            {{ missingCount === 0 ? '已全部安装' : downloading ? '下载中…' : '下载全部动画' }}
          </aicode-button>
          <aicode-button v-if="downloading" :disabled="busy" @click="cancelDownload">取消</aicode-button>
        </div>
        <p v-if="assetHint" class="hint">{{ assetHint }}</p>
        <aicode-divider />
        <aicode-field label="下载源">
          <aicode-select v-model="settings.assetSource.provider" :options="assetSources" @update:model-value="save" />
        </aicode-field>
        <template v-if="settings.assetSource.provider === 'custom'">
          <aicode-divider />
          <aicode-field label="自建地址">
            <aicode-input v-model="settings.assetSource.baseUrl" placeholder="https://example.com/pet-assets" @blur="save" />
          </aicode-field>
        </template>
      </aicode-group>

      <aicode-group title="动画清单">
        <div v-for="group in animationGroups" :key="group.cat" class="anim-group">
          <div class="anim-title">{{ group.label }}（{{ group.items.length }}）</div>
          <div class="anim-list">
            <button
              v-for="item in group.items"
              :key="item.name"
              type="button"
              class="anim-chip"
              :class="{ off: item.disabled, core: item.core, missing: !item.available }"
              :title="item.coresHint"
              @click="toggleAnimation(item.name)"
            >
              {{ item.name }}
            </button>
          </div>
        </div>
        <p class="hint">点击可禁用某个动画；灰色空心表示尚未下载。</p>
      </aicode-group>

      <aicode-group title="维护">
        <div class="quick-actions">
          <aicode-button :disabled="busy" @click="reset">恢复默认设置</aicode-button>
          <aicode-button :disabled="busy || !settings.pet.enabled" @click="hidePet">关闭浮层</aicode-button>
        </div>
        <aicode-divider />
        <aicode-info-row label="插件数据" :value="dataDir || '加载中…'" />
      </aicode-group>
    </template>

    <div class="footer-actions">
      <aicode-button variant="primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存设置' }}</aicode-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, onMounted, ref, resolveComponent } from 'vue';
import type { AicodePageContext } from '@jieapi/plugin-sdk/page';
import {
  DEFAULT_SETTINGS,
  INSET_MAX,
  INSET_MIN,
  MOOD_DEFAULT,
  SIZE_MAX,
  SIZE_MIN,
  normalizeSettings,
  type PetSettings
} from '../core/settings';

const SettingSwitch = defineComponent({
  props: { title: String, subtitle: String, modelValue: Boolean },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const Switch = resolveComponent('AicodeSwitch');
    return () =>
      h('div', { class: 'setting-line' }, [
        h('span', { class: 'setting-text' }, [
          h('span', { class: 'setting-title' }, props.title ?? ''),
          props.subtitle ? h('span', { class: 'setting-subtitle' }, props.subtitle) : null
        ]),
        h(Switch, {
          modelValue: props.modelValue,
          'onUpdate:modelValue': (value: boolean) => emit('update:modelValue', value)
        })
      ]);
  }
});

interface PetStateView {
  sleeping: boolean;
  mood: number;
}

interface StateResult {
  settings?: PetSettings;
  state?: PetStateView;
  launchError?: string | null;
  overlayOpen?: boolean;
  assets?: string[];
}

interface VoiceModel {
  id: string;
  displayName: string;
}

interface VoiceOptionsResult {
  providers?: Array<{ id: string; name: string; models: VoiceModel[] }>;
  error?: string | null;
}

const tab = ref('look');
const tabs = [
  { label: '外观', value: 'look' },
  { label: '行为', value: 'behavior' },
  { label: '台词', value: 'voice' },
  { label: '动画', value: 'assets' }
];

const settings = ref<PetSettings>(normalizeSettings(DEFAULT_SETTINGS));
const state = ref<PetStateView>({ sleeping: false, mood: MOOD_DEFAULT });
const installed = ref<string[]>([]);
const catalogCount = ref(0);
const coreCount = ref(0);
const dataDir = ref('');
const version = ref('unknown');

const saving = ref(false);
const busy = ref(false);
const status = ref('');
const assetHint = ref('');

const downloading = ref(false);
const progress = ref({ total: 0, done: 0, ok: 0, failed: 0, current: '' });

const voiceDraft = ref({ providerId: '', model: '' });
const voiceHint = ref('');
const voiceProviders = ref<VoiceOptionsResult['providers']>([]);

const ttsHasKey = ref(false);
const ttsKeyInput = ref('');
const ttsHint = ref('');
const ttsDraft = ref({
  provider: 'openai' as 'none' | 'openai' | 'gemini',
  providerId: '',
  baseUrl: '',
  model: '',
  voice: '',
  hasKey: false,
  speed: 1
});
const ttsProviderOptions = [
  { label: '不启用', value: 'none' },
  { label: 'OpenAI 兼容', value: 'openai' },
  { label: 'Gemini', value: 'gemini' }
];

const assetSources = [
  { label: '官方 Release', value: 'auto' },
  { label: '自建镜像', value: 'custom' }
];

const idleMinSec = computed({
  get: () => Math.round(settings.value.behavior.idleMinMs / 1000),
  set: (value: number) => {
    const seconds = Math.max(2, Math.min(600, Number(value) || 18));
    settings.value.behavior.idleMinMs = seconds * 1000;
    if (settings.value.behavior.idleMaxMs < settings.value.behavior.idleMinMs) {
      settings.value.behavior.idleMaxMs = settings.value.behavior.idleMinMs;
    }
  }
});

const idleMaxSec = computed({
  get: () => Math.round(settings.value.behavior.idleMaxMs / 1000),
  set: (value: number) => {
    const seconds = Math.max(2, Math.min(900, Number(value) || 45));
    settings.value.behavior.idleMaxMs = Math.max(seconds * 1000, settings.value.behavior.idleMinMs);
  }
});

const tapQuietSec = computed({
  get: () => Math.round(settings.value.behavior.tapQuietMs / 1000),
  set: (value: number) => {
    settings.value.behavior.tapQuietMs = Math.max(0, Math.min(60, Number(value) || 0)) * 1000;
  }
});

const overlayText = computed(() => {
  if (settings.value.pet.enabled === false) return '已关闭';
  return status.value || '运行中';
});

const providerOptions = computed(() => [
  { label: '自动选择', value: '' },
  ...(voiceProviders.value ?? []).map((item) => ({ label: item.name, value: item.id }))
]);

const modelOptions = computed(() => {
  const provider = (voiceProviders.value ?? []).find((item) => item.id === voiceDraft.value.providerId);
  const models = provider?.models ?? [];
  return models.length === 0
    ? [{ label: '使用默认模型', value: '' }]
    : [{ label: '使用默认模型', value: '' }, ...models.map((m) => ({ label: m.displayName || m.id, value: m.id }))];
});

const availableCount = computed(() => installed.value.length);
const totalCount = computed(() => catalogCount.value);
const missingCount = computed(() => Math.max(0, catalogCount.value - installed.value.length));
const progressPercent = computed(() =>
  progress.value.total === 0 ? 0 : Math.round((progress.value.done / progress.value.total) * 100)
);

interface AnimationRow {
  name: string;
  cat: string;
  core: boolean;
  noMirror: boolean;
  available: boolean;
  disabled: boolean;
  coresHint: string;
}

const animationRows = ref<AnimationRow[]>([]);

const CATEGORY_LABELS: Record<string, string> = {
  idle: '待机',
  turn: '转向',
  drag: '拖拽',
  click: '点击回应',
  move: '移动',
  random: '随机动作'
};

const animationGroups = computed(() => {
  const groups = new Map<string, AnimationRow[]>();
  for (const row of animationRows.value) {
    if (!groups.has(row.cat)) groups.set(row.cat, []);
    groups.get(row.cat)!.push(row);
  }
  return [...groups.entries()].map(([cat, items]) => ({
    cat,
    label: CATEGORY_LABELS[cat] ?? cat,
    items
  }));
});

async function load(): Promise<void> {
  try {
    const context = await aicode.context();
    dataDir.value = typeof context === 'object' && context && 'dataDir' in context ? String((context as AicodePageContext).dataDir) : '';
    version.value = String((context as AicodePageContext).version ?? '');
  } catch {
    version.value = '';
  }
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.state');
    settings.value = normalizeSettings(result?.settings ?? DEFAULT_SETTINGS);
    state.value = {
      sleeping: result?.state?.sleeping === true,
      mood: typeof result?.state?.mood === 'number' ? result.state.mood : MOOD_DEFAULT
    };
    installed.value = Array.isArray(result?.assets) ? result.assets : [];
    status.value = result?.overlayOpen ? '运行中' : result?.launchError ? '未显示（' + result.launchError + '）' : '未显示';
  } catch (error) {
    status.value = '读取失败：' + (error as Error).message;
  }
  await Promise.all([loadVoiceOptions(), loadAnimations(), loadAssets()]);
  syncVoiceDraft();
}

async function loadVoiceOptions(): Promise<void> {
  try {
    const result = await aicode.invoke<VoiceOptionsResult>('ui.voice.options');
    voiceProviders.value = result?.providers ?? [];
    voiceHint.value = result?.error ? String(result.error) : '';
  } catch (error) {
    voiceHint.value = '读取供应商失败：' + (error as Error).message;
  }
}

async function loadAnimations(): Promise<void> {
  try {
    const result = await aicode.invoke<{
      items?: Array<{ name: string; cat: string; core: boolean; noMirror: boolean; available: boolean }>;
    }>('ui.pet.animations');
    const items = result?.items ?? [];
    catalogCount.value = items.length;
    coreCount.value = items.filter((item) => item.core).length;
    const disabled = new Set(settings.value.behavior.disabledAnimations);
    animationRows.value = items.map((item) => ({
      name: item.name,
      cat: item.cat,
      core: item.core,
      noMirror: item.noMirror,
      available: item.available,
      disabled: disabled.has(item.name),
      coresHint: item.core ? '随插件包分发' : item.available ? '已下载' : '未下载'
    }));
  } catch {
    animationRows.value = [];
  }
}

async function loadAssets(): Promise<void> {
  try {
    const result = await aicode.invoke<{ running?: boolean; progress?: typeof progress.value }>('ui.assets.status');
    downloading.value = result?.running === true;
    if (result?.progress) progress.value = result.progress;
  } catch {
    // 素材状态读不到不影响其它设置。
  }
}

function syncVoiceDraft(): void {
  voiceDraft.value = {
    providerId: settings.value.voice.providerId,
    model: settings.value.voice.model
  };
  ttsDraft.value = { ...settings.value.voice.tts, provider: settings.value.voice.tts.provider };
  ttsHasKey.value = settings.value.voice.tts.hasKey;
}

function onProviderChange(): void {
  const provider = (voiceProviders.value ?? []).find((item) => item.id === voiceDraft.value.providerId);
  voiceDraft.value.model = provider?.models[0]?.id ?? '';
  settings.value.voice = {
    ...settings.value.voice,
    providerId: voiceDraft.value.providerId,
    model: voiceDraft.value.model
  };
  void save();
}

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.settings.save', { settings: settings.value });
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    status.value = result?.overlayOpen ? '运行中' : '未显示';
    installed.value = Array.isArray(result?.assets) ? result.assets : installed.value;
    await loadAnimations();
  } catch (error) {
    status.value = '保存失败：' + (error as Error).message;
  } finally {
    saving.value = false;
  }
}

function toggleVoice(enabled: boolean): void {
  settings.value.voice = { ...settings.value.voice, mode: enabled ? 'auto' : 'canned' };
  void save();
}

function onTtsProviderPick(value: string): void {
  const provider = value === 'none' ? 'none' : value === 'gemini' ? 'gemini' : 'openai';
  ttsDraft.value.provider = provider;
}

async function saveTts(): Promise<void> {
  busy.value = true;
  ttsHint.value = '';
  try {
    if (ttsKeyInput.value.trim()) {
      const keyResult = await aicode.invoke<{ hasKey?: boolean }>('ui.tts.saveKey', {
        apiKey: ttsKeyInput.value.trim()
      });
      ttsHasKey.value = keyResult?.hasKey === true;
      ttsKeyInput.value = '';
    }
    settings.value.voice = {
      ...settings.value.voice,
      tts: {
        ...settings.value.voice.tts,
        provider: ttsDraft.value.provider,
        providerId: ttsDraft.value.providerId,
        baseUrl: ttsDraft.value.baseUrl.trim(),
        model: ttsDraft.value.model.trim(),
        voice: ttsDraft.value.voice.trim(),
        hasKey: ttsHasKey.value,
        speed: ttsDraft.value.speed
      }
    };
    await save();
    ttsHint.value = '已保存';
  } catch (error) {
    ttsHint.value = '保存失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function previewTts(): Promise<void> {
  busy.value = true;
  ttsHint.value = '正在合成…';
  try {
    const result = await aicode.invoke<{ ok?: boolean; reason?: string }>('ui.tts.preview');
    ttsHint.value = result?.ok ? '已发送到桌宠播放' : result?.reason || '试听失败';
  } catch (error) {
    ttsHint.value = '试听失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function sayHello(): Promise<void> {
  busy.value = true;
  try {
    await aicode.invoke('ui.pet.say');
  } catch (error) {
    status.value = '说话失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function interact(kind: 'headpat' | 'feed'): Promise<void> {
  busy.value = true;
  try {
    await aicode.invoke('ui.pet.interact', { kind });
  } finally {
    busy.value = false;
  }
}

async function toggleSleep(): Promise<void> {
  busy.value = true;
  try {
    await aicode.invoke('tools.sleep', { action: 'toggle' });
    state.value = { ...state.value, sleeping: !state.value.sleeping };
  } finally {
    busy.value = false;
  }
}

async function hidePet(): Promise<void> {
  busy.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.hide');
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    status.value = '未显示';
  } finally {
    busy.value = false;
  }
}

async function showPet(): Promise<void> {
  busy.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.show');
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    status.value = result?.overlayOpen ? '运行中' : '未显示';
  } finally {
    busy.value = false;
  }
}

async function downloadAssets(): Promise<void> {
  downloading.value = true;
  assetHint.value = '';
  try {
    const result = await aicode.invoke<{ ok?: boolean; started?: boolean; message?: string }>('ui.assets.download');
    if (result?.message) assetHint.value = result.message;
    // 下载在后台跑，这里轮询进度；取消按钮因此随时可点。
    await watchDownload();
    await loadAnimations();
  } catch (error) {
    assetHint.value = '下载失败：' + (error as Error).message;
  } finally {
    downloading.value = false;
    downloadWatchTimer = null;
  }
}

let downloadWatchTimer: ReturnType<typeof setInterval> | null = null;

/** 轮询后台下载状态，直到结束。 */
function watchDownload(): Promise<void> {
  return new Promise((resolve) => {
    const tick = async (): Promise<void> => {
      await loadAssets();
      if (!downloading.value) {
        if (downloadWatchTimer) clearInterval(downloadWatchTimer);
        downloadWatchTimer = null;
        assetHint.value = assetHint.value || '下载已结束';
        resolve();
      }
    };
    if (downloadWatchTimer) clearInterval(downloadWatchTimer);
    downloadWatchTimer = setInterval(() => void tick(), 700);
    void tick();
  });
}

async function cancelDownload(): Promise<void> {
  assetHint.value = '正在取消…';
  // 先把按钮状态切掉，给用户即时反馈；后台真正停下后再刷新一次。
  downloading.value = false;
  if (downloadWatchTimer) {
    clearInterval(downloadWatchTimer);
    downloadWatchTimer = null;
  }
  try {
    const result = await aicode.invoke<{ ok?: boolean; message?: string }>('ui.assets.cancel');
    assetHint.value = result?.message || '已取消，已下载的部分会保留';
  } catch (error) {
    assetHint.value = '取消失败：' + (error as Error).message;
  }
  await loadAssets();
  await loadAnimations();
}

function toggleAnimation(name: string): void {
  const list = new Set(settings.value.behavior.disabledAnimations);
  if (list.has(name)) list.delete(name);
  else list.add(name);
  settings.value.behavior = { ...settings.value.behavior, disabledAnimations: [...list] };
  const row = animationRows.value.find((item) => item.name === name);
  if (row) row.disabled = !row.disabled;
  void save();
}

/** 显示面积变化：清掉尺寸缓存并按新面积重排窗口。 */
async function saveArea(): Promise<void> {
  await save();
}

const INSET_DIRS = [
  { key: 'top', label: '上边留白' },
  { key: 'bottom', label: '下边留白' },
  { key: 'left', label: '左边留白' },
  { key: 'right', label: '右边留白' }
] as const;

async function reset(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.settings.reset');
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    syncVoiceDraft();
    await loadAnimations();
    status.value = result?.overlayOpen ? '运行中' : '未显示';
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<style>
html,
body {
  margin: 0;
  background: var(--aicode-background);
}

.setting-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
}

.setting-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.setting-title {
  font-size: 14px;
  color: var(--aicode-on-surface);
}

.setting-subtitle {
  font-size: 12px;
  color: var(--aicode-on-surface-variant);
}

.slider-row {
  padding: 8px 0;
}

.slider-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 14px;
}

.slider-head .value {
  color: var(--aicode-primary);
}

input[type='range'] {
  width: 100%;
}

.hint {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--aicode-on-surface-variant);
}

.dual-input {
  display: flex;
  align-items: center;
  gap: 8px;
}

.num-input {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--aicode-outline-variant);
  border-radius: 8px;
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  font: inherit;
}

.dual-input .num-input {
  width: 96px;
}

.dual-input .dash {
  color: var(--aicode-on-surface-variant);
}

.actions,
.quick-actions,
.footer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
}

.footer-actions {
  padding: 16px 0 8px;
}

.progress-row {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--aicode-on-surface-variant);
  margin: 8px 0 4px;
}

.progress-bar {
  height: 6px;
  border-radius: 3px;
  background: var(--aicode-surface-variant);
  overflow: hidden;
}

.progress-bar span {
  display: block;
  height: 100%;
  background: var(--aicode-primary);
  transition: width 200ms ease;
}

.anim-group {
  padding: 8px 0;
}

.anim-title {
  font-size: 12px;
  color: var(--aicode-on-surface-variant);
  margin-bottom: 6px;
}

.anim-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.anim-chip {
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid var(--aicode-outline-variant);
  background: var(--aicode-surface);
  color: var(--aicode-on-surface);
  font-size: 11px;
  line-height: 1.2;
  cursor: pointer;
}

.anim-chip.core {
  border-color: var(--aicode-primary);
}

.anim-chip.off {
  opacity: 0.4;
  text-decoration: line-through;
}

.anim-chip.missing {
  border-style: dashed;
  color: var(--aicode-on-surface-variant);
}
</style>
