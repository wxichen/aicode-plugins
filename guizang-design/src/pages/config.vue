<template>
  <div class="gz-page" v-cloak>
    <header class="gz-head">
      <svg class="gz-mark" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M3 9h18m-11 0v12m3.5-8H18m-4.5 4h3" />
      </svg>
      <div class="gz-head-main">
        <span class="gz-eyebrow">{{ t('brand.name') }}</span>
        <h1 class="gz-title">{{ activeView.title }}</h1>
      </div>
      <button class="gz-icon" :title="t('viewer.close')" :aria-label="t('viewer.closeLabel')" @click="closePage">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
      <p v-if="activeView.desc !== activeView.title" class="gz-desc">{{ activeView.desc }}</p>
    </header>

    <nav class="gz-rail" role="tablist" :aria-label="t('nav.label')">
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

    <p v-if="error" class="gz-error" role="alert">{{ error }}</p>

    <section v-if="loading" class="gz-empty" role="status">{{ t('loading') }}</section>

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
            :style="{ '--gz-dot': skill.dot }"
            :disabled="drafting || collecting" @click="startDraft(skill.starter)"
          >
            <span class="gz-banner-text">
              <span class="gz-banner-title">{{ skill.title }}</span>
              <span class="gz-mono">{{ skill.family }}</span>
            </span>
            <svg class="gz-banner-go" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 12h16m-6-6 6 6-6 6" />
            </svg>
            <span class="gz-banner-desc">{{ skill.blurb }}</span>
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
              <button v-if="canThumb(work)" class="gz-btn ghost" :disabled="thumbing.has(work.id)" @click="makeThumb(work)">
                {{ thumbing.has(work.id) ? t('work.thumbing') : t('work.thumb') }}
              </button>
              <button class="gz-btn" :disabled="drafting || collecting" @click="nextOfWork(work)">{{ t('work.next') }}</button>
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
            <button class="gz-btn" :disabled="drafting || collecting" @click="startDraft(recipe.prompt)">{{ t('flow.use') }}</button>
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
            <button class="gz-btn ghost" :disabled="drafting || collecting" @click="startDraft(voiceArticlesPrompt)">{{ t('voice.articles') }}</button>
            <button v-if="voice.exists" class="gz-btn ghost danger" :disabled="clearing || collecting" @click="clearVoice">
              {{ clearing ? t('voice.clearing') : t('voice.clear') }}
            </button>
          </div>
          <div v-if="showPicker" class="gz-panel gz-picker">
            <div class="gz-picker-head">
              <span class="gz-mono">{{ t('voice.pickTitle') }}</span>
              <button class="gz-btn ghost" :disabled="collecting" @click="toggleAll">{{ allPicked ? t('voice.pickNone') : t('voice.pickAll') }}</button>
            </div>
            <p class="gz-hint">{{ t('voice.pickHint', pickedSessions.length, sessionList.length) }}</p>
            <label v-for="item in sessionList" :key="item.id" class="gz-pick-row">
              <input v-model="pickedSessions" :disabled="collecting" type="checkbox" :value="item.id" />
              <span>{{ item.title || t('voice.untitled') }}</span>
              <small>{{ formatDate(item.updatedAt) }}</small>
            </label>
            <div v-if="collecting" class="gz-progress" role="status">
              <span class="gz-mono">{{ t('voice.collecting', collected, pickedSessions.length) }}</span>
              <button class="gz-btn ghost danger" @click="cancelCollect">{{ t('voice.cancel') }}</button>
            </div>
            <button v-else class="gz-btn" :disabled="clearing || drafting || !pickedSessions.length" @click="runCollect">
              {{ t('voice.collectPicked', pickedSessions.length) }}
            </button>
          </div>
        </div>
      </section>

      <section v-else-if="route === 'works'" class="gz-stack">
        <input v-model="query" class="gz-search" type="search" :placeholder="t('works.search')" :aria-label="t('works.search')" />
        <div class="gz-toolbar">
          <button
            v-for="pill in skillPills"
            :key="pill.id"
            class="gz-pill"
            :class="{ on: skillFilter === pill.id }"
            :aria-pressed="skillFilter === pill.id"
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
              <button v-if="canThumb(work)" class="gz-btn ghost" :disabled="thumbing.has(work.id)" @click="makeThumb(work)">
                {{ thumbing.has(work.id) ? t('work.thumbing') : t('work.thumb') }}
              </button>
              <button class="gz-btn" :disabled="drafting || collecting" @click="nextOfWork(work)">{{ t('work.next') }}</button>
              <button class="gz-icon danger" :title="t('work.remove')" :aria-label="t('work.removeLabel')" @click="remove(work)">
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
          <button class="gz-btn" :disabled="drafting || collecting" @click="startDraft(recipe.prompt)">{{ t('flow.use') }}</button>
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
            <button class="gz-btn ghost" :disabled="drafting || collecting" @click="startDraft(voiceArticlesPrompt)">{{ t('voice.articles') }}</button>
            <button v-if="voice.exists" class="gz-btn ghost danger" :disabled="clearing || collecting" @click="clearVoice">
              {{ clearing ? t('voice.clearing') : t('voice.clear') }}
            </button>
          </div>
          <div v-if="showPicker" class="gz-panel gz-picker">
            <div class="gz-picker-head">
              <span class="gz-mono">{{ t('voice.pickTitle') }}</span>
              <button class="gz-btn ghost" :disabled="collecting" @click="toggleAll">{{ allPicked ? t('voice.pickNone') : t('voice.pickAll') }}</button>
            </div>
            <p class="gz-hint">{{ t('voice.pickHint', pickedSessions.length, sessionList.length) }}</p>
            <label v-for="item in sessionList" :key="item.id" class="gz-pick-row">
              <input v-model="pickedSessions" :disabled="collecting" type="checkbox" :value="item.id" />
              <span>{{ item.title || t('voice.untitled') }}</span>
              <small>{{ formatDate(item.updatedAt) }}</small>
            </label>
            <div v-if="collecting" class="gz-progress" role="status">
              <span class="gz-mono">{{ t('voice.collecting', collected, pickedSessions.length) }}</span>
              <button class="gz-btn ghost danger" @click="cancelCollect">{{ t('voice.cancel') }}</button>
            </div>
            <button v-else class="gz-btn" :disabled="clearing || drafting || !pickedSessions.length" @click="runCollect">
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
            :aria-pressed="exampleFilter === pill.id"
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
              <button class="gz-btn" :disabled="drafting || collecting" @click="startDraft(examplePrompt(example))">{{ t('work.next') }}</button>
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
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
const thumbing = ref(new Set<string>());
const drafting = ref(false);
let worksRequest = 0;
let disposed = false;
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
  if (drafting.value || disposed) return;
  drafting.value = true;
  try {
    const created = await aicode.chat.createSession({ mode: 'build' });
    if (disposed) return;
    await aicode.chat.openSession(created.session.id);
    if (disposed) return;
    await aicode.chat.setDraft(prompt, { sessionId: created.session.id });
    if (!disposed) await aicode.ui.close();
  } catch (err) {
    error.value = t('draft.startFailed', String((err as Error).message || err));
  } finally {
    drafting.value = false;
  }
}

function nextOfWork(work: WorkItem): void {
  const prompt =
    lang.value === 'en'
      ? `Use the ${skillShort(work.skill)} skill: make a new piece in the style and layout of "${work.title}" from the work library (${work.root}/${work.entry})${work.theme ? `, theme ${work.theme}` : ''}. Look at that work first.\n\nNew content:\n`
      : `用${skillShort(work.skill)}技能：参考作品库里的「${work.title}」（${work.root}/${work.entry}）的风格和版式${work.theme ? `，主题用 ${work.theme}` : ''}，做一份新的。先看一下这份作品，再开始。\n\n新内容：\n`;
  void startDraft(prompt);
}

function examplePrompt(example: ExampleItem): string {
  return lang.value === 'en'
      ? `Use the ${skillShort(example.skill)} skill. Look at the official example "${example.title}" (assets/examples/${example.entry}) with the plugin__wxichen_guizang_design__package tool, then make a new piece in the same style.\n\nNew content:\n`
      : `用${skillShort(example.skill)}技能。先用 plugin__wxichen_guizang_design__package 工具（action: read, kind: example, path: ${example.entry}）看一遍官方示例「${example.title}」，再按同样的风格做一份新的。\n\n新内容：\n`;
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
  if (thumbing.value.has(work.id)) return;
  thumbing.value.add(work.id);
  try {
    await aicode.invoke('tools.library', { action: 'thumb', id: work.id });
    await aicode.toast(t('work.thumbDone'));
    await loadWorks();
  } catch (err) {
    await aicode.toast(t('work.thumbFailed', String((err as Error).message || err)));
  } finally {
    thumbing.value.delete(work.id);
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
  if (collecting.value || clearing.value || drafting.value || !pickedSessions.value.length) return;
  collecting.value = true;
  cancelled.value = false;
  collected.value = 0;
  try {
    const chunks: string[] = [];
    for (const id of pickedSessions.value) {
      if (cancelled.value) break;
      const session = sessionList.value.find((item) => item.id === id);
      chunks.push(`- ${session?.title || t('voice.untitled')}（${id}）`);
      // 每次只让 handler 处理一个会话，页面才有机会刷新进度并响应取消
      await aicode.invoke('tools.voice', { action: 'collect', sessionIds: [id] });
      if (disposed) return;
      collected.value += 1;
    }
    if (cancelled.value) {
      await aicode.toast(t('voice.cancelled'));
      return;
    }
    await aicode.toast(t('voice.collected', String(collected.value)));
    if (cancelled.value || disposed) return;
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
  if (collecting.value || clearing.value || !confirm(t('voice.clearConfirm'))) return;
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
  const request = ++worksRequest;
  const result = await aicode.invoke<{ works: WorkItem[] }>('tools.library', { action: 'list' });
  if (request === worksRequest && !disposed) works.value = result.works || [];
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

onBeforeUnmount(() => {
  disposed = true;
  cancelCollect();
});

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
:global(html) {
  --gz-paper: var(--aicode-bg, #f7f6f3);
  --gz-ink: var(--aicode-on-surface, #191819);
  --gz-card: var(--aicode-surface, #fff);
  --gz-accent: var(--aicode-primary, #244cad);
  --gz-error: var(--aicode-error, #b3261e);
  --gz-success: var(--aicode-success, #24744f);
  font-size: calc(16px * var(--aicode-font-scale, 1));
}
@media (prefers-color-scheme: dark) {
  :global(html) {
    --gz-paper: var(--aicode-bg, #141518);
    --gz-ink: var(--aicode-on-surface, #ededf1);
    --gz-card: var(--aicode-surface, #202126);
    --gz-accent: var(--aicode-primary, #adbeff);
    --gz-error: var(--aicode-error, #ffb4ab);
    --gz-success: var(--aicode-success, #84d9ae);
  }
}
:global(body) { margin: 0; background: var(--gz-paper); }
:global(#app) { width: 100%; }
.gz-page, .gz-page * { box-sizing: border-box; min-width: 0; }
.gz-page {
  --gz-muted: color-mix(in srgb, var(--gz-ink) 69%, var(--gz-card));
  --gz-line: color-mix(in srgb, var(--gz-ink) 22%, transparent);
  --gz-line-soft: color-mix(in srgb, var(--gz-ink) 12%, transparent);
  --gz-fill: color-mix(in srgb, var(--gz-ink) 5%, var(--gz-card));
  --gz-tint: color-mix(in srgb, var(--gz-accent) 11%, var(--gz-card));
  --gz-accent-ink: color-mix(in srgb, var(--gz-accent) 72%, var(--gz-ink));
  --gz-radius: 16px;
  --gz-pad: 16px;
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 16px var(--gz-pad) calc(40px + env(safe-area-inset-bottom, 0px));
  color: var(--gz-ink);
  display: flex;
  flex-direction: column;
  gap: 16px;
  font-family: var(--aicode-font-sans, system-ui, -apple-system, sans-serif);
  font-size: 0.875rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  overflow-wrap: anywhere;
  accent-color: var(--gz-accent);
}
button, input {
  max-width: 100%;
  font: inherit;
  color: inherit;
  overflow-wrap: anywhere;
  transition: color 140ms, background-color 140ms, border-color 140ms;
}
button { cursor: pointer; }
button:disabled { cursor: default; opacity: 0.5; }
:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 2px; }
.gz-head {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) 40px;
  align-items: center;
  gap: 10px 12px;
}
.gz-mark {
  width: 40px;
  height: 40px;
  padding: 8px;
  border-radius: 12px;
  color: var(--gz-accent);
  background: var(--gz-tint);
}
.gz-eyebrow, .gz-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.75rem;
  letter-spacing: 0.035em;
  color: var(--gz-muted);
}
.gz-eyebrow { display: block; color: var(--gz-accent-ink); letter-spacing: 0.09em; text-transform: uppercase; }
.gz-title {
  margin: 1px 0 0;
  font-size: 1.375rem;
  line-height: 1.3;
  letter-spacing: -0.015em;
  font-weight: 650;
  text-wrap: balance;
}
.gz-desc { grid-column: 1 / -1; }
.gz-rail {
  display: grid;
  grid-template-columns: repeat(6, auto);
  gap: 4px;
  border: 1px solid var(--gz-line-soft);
  background: var(--gz-card);
  border-radius: 16px;
  padding: 4px;
}
.gz-tab {
  border: 1px solid transparent;
  border-radius: 11px;
  background: transparent;
  color: var(--gz-muted);
  padding: 6px 4px;
  font-size: 0.8125rem;
  min-height: 42px;
  text-wrap: balance;
}
.gz-tab.on, .gz-pill.on {
  background: var(--gz-tint);
  color: var(--gz-accent-ink);
  font-weight: 650;
}
.gz-count {
  margin-left: 2px;
  font-family: ui-monospace, monospace;
  font-size: 0.75rem;
}
.gz-stack { display: flex; flex-direction: column; gap: 16px; }
.gz-stats, .gz-banners, .gz-grid, .gz-flows, .gz-voice {
  display: grid;
  gap: 12px;
}
.gz-stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.gz-stat, .gz-banner, .gz-card, .gz-flow, .gz-row, .gz-panel {
  border: 1px solid var(--gz-line-soft);
  border-radius: var(--gz-radius);
  padding: var(--gz-pad);
  background: var(--gz-card);
}
.gz-stat {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 6px;
  padding: 12px;
}
.gz-stat .gz-mono { font-weight: 550; color: var(--gz-ink); }
.gz-stat strong {
  font-size: 1.25rem;
  line-height: 1.2;
  letter-spacing: -0.02em;
}
small { font-size: 0.75rem; color: var(--gz-muted); }
.gz-stat small { flex-basis: 100%; }
/* 区块标题：编号做成小方块，右侧延伸一条淡线，把首页切成清晰的段。 */
.gz-section-head { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.gz-section-head h2 { margin: 0; font-size: 1rem; font-weight: 650; }
.gz-section-head .gz-mono {
  flex: none;
  border-radius: 7px;
  padding: 3px 7px;
  color: var(--gz-accent-ink);
  background: var(--gz-tint);
  font-weight: 600;
}
.gz-section-head::after {
  content: '';
  flex: 1 1 auto;
  height: 1px;
  background: var(--gz-line-soft);
}
.gz-banners { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.gz-banner {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 20px;
  align-items: center;
  align-content: start;
  gap: 8px;
  text-align: left;
}
.gz-banner-go { color: var(--gz-muted); }
.gz-banner-text { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.gz-banner-title { font-size: 0.9375rem; font-weight: 650; }
.gz-banner-title::before {
  content: '';
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: var(--gz-dot);
  margin-right: 8px;
  vertical-align: 1px;
}
.gz-banner-desc { grid-column: 1 / -1; }
.gz-banner-desc, .gz-desc, .gz-flow p, .gz-row p, .gz-hint {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.65;
  color: var(--gz-muted);
}
.gz-grid, .gz-flows { grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); }
.gz-card {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.gz-thumb {
  aspect-ratio: 4 / 3;
  display: grid;
  place-items: center;
  background: var(--gz-fill);
  font-size: 0.8125rem;
  overflow: hidden;
}
.gz-thumb img { width: 100%; height: 100%; object-fit: cover; }
.gz-thumb.missing { color: var(--gz-error); }
.gz-mock { width: 100%; height: 100%; padding: 14px; display: flex; flex-direction: column; gap: 7px; justify-content: flex-end; position: relative; }
.gz-mock::before { content: ''; position: absolute; inset: 12px 12px auto; height: 46%; border-radius: 4px; background: color-mix(in srgb, var(--gz-dot) 22%, transparent); }
.gz-mock-bar { height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--gz-ink) 26%, transparent); }
.gz-mock-bar.short { width: 52%; }
.gz-mock-tag { position: absolute; inset: 18px 20px auto; font-family: ui-monospace, monospace; font-size: 0.75rem; letter-spacing: 0.06em; }
.gz-card-body { padding: 12px; display: flex; flex-direction: column; gap: 4px; }
.gz-card-body strong { font-size: 0.9375rem; }
.gz-card-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0 12px 12px; margin-top: auto; }
.gz-card-foot small { flex-basis: 100%; }
.gz-card-foot .gz-btn { flex: 1 1 auto; padding-inline: 9px; }
.gz-btn {
  border: 1px solid transparent;
  background: var(--gz-ink);
  color: var(--gz-card);
  border-radius: 11px;
  padding: 9px 12px;
  font-size: 0.8125rem;
  font-weight: 550;
  line-height: 1.4;
  min-height: 42px;
}
.gz-btn.ghost { background: transparent; color: var(--gz-ink); border-color: var(--gz-line); }
.gz-btn.ghost.danger { color: var(--gz-error); border-color: color-mix(in srgb, var(--gz-error) 35%, transparent); }
.gz-icon {
  display: grid;
  place-items: center;
  border: 1px solid var(--gz-line-soft);
  background: var(--gz-card);
  color: var(--gz-muted);
  padding: 0;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  flex: none;
}
.gz-icon svg { width: 20px; height: 20px; }
.gz-icon.danger { color: var(--gz-error); }
.gz-flow, .gz-panel, .gz-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gz-flow > .gz-mono { color: var(--gz-accent-ink); font-weight: 600; }
.gz-flow h3 { margin: 0; font-size: 0.9375rem; }
.gz-flow .gz-btn { margin-top: auto; }
.gz-steps { display: flex; flex-wrap: wrap; gap: 6px; }
.gz-step { background: var(--gz-fill); border-radius: 8px; padding: 4px 8px; font-size: 0.75rem; }
.gz-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.gz-search {
  width: 100%;
  border: 1px solid var(--gz-line);
  border-radius: 12px;
  padding: 10px 14px;
  background: var(--gz-card);
  min-height: 44px;
}
.gz-search::placeholder { color: var(--gz-muted); }
.gz-search:focus { border-color: var(--gz-accent); }
.gz-pill {
  border: 1px solid var(--gz-line-soft);
  background: var(--gz-card);
  color: var(--gz-muted);
  border-radius: 10px;
  padding: 7px 10px;
  font-size: 0.8125rem;
  min-height: 40px;
}
.gz-pill.on { border-color: var(--gz-accent); }
.gz-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.gz-row > div:first-child { flex: 1 1 290px; }
.gz-row strong { font-size: 0.9375rem; margin-right: 8px; }
.gz-row p { margin-top: 6px; }
.gz-row-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.gz-row-actions .gz-btn { flex: 1 1 auto; }
.gz-panel > .gz-mono, .gz-picker-head .gz-mono {
  font: inherit;
  color: var(--gz-ink);
  font-weight: 650;
  font-size: 0.9375rem;
}
.gz-picker { grid-column: 1 / -1; }
.gz-picker-head, .gz-progress {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}
.gz-pick-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 10px;
  min-height: 44px;
  font-size: 0.8125rem;
  padding: 8px 10px;
  border-radius: 10px;
  cursor: pointer;
}
.gz-pick-row + .gz-pick-row { margin-top: -8px; }
.gz-pick-row input { width: 18px; height: 18px; margin: 0; }
.gz-pick-row:has(input:checked) { background: var(--gz-tint); color: var(--gz-accent-ink); }
.gz-pick-row span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.gz-voice { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
.gz-profile pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, monospace;
  font-size: 0.8125rem;
  line-height: 1.7;
  max-height: 320px;
  overflow: auto;
}
.gz-state {
  --state: var(--gz-muted);
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 99px;
  padding: 5px 10px;
  font-size: 0.75rem;
  font-weight: 550;
  background: color-mix(in srgb, var(--state) 11%, var(--gz-card));
  color: color-mix(in srgb, var(--state) 68%, var(--gz-ink));
}
.gz-state::before { content: ''; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--state); }
.gz-state.ok { --state: var(--gz-success); }
.gz-pairs { display: grid; grid-template-columns: fit-content(38%) minmax(0, 1fr); gap: 10px 14px; margin: 0; font-size: 0.8125rem; }
.gz-pairs dt { color: var(--gz-muted); }
.gz-pairs dd { margin: 0; }
.gz-lines { list-style: none; margin: 0; padding: 0; font-size: 0.8125rem; }
.gz-lines li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; align-items: baseline; padding: 10px 0; }
.gz-lines li + li { border-top: 1px solid var(--gz-line-soft); }
.gz-lines li:last-child { padding-bottom: 0; }
.gz-empty {
  border: 1px dashed var(--gz-line);
  background: var(--gz-card);
  border-radius: var(--gz-radius);
  padding: 24px var(--gz-pad);
  text-align: center;
  font-size: 0.8125rem;
  color: var(--gz-muted);
  line-height: 1.7;
}
.gz-error {
  margin: 0;
  padding: 10px 12px;
  border-radius: 12px;
  color: color-mix(in srgb, var(--gz-error) 76%, var(--gz-ink));
  background: color-mix(in srgb, var(--gz-error) 10%, var(--gz-card));
  font-size: 0.8125rem;
}
@media (max-width: 640px) {
  .gz-rail { grid-template-columns: 1fr 1.15fr 1.35fr; }
  .gz-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .gz-voice { grid-template-columns: minmax(0, 1fr); }
  .gz-row-actions { flex: 1 1 100%; }
}
@media (max-width: 500px) {
  .gz-banners { grid-template-columns: minmax(0, 1fr); }
  .gz-pick-row { grid-template-columns: 18px minmax(0, 1fr); }
  .gz-pick-row input { grid-row: span 2; }
  .gz-pick-row small { grid-column: 2; }
}
@media (max-width: 360px) {
  .gz-page { --gz-pad: 12px; gap: 12px; }
  .gz-head { gap: 8px; }
  .gz-title { font-size: 1.25rem; }
  .gz-tab { padding-inline: 2px; }
}
@media (hover: hover) {
  .gz-banner:hover { border-color: var(--gz-dot); }
  .gz-banner:hover .gz-banner-go { color: var(--gz-ink); }
  button:enabled:hover::after, .gz-pick-row:hover::after { opacity: 0.05; }
}
button, .gz-pick-row {
  position: relative;
  -webkit-tap-highlight-color: transparent;
}
button::after, .gz-pick-row::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: currentColor;
  opacity: 0;
  transition: opacity 150ms ease-out;
}
button:enabled:active::after, .gz-pick-row:active::after {
  opacity: 0.11;
  transition-duration: 35ms;
}
@media (prefers-reduced-motion: reduce) {
  button, input, button::after, .gz-pick-row::after { transition: none; }
}
</style>
