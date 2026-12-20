<template>
  <div v-if="open" class="anim-drawer-mask" @click.self="emitClose">
    <div class="anim-drawer">
      <div class="anim-drawer-head">
        <h2>动画清单</h2>
        <button class="anim-drawer-close" type="button" aria-label="关闭" @click="emitClose">✕</button>
      </div>

      <!-- 角色切换：默认角色 + 已下载的姐妹角色 -->
      <div class="anim-role-switch">
        <button
          v-for="item in roleTabs"
          :key="item.id"
          type="button"
          class="anim-role-tab"
          :class="{ active: selectedRole === item.id }"
          @click="selectRole(item.id)"
        >{{ item.label }}</button>
      </div>

      <input
        v-model="keyword"
        class="sp-input anim-search"
        type="search"
        placeholder="搜索动画名或分类…"
      />

      <p v-if="roleNotInstalled" class="sp-hint anim-drawer-note">
        该角色的素材尚未下载，虚线框动画暂不可用。到「角色」页下载后即可播放。
      </p>

      <div class="anim-drawer-body">
        <template v-if="filtered.length === 0">
          <p class="sp-hint">没有匹配的动画。</p>
        </template>
        <template v-else>
          <div v-for="cat in filtered" :key="cat.cat" class="anim-group">
            <button class="anim-title" type="button" @click="toggle(cat.cat)">
              {{ expanded.has(cat.cat) ? '▾' : '▸' }}
              {{ cat.label }}（{{ cat.items.length }}）
            </button>
            <div v-if="expanded.has(cat.cat)" class="anim-list">
              <button
                v-for="item in cat.items"
                :key="item.name"
                type="button"
                class="anim-chip"
                :class="{ off: item.disabled, core: item.core, missing: !item.available }"
                :title="item.coresHint"
                @click="emitToggle(item.name)"
              >{{ displayName(item.name) }}</button>
            </div>
          </div>
        </template>
      </div>
      <p class="sp-hint anim-drawer-foot">点击动画名可禁用/启用；灰色空心表示尚未下载。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 动画清单抽屉：搜索 + 角色切换 + 按分类折叠。 */
import { computed, ref } from 'vue';
import type { AnimationGroup } from './tab-assets.vue';

export interface RoleAnimGroupSet {
  id: string;
  label: string;
  groups: AnimationGroup[];
}

const props = defineProps<{
  open: boolean;
  /** 默认角色的动画分组。 */
  groups: AnimationGroup[];
  /** 已下载的姐妹角色分组（每个角色一套 categories）。 */
  roleSets: RoleAnimGroupSet[];
}>();

const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'toggle', name: string): void;
}>();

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
.anim-drawer-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: flex-end;
  z-index: 50;
}

.anim-drawer {
  width: 100%;
  max-height: 82%;
  background: var(--aicode-surface, #fff);
  border-radius: 16px 16px 0 0;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.2);
}

.anim-drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.anim-drawer-head h2 {
  margin: 0;
  font-size: 0.95rem;
}

/* 紧凑的关闭按钮：不再占满一行。 */
.anim-drawer-close {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  opacity: 0.6;
  font-size: 0.9rem;
  cursor: pointer;
}

.anim-drawer-close:active {
  opacity: 0.9;
}

.anim-role-switch {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 2px;
}

.anim-role-switch::-webkit-scrollbar {
  display: none;
}

.anim-role-tab {
  flex: 0 0 auto;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(120, 120, 120, 0.28);
  background: transparent;
  color: inherit;
  font-size: 0.76rem;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.anim-role-tab.active {
  background: var(--aicode-primary, #4a5bd6);
  border-color: transparent;
  color: #fff;
}

.anim-search {
  flex: none;
}

.anim-drawer-body {
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.anim-title {
  display: block;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 6px 0;
  font-size: 0.78rem;
  opacity: 0.75;
  cursor: pointer;
}

.anim-drawer .anim-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 6px;
}

.anim-drawer-foot {
  flex: none;
}
</style>
