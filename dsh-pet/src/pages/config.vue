<template>
  <div
    class="settings-page"
    :inert="resetting"
    @pointerdown.passive="startPress"
    @pointerup="endPress"
    @pointercancel="endPress"
    @lostpointercapture="endPress"
  >
    <header class="sp-header">
      <svg class="sp-mark" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <ellipse cx="8.8" cy="5.7" rx="1.9" ry="2.6" transform="rotate(-12 8.8 5.7)" />
        <ellipse cx="15.2" cy="5.7" rx="1.9" ry="2.6" transform="rotate(12 15.2 5.7)" />
        <ellipse cx="4.3" cy="10.7" rx="1.8" ry="2.3" transform="rotate(-25 4.3 10.7)" />
        <ellipse cx="19.7" cy="10.7" rx="1.8" ry="2.3" transform="rotate(25 19.7 10.7)" />
        <path d="M12 11c-2.3 0-3.3 2.3-5.1 4.2C4 18.3 6.3 22 9.7 20.6a6.1 6.1 0 0 1 4.6 0c3.4 1.4 5.7-2.3 2.8-5.4C15.3 13.3 14.3 11 12 11Z" />
      </svg>
      <div class="sp-header-copy">
        <h1>桌宠设置</h1>
        <p class="sp-sub">{{ subtitle }}</p>
      </div>
      <span class="sp-badge" :class="statusKind" role="status">{{ statusText }}</span>
    </header>

    <p v-if="statusKind === 'error'" class="sp-warn" role="alert">
      {{ status }}
      <button v-if="status.startsWith('保存失败：')" class="sp-link" @click="save">重试</button>
    </p>
    <p v-if="!settingsReady" class="sp-warn sp-gate" role="status">
      <span v-if="loadingSettings">正在读取设置…</span>
      <span v-else-if="status">尚未读到已保存的设置，修改已停用。</span>
      <span v-else>读取较慢，可继续等待或重新读取。</span>
      <button v-if="!loadingSettings" class="sp-link" @click="load">重新读取</button>
    </p>

    <div class="sp-body" :inert="!settingsReady">
      <section class="sp-block pet-home">
        <div class="pet-profile">
          <ClipPreview v-if="settingsReady && (!settings.roles.slots[0].startsWith('local-')||roleList.some(r=>r.id===settings.roles.slots[0]))" :role-id="settings.roles.slots[0]" :still="state.sleeping" :key="String(state.sleeping)" />
          <div><strong>{{ primaryName }}</strong>
            <p>{{ !settings.pet.enabled || temporarilyHidden ? '已隐藏' : state.sleeping ? '睡梦中' : state.runActive ? '正在陪你工作' : '在你身边' }} · {{ ttsReady ? '语音就绪' : '未配置语音' }}</p>
            <label>心情 {{ state.mood }} <progress max="100" :value="state.mood" /></label>
            <div class="bond-level">Lv.{{ primaryLevel.level }} · {{ primaryLevel.title }}</div>
          </div>
        </div>
        <div v-if="feedback" class="sp-hint" role="status">{{ feedback }}</div>
        <div v-if="temporarilyHidden" class="sp-hint">临时隐藏到 {{ new Date(state.hiddenUntil!).toLocaleTimeString() }}</div>
        <div class="pet-shortcuts">
          <button class="sp-btn" :disabled="busy || saving || !settings.pet.enabled || temporarilyHidden || state.sleeping" @click="interact('headpat')">摸摸头</button>
          <button class="sp-btn" :disabled="busy || saving || !settings.pet.enabled || temporarilyHidden || state.sleeping" @click="interact('feed')">喂点心</button>
          <button class="sp-btn" :disabled="busy || saving || !settings.pet.enabled" @click="toggleSleep">{{ state.sleeping ? '叫醒' : '睡觉' }}</button>
          <button class="sp-btn" :disabled="busy || saving" @click="settings.pet.enabled && !temporarilyHidden ? hidePet() : showPet()">{{ settings.pet.enabled && !temporarilyHidden ? '隐藏' : '显示' }}</button>
        </div>
        <details class="bond-records" @toggle="refreshProgress">
          <summary>陪伴记录 · 亲密度 {{ primaryBond.points }}</summary>
          <article v-for="row in records" :key="row.id">
            <strong>{{ row.name }} · Lv.{{ row.level }} {{ row.title }}</strong>
            <div>{{ feeling(row) }} · 精力 {{ row.energy }} · 心情 {{ row.mood }} · 亲密度 {{ row.points }} · 距升级 {{ 30 - row.progress }}</div>
            <progress :value="row.progress" max="30" aria-label="亲密度升级进度" />
            <div class="bond-stats"><span>陪伴 {{ row.days }} 天</span><span>互动 {{ row.interactions }} 次</span><span>编程 {{ duration(row.codingMs) }}</span><span>完成 {{ row.tasks }} 个任务</span></div>
            <div v-if="row.lastTouch" class="sp-hint">上次互动 {{ new Date(row.lastTouch).toLocaleString() }} · 最常见面 {{row.hours.indexOf(Math.max(...row.hours))}} 时</div>
            <span v-for="badge in row.badges" :key="badge" class="bond-badge">{{ badge }}</span>
          </article>
          <p class="sp-hint">轻点 +1，互动 +3，完成任务 +2。每 30 点升一级。编程时长按 AI 运行时间累计，并行时段只算一次。</p>
        </details>
      </section>

    <div class="sp-finder">
      <input type="search" v-model="query" aria-label="搜索设置" placeholder="搜索设置、功能或关键词" class="sp-input">
      <button @click="toggleStar">{{settings.studio.favorites.includes(tab)?'取消收藏':'收藏本页'}}</button>
      <button @click="settings.studio.compact=!settings.studio.compact; save()">{{settings.studio.compact?'全部分类':'简洁模式'}}</button>
      <div class="matches" v-if="query.trim()"><button v-for="hit in hits" :key="hit[1]" @click="locate(hit)">{{hit[1]}}</button><span v-if="!hits.length">没有匹配的设置</span></div>
      <div class="matches" v-else-if="pinned.length">常用 <button v-for="it in pinned" :key="it.value" @click="tab=it.value">{{it.label}}</button></div>
    </div>
    <div class="sp-layout">
      <nav class="sp-tabs" aria-label="桌宠设置分类">
      <button
        v-for="item in shownTabs"
        :key="item.value"
        class="sp-tab"
        :class="{ active: tab === item.value }"
        :aria-pressed="tab === item.value"
        @click="tab = item.value"
      >{{ item.label }}</button>
      </nav>

      <main class="sp-content">
        <p v-if="voiceMissingHint && !['motion','text','both'].includes(settings.plus.output)" class="sp-warn">
      {{ voiceMissingHint }}
      <button class="sp-link" @click="tab = 'voice'">去配置语音</button>
    </p>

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
      :saving="saving || busy"
      :busy="busy || saving"
      @save="save"
      @toggle-voice="toggleVoice"
      @pick-provider="onProviderChange"
      @pick-model="onModelChange"
      @save-tts="saveTts"
      @preview-tts="previewTts"
      @say-hello="sayHello"
      @update:tts-key-input="onTtsKeyInput"
    />

    <TabRoles
      v-else-if="tab === 'roles'"
      :settings="settings"
      :roles="roleList"
      :downloading="downloading"
      :active-role="activeRole"
      :role-queue="roleQueue"
      :progress="progress"
      :busy="busy || saving"
      :role-hint="roleHint"
      :previewing="previewing"
      @save="save"
      @download-role="downloadRole"
      @preview-role="previewRole"
      @download-all-roles="downloadAllRoles"
      @cancel-downloads="cancelDownload"
      @remove-role="removeRole"
    />

    <TabPlus v-else-if="tab==='plus'" :settings="settings" :roles="roleList" :saving="busy||saving" @save="save" @refresh="loadRoles" />
    <TabReport v-else-if="tab==='report'" />
    <TabStudio v-else-if="['smart','editor','advanced'].includes(tab)" :key="tab" :page="tab" :settings="settings" :providers="voiceProviders||[]" :roles="roleList" :clips-default="animationRows.filter(r=>r.available).map(r=>r.name)" :saving="busy||saving" @save="save" @restore="restorePrevious" />
    <TabAssets
      v-else
      :settings="settings"
      :downloading="downloading && !activeRole"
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
      :busy="busy || saving"
      @download="downloadAssets"
      @cancel="cancelDownload"
      @save="save"
      @open-animations="animationsOpen = true; refreshPetState()"
      @reset="reset"
      @hide="hidePet"
    />

        <AnimationsDrawer
          :open="animationsOpen"
          :settings="settings" :recent="recent" @save="save" @played="rememberPlay"
          :groups="animationGroups"
          :role-sets="animationsOpen ? roleAnimationSets : []"
          @close="animationsOpen = false"
          @toggle="toggleAnimation"
        />
      </main>
    </div>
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
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  DEFAULT_SETTINGS,
  MOOD_DEFAULT,
  normalizeSettings,
  voiceOutputReady,
  type PetSettings
} from '../core/settings';
import ClipPreview from './ui/clip-preview.vue';
import TabPlus from './ui/tab-plus.vue';
import TabReport from './ui/tab-report.vue';
import TabStudio from './ui/tab-studio.vue';
import {nextTick} from 'vue';
import { registerLocal } from '../framing';
import type { RoleEntry } from '../core/roles';
import { feeling } from '../core/companionship';
import { restoreBond, milestones, type Bond } from '../core/companionship';
import TabLook from './ui/tab-look.vue';
import TabBehavior, { type WorkStatusPreview } from './ui/tab-behavior.vue';
import TabVoice, { type ProviderOption, type TtsDraft } from './ui/tab-voice.vue';
import TabAssets, { type AnimationGroup, type AssetProgress, type AnimationRow } from './ui/tab-assets.vue';
import TabRoles, { type RoleSummary } from './ui/tab-roles.vue';
import AnimationsDrawer, { type RoleAnimGroupSet } from './ui/animations-drawer.vue';

interface PetStateView {
  recent?: string[];
  bonds?: Record<string,Bond>;
  hiddenUntil?: number;
  mutedUntil?: number;
  runActive?: boolean;
  sleeping: boolean;
  mood: number;
}

interface StateResult {
  ready?: boolean;
  settings?: PetSettings;
  state?: PetStateView;
  launchError?: string | null;
  overlayOpen?: boolean;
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
  { label: '角色', value: 'roles' },
  { label: '行为', value: 'behavior' },
  { label: '台词', value: 'voice' },
  { label: '动画', value: 'assets' },
  { label: '陪伴', value: 'plus' },
  { label: '智能', value: 'smart' },
  { label: '编排', value: 'editor' },
  { label: '工作', value: 'report' },
  { label: '高级', value: 'advanced' }
];
const query=ref('');
const index=[['look','显示','隐藏 置顶 开关'],['look','大小与取景','窗口 边距 预览'],['roles','角色槽位','切换 同伴 独立'],['roles','角色图鉴','下载 收藏'],['voice','语音','TTS MCP 服务 音色'],['voice','台词','模型 服务商'],['assets','动画清单','动作 权重 点播 收藏'],['assets','扩充动画','下载 镜像'],['behavior','场景与手势','单击 双击 长按'],['behavior','AI 运行联动','文字 工作状态 样式'],['behavior','空闲行为','动作 休眠'],['plus','今日协作','专注 番茄钟'],['plus','素材检查与导入','ZIP 角色包 修复'],['plus','配置备份','导出 恢复'],['plus','互动与悬浮窗','锁定 拖动 透明 贴边'],['plus','角色与聊天','聊天 性格 人设'],['plus','组合与位置','预设 轮换 排列'],['plus','台词、气泡与语音','音量 预算 自定义台词'],['smart','场景自动化','规则 定时 空闲'],['smart','工作分工与作息','睡眠 区域 团队'],['smart','智能行为','跟随 注视 休息'],['editor','动作编排','映射 偏移 倍速 缩放'],['editor','连续动作','连招 循环'],['editor','角色记忆','对话 偏好 聊天 话题 模型'],['report','工作概览','并行 进度'],['report','最近七天','日记 统计 图表 Token 周报'],['report','任务记录','历史'],['report','心情日历','成长'],['report','陪伴时间轴','成长'],['advanced','迷你窗口','胶囊 头像 圆点 气泡 滚动 失败'],['advanced','快捷菜单排序','按钮'],['advanced','性能与语音调度','省电 缓存 分辨率 音量'],['advanced','诊断与恢复','报告 备份 重启']];
const hits=computed(()=>index.filter(row=>row.join(' ').toLowerCase().includes(query.value.trim().toLowerCase())));
const pinned=computed(()=>tabs.filter(i=>settings.value.studio.favorites.includes(i.value)));
const shownTabs=computed(()=>tabs.filter(t=>!settings.value.studio.compact || ['look','roles','behavior','voice','plus',tab.value].includes(t.value)));
function toggleStar(){const f=settings.value.studio.favorites;const i=f.indexOf(tab.value);if(i<0)f.push(tab.value);else f.splice(i,1);void save();}
async function locate([target,title]:string[]){
  query.value='';tab.value=target;await nextTick();
  const main=document.querySelector('.sp-content');
  if(!main)return;
  function select(){
    const el=Array.from(main!.querySelectorAll('h2,summary')).find(h=>h.textContent?.includes(title));
    const block=el?.closest<HTMLElement>('.sp-block');
    if(!block || tab.value!==target)return false;
    if(block instanceof HTMLDetailsElement)block.open=true;
    block.scrollIntoView({block:'start'});block.classList.add('found');window.setTimeout(()=>block.classList.remove('found'),1600);
    return true;
  }
  if(!select() && target==='report'){
    const observer=new MutationObserver(()=>{if(select() || tab.value!==target)observer.disconnect();});
    observer.observe(main,{childList:true,subtree:true});window.setTimeout(()=>observer.disconnect(),5000);
  }
}
function restorePrevious(previous:PetSettings){settings.value=normalizeSettings(previous);syncVoiceDraft();void save();}

const version = ref('');
const dataDir = ref('');
const settings = ref<PetSettings>(normalizeSettings(DEFAULT_SETTINGS));
const state = ref<PetStateView>({ sleeping: false, mood: MOOD_DEFAULT });
const feedback = ref('');
const primaryBond = computed(() => state.value.bonds?.[settings.value.roles.slots[0]] ?? restoreBond({mood:state.value.mood}));
const primaryLevel = computed(() => milestones(primaryBond.value));
const records = computed(() => {
  const bonds = state.value.bonds ?? {};
  const ids = new Set([settings.value.roles.slots[0], ...Object.keys(bonds)]);
  return [...ids].filter(Boolean).map(id => {
    const b = bonds[id] ?? primaryBond.value;
    const name = id === 'default' ? settings.value.petName : roleList.value.find(r => r.id === id)?.name ?? id;
    return {id, name, ...b, ...milestones(b)};
  });
});
function duration(ms: number) {
  if (ms < 60000) return `${Math.floor(ms/1000)} 秒`;
  return `${Math.floor(ms/3600000)} 时 ${Math.floor(ms/60000)%60} 分`;
}
const temporarilyHidden = computed(() => (state.value.hiddenUntil ?? 0) > Date.now());
const downloadedCount = ref(0);
const catalogCount = ref(0);
const coreCount = ref(0);
const status = ref('');
const settingsReady = ref(false);
const loadingSettings = ref(true);
let loadSeq = 0;
let slowTimer: number | undefined;

const resetting = ref(false);
const saving = ref(false);
const busy = ref(false);
const assetHint = ref('');
const downloading = ref(false);
/** 正在下载的角色 ID；`''` 表示扩充素材包，`null` 表示空闲。 */
const activeRole = ref<string | null>(null);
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

const animationRows = shallowRef<Omit<AnimationRow, 'disabled'>[]>([]);
const animationsOpen = ref(false);
const roleList = shallowRef<RoleSummary[]>([]);
const roleHint = ref('');
const primaryName = computed(() => roleList.value.find(r => r.id === settings.value.roles.slots[0])?.name ?? settings.value.petName);
/** 排队等待下载的角色 ID 列表。 */
const roleQueue = ref<string[]>([]);

const CATEGORY_LABELS: Record<string, string> = {
  idle: '待机',
  turn: '转向',
  drag: '拖拽',
  click: '点击回应',
  move: '移动',
  random: '随机动作'
};

const animationGroups = computed<AnimationGroup[]>(() => {
  const disabled = new Set(settings.value.behavior.disabledAnimations);
  const groups = new Map<string, AnimationRow[]>();
  for (const row of animationRows.value) {
    if (!groups.has(row.cat)) groups.set(row.cat, []);
    groups.get(row.cat)!.push({ ...row, disabled: disabled.has(row.name) });
  }
  return [...groups.entries()].map(([cat, items]) => ({
    cat,
    label: CATEGORY_LABELS[cat] ?? cat,
    items
  }));
});

/**
 * 全部角色的动画清单：按角色分组，方便在抽屉里切换角色看各自的动画。
 * 未下载的角色也能看清单（标成不可用），以便用户知道值不值得下载。
 */
const roleAnimationSets = computed<RoleAnimGroupSet[]>(() => {
  const disabled = new Set(settings.value.behavior.disabledAnimations);
  const sets: RoleAnimGroupSet[] = [];
  for (const role of roleList.value) {
    const groups: AnimationGroup[] = [];
    const seen = new Set<string>();
    const idle = role.idle ?? [];
    const turn = role.turn ?? [];
    const drag = role.drag ?? [];
    const clicks = role.clicks ?? [];
    const addGroup = (cat: string, label: string, names: string[]): void => {
      names = names.filter(name => !seen.has(name));
      if (names.length === 0) return;
      names.forEach(name => seen.add(name));
      groups.push({
        cat,
        label,
        items: names.map((name) => {
          const key = `${role.id}--${name}`;
          return {
            name: key,
            cat,
            core: false,
            noMirror: false,
            available: role.installed || !!(role.hasPreview && name === idle[0]),
            disabled: disabled.has(key),
            coresHint: role.installed ? '角色素材已下载' : '角色素材尚未下载'
          };
        })
      });
    };
    addGroup('idle', '待机', idle);
    addGroup('turn', '转向', turn);
    addGroup('drag', '拖拽', drag);
    addGroup('click', '点击回应', clicks);
    for (const category of role.categories ?? []) {
      addGroup(category.id, category.id, category.actions ?? []);
    }
    addGroup('other', '其他动作', role.assets ?? []);
    sets.push({ id: role.id, label: role.name, groups });
  }
  return sets;
});

const availableCount = computed(() => coreCount.value + downloadedCount.value);
const totalCount = computed(() => catalogCount.value);
const missingCount = computed(() => Math.max(0, totalCount.value - availableCount.value));
const progressPercent = computed(() =>
  progress.value.total === 0 ? 0 : Math.round((progress.value.done / progress.value.total) * 100)
);

const overlayText = computed(() => {
  if (!settingsReady.value) return '未就绪';
  if (settings.value.pet.enabled === false) return '已关闭';
  return status.value || '运行中';
});

const statusText = computed(() => {
  if (saving.value) return resetting.value ? '重置中…' : '保存中…';
  if (status.value.includes('失败：')) return status.value.split('：')[0];
  if (!settingsReady.value) return '未就绪';
  if (settings.value.pet.enabled === false) return '已关闭';
  if (status.value.startsWith('未显示')) return '未显示';
  return '运行中';
});

const statusKind = computed(() => {
  if (saving.value) return 'busy';
  if (status.value.includes('失败：')) return 'error';
  if (!settingsReady.value) return 'busy';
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

function applyPetState(result: StateResult): void {
  if (result.state) {
    if (result.state.recent) recent.value = result.state.recent;
    state.value = {
      bonds: result.state.bonds,
      sleeping: result.state.sleeping === true,
      runActive: result.state.runActive,
      hiddenUntil: result.state.hiddenUntil,
      mutedUntil: result.state.mutedUntil,
      mood: typeof result.state.mood === 'number' ? result.state.mood : MOOD_DEFAULT
    };
  }
  status.value = result.overlayOpen ? '运行中' : result.launchError ? `未显示（${result.launchError}）` : '未显示';
}

async function refreshPetState(): Promise<void> {
  const initial = settings.value;
  const { mood, sleeping } = state.value;
  const previousStatus = status.value;
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.state');
    if (disposed || !result?.ready || settings.value !== initial) return;
    const tts = result.settings?.voice?.tts;
    if (tts && initial.voice.tts.provider === tts.provider && initial.voice.tts.baseUrl === tts.baseUrl) {
      initial.voice.tts.hasKey = tts.hasKey;
      if (ttsDraft.value.provider === tts.provider && ttsDraft.value.baseUrl === tts.baseUrl) ttsHasKey.value = tts.hasKey;
    }
    if (status.value !== previousStatus || mood !== state.value.mood || sleeping !== state.value.sleeping) return;
    applyPetState(result);
  } catch {
    // 浮层同步不可用时仍可编辑已读到的配置。
  }
}

async function loadContext(): Promise<void> {
  try {
    const context = await aicode.context();
    if (disposed) return;
    if ('dataDir' in context) dataDir.value = context.dataDir;
    version.value = context.version;
  } catch {
    version.value = '';
  }
}

async function load(): Promise<void> {
  if (settingsReady.value || disposed) return;
  const seq = ++loadSeq;
  loadingSettings.value = true;
  status.value = '';
  // 慢响应仍可用，只有用户主动重读才让前一次请求失效。
  window.clearTimeout(slowTimer);
  slowTimer = window.setTimeout(() => { loadingSettings.value = false; }, 5000);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 350));
      if (disposed || seq !== loadSeq) return;
      try {
        const result = await aicode.invoke<StateResult>('ui.settings.get');
        if (disposed || seq !== loadSeq) return;
        if (!result?.ready || !result.settings || typeof result.settings !== 'object' || Array.isArray(result.settings)) {
          throw new Error('未读到有效配置，请检查插件日志');
        }
        settings.value = normalizeSettings(result.settings);
        applyPetState(result);
        settingsReady.value = true;
        break;
      } catch (error) {
        if (disposed || seq !== loadSeq) return;
        if (attempt) status.value = '读取失败：' + ((error as Error)?.message || '插件暂时不可用');
      }
    }
  } finally {
    if (seq === loadSeq) {
      window.clearTimeout(slowTimer);
      loadingSettings.value = false;
    }
  }
  if (!settingsReady.value || disposed) return;
  syncVoiceDraft();
  void loadContext();
  void refreshPetState();
  await Promise.all([loadAnimations().then(watchDownload), loadRoles(), loadVoiceOptions()]);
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

let catalogRequest = 0;
async function loadAnimations(): Promise<void> {
  const request = ++catalogRequest;
  try {
    const result = await aicode.invoke<{
      items?: Array<{ name: string; cat: string; core: boolean; noMirror: boolean; available: boolean }>;
    }>('ui.pet.animations');
    if (disposed || request !== catalogRequest) return;
    const items = Array.isArray(result?.items) ? result.items : [];
    animationRows.value = items.map((item) => ({
      name: item.name,
      cat: item.cat,
      core: item.core === true,
      noMirror: item.noMirror === true,
      available: item.core || item.available,
      coresHint: item.core ? '随插件包分发' : item.available ? '已下载' : '尚未下载'
    }));
    catalogCount.value = items.length;
    coreCount.value = items.filter((item) => item.core).length;
    downloadedCount.value = items.filter((item) => !item.core && item.available).length;
  } catch {
    // 动画清单读不到不影响其它设置。
  }
}

async function loadRoles(): Promise<boolean> {
  try {
    const result = await aicode.invoke<{ roles?: RoleSummary[] }>('ui.roles.list');
    for(const role of result.roles??[]){const local=(role as RoleSummary & {local?:RoleEntry}).local;if(local)registerLocal(local);}
    roleList.value = Array.isArray(result?.roles) ? result.roles : roleList.value;
    return true;
  } catch {
    // 角色列表读不到不影响其它设置。
    return false;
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

let saveTask: Promise<boolean> | null = null;
let saveQueued = false;

function save(): Promise<boolean> {
  if (!settingsReady.value) return Promise.resolve(false);
  saveQueued = true;
  if (!saveTask) saveTask = Promise.resolve().then(flushSettings);
  return saveTask;
}

async function flushSettings(): Promise<boolean> {
  saving.value = true;
  try {
    do {
      saveQueued = false;
      settings.value.quietHours.offset = new Date().getTimezoneOffset();
      const snapshot = JSON.stringify(settings.value);
      try {
        const result = await aicode.invoke<StateResult>('ui.settings.save', { settings: JSON.parse(snapshot) });
        // 滑块和输入框在 change 之前就会更新本地草稿。
        if (!saveQueued && result?.settings && snapshot === JSON.stringify(settings.value)) {
          settings.value = normalizeSettings(result.settings);
          if (result.state) applyPetState(result);
        }
        status.value = result?.overlayOpen ? '运行中' : '未显示';
      } catch (error) {
        if (saveQueued) continue;
        status.value = '保存失败：' + (error as Error).message;
        return false;
      }
    } while (saveQueued);
    return true;
  } finally {
    saveTask = null;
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
let previewSending = false;

function previewWorkStatus(payload: WorkStatusPreview): void {
  if (previewLingerTimer) {
    clearTimeout(previewLingerTimer);
    previewLingerTimer = null;
  }
  pendingPreview = payload;
  schedulePreview();
}

function schedulePreview(): void {
  if (previewTimer || previewSending) return;
  previewTimer = setTimeout(() => {
    previewTimer = null;
    const next = pendingPreview;
    pendingPreview = null;
    if (!next) return;
    previewSending = true;
    void aicode
      .invoke('ui.workstatus.preview', { ...next })
      .catch(() => {})
      .finally(() => {
        previewSending = false;
        if (pendingPreview && !disposed) schedulePreview();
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
  // 保留最后一次拖动值，避免慢回执让浮层在预览结束前停在中间位置。
  void save();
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

let keyQuery = 0;
watch([() => ttsDraft.value.provider, () => ttsDraft.value.baseUrl], async () => {
  const query = ++keyQuery;
  ttsKeyInput.value = '';
  ttsHasKey.value = false;
  ttsHint.value = '';
  if (['none', 'mcp'].includes(ttsDraft.value.provider)) return;
  const current = settings.value.voice.tts;
  if (current.provider === ttsDraft.value.provider && current.baseUrl === ttsDraft.value.baseUrl) {
    ttsHasKey.value = current.hasKey;
    return;
  }
  const result = await aicode.invoke<{ hasKey?: boolean }>('ui.tts.state', { tts: { ...ttsDraft.value } }).catch(() => null);
  if (query === keyQuery) ttsHasKey.value = result?.hasKey === true;
}, { flush: 'sync' });

async function saveTts(): Promise<void> {
  busy.value = true;
  ttsHint.value = '';
  try {
    const tts = { ...ttsDraft.value };
    const query = ++keyQuery;
    const apiKey = ttsKeyInput.value.trim();
    const result = await aicode.invoke<{ hasKey?: boolean }>(apiKey ? 'ui.tts.saveKey' : 'ui.tts.state', { tts, apiKey });
    if (query !== keyQuery) return;
    tts.hasKey = ttsHasKey.value = result?.hasKey === true;
    ttsKeyInput.value = '';
    const before = settings.value.voice.tts;
    settings.value.voice.tts = tts;
    const saved = await save();
    if (!saved) {
      settings.value.voice.tts = before;
      status.value = '语音' + status.value;
    }
    ttsHint.value = saved ? '已保存' : status.value;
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
    const result = await aicode.invoke<{ ok?: boolean; reason?: string }>('ui.tts.preview', {
      tts: { ...ttsDraft.value }, apiKey: ttsKeyInput.value.trim()
    });
    ttsHint.value = result?.ok ? '桌宠已开始播放' : result?.reason || '试听失败';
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
    const result = await aicode.invoke<{ mood: number; text:string; state?:PetStateView }>('ui.pet.interact', { kind });
    if (result.state) state.value = result.state;
    state.value.mood = result.mood;
    feedback.value = result.text;
    status.value = `互动成功，心情 ${result.mood}`;
  } catch (error) {
    status.value = '互动失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function toggleSleep(): Promise<void> {
  busy.value = true;
  try {
    const result = await aicode.invoke<{ sleeping: boolean }>('tools.sleep', { action: 'toggle' });
    state.value.sleeping = result.sleeping;
  } catch (error) {
    status.value = '切换睡眠失败：' + (error as Error).message;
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
  } catch (error) {
    status.value = '隐藏失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function showPet(): Promise<void> {
  busy.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.show');
    applyPetState(result);
    state.value.hiddenUntil = 0;
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    status.value = result?.overlayOpen ? '运行中' : '未显示';
  } catch (error) {
    status.value = '显示失败：' + (error as Error).message;
  } finally {
    busy.value = false;
  }
}

async function downloadAssets(): Promise<void> {
  downloading.value = true;
  assetHint.value = '正在开始下载…';
  try {
    const result = await aicode.invoke<{ message?: string }>('ui.assets.download');
    assetHint.value = result?.message ?? '';
    await watchDownload();
  } catch (error) {
    assetHint.value = '下载失败：' + (error as Error).message;
    downloading.value = false;
  }
}

const previewing = ref('');
async function previewRole(roleId: string) {
  previewing.value = roleId;
  busy.value = true;
  roleHint.value = '正在获取待机片段…';
  try {
    const result = await aicode.invoke<{ok: boolean; message: string}>('ui.roles.preview', { roleId });
    roleHint.value = result.ok ? '已下载待机片段，点角色可播放' : result.message;
    await loadRoles();
  } catch (error) { roleHint.value = '获取预览失败：' + (error as Error).message; }
  finally { previewing.value = ''; busy.value = false; }
}

async function downloadRole(roleId: string): Promise<void> {
  roleHint.value = '正在开始下载…';
  try {
    const result = await aicode.invoke<{ started?: boolean; message?: string }>('ui.roles.download', { roleId });
    roleHint.value = result?.message ?? '';
    if (result?.started) rolesChanged = true;
    await watchDownload();
  } catch (error) {
    roleHint.value = '下载失败：' + (error as Error).message;
  }
}

/** 一键下载全部未完整的角色（进程侧排队依次下）。 */
async function downloadAllRoles(): Promise<void> {
  roleHint.value = '正在下载全部角色…';
  try {
    const result = await aicode.invoke<{ started?: boolean; message?: string }>('ui.roles.downloadAll');
    roleHint.value = result?.started ? '' : result?.message || '无需下载';
    if (result?.started) rolesChanged = true;
    await watchDownload();
  } catch (error) {
    roleHint.value = '下载失败：' + (error as Error).message;
  }
}

async function removeRole(roleId: string): Promise<void> {
  try {
    const result = await aicode.invoke<{ ok: boolean; removed: number; message?: string }>('ui.roles.remove', { roleId });
    roleHint.value = `已删除 ${result.removed} 个素材` + (result.ok ? '' : `，${result.message || '删除失败'}`);
    if (!(await loadRoles())) {
      rolesChanged = true;
      await watchDownload();
    }
  } catch (error) {
    roleHint.value = '删除失败：' + (error as Error).message;
  }
}

let downloadWatchTimer: ReturnType<typeof setTimeout> | null = null;
let polling = false;
let pollAgain = false;
let rolesChanged = false;
let disposed = false;

async function watchDownload(): Promise<void> {
  if (disposed) return;
  if (polling) {
    pollAgain = true;
    return;
  }
  if (downloadWatchTimer) clearTimeout(downloadWatchTimer);
  polling = true;
  try {
    const result = await aicode.invoke<{
      running: boolean;
      installed: number;
      roleId: string | null;
      queue: string[];
      progress: AssetProgress;
    }>('ui.assets.status');
    if (disposed || pollAgain) return;
    const previousRole = activeRole.value;
    downloading.value = result.running;
    activeRole.value = result.roleId;
    roleQueue.value = result.queue;
    progress.value = result.progress;
    if (result.roleId || result.queue.length) rolesChanged = true;
    if (previousRole && previousRole !== result.roleId && result.running) await loadRoles();
    if (result.running) {
      downloadedCount.value = result.installed;
    } else {
      if (rolesChanged) {
        const refreshed = await loadRoles();
        if (refreshed) {
          const published = await aicode.invoke('ui.roles.refresh').then(() => true).catch(() => false);
          if (published) rolesChanged = false;
        }
      }
      if (previousRole === '' || downloadedCount.value !== result.installed) await loadAnimations();
    }
  } catch {
    // 临时读取失败时保留已知的下载状态，下一轮重试。
  } finally {
    polling = false;
    if (!disposed && (pollAgain || downloading.value || rolesChanged)) {
      downloadWatchTimer = setTimeout(watchDownload, pollAgain ? 0 : 700);
    }
    pollAgain = false;
  }
}

async function cancelDownload(): Promise<void> {
  assetHint.value = '正在取消…';
  try {
    const result = await aicode.invoke<{ ok?: boolean; message?: string }>('ui.assets.cancel');
    assetHint.value = result?.message || '已取消，已下载的部分会保留';
  } catch (error) {
    assetHint.value = '取消失败：' + (error as Error).message;
  }
  if (rolesChanged || previewing.value) roleHint.value = assetHint.value;
  await watchDownload();
}

const recent = ref<string[]>([]);
function rememberPlay(name: string) {
  recent.value = [name,...recent.value.filter(x=>x!==name)].slice(0,20);
}
function toggleAnimation(name: string): void {
  const list = new Set(settings.value.behavior.disabledAnimations);
  if (list.has(name)) list.delete(name);
  else list.add(name);
  settings.value.behavior = { ...settings.value.behavior, disabledAnimations: [...list] };
  void save();
}

async function reset(): Promise<void> {
  if (saving.value || !settingsReady.value) return;
  resetting.value = true;
  saving.value = true;
  try {
    const result = await aicode.invoke<StateResult>('ui.settings.reset');
    if (result?.settings) settings.value = normalizeSettings(result.settings);
    syncVoiceDraft();
    applyPetState(result);
    state.value.hiddenUntil = state.value.mutedUntil = 0;
    ttsKeyInput.value = '';
    animationsOpen.value = false;
    await Promise.all([loadAnimations(), loadRoles()]);
    status.value = result?.overlayOpen ? '运行中' : '未显示';
  } catch (error) {
    status.value = '重置失败：' + (error as Error).message;
  } finally {
    resetting.value = false;
    saving.value = false;
  }
}

let pressed: HTMLElement | null = null;

function startPress(event: PointerEvent): void {
  if (!event.isPrimary || event.pointerType !== 'touch' || !(event.target instanceof Element)) return;
  endPress(event);
  pressed = event.target.closest<HTMLElement>('button:enabled, label.sp-row');
  pressed?.classList.add('sp-pressed');
}

function endPress(event: PointerEvent): void {
  if (!event.isPrimary) return;
  pressed?.classList.remove('sp-pressed');
  pressed = null;
}

watch(() => settings.value.roles.slots[0], () => { feedback.value = ''; });
let progressTimer = 0;
async function refreshProgress() {
  if (!settingsReady.value || document.hidden || saving.value || busy.value || resetting.value) return;
  const before = settings.value;
  const snapshot = JSON.stringify(before);
  try {
    const result = await aicode.invoke<StateResult>('ui.pet.progress');
    if (!result.ready || !result.state || disposed || saving.value || busy.value || before !== settings.value || snapshot !== JSON.stringify(before)) return;
    if (result.settings) {
      before.roles.slots = result.settings.roles.slots;
      before.scene = result.settings.scene;
    }
    state.value = result.state;
    if (result.state.recent) recent.value = result.state.recent;
  } catch { /* 轮询失败时保留上一份记录。 */ }
}
onMounted(() => {
  progressTimer = window.setInterval(refreshProgress, 10000);
  void load();
});

// 页面关闭时立刻收回预览：常驻示例会把浮层一直占着。
onBeforeUnmount(() => {
  disposed = true;
  window.clearInterval(progressTimer);
  window.clearTimeout(slowTimer);
  if (downloadWatchTimer) clearTimeout(downloadWatchTimer);
  endWorkStatusPreview();
});
</script>

<style>
@import './settings-ui.css';

html,
body {
  margin: 0;
  background: var(--sp-bg);
}

body {
  color: var(--sp-text);
  font-family: var(--aicode-font-sans, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif);
  font-size: 0.875rem;
  line-height: 1.5;
}

#app {
  width: 100%;
}
</style>
