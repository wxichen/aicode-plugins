<template>
  <div class="gz-page" v-cloak>
    <header class="gz-head">
      <div class="gz-head-main">
        <span class="gz-eyebrow">{{ t('brand.name') }}</span>
        <h1 class="gz-title">{{ activeView.title }}</h1>
        <p class="gz-desc">{{ activeView.desc }}</p>
      </div>
      <button class="gz-icon" :title="t('viewer.close')" @click="closePage">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </header>

    <nav class="gz-rail" role="tablist">
      <button
        v-for="view in views"
        :key="view.id"
        class="gz-tab"
        :class="{ on: route === view.id }"
        role="tab"
        :aria-selected="route === view.id"
        @click="go(view.id)"
      >
        {{ view.tab }}
        <span v-if="view.id === 'works' && works.length" class="gz-count">{{ works.length }}</span>
      </button>
    </nav>

    <p v-if="error" class="gz-error">{{ error }}</p>

    <section v-if="loading" class="gz-empty">{{ t('loading') }}</section>

    <template v-else>
      <section v-if="route === 'home'" class="gz-stack">
        <div class="gz-stats">
          <div class="gz-stat"><span class="gz-mono">{{ t('stat.works') }}</span><strong>{{ works.length }}</strong><small>{{ t('stat.worksSub') }}</small></div>
          <div class="gz-stat"><span class="gz-mono">{{ t('stat.columns') }}</span><strong>{{ columns.length }}</strong><small>{{ t('stat.columnsSub', columnIssues) }}</small></div>
          <div class="gz-stat"><span class="gz-mono">{{ t('stat.flows') }}</span><strong>{{ recipes.length }}</strong><small>{{ t('stat.flowsSub') }}</small></div>
          <div class="gz-stat"><span class="gz-mono">{{ t('stat.voice') }}</span><strong>{{ voice.exists ? t('stat.voiceYes') : t('stat.voiceNo') }}</strong><small>{{ voice.exists ? voice.updated : t('stat.voiceSub') }}</small></div>
        </div>

        <div class="gz-section-head"><span class="gz-mono">01</span><h2>{{ t('sec.start') }}</h2></div>
        <div class="gz-banners">
          <button
            v-for="skill in skills"
            :key="skill.name"
            class="gz-banner"
            :style="{ '--gz-accent': skill.dot }"
            @click="startDraft(skill.starter)"
          >
            <span class="gz-banner-text">
              <span class="gz-banner-title">{{ skill.title }}</span>
              <span class="gz-banner-desc">{{ skill.blurb }}</span>
              <span class="gz-mono">{{ skill.family }}</span>
            </span>
            <span class="gz-banner-go">→</span>
          </button>
        </div>

        <div class="gz-section-head"><span class="gz-mono">02</span><h2>{{ t('sec.recent') }}</h2></div>
        <div v-if="works.length" class="gz-grid">
          <article v-for="work in works.slice(0, 6)" :key="work.id" class="gz-card">
            <div class="gz-thumb" :class="{ missing: work.missing }">
              <img v-if="work.thumb" :src="work.thumb" alt="" />
              <div v-else-if="!work.missing && work.kind === 'html'" class="gz-mock" :style="{ '--gz-dot': skillDot(work.skill) }">
                <span class="gz-mock-bar"></span>
                <span class="gz-mock-bar short"></span>
                <span class="gz-mock-tag">{{ skillShort(work.skill) }}</span>
              </div>
              <span v-else>{{ work.missing ? t('work.missing') : skillShort(work.skill) }}</span>
            </div>
            <div class="gz-card-body">
              <span class="gz-mono">{{ skillShort(work.skill) }}<template v-if="work.column"> · {{ work.column }}</template></span>
              <strong>{{ work.title }}</strong>
              <small v-if="work.theme">{{ t('work.theme', work.theme) }}</small>
            </div>
            <div class="gz-card-foot">
              <small>{{ formatDate(work.updatedAt) }}</small>
              <button v-if="canThumb(work)" class="gz-btn ghost" :disabled="thumbing === work.id" @click="makeThumb(work)">
                {{ thumbing === work.id ? t('work.thumbing') : t('work.thumb') }}
              </button>
              <button class="gz-btn" @click="nextOfWork(work)">{{ t('work.next') }}</button>
            </div>
          </article>
        </div>
        <div v-else class="gz-empty">{{ t('works.empty') }}</div>

        <div class="gz-section-head"><span class="gz-mono">03</span><h2>{{ t('sec.flows') }}</h2></div>
        <div class="gz-flows">
          <article v-for="(recipe, index) in recipes.slice(0, 3)" :key="recipe.id" class="gz-flow">
            <span class="gz-mono">{{ t('flow.kicker', String(index + 1).padStart(2, '0')) }}</span>
            <h3>{{ recipe.title }}</h3>
            <p>{{ recipe.summary }}</p>
            <button class="gz-btn" @click="startDraft(recipe.prompt)">{{ t('flow.use') }}</button>
          </article>
        </div>

        <div class="gz-section-head"><span class="gz-mono">04</span><h2>{{ t('sec.voice') }}</h2></div>
        <div class="gz-voice">
          <div class="gz-panel gz-profile">
            <span class="gz-state" :class="{ ok: voice.exists }">{{ t(voice.exists ? 'voice.exists' : 'voice.none') }}</span>
            <pre>{{ voicePreview || t('voice.howTitle') }}</pre>
            <small v-if="voice.exists && voice.updated">{{ voice.updated }}</small>
          </div>
          <div class="gz-panel">
            <span class="gz-mono">{{ t('voice.status') }}</span>
            <button class="gz-btn" @click="learnFromChat">{{ t(voice.exists ? 'voice.relearn' : 'voice.learn') }}</button>
            <button class="gz-btn ghost" @click="startDraft(voiceArticlesPrompt)">{{ t('voice.articles') }}</button>
            <button v-if="voice.exists" class="gz-btn ghost danger" :disabled="clearing" @click="clearVoice">
              {{ clearing ? t('voice.clearing') : t('voice.clear') }}
            </button>
          </div>
          <div v-if="showPicker" class="gz-panel gz-picker">
            <div class="gz-picker-head">
              <span class="gz-mono">{{ t('voice.pickTitle') }}</span>
              <button class="gz-btn ghost" @click="toggleAll">{{ allPicked ? t('voice.pickNone') : t('voice.pickAll') }}</button>
            </div>
            <p class="gz-hint">{{ t('voice.pickHint', pickedSessions.length, sessionList.length) }}</p>
            <label v-for="item in sessionList" :key="item.id" class="gz-pick-row">
              <input v-model="pickedSessions" type="checkbox" :value="item.id" />
              <span>{{ item.title || t('voice.untitled') }}</span>
              <small>{{ formatDate(item.updatedAt) }}</small>
            </label>
            <div v-if="collecting" class="gz-progress">
              <span class="gz-mono">{{ t('voice.collecting', collected, pickedSessions.length) }}</span>
              <button class="gz-btn ghost danger" @click="cancelCollect">{{ t('voice.cancel') }}</button>
            </div>
            <button v-else class="gz-btn" :disabled="!pickedSessions.length" @click="runCollect">
              {{ t('voice.collectPicked', pickedSessions.length) }}
            </button>
          </div>
        </div>
      </section>

      <section v-else-if="route === 'works'" class="gz-stack">
        <div class="gz-toolbar">
          <input v-model="query" class="gz-search" type="search" :placeholder="t('works.search')" />
          <button
            v-for="pill in skillPills"
            :key="pill.id"
            class="gz-pill"
            :class="{ on: skillFilter === pill.id }"
            @click="skillFilter = pill.id"
          >
            {{ pill.label }} ({{ pill.count }})
          </button>
        </div>
        <div v-if="filteredWorks.length" class="gz-grid">
          <article v-for="work in filteredWorks" :key="work.id" class="gz-card">
            <div class="gz-thumb" :class="{ missing: work.missing }">
              <img v-if="work.thumb" :src="work.thumb" alt="" />
              <div v-else-if="!work.missing && work.kind === 'html'" class="gz-mock" :style="{ '--gz-dot': skillDot(work.skill) }">
                <span class="gz-mock-bar"></span>
                <span class="gz-mock-bar short"></span>
                <span class="gz-mock-tag">{{ skillShort(work.skill) }}</span>
              </div>
              <span v-else>{{ work.missing ? t('work.missing') : skillShort(work.skill) }}</span>
            </div>
            <div class="gz-card-body">
              <span class="gz-mono">{{ skillShort(work.skill) }}<template v-if="work.files.length > 1"> · {{ t('work.count', work.files.length) }}</template></span>
              <strong>{{ work.title }}</strong>
              <small>{{ work.entry }}</small>
            </div>
            <div class="gz-card-foot">
              <small>{{ formatDate(work.updatedAt) }}</small>
              <button v-if="canThumb(work)" class="gz-btn ghost" :disabled="thumbing === work.id" @click="makeThumb(work)">
                {{ thumbing === work.id ? t('work.thumbing') : t('work.thumb') }}
              </button>
              <button class="gz-btn" @click="nextOfWork(work)">{{ t('work.next') }}</button>
              <button class="gz-icon danger" :title="t('work.remove')" @click="remove(work)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                  <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                </svg>
              </button>
            </div>
          </article>
        </div>
        <div v-else-if="works.length" class="gz-empty">{{ t('works.noMatch') }}</div>
        <div v-else class="gz-empty">{{ t('works.empty') }}</div>
      </section>

      <section v-else-if="route === 'workflows'" class="gz-flows">
        <article v-for="(recipe, index) in recipes" :key="recipe.id" class="gz-flow">
          <span class="gz-mono">{{ t('flow.kicker', String(index + 1).padStart(2, '0')) }}</span>
          <h3>{{ recipe.title }}</h3>
          <p>{{ recipe.summary }}</p>
          <div class="gz-steps">
            <span v-for="step in recipe.steps" :key="step" class="gz-step">{{ skillShort(step) }}</span>
          </div>
          <button class="gz-btn" @click="startDraft(recipe.prompt)">{{ t('flow.use') }}</button>
        </article>
      </section>

      <section v-else-if="route === 'voice'" class="gz-stack">
        <div class="gz-voice">
          <div class="gz-panel gz-profile">
            <span class="gz-state" :class="{ ok: voice.exists }">{{ t(voice.exists ? 'voice.exists' : 'voice.none') }}</span>
            <pre>{{ voice.text || t('voice.howTitle') }}</pre>
            <small v-if="voice.exists && voice.updated">{{ voice.updated }}</small>
          </div>
          <div class="gz-panel">
            <span class="gz-mono">{{ t('voice.status') }}</span>
            <button class="gz-btn" @click="learnFromChat">{{ t(voice.exists ? 'voice.relearn' : 'voice.learn') }}</button>
            <button class="gz-btn ghost" @click="startDraft(voiceArticlesPrompt)">{{ t('voice.articles') }}</button>
            <button v-if="voice.exists" class="gz-btn ghost danger" :disabled="clearing" @click="clearVoice">
              {{ clearing ? t('voice.clearing') : t('voice.clear') }}
            </button>
          </div>
          <div v-if="showPicker" class="gz-panel gz-picker">
            <div class="gz-picker-head">
              <span class="gz-mono">{{ t('voice.pickTitle') }}</span>
              <button class="gz-btn ghost" @click="toggleAll">{{ allPicked ? t('voice.pickNone') : t('voice.pickAll') }}</button>
            </div>
            <p class="gz-hint">{{ t('voice.pickHint', pickedSessions.length, sessionList.length) }}</p>
            <label v-for="item in sessionList" :key="item.id" class="gz-pick-row">
              <input v-model="pickedSessions" type="checkbox" :value="item.id" />
              <span>{{ item.title || t('voice.untitled') }}</span>
              <small>{{ formatDate(item.updatedAt) }}</small>
            </label>
            <div v-if="collecting" class="gz-progress">
              <span class="gz-mono">{{ t('voice.collecting', collected, pickedSessions.length) }}</span>
              <button class="gz-btn ghost danger" @click="cancelCollect">{{ t('voice.cancel') }}</button>
            </div>
            <button v-else class="gz-btn" :disabled="!pickedSessions.length" @click="runCollect">
              {{ t('voice.collectPicked', pickedSessions.length) }}
            </button>
          </div>
        </div>
      </section>

      <section v-else-if="route === 'examples'" class="gz-stack">
        <div class="gz-toolbar">
          <button
            v-for="pill in examplePills"
            :key="pill.id"
            class="gz-pill"
            :class="{ on: exampleFilter === pill.id }"
            @click="exampleFilter = pill.id"
          >
            {{ pill.label }} ({{ pill.count }})
          </button>
        </div>
        <div class="gz-list">
          <article v-for="example in filteredExamples" :key="example.id" class="gz-row">
            <div>
              <strong>{{ example.title }}</strong>
              <span class="gz-mono">{{ skillShort(example.skill) }}</span>
              <p>{{ example.summary }}</p>
            </div>
            <div class="gz-row-actions">
              <button class="gz-btn ghost" @click="copyExample(example)">{{ t('example.copy') }}</button>
              <button class="gz-btn" @click="startDraft(examplePrompt(example))">{{ t('work.next') }}</button>
            </div>
          </article>
        </div>
      </section>

      <section v-else class="gz-stack">
        <div class="gz-panel">
          <span class="gz-mono">{{ t('config.env') }}</span>
          <dl class="gz-pairs">
            <dt>{{ t('config.plugin') }}</dt><dd>{{ context?.pluginId || '—' }}</dd>
            <dt>{{ t('config.page') }}</dt><dd>{{ context?.pageId || '—' }}</dd>
            <dt>{{ t('config.workspace') }}</dt><dd>{{ context?.workspaceName || '—' }}</dd>
            <dt>{{ t('config.dir') }}</dt><dd class="gz-mono">{{ context?.dataDir || 'data://' }}</dd>
          </dl>
        </div>
        <div class="gz-panel">
          <span class="gz-mono">{{ t('config.render') }}</span>
          <p class="gz-hint">{{ renderHint }}</p>
          <button class="gz-btn ghost" :disabled="checking" @click="checkRender">{{ checking ? t('config.checking') : t('config.check') }}</button>
        </div>
        <div class="gz-panel">
          <span class="gz-mono">{{ t('config.skills') }}</span>
          <ul class="gz-lines">
            <li v-for="skill in skills" :key="skill.name">
              <strong>{{ skill.title }}</strong>
              <span class="gz-mono">{{ skill.license }}</span>
            </li>
          </ul>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import type { AicodePageContext } from '@jieapi/plugin-sdk/page';
import rawI18n from './i18n.json';
import rawCatalog from './catalog.json';

type Lang = 'zh' | 'en';
const STR = rawI18n as unknown as Record<Lang, Record<string, string>>;
const CATALOG = rawCatalog as unknown as {
  skills: { name: string; title: string; family: string; short: string; blurb: string; starter: string; en: Record<string, string> }[];
  recipes: { id: string; title: string; summary: string; steps: string[]; prompt: string; en: Record<string, string> }[];
};

/** 工作流里写的是上游 skill 名，映射到插件内 id。 */
const SKILL_ID: Record<string, string> = {
  'guizang-ppt-skill': 'ppt',
  'guizang-social-card-skill': 'social-card',
  'guizang-page-skill': 'page',
  'humanizer-zh': 'humanizer',
  'guizang-voice': 'voice'
};
const SKILL_DOT: Record<string, string> = {
  ppt: '#002FA7',
  'social-card': '#FF6B35',
  page: '#C5E803',
  humanizer: '#FFD500',
  voice: '#737373'
};
const SKILL_KEY: Record<string, string> = {
  ppt: 'skill.ppt',
  'social-card': 'skill.card',
  page: 'skill.page',
  humanizer: 'skill.humanizer',
  voice: 'skill.voice'
};

interface WorkItem {
  id: string;
  title: string;
  skill: string;
  theme: string;
  column: string;
  kind: string;
  root: string;
  entry: string;
  files: string[];
  updatedAt: string;
  missing: boolean;
  thumb: string | null;
}

interface SessionItem {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

interface ExampleItem {
  id: string;
  skill: string;
  title: string;
  summary: string;
  kind: string;
  entry: string;
  files: string[];
}

/** 截图脚本跑在插件进程所在的手机容器，只有本地模式读得到作品文件。 */

const lang = ref<Lang>('zh');
const t = (key: string, ...args: (string | number)[]): string => {
  const value = STR[lang.value]?.[key] ?? STR.zh[key] ?? key;
  return value.replace(/\{(\d)\}/g, (_match, index: string) => String(args[Number(index)] ?? ''));
};

const context = ref<AicodePageContext | null>(null);
const route = ref('home');
const loading = ref(true);
const error = ref('');
const query = ref('');
const skillFilter = ref('all');
const exampleFilter = ref('all');
const checking = ref(false);
const thumbing = ref('');
const clearing = ref(false);
const showPicker = ref(false);
const loadingSessions = ref(false);
const collecting = ref(false);
const cancelled = ref(false);
const collected = ref(0);
const pickedSessions = ref<string[]>([]);
const sessionList = ref<SessionItem[]>([]);
const allPicked = computed(() => sessionList.value.length > 0 && pickedSessions.value.length === sessionList.value.length);
const renderHint = ref(t('config.renderUnknown'));

const works = ref<WorkItem[]>([]);
const examples = ref<ExampleItem[]>([]);
const voice = ref<{ exists: boolean; updated: string; text: string }>({ exists: false, updated: '', text: '' });

const VIEWS = [
  { id: 'home', tab: 'nav.home', title: 'home.title', desc: 'home.desc' },
  { id: 'works', tab: 'nav.works', title: 'works.title', desc: 'works.desc' },
  { id: 'workflows', tab: 'nav.workflows', title: 'flows.title', desc: 'flows.title' },
  { id: 'voice', tab: 'nav.voice', title: 'voice.title', desc: 'voice.desc' },
  { id: 'examples', tab: 'nav.examples', title: 'examples.title', desc: 'examples.desc' },
  { id: 'config', tab: 'nav.config', title: 'config.title', desc: 'config.desc' }
] as const;

const views = computed(() => VIEWS.map((view) => ({ id: view.id, tab: t(view.tab), title: t(view.title), desc: t(view.desc) })));
const activeView = computed(() => views.value.find((view) => view.id === route.value) || views.value[0]);

const skills = computed(() =>
  CATALOG.skills.map((skill) => {
    const id = SKILL_ID[skill.name] || skill.name;
    const localized = lang.value === 'en' ? skill.en : {};
    return {
      name: skill.name,
      id,
      title: localized.title || skill.title,
      family: localized.family || skill.family,
      blurb: localized.blurb || skill.blurb,
      starter: localized.starter || skill.starter,
      dot: SKILL_DOT[id] || '#737373',
      license: id === 'humanizer' ? 'MIT' : 'AGPL-3.0'
    };
  })
);

const recipes = computed(() =>
  CATALOG.recipes.map((recipe) => ({
    ...recipe,
    title: (lang.value === 'en' ? recipe.en.title : '') || recipe.title,
    summary: (lang.value === 'en' ? recipe.en.summary : '') || recipe.summary,
    prompt: (lang.value === 'en' ? recipe.en.prompt : '') || recipe.prompt
  }))
);

const columns = computed(() => {
  const grouped = new Map<string, WorkItem[]>();
  for (const work of works.value) {
    if (!work.column) continue;
    grouped.set(work.column, [...(grouped.get(work.column) || []), work]);
  }
  return [...grouped.entries()].map(([name, list]) => ({ name, issues: list.length }));
});
const columnIssues = computed(() => columns.value.reduce((total, column) => total + column.issues, 0));

const skillPills = computed(() => {
  const ids = [...new Set(works.value.map((work) => work.skill).filter(Boolean))];
  return [
    { id: 'all', label: t('pills.all'), count: works.value.length },
    ...ids.map((id) => ({
      id,
      label: skillShort(id),
      count: works.value.filter((work) => work.skill === id).length
    }))
  ];
});

const filteredWorks = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return works.value.filter((work) => {
    if (skillFilter.value !== 'all' && work.skill !== skillFilter.value) return false;
    if (!needle) return true;
    return `${work.title} ${work.column} ${work.theme}`.toLowerCase().includes(needle);
  });
});

const examplePills = computed(() => {
  const ids = [...new Set(examples.value.map((example) => example.skill).filter(Boolean))];
  return [
    { id: 'all', label: t('pills.all'), count: examples.value.length },
    ...ids.map((id) => ({
      id,
      label: skillShort(id),
      count: examples.value.filter((example) => example.skill === id).length
    }))
  ];
});

const filteredExamples = computed(() =>
  examples.value.filter((example) => exampleFilter.value === 'all' || example.skill === exampleFilter.value)
);

const voicePreview = computed(() => voice.value.text.split('\n').slice(0, 14).join('\n'));

const voiceArticlesPrompt = computed(() => STR[lang.value]?.['voice.articles'] || STR.zh['voice.articles'] || '');

function skillDot(name: string): string {
  return SKILL_DOT[SKILL_ID[name] || name] || '#737373';
}

function skillShort(name: string): string {
  const id = SKILL_ID[name] || name;
  const key = SKILL_KEY[id] || SKILL_KEY[name];
  return key ? t(key) : name || t('skill.other');
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(lang.value === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
}

function go(id: string): void {
  route.value = id;
  if (location.hash !== `#/${id}`) history.replaceState(null, '', `#/${id}`);
}

function closePage(): void {
  void aicode.ui.close();
}

/** 先开一个新会话，再把草稿写进输入框，用户补完内容自己发。 */
async function startDraft(prompt: string): Promise<void> {
  try {
    const created = await aicode.chat.createSession({ mode: 'build' });
    await aicode.chat.openSession(created.session.id);
    await aicode.chat.setDraft(prompt, { sessionId: created.session.id });
    await aicode.ui.close();
  } catch (err) {
    error.value = t('draft.startFailed', String((err as Error).message || err));
  }
}

function nextOfWork(work: WorkItem): void {
  const prompt =
    lang.value === 'en'
      ? `Use the ${skillShort(work.skill)} skill: make a new piece in the style and layout of "${work.title}" from the work library (${work.root}/${work.entry})${work.theme ? `, theme ${work.theme}` : ''}. Look at that work first.\n\nNew content:\n`
      : `用${skillShort(work.skill)}技能：参考作品库里的「${work.title}」（${work.root}/${work.entry}）的风格和版式${work.theme ? `，主题用 ${work.theme}` : ''}，做一份新的。先看一下这份作品，再开始。\n\n新内容：\n`;
  void startDraft(prompt);
}

function examplePrompt(example: ExampleItem): void {
  const prompt =
    lang.value === 'en'
      ? `Use the ${skillShort(example.skill)} skill. Look at the official example "${example.title}" (assets/examples/${example.entry}) with the plugin__wxichen_guizang_design__package tool, then make a new piece in the same style.\n\nNew content:\n`
      : `用${skillShort(example.skill)}技能。先用 plugin__wxichen_guizang_design__package 工具（action: read, kind: example, path: ${example.entry}）看一遍官方示例「${example.title}」，再按同样的风格做一份新的。\n\n新内容：\n`;
  void startDraft(prompt);
}

async function copyExample(example: ExampleItem): Promise<void> {
  try {
    const ctx = await aicode.context();
    const workspace = (ctx as unknown as { workspace?: string }).workspace || '';
    const result = await aicode.invoke<{ to?: string }>('tools.package', {
      action: 'copy',
      kind: 'example',
      path: example.entry,
      to: `${workspace}/guizang-example-${example.id}/${example.entry}`
    });
    await aicode.toast(result?.to ? `${t('example.copied')} ${result.to}` : t('example.copied'));
  } catch (err) {
    error.value = String((err as Error).message || err);
  }
}

function canThumb(work: WorkItem): boolean {
  return work.kind === 'html' && !work.missing && !work.thumb;
}

async function makeThumb(work: WorkItem): Promise<void> {
  thumbing.value = work.id;
  try {
    await aicode.invoke('tools.library', { action: 'thumb', id: work.id });
    await aicode.toast(t('work.thumbDone'));
    await loadWorks();
  } catch (err) {
    await aicode.toast(t('work.thumbFailed', String((err as Error).message || err)));
  } finally {
    thumbing.value = '';
  }
}

async function remove(work: WorkItem): Promise<void> {
  if (!confirm(t('work.removeConfirm', work.title))) return;
  try {
    await aicode.invoke('tools.library', { action: 'remove', id: work.id });
    await aicode.toast(t('work.removed'));
    await loadWorks();
  } catch (err) {
    error.value = String((err as Error).message || err);
  }
}

/** 打开会话选择；第一次打开时才去列会话。 */
async function learnFromChat(): Promise<void> {
  showPicker.value = true;
  if (sessionList.value.length || loadingSessions.value) return;
  loadingSessions.value = true;
  try {
    const result = await aicode.invoke<{ sessions: SessionItem[] }>('tools.voice', { action: 'sessions' });
    sessionList.value = result.sessions || [];
  } catch (err) {
    error.value = String((err as Error).message || err);
  } finally {
    loadingSessions.value = false;
  }
}

function toggleAll(): void {
  pickedSessions.value = allPicked.value ? [] : sessionList.value.map((item) => item.id);
}

/** 收集素材：按会话逐个请求，逐个更新进度，期间可以取消。 */
async function runCollect(): Promise<void> {
  if (collecting.value || !pickedSessions.value.length) return;
  collecting.value = true;
  cancelled.value = false;
  collected.value = 0;
  try {
    const chunks: string[] = [];
    for (const id of pickedSessions.value) {
      if (cancelled.value) break;
      const session = sessionList.value.find((item) => item.id === id);
      chunks.push(`- ${session?.title || t('voice.untitled')}（${id}）`);
      collected.value += 1;
      // 每次只让 handler 处理一个会话，页面才有机会刷新进度并响应取消
      await aicode.invoke('tools.voice', { action: 'collect', sessionIds: [id] });
    }
    if (cancelled.value) {
      await aicode.toast(t('voice.cancelled'));
      return;
    }
    await aicode.toast(t('voice.collected', String(collected.value)));
    const list = chunks.join('\n');
    const prompt =
      lang.value === 'en'
        ? `Build my voice profile from these samples.\n\nSessions used:\n${list}\n\nRead the collected material with the plugin__wxichen_guizang_design__package tool (action: read, kind: data, path: voice-corpus.md), extract my writing habits, and save the profile with the plugin__wxichen_guizang_design__voice tool (action: save). Show me the result afterwards.\n`
        : `帮我从这些样本建语气档案。\n\n用到的会话：\n${list}\n\n用 plugin__wxichen_guizang_design__package 工具（action: read, kind: data, path: voice-corpus.md）读整理好的素材，提炼我的写作习惯，再用 plugin__wxichen_guizang_design__voice 工具（action: save）保存档案，建完给我过目。\n`;
    showPicker.value = false;
    await startDraft(prompt);
  } catch (err) {
    error.value = String((err as Error).message || err);
  } finally {
    collecting.value = false;
  }
}

function cancelCollect(): void {
  cancelled.value = true;
}

async function clearVoice(): Promise<void> {
  if (!confirm(t('voice.clearConfirm'))) return;
  clearing.value = true;
  // 先让按钮变成「清空中」再发请求：大档案有可能要等一会儿
  await nextTick();
  try {
    const result = await aicode.invoke<{ profile?: boolean; corpus?: boolean }>('tools.voice', { action: 'clear' });
    await aicode.toast(result?.profile ? t('voice.cleared') : t('voice.clearNothing'));
    await loadVoice();
  } catch (err) {
    await aicode.toast(t('voice.clearFailed', String((err as Error).message || err)));
  } finally {
    clearing.value = false;
  }
}

async function loadWorks(): Promise<void> {
  const result = await aicode.invoke<{ works: WorkItem[] }>('tools.library', { action: 'list' });
  works.value = result.works || [];
}

async function loadVoice(): Promise<void> {
  const result = await aicode.invoke<{ text: string }>('tools.voice', { action: 'show' });
  const text = result.text || '';
  const updated = (text.match(/^(?:更新：|Updated:\s*)(.+)$/m) || [])[1] || '';
  voice.value = { exists: !text.startsWith('还没有语气档案') && text.trim().length > 0, updated, text };
}

async function loadExamples(): Promise<void> {
  try {
    const result = await aicode.invoke<{ examples?: ExampleItem[] }>('tools.package', {
      action: 'list',
      kind: 'example'
    });
    examples.value = result?.examples || [];
  } catch {
    examples.value = [];
  }
}

async function checkRender(): Promise<void> {
  checking.value = true;
  try {
    const result = await aicode.invoke<{ playwright: boolean; summary: string }>('tools.render', { action: 'status' });
    renderHint.value = result.summary;
  } catch (err) {
    renderHint.value = String((err as Error).message || err);
  } finally {
    checking.value = false;
  }
}

onMounted(async () => {
  try {
    const ctx = await aicode.context();
    if ('overlayId' in ctx) return;
    context.value = ctx;
    lang.value = /^en\b/i.test(ctx.languageTag || '') ? 'en' : 'zh';
    const hash = location.hash.replace(/^#\/?/, '');
    route.value = VIEWS.some((view) => view.id === hash) ? hash : ctx.pageId === 'config' ? 'config' : 'home';
    await Promise.all([loadWorks(), loadVoice(), loadExamples()]);
  } catch (err) {
    error.value = String((err as Error).message || err);
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
/* 版式与配色沿用原插件的设计系统；宿主主题变量优先，缺失时回落到设计 token。 */
.gz-page {
  --gz-paper: var(--aicode-bg, #f4f2ed);
  --gz-ink: var(--aicode-on-surface, #14110e);
  --gz-line: color-mix(in srgb, var(--gz-ink) 14%, transparent);
  --gz-line-soft: color-mix(in srgb, var(--gz-ink) 8%, transparent);
  --gz-accent: var(--aicode-primary, #002fa7);
  /* 卡片底：比页面底色略亮/略暗一档，让区块自己浮起来，不必靠边框区分。 */
  --gz-card: color-mix(in srgb, var(--gz-ink) 3%, transparent);
  --gz-card-hover: color-mix(in srgb, var(--gz-ink) 6%, transparent);
  --gz-radius: 14px;
  box-sizing: border-box;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  padding: 24px 18px 48px;
  color: var(--gz-ink);
  background: var(--gz-paper);
  display: flex;
  flex-direction: column;
  gap: 22px;
  /* 统一字距，避免各区块观感不一。 */
  font-feature-settings: 'tnum' 1;
}
.gz-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 2px; }
.gz-head-main { min-width: 0; }
.gz-eyebrow, .gz-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.62;
}
.gz-title {
  margin: 5px 0 7px;
  font-size: 27px;
  line-height: 1.18;
  letter-spacing: -0.015em;
  font-weight: 650;
}
.gz-desc { margin: 0; font-size: 13px; line-height: 1.72; opacity: 0.68; max-width: 60ch; }
/* 页签栏：6 个页签在窄屏上换行会很难看，改成单行横向滚动。 */
.gz-rail {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--gz-line);
  padding-bottom: 0;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.gz-rail::-webkit-scrollbar { display: none; }
.gz-tab {
  position: relative;
  flex: 0 0 auto;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 9px 13px 11px;
  border-radius: 8px 8px 0 0;
  font-size: 13.5px;
  cursor: pointer;
  opacity: 0.62;
  transition: opacity 0.15s, background 0.15s;
  white-space: nowrap;
}
.gz-tab:hover { opacity: 0.9; background: var(--gz-card); }
.gz-tab.on { opacity: 1; font-weight: 600; }
/* 选中指示线：比整块反白更克制，也更像真实的设计工具。 */
.gz-tab.on::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--gz-accent);
}
.gz-count {
  margin-left: 6px;
  font-family: ui-monospace, monospace;
  font-size: 11px;
  opacity: 0.6;
  font-weight: 400;
}
.gz-stack { display: flex; flex-direction: column; gap: 16px; }
.gz-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
.gz-stat {
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  background: var(--gz-card);
}
/* 数字用等宽 + 紧字距，视觉上比标签重得多，扫一眼就知道规模。 */
.gz-stat strong {
  font-size: 26px;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}
.gz-stat small { font-size: 11px; opacity: 0.66; }
/* 区块标题：编号做成小方块，右侧延伸一条淡线，把首页切成清晰的段。 */
.gz-section-head { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.gz-section-head h2 { margin: 0; font-size: 15px; letter-spacing: 0.01em; white-space: nowrap; }
.gz-section-head .gz-mono {
  border: 1px solid var(--gz-line);
  border-radius: 6px;
  padding: 1px 6px;
  opacity: 0.75;
}
.gz-section-head::after {
  content: '';
  flex: 1 1 auto;
  height: 1px;
  background: var(--gz-line-soft);
}
.gz-banners { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.gz-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid var(--gz-line-soft);
  border-left: 3px solid var(--gz-accent);
  border-radius: var(--gz-radius);
  padding: 15px;
  text-align: left;
  cursor: pointer;
  background: var(--gz-card);
  color: inherit;
  transition: background 0.15s, border-color 0.15s;
}
.gz-banner:hover { background: var(--gz-card-hover); border-color: var(--gz-line); }
/* 箭头默认不动，悬停才右移，暗示「进去」。 */
.gz-banner-go { transition: transform 0.15s; font-size: 18px; }
.gz-banner:hover .gz-banner-go { transform: translateX(3px); }
.gz-banner-text { display: flex; flex-direction: column; gap: 4px; }
.gz-banner-title { font-size: 15px; font-weight: 600; }
.gz-banner-desc { font-size: 12px; line-height: 1.6; opacity: 0.7; }
.gz-banner-go { font-size: 18px; }
.gz-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
.gz-card {
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--gz-card);
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}
.gz-card:hover {
  border-color: var(--gz-line);
  transform: translateY(-1px);
  box-shadow: 0 4px 14px color-mix(in srgb, var(--gz-ink) 10%, transparent);
}
.gz-thumb {
  aspect-ratio: 4 / 3;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--gz-ink) 9%, transparent);
  font-size: 12px;
  opacity: 0.85;
  overflow: hidden;
}
.gz-thumb img { transition: transform 0.25s; }
.gz-card:hover .gz-thumb img { transform: scale(1.03); }
.gz-thumb img { width: 100%; height: 100%; object-fit: cover; }
.gz-thumb.missing { color: var(--aicode-error, #b3261e); }
.gz-mock { width: 100%; height: 100%; padding: 14px; display: flex; flex-direction: column; gap: 7px; justify-content: flex-end; position: relative; }
.gz-mock::before { content: ''; position: absolute; inset: 12px 12px auto; height: 46%; border-radius: 4px; background: color-mix(in srgb, var(--gz-dot) 22%, transparent); }
.gz-mock-bar { height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--gz-ink) 26%, transparent); }
.gz-mock-bar.short { width: 52%; }
.gz-mock-tag { position: absolute; top: 10px; left: 14px; font-family: ui-monospace, monospace; font-size: 10px; letter-spacing: 0.06em; opacity: 0.7; }
.gz-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.gz-card-body strong { font-size: 14px; }
.gz-card-body small { font-size: 11px; opacity: 0.62; word-break: break-all; }
.gz-card-foot { display: flex; align-items: center; gap: 8px; padding: 0 12px 12px; margin-top: auto; }
.gz-card-foot small { font-size: 11px; opacity: 0.6; margin-right: auto; }
.gz-btn {
  border: 1px solid var(--gz-ink);
  background: var(--gz-ink);
  color: var(--gz-paper);
  border-radius: 999px;
  padding: 7px 14px;
  font-size: 12.5px;
  line-height: 1.3;
  cursor: pointer;
  /* 触摸目标不小于 32px，手机上才点得准。 */
  min-height: 32px;
  transition: opacity 0.15s, background 0.15s, border-color 0.15s;
}
.gz-btn:hover:not(:disabled) { opacity: 0.85; }
.gz-btn.ghost { background: transparent; color: inherit; border-color: var(--gz-line); }
.gz-btn.ghost.danger { color: var(--aicode-error, #b3261e); border-color: color-mix(in srgb, var(--aicode-error, #b3261e) 40%, transparent); }
.gz-btn:disabled { opacity: 0.5; cursor: default; }
.gz-icon {
  border: 0;
  background: transparent;
  color: inherit;
  padding: 6px;
  cursor: pointer;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  opacity: 0.6;
  transition: opacity 0.15s, background 0.15s;
  flex: 0 0 auto;
}
.gz-icon:hover { opacity: 1; background: var(--gz-card-hover); }
.gz-icon svg { width: 18px; height: 18px; }
.gz-icon.danger { color: var(--aicode-error, #b3261e); }
.gz-flows { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.gz-flow {
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  padding: 15px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  background: var(--gz-card);
  transition: border-color 0.15s, background 0.15s;
}
.gz-flow:hover { border-color: var(--gz-line); background: var(--gz-card-hover); }
.gz-flow h3 { margin: 0; font-size: 15px; }
.gz-flow p { margin: 0; font-size: 12px; line-height: 1.65; opacity: 0.72; }
.gz-steps { display: flex; flex-wrap: wrap; gap: 6px; }
.gz-step { border: 1px solid var(--gz-line); border-radius: 999px; padding: 2px 8px; font-size: 11px; }
.gz-toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.gz-search {
  flex: 1 1 200px;
  min-width: 150px;
  border: 1px solid var(--gz-line-soft);
  border-radius: 999px;
  padding: 8px 14px;
  background: var(--gz-card);
  color: inherit;
  font-size: 13px;
  font-family: inherit;
  min-height: 34px;
  transition: border-color 0.15s, background 0.15s;
}
.gz-search:focus {
  outline: none;
  border-color: var(--gz-accent);
  background: transparent;
}
.gz-pill {
  border: 1px solid var(--gz-line-soft);
  background: transparent;
  color: inherit;
  border-radius: 999px;
  padding: 6px 12px;
  font-size: 12px;
  cursor: pointer;
  min-height: 32px;
  transition: background 0.15s, border-color 0.15s;
}
.gz-pill:hover { background: var(--gz-card); }
.gz-pill.on {
  background: var(--gz-ink);
  color: var(--gz-paper);
  border-color: var(--gz-ink);
}
.gz-list { display: flex; flex-direction: column; gap: 8px; }
.gz-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  padding: 13px 14px;
  flex-wrap: wrap;
  background: var(--gz-card);
  transition: background 0.15s, border-color 0.15s;
}
.gz-row:hover { background: var(--gz-card-hover); border-color: var(--gz-line); }
.gz-row strong { font-size: 14px; margin-right: 8px; }
.gz-row p { margin: 4px 0 0; font-size: 12px; opacity: 0.7; }
.gz-row-actions { display: flex; gap: 6px; }
.gz-panel {
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  padding: 15px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  background: var(--gz-card);
}
.gz-picker { grid-column: 1 / -1; }
.gz-picker-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.gz-pick-row { display: flex; align-items: center; gap: 8px; font-size: 13px; padding: 4px 0; }
.gz-pick-row span { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-pick-row small { font-size: 11px; opacity: 0.6; flex: 0 0 auto; }
.gz-progress { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
@media (max-width: 640px) { .gz-picker { grid-column: auto; } }
.gz-voice { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 12px; }
.gz-voice > * { min-width: 0; }
.gz-profile pre { margin: 0; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; max-width: 100%; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.7; max-height: 320px; overflow: auto; }
.gz-state { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; opacity: 0.75; }
.gz-state::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: 0.4; }
.gz-state.ok::before { background: var(--aicode-success, #2e7d32); opacity: 1; }
.gz-pairs { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; margin: 0; font-size: 12px; }
.gz-pairs dt { opacity: 0.6; }
.gz-pairs dd { margin: 0; word-break: break-all; }
.gz-lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.gz-lines li { display: flex; gap: 10px; align-items: baseline; }
.gz-lines strong { min-width: 64px; }
.gz-hint { margin: 0; font-size: 12px; line-height: 1.65; opacity: 0.72; }
.gz-empty {
  border: 1px dashed var(--gz-line);
  border-radius: var(--gz-radius);
  padding: 32px 24px;
  text-align: center;
  font-size: 13px;
  opacity: 0.7;
  line-height: 1.7;
}
.gz-error { margin: 0; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--aicode-error, #b3261e) 12%, transparent); font-size: 12px; }
@media (max-width: 640px) {
  .gz-voice { grid-template-columns: minmax(0, 1fr); }
  .gz-title { font-size: 22px; }
}
</style>
