<template>
  <div v-if="open" class="anim-drawer-mask" @click.self="emitClose">
    <div class="anim-drawer" role="dialog" aria-label="动画清单">
      <div class="anim-drawer-head">
        <h2>动画清单</h2>
        <button class="anim-drawer-close" type="button" aria-label="关闭" @click="emitClose">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <!-- 角色切换：默认角色 + 已下载的姐妹角色 -->
      <div class="anim-role-switch">
        <button
          v-for="item in roleTabs"
          :key="item.id"
          type="button"
          class="anim-role-tab"
          :class="{ active: selectedRole === item.id }"
          :aria-pressed="selectedRole === item.id"
          @click="selectRole(item.id)"
        >{{ item.label }}</button>
      </div>

      <input
        v-model="keyword"
        class="sp-input anim-search"
        type="search"
        aria-label="搜索动画名或分类"
        placeholder="搜索动画名或分类…"
      />

      <div class="pet-pills"><button v-for="key in ['全部','收藏','最近','随机池']" :key="key" :aria-pressed="filter === key" @click="filter = key">{{ key }}</button></div>
      <section v-if="current" class="anim-editor">
        <ClipPreview v-if="current.available" :role-id="selectedRole" :animation="current.name" />
        <div>
          <strong>{{ displayName(current.name) }}</strong>
          <div class="pet-pills">
            <button :aria-pressed="!current.disabled" :disabled="lastIdle" @click="emitToggle(current.name)">{{ current.disabled ? '已禁用' : lastIdle ? '待机保留' : '已启用' }}</button>
            <button :aria-pressed="settings.favorites.includes(current.name)" @click="flip('favorites',current.name)">收藏</button>
            <button :aria-pressed="settings.randomPool.includes(current.name)" @click="flip('randomPool',current.name)">随机池</button>
          </div>
          <label>权重 <select class="sp-input" :value="settings.animationWeights[current.name] ?? 0" @change="weight(current.name,$event)"><option value="0">自动</option><option v-for="n in 5" :key="n" :value="n">{{ n }} 倍</option></select></label>
          <button v-for="target in targets" :key="target" class="sp-btn" :disabled="playing || !current.available || current.disabled" @click="play(current.name,target)">点播 · {{ target ? `同伴 ${target}` : '主宠' }}</button>
          <p class="sp-hint" role="status">{{ !current.available ? '尚未下载' : hint || (!targets.length ? '设为桌宠后可点播' : '') }}</p>
        </div>
      </section>
      <p v-if="roleNotInstalled" class="sp-hint anim-drawer-note">
        该角色的素材尚未下载，虚线框动画暂不可用。到「角色」页下载后即可播放。
      </p>

      <div class="anim-drawer-body">
        <template v-if="filtered.length === 0">
          <p class="sp-hint">没有匹配的动画。</p>
        </template>
        <template v-else>
          <div v-for="cat in filtered" :key="cat.cat" class="anim-group">
            <button class="anim-title" type="button" :aria-expanded="expanded.has(cat.cat)" @click="toggle(cat.cat)">
              {{ cat.label }} <span>{{ cat.items.length }}</span>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            <div v-if="expanded.has(cat.cat)" class="anim-list">
              <button
                v-for="item in cat.items"
                :key="item.name"
                type="button"
                class="anim-chip"
                :class="{ off: item.disabled, core: item.core, missing: !item.available }"
                :title="item.coresHint"
                :aria-pressed="selected === item.name"
                @click="selected = selected === item.name ? '' : item.name; hint = ''"
              >{{ displayName(item.name) }}</button>
            </div>
          </div>
        </template>
      </div>
      <p class="sp-hint anim-drawer-foot">点名称预览和管理。随机池按角色生效，空池使用默认动作；自动权重下收藏为 2 倍。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 动画清单抽屉：搜索 + 角色切换 + 按分类折叠。 */
import { computed, ref, watch } from 'vue';
import { visibleSlots, type PetSettings } from '../../core/settings';
import ClipPreview from './clip-preview.vue';
import type { AnimationGroup } from './tab-assets.vue';

export interface RoleAnimGroupSet {
  id: string;
  label: string;
  groups: AnimationGroup[];
}

const props = defineProps<{
  open: boolean;
  settings: PetSettings;
  recent: string[];
  /** 默认角色的动画分组。 */
  groups: AnimationGroup[];
  /** 已下载的姐妹角色分组（每个角色一套 categories）。 */
  roleSets: RoleAnimGroupSet[];
}>();

const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'played', name: string): void;
  (event: 'save'): void;
  (event: 'toggle', name: string): void;
}>();

const filter = ref('全部');
const selected = ref('');
const playing = ref(false);
const hint = ref('');
const targets = computed(() => visibleSlots(props.settings).flatMap((id,i) => id === selectedRole.value ? [i] : []));
const current = computed(() => activeGroups.value.flatMap(g => g.items).find(i => i.name === selected.value));
const lastIdle = computed(() => current.value?.cat === 'idle' && !current.value.disabled &&
  !activeGroups.value.some(g => g.cat === 'idle' && g.items.some(i => i.available && !i.disabled && i.name !== selected.value)));
function flip(key: 'favorites' | 'randomPool', name: string) {
  const list = props.settings[key];
  props.settings[key] = list.includes(name) ? list.filter(n => n !== name) : [...list, name];
  emit('save');
}
function weight(name: string, e: Event) {
  const n = Number((e.target as HTMLSelectElement).value);
  if (n) props.settings.animationWeights[name] = n;
  else delete props.settings.animationWeights[name];
  emit('save');
}
async function play(animation: string, slot: number) {
  playing.value = true;
  try {
    await aicode.invoke('ui.pet.play', {animation, slot});
    emit('played', animation);
    if (selected.value === animation) hint.value = '已开始播放';
  } catch (error) {
    if (selected.value === animation) hint.value = (error as Error).message;
  } finally { playing.value = false; }
}
const keyword = ref('');
const expanded = ref<Set<string>>(new Set());
const selectedRole = ref('default');

const roleTabs = computed(() => [
  { id: 'default', label: '默认角色' },
  ...props.roleSets.map((set) => ({ id: set.id, label: set.label }))
]);

const activeGroups = computed<AnimationGroup[]>(() => {
  if (selectedRole.value === 'default') return props.groups;
  return props.roleSets.find((set) => set.id === selectedRole.value)?.groups ?? [];
});

/** 当前选中的角色是不是还没下载完。 */
const roleNotInstalled = computed(() => {
  if (selectedRole.value === 'default') return false;
  const set = props.roleSets.find((item) => item.id === selectedRole.value);
  if (!set) return false;
  return set.groups.every((g) => g.items.every((item) => !item.available));
});

const filtered = computed<AnimationGroup[]>(() => {
  const q = keyword.value.trim().toLowerCase();
  if (filter.value !== '全部') {
    const list = filter.value === '最近' ? props.recent : filter.value === '收藏' ? props.settings.favorites : props.settings.randomPool;
    const items = new Map(activeGroups.value.flatMap(g => g.items.map(i => [i.name, i] as const)));
    const rows = list.flatMap(name => items.has(name) && name.toLowerCase().includes(q) ? [items.get(name)!] : []);
    return rows.length ? [{cat: filter.value, label: filter.value, items: rows}] : [];
  }
  return activeGroups.value
    .map((g) => ({
      ...g,
      items: q
        ? g.items.filter(
            (it) => it.name.toLowerCase().includes(q) || g.label.toLowerCase().includes(q)
          )
        : g.items
    }))
    .filter((g) => g.items.length > 0);
});

watch([selectedRole, filter, () => props.open], () => {
  selected.value = hint.value = '';
  expanded.value = new Set([filter.value]);
});
function selectRole(id: string): void {
  if (selectedRole.value === id) return;
  selectedRole.value = id;
  expanded.value = new Set();
  keyword.value = '';
}

function toggle(cat: string): void {
  const next = new Set(expanded.value);
  if (next.has(cat)) next.delete(cat);
  else next.add(cat);
  expanded.value = next;
}

function emitClose(): void {
  emit('close');
}

/** 角色素材名带 `<roleId>--` 前缀，展示时去掉前缀。 */
function displayName(name: string): string {
  const at = name.indexOf('--');
  return at > 0 ? name.slice(at + 2) : name;
}

function emitToggle(name: string): void {
  emit('toggle', name);
}
</script>

<style>
.anim-editor { display:grid; grid-template-columns: minmax(0,1fr) 2fr; align-items:center; gap:8px; background:var(--sp-tint); border-radius:14px; padding:8px; font-size:.8rem; }
.anim-editor .sp-input { width:auto; padding:4px; }
.anim-editor .sp-btn { padding:4px 7px; font-size:.8rem; }
.anim-editor .sp-hint { margin:0; }
.anim-editor .pet-pills { gap:3px; margin:5px 0; }
.anim-editor .pet-pills button { padding:5px; font-size:.75rem; }
.anim-drawer .anim-chip[aria-pressed="true"] { outline:2px solid var(--sp-accent); }
.anim-drawer-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 50;
}

.anim-drawer {
  width: 100%;
  max-width: 720px;
  max-height: 88%;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
  border-radius: 16px 16px 0 0;
  padding: 12px var(--sp-gutter) calc(12px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.anim-drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.anim-drawer-head h2 {
  margin: 0;
  font-size: 1.0625rem;
}

/* 紧凑的关闭按钮：不再占满一行。 */
.anim-drawer-close {
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 12px;
  background: var(--sp-fill);
  color: var(--sp-muted);
}

.anim-role-switch {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  flex: none;
  scrollbar-width: thin;
  margin: -4px;
  padding: 4px;
}

.anim-role-tab {
  flex: 0 0 auto;
  min-height: 40px;
  padding: 7px 12px;
  border-radius: 10px;
  border: 1px solid var(--sp-line);
  background: transparent;
  color: var(--sp-muted);
  font-size: 0.8125rem;
}

.anim-role-tab.active {
  background: var(--sp-tint);
  border-color: var(--sp-primary);
  color: var(--sp-accent);
  font-weight: 600;
}

.anim-search {
  flex: none;
}

.anim-drawer-body {
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 90px;
  margin: -4px;
  padding: 4px;
}

.anim-title {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  text-align: left;
  border: 0;
  border-radius: 10px;
  background: transparent;
  padding: 8px 4px;
  font-weight: 600;
}

.anim-title span {
  color: var(--sp-muted);
  font-size: 0.8125rem;
}

.anim-title svg {
  margin-left: auto;
  flex: none;
  color: var(--sp-muted);
}

.anim-title[aria-expanded="true"] svg {
  transform: rotate(180deg);
}

.anim-drawer .anim-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 12px;
}

.anim-drawer-foot {
  flex: none;
}
</style>
