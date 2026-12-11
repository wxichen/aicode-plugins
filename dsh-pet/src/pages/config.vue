<template>
  <div class="settings-page">
    <header class="sp-header">
      <div>
        <h1>桌宠设置</h1>
        <p class="sp-sub">{{ subtitle }}</p>
      </div>
      <span class="sp-badge" :class="statusKind">{{ statusText }}</span>
    </header>

    <div class="sp-tabs">
      <button
        v-for="item in tabs"
        :key="item.value"
        class="sp-tab"
        :class="{ active: tab === item.value }"
        @click="tab = item.value"
      >{{ item.label }}</button>
    </div>

    <p v-if="voiceMissingHint" class="sp-warn">
      {{ voiceMissingHint }}
      <button class="sp-link" @click="tab = 'voice'">去配置语音</button>
    </p>

    <div class="sp-grid">
      <div class="sp-card">
        <span class="sp-k">动作</span>
        <span class="sp-v">{{ availableCount }} / {{ totalCount }}</span>
      </div>
      <div class="sp-card">
        <span class="sp-k">心情</span>
        <span class="sp-v">{{ state.mood }} / 100</span>
      </div>
      <div class="sp-card">
        <span class="sp-k">语音</span>
        <span class="sp-v">{{ ttsReady ? '已配置' : '未配置' }}</span>
      </div>
    </div>

    <TabLook
      v-if="tab === 'look'"
      :settings="settings"
      :overlay-text="overlayText"
      :mood="state.mood"
      @save="save"
      @save-area="saveArea"
    />

    <TabBehavior
      v-else-if="tab === 'behavior'"
      :settings="settings"
      @save="save"
      @preview-work-status="previewWorkStatus"
      @settle-preview="settleWorkStatusPreview"
      @end-preview="endWorkStatusPreview"
    />

    <TabVoice
      v-else-if="tab === 'voice'"
      :settings="settings"
      :provider-options="providerOptions"
      :model-options="modelOptions"
      :tts-provider-options="ttsProviderOptions"
      :tts-draft="ttsDraft"
      :tts-key-input="ttsKeyInput"
      :tts-has-key="ttsHasKey"
      :voice-hint="voiceHint"
      :tts-hint="ttsHint"
      :saving="saving"
      :busy="busy"
      :sleeping="state.sleeping"
      @save="save"
      @toggle-voice="toggleVoice"
      @pick-provider="onProviderChange"
      @pick-model="onModelChange"
      @save-tts="saveTts"
      @preview-tts="previewTts"
      @say-hello="sayHello"
      @interact="interact"
      @toggle-sleep="toggleSleep"
      @hide="hidePet"
      @show="showPet"
      @update:tts-key-input="onTtsKeyInput"
    />

    <TabAssets
      v-else
      :settings="settings"
      :downloading="downloading"
      :progress="progress"
      :asset-hint="assetHint"
      :core-count="coreCount"
      :available-count="availableCount"
      :total-count="totalCount"
      :missing-count="missingCount"
      :progress-percent="progressPercent"
      :groups="animationGroups"
      :asset-sources="assetSources"
      :data-dir="dataDir"
      :busy="busy"
      @download="downloadAssets"
      @cancel="cancelDownload"
      @save="save"
      @toggle-animation="toggleAnimation"
      @reset="reset"
      @hide="hidePet"
    />

    <div class="sp-actions">
      <button class="sp-btn primary" :disabled="saving" @click="save">
        {{ saving ? '保存中…' : '保存设置' }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 设置页外壳。
 *
 * 只负责：页签切换、加载一次全量状态、把保存/下载等动作转给进程。
 * 各页签拆成独立组件（ui/tab-*.vue），互不影响，也避免单个文件膨胀到难以维护。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { AicodePageContext } from '@jieapi/plugin-sdk/page';
import {
  DEFAULT_SETTINGS,
  MOOD_DEFAULT,
  normalizeSettings,
  voiceOutputReady,
  type PetSettings
} from '../core/settings';
import TabLook from './ui/tab-look.vue';
import TabBehavior, { type WorkStatusPreview } from './ui/tab-behavior.vue';
import TabVoice, { type ProviderOption, type TtsDraft } from './ui/tab-voice.vue';
import TabAssets, { type AnimationGroup, type AssetProgress, type AnimationRow } from './ui/tab-assets.vue';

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

const version = ref('');
const dataDir = ref('');
const settings = ref<PetSettings>(normalizeSettings(DEFAULT_SETTINGS));
const state = ref<PetStateView>({ sleeping: false, mood: MOOD_DEFAULT });
const installed = ref<string[]>([]);
const catalogCount = ref(0);
const coreCount = ref(0);
const status = ref('');

const saving = ref(false);
const busy = ref(false);
const assetHint = ref('');
const downloading = ref(false);
const progress = ref<AssetProgress>({ total: 0, done: 0, ok: 0, failed: 0, current: '' });

const voiceDraft = ref({ providerId: '', model: '' });
const voiceHint = ref('');
const voiceProviders = ref<VoiceOptionsResult['providers']>([]);

const ttsHasKey = ref(false);
const ttsKeyInput = ref('');
const ttsHint = ref('');
const ttsDraft = ref<TtsDraft>({
  provider: 'none',
  providerId: '',
  baseUrl: '',
  model: '',
  voice: '',
  hasKey: false,
  speed: 1,
  mcpTool: '',
  mcpVoice: ''
});
const ttsProviderOptions: Array<ProviderOption & { hint: string }> = [
  { label: '不启用', value: 'none', hint: '只做动作，不说话' },
  { label: 'OpenAI 兼容', value: 'openai', hint: '官方接口地址，用官方 Key' },
  { label: 'Gemini', value: 'gemini', hint: 'Google 的语音合成' },
  { label: '自定义服务', value: 'custom', hint: '自建或其他兼容站点，地址与 Key 自己填' },
  { label: 'MCP 语音工具', value: 'mcp', hint: '调用已连接的 MCP 工具合成' }
];

const assetSources = [
  { label: '官方 Release', value: 'auto' },
  { label: '自建镜像', value: 'custom' }
];

const animationRows = ref<AnimationRow[]>([]);

const CATEGORY_LABELS: Record<string, string> = {
  idle: '待机',
  turn: '转向',
  drag: '拖拽',
  click: '点击回应',
  move: '移动',
  random: '随机动作'
};

const animationGroups = computed<AnimationGroup[]>(() => {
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

const availableCount = computed(() => coreCount.value + installed.value.length);
const totalCount = computed(() => catalogCount.value);
const missingCount = computed(() => Math.max(0, totalCount.value - availableCount.value));
const progressPercent = computed(() =>
  progress.value.total === 0 ? 0 : Math.round((progress.value.done / progress.value.total) * 100)
);

const overlayText = computed(() => {
  if (settings.value.pet.enabled === false) return '已关闭';
  return status.value || '运行中';
});

const statusText = computed(() => {
  if (settings.value.pet.enabled === false) return '已关闭';
  if (status.value.startsWith('未显示')) return '未显示';
  return '运行中';
});

const statusKind = computed(() => {
  if (settings.value.pet.enabled === false) return '';
  return status.value.startsWith('未显示') ? 'busy' : 'ok';
});

const subtitle = computed(() => (version.value ? `v${version.value}` : '外观、行为、台词与角色'));

const ttsReady = computed(() => voiceOutputReady(settings.value));

/**
 * 台词与碎碎念都没有文字气泡可用了，语音是唯一出口。
 *
 * 这里的提示跟着它俩走：只要某项开着而语音没配，就明确告诉使用者
 * 「开了也不会说话」，否则他们会以为功能坏了。
 */
const voiceMissingHint = computed(() => {
  if (voiceOutputReady(settings.value)) return '';
  const wantsVoice = settings.value.voice.mode === 'auto' || settings.value.behavior.idleWhisper;
  if (!wantsVoice) return '';
  return '已开启依赖台词的选项（模型台词 / 碎碎念），但还没配置语音。桌宠没有文字气泡，这些内容不会显出来。';
});

const providerOptions = computed<ProviderOption[]>(() => [
  { label: '自动选择', value: '' },
  ...(voiceProviders.value ?? []).map((item) => ({ label: item.name, value: item.id }))
]);

const modelOptions = computed<ProviderOption[]>(() => {
  const provider = (voiceProviders.value ?? []).find((item) => item.id === voiceDraft.value.providerId);
  const models = provider?.models ?? [];
  return models.length === 0
    ? [{ label: '使用默认模型', value: '' }]
    : [
        { label: '使用默认模型', value: '' },
        ...models.map((m) => ({ label: m.displayName || m.id, value: m.id }))
      ];
});

async function load(): Promise<void> {
  try {
    const context = await aicode.context();
    dataDir.value =
      typeof context === 'object' && context && 'dataDir' in context
        ? String((context as AicodePageContext).dataDir)
        : '';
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
    status.value = result?.overlayOpen
      ? '运行中'
      : result?.launchError
        ? '未显示（' + result.launchError + '）'
        : '未显示';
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
    const items = Array.isArray(result?.items) ? result.items : [];
    const disabled = new Set(settings.value.behavior.disabledAnimations);
    const installedSet = new Set(installed.value);
    animationRows.value = items.map((item) => ({
      name: item.name,
      cat: item.cat,
      core: item.core === true,
      noMirror: item.noMirror === true,
      available: item.core === true || installedSet.has(item.name),
      disabled: disabled.has(item.name),
      coresHint: item.core ? '随插件包分发' : item.available ? '已下载' : '尚未下载'
    }));
    catalogCount.value = items.length;
    coreCount.value = items.filter((item) => item.core).length;
  } catch {
    // 动画清单读不到不影响其它设置。
  }
}

async function loadAssets(): Promise<void> {
  try {
    const result = await aicode.invoke<{ names?: string[] }>('ui.assets.downloaded');
    installed.value = Array.isArray(result?.names) ? result.names : installed.value;
    const statusResult = await aicode.invoke<{ running?: boolean; progress?: AssetProgress }>('ui.assets.status');
    downloading.value = statusResult?.running === true;
    if (statusResult?.progress) progress.value = statusResult.progress;
  } catch {
    // 素材状态读不到不影响其它设置。
  }
}

function syncVoiceDraft(): void {
  voiceDraft.value = {
    providerId: settings.value.voice.providerId,
    model: settings.value.voice.model
  };
  ttsDraft.value = { ...settings.value.voice.tts };
  ttsHasKey.value = settings.value.voice.tts.hasKey;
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

async function saveArea(): Promise<void> {
  await save();
}

/**
 * 工作状态文字的实时预览。
 *
 * 拖滑块时连续触发，每帧都调会把通道塞满；这里只保留最新一个值，
 * 16ms 内的后续调用直接覆盖。预览不落盘，也不改进程内存里的设置。
 */
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPreview: WorkStatusPreview | null = null;

function previewWorkStatus(payload: WorkStatusPreview): void {
  pendingPreview = payload;
  if (previewTimer) return;
  previewTimer = setTimeout(() => {
    previewTimer = null;
    const next = pendingPreview;
    pendingPreview = null;
    if (!next) return;
    void aicode
      .invoke('ui.workstatus.preview', { ...next })
      .catch(() => {
        // 浮层未打开时预览不可用，不影响保存。
      });
  }, 16);
}

function endWorkStatusPreview(): void {
  pendingPreview = null;
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  if (previewLingerTimer) {
    clearTimeout(previewLingerTimer);
    previewLingerTimer = null;
  }
  void aicode.invoke('ui.workstatus.previewEnd').catch(() => {});
}

/**
 * 松手后的收尾：**不要**立刻关掉预览。
 *
 * 拖动结束的一瞬就抹掉文字，人来不及看清自己刚调到了哪，
 * 尤其滑块只在 0–130 之间挪几个点时更难确认。
 * 这里只保存，预览保留几秒再自动关闭；切页或离开页面时立即关闭。
 */
function settleWorkStatusPreview(): void {
  // 清掉还未发出的预览：否则保存后它会把预览状态重新点亮，
  // 表现为“松手很久了示例还在”。
  pendingPreview = null;
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  void aicode.invoke('ui.settings.save', { settings: settings.value }).catch(() => {});
  if (previewLingerTimer) clearTimeout(previewLingerTimer);
  previewLingerTimer = setTimeout(() => {
    previewLingerTimer = null;
    endWorkStatusPreview();
  }, PREVIEW_LINGER_MS);
}

/** 松手后预览保留的时长。 */
const PREVIEW_LINGER_MS = 4000;
let previewLingerTimer: ReturnType<typeof setTimeout> | null = null;

function toggleVoice(enabled: boolean): void {
  settings.value.voice = { ...settings.value.voice, mode: enabled ? 'auto' : 'canned' };
  void save();
}

function onProviderChange(value: string): void {
  const provider = (voiceProviders.value ?? []).find((item) => item.id === value);
  voiceDraft.value = { providerId: value, model: provider?.models[0]?.id ?? '' };
  settings.value.voice = {
    ...settings.value.voice,
    providerId: voiceDraft.value.providerId,
    model: voiceDraft.value.model
  };
  void save();
}

function onModelChange(value: string): void {
  voiceDraft.value = { ...voiceDraft.value, model: value };
  settings.value.voice = { ...settings.value.voice, model: value };
  void save();
}

/** 密钥输入不直接写设置，等「保存语音设置」时再一起提交。 */
function onTtsKeyInput(value: string): void {
  ttsKeyInput.value = value;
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
        speed: ttsDraft.value.speed,
        mcpTool: ttsDraft.value.mcpTool.trim(),
        mcpVoice: ttsDraft.value.mcpVoice.trim()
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
  assetHint.value = '正在开始下载…';
  try {
    await aicode.invoke('ui.assets.download');
    await watchDownload();
  } catch (error) {
    assetHint.value = '下载失败：' + (error as Error).message;
    downloading.value = false;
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

// 页面关闭时立刻收回预览：常驻示例会把浮层一直占着。
onBeforeUnmount(() => {
  endWorkStatusPreview();
});
</script>

<style>
@import './settings-ui.css';

html,
body {
  margin: 0;
  background: var(--aicode-bg, #fafafa);
}

body {
  color: var(--aicode-on-surface, #1b1b1f);
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: calc(14px * var(--aicode-font-scale, 1));
  line-height: 1.5;
}

#app {
  width: 100%;
}
</style>
