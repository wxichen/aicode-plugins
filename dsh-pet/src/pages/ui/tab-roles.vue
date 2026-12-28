<template>
  <div>
    <div class="sp-block">
      <h2>角色槽位</h2>
      <p class="sp-hint">最多同时显示 3 位角色。选择后自动保存，同伴可设为不启用。</p>

      <div class="slot-list">
        <div v-for="(slot, index) in settings.roles.slots" :key="index" class="slot-row">
          <label class="slot-title" :for="'role-slot-' + index">{{ index === 0 ? '主桌宠' : '同伴 ' + index }}</label>
          <select :id="'role-slot-' + index" class="sp-input" :value="slot" @change="pickSlot(index, $event)">
            <option v-if="index > 0" value="">不启用</option>
            <option value="default">蓝毛小女仆（默认）</option>
            <option v-if="slot && slot !== 'default' && !roles.some(role => role.id === slot)" :value="slot" disabled>{{ slot }}</option>
            <option v-for="role in roles" :key="role.id" :value="role.id" :disabled="!role.installed">
              {{ role.name }}{{ role.installed ? '' : '（未下载）' }}
            </option>
          </select>
          <details v-if="slot"><summary>独立设置</summary>
            <label>大小 · {{ settings.slots[index].size || '跟随全局' }}<input type="range" class="sp-slider" :value="settings.slots[index].size || settings.pet.size" :min="SIZE_MIN" :max="SIZE_MAX" @change="settings.slots[index].size=Number(($event.target as HTMLInputElement).value); emit('save')"></label>
            <button class="sp-link" @click="settings.slots[index].size=0; emit('save')">跟随全局大小</button>
            <label class="sp-field">点击音效<select class="sp-input" v-model="settings.slots[index].sound" @change="emit('save')"><option value="inherit">跟随全局</option><option value="on">开启</option><option value="off">关闭</option></select></label>
            <label class="sp-field">随机频率<select class="sp-input" v-model.number="settings.slots[index].frequency" @change="emit('save')"><option v-for="n in [0,0.5,1,1.5,2,3]" :key="n" :value="n">{{ n ? n+' 倍' : '关闭' }}</option></select></label>
            <label><input type="checkbox" v-model="settings.slots[index].follow" @change="emit('save')"> 参与工作联动</label>
          </details>
        </div>
      </div>
      <label class="sp-row"><span>同伴互动与错峰庆祝</span><input type="checkbox" v-model="settings.together" @change="emit('save')"></label>
    </div>

    <div class="sp-block">
      <h2>角色图鉴 <small>{{ roles.length }} 位 · 已用约 {{ usedSpace }} MB</small></h2>
      <p class="sp-hint">
        还需约 {{ remaining }} MB 可补齐全部角色。可先下载单段待机预览，安装时会复用。
      </p>

      <div class="sp-actions">
        <button
          class="sp-btn primary"
          :disabled="busy || allRolesInstalled"
          @click="emitDownloadAll"
        >{{ allRolesInstalled ? '全部角色已下载' : roleDownloadBusy ? '继续下载其余角色' : '下载全部角色' }}</button>
        <button v-if="roleDownloadBusy" class="sp-btn ghost" :disabled="busy" @click="emitCancelDownloads">取消</button>
      </div>

      <p v-if="roleHint" class="sp-hint" role="status">{{ roleHint }}</p>
      <div class="pet-pills"><button v-for="key in ['全部','已下载','使用中','收藏']" :key="key" :aria-pressed="filter===key" @click="filter=key">{{ key }}</button></div>
      <p v-if="!filtered.length" class="sp-hint">当前筛选下没有角色。</p>
      <div class="role-grid">
        <div
          v-for="role in filtered"
          :key="role.id"
          class="role-card"
          :class="{ installed: role.installed, active: usedRoleIds.has(role.id) }"
        >
          <button class="role-portrait" :aria-expanded="expanded===role.id" @click="expanded=expanded===role.id?'':role.id">
            <ClipPreview v-if="role.installed || role.hasPreview" :key="role.id + (expanded===role.id)" :role-id="role.id" :still="expanded!==role.id" />
            <svg v-else class="role-placeholder" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M7 22 8 9Q8 6 11 8L19 14Q24 13 29 14L37 8Q40 6 40 9L41 22C46 34 36 40 24 40S2 34 7 22Z" fill="var(--sp-surface)" />
              <path d="M16 24v2m16-2v2m-12 4q2 3 4 0 2 3 4 0M4 28l7 1m-6 5 6-2m33-4-7 1m6 5-6-2" />
            </svg>
            {{ expanded===role.id ? '收起资料' : '人设与动作' }}
          </button>
          <div class="role-card-head">
            <span class="role-name">{{ role.name }}</span>
            <span class="role-tag" :class="{ ok: role.installed }">
              {{ role.installed ? '已下载' : roleDownloadedText(role) }}
            </span>
          </div>
          <div class="role-meta">{{ role.assetCount }} 段 · {{ (bytes(role)/1e6).toFixed(1) }} MB</div>
          <button class="sp-link" :aria-pressed="settings.favoriteRoles.includes(role.id)" @click="favorite(role.id)">{{ settings.favoriteRoles.includes(role.id) ? '已收藏' : '收藏角色' }}</button>
          <div v-if="expanded===role.id" class="role-bio"><p>{{ role.persona }}</p><p>{{ role.assets?.join(' · ') }}</p></div>
          <!-- 下载进度：只对当前正在下载的这个角色显示，其余角色不受影响 -->
          <div v-if="isDownloadingRole(role.id) && roleProgress" class="role-progress">
            <div class="role-progress-row">
              <span>{{ roleProgress.done }} / {{ roleProgress.total }}</span>
              <span>{{ roleProgress.current }}</span>
            </div>
            <div class="sp-bar"><i :style="{ width: roleProgressPercent + '%' }"></i></div>
          </div>
          <div class="role-actions">
            <button v-if="previewing === role.id" class="sp-btn ghost" @click="emitCancelDownloads">取消预览下载</button>
            <button v-else-if="!role.id.startsWith('local-') && !role.installed && !role.hasPreview" class="sp-btn ghost" :disabled="downloading || busy" @click="emit('preview-role',role.id)">下载预览</button>
            <select v-if="role.installed" class="sp-input" :aria-label="`为${role.name}选择槽位`" @change="assign(role.id,$event)">
              <option value="">选择槽位</option>
              <option value="0">主桌宠</option>
              <option value="1">同伴 1</option>
              <option value="2">同伴 2</option>
            </select>
            <button
              v-if="!role.id.startsWith('local-') && !role.installed"
              class="sp-btn"
              :disabled="busy || isQueuedRole(role.id) || isDownloadingRole(role.id) || role.installed"
              @click="emitDownloadRole(role.id)"
            >{{ actionLabel(role) }}</button>
            <button
              v-if="role.installed || role.downloadedCount || role.id.startsWith('local-')"
              class="sp-btn danger"
              :disabled="busy || isDownloadingRole(role.id) || usedRoleIds.has(role.id)"
              @click="emitRemoveRole(role.id)"
            >{{ usedRoleIds.has(role.id) ? '使用中' : '删除素材' }}</button>
          </div>
        </div>
      </div>
    </div>

    <div class="sp-block">
      <h2>默认角色</h2>
      <p class="sp-hint">
        内置的蓝毛小女仆素材随插件包自带（不用下载）。如果想换回她，把主桌宠选为「蓝毛小女仆（默认）」即可。
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 「角色」页签：3 个槽位选择 + 16 位角色素材下载/删除。 */
import { computed, ref } from 'vue';
import ClipPreview from './clip-preview.vue';
import { SIZE_MIN, SIZE_MAX, type PetSettings } from '../../core/settings';

export interface RoleSummary {
  id: string;
  name: string;
  size: number;
  persona: string;
  installed: boolean;
  /** 已下载的素材数（用于进度显示）。 */
  downloadedCount?: number;
  assetCount: number;
  bytes?: Record<string, number>;
  downloadedBytes?: number;
  hasPreview?: boolean;
  assets: string[];
  categories?: Array<{ id: string; weight: number; actions: string[] }>;
  idle?: string[];
  turn?: string[];
  drag?: string[];
  clicks?: string[];
}

export interface RoleAssetProgress {
  total: number;
  done: number;
  ok: number;
  failed: number;
  current: string;
}

const props = defineProps<{
  settings: PetSettings;
  roles: RoleSummary[];
  downloading: boolean;
  previewing: string;
  /** 正在下载的角色 ID；`''` 是扩充素材包，`null` 空闲。 */
  activeRole: string | null;
  /** 排队等待下载的角色 ID 列表。 */
  roleQueue: string[];
  progress: RoleAssetProgress;
  busy: boolean;
  roleHint: string;
}>();

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'download-role', roleId: string): void;
  (event: 'preview-role', roleId: string): void;
  (event: 'download-all-roles'): void;
  (event: 'cancel-downloads'): void;
  (event: 'remove-role', roleId: string): void;
}>();

/** 当前槽位里已选的真实角色 id 集合（用于高亮「正在用」）。 */
const usedRoleIds = computed(() => {
  const out = new Set<string>();
  for (const id of props.settings.roles.slots) {
    if (id && id !== 'default') out.add(id);
  }
  return out;
});

/** 该角色是否正在下载。 */
function isDownloadingRole(roleId: string): boolean {
  return props.downloading && props.activeRole === roleId;
}

/** 该角色是否在排队等待下载。 */
function isQueuedRole(roleId: string): boolean {
  return props.roleQueue.includes(roleId) && props.activeRole !== roleId;
}

/** 角色下载是否进行中（任一角色下载或排队）。 */
const roleDownloadBusy = computed(() => {
  const activeRoleDownloading = props.downloading && props.activeRole !== '' && props.activeRole !== null;
  return activeRoleDownloading || props.roleQueue.length > 0;
});

const allRolesInstalled = computed(() => props.roles.length > 0 && props.roles.every((r) => r.installed));

/** 每个角色卡片上的按钮文字。 */
function actionLabel(role: RoleSummary): string {
  if (isDownloadingRole(role.id)) return '下载中…';
  if (isQueuedRole(role.id)) return '排队中';
  return '下载素材';
}

/** 进度条百分比（当前正在下载的角色）。 */
const roleProgressPercent = computed(() => {
  const p = props.progress;
  return p && p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
});

/** 该角色有下载进度时显示。 */
const roleProgress = computed<RoleAssetProgress | null>(() =>
  props.progress && props.progress.total > 0 ? props.progress : null
);

/** 未下载角色的副标题：显示已下载几段，下载中则给进度。 */
function roleDownloadedText(role: RoleSummary): string {
  if (isDownloadingRole(role.id)) return '下载中';
  if (isQueuedRole(role.id)) return '排队中';
  const done = role.downloadedCount ?? 0;
  if (done > 0) return `已下载 ${done}/${role.assetCount}`;
  return '未下载';
}

const expanded = ref('');
const filter = ref('全部');
const filtered = computed(() => props.roles.filter(r => filter.value === '全部' || (filter.value === '已下载' ? r.installed : filter.value === '收藏' ? props.settings.favoriteRoles.includes(r.id) : usedRoleIds.value.has(r.id))));
function bytes(role: RoleSummary) { return Object.values(role.bytes ?? {}).reduce((n, b) => n + b, 0); }
const usage = computed(() => props.roles.reduce((n,r) => n + (r.downloadedBytes ?? 0),0));
const usedSpace = computed(() => (usage.value / 1e6).toFixed(1));
const remaining = computed(() => ((props.roles.reduce((n,r) => n+bytes(r),0)-usage.value)/1e6).toFixed(1));
function favorite(id: string) {
  const ids = props.settings.favoriteRoles;
  props.settings.favoriteRoles = ids.includes(id) ? ids.filter(v => v !== id) : [...ids, id];
  emit('save');
}
function assign(id: string, event: Event) {
  const select = event.target as HTMLSelectElement;
  if (!select.value) return;
  props.settings.roles.slots[Number(select.value)] = id;
  select.value = '';
  emit('save');
}

function pickSlot(index: number, event: Event): void {
  const select = event.target as HTMLSelectElement;
  const slots = props.settings.roles.slots;
  const option = select.selectedOptions[0];
  if (!option || option.disabled) {
    select.value = slots[index];
    return;
  }
  if (slots[index] === option.value) return;
  slots[index] = option.value;
  emit('save');
}

function emitDownloadRole(roleId: string): void {
  emit('download-role', roleId);
}

function emitRemoveRole(roleId: string): void {
  emit('remove-role', roleId);
}

function emitDownloadAll(): void {
  emit('download-all-roles');
}

function emitCancelDownloads(): void {
  emit('cancel-downloads');
}
</script>

<style>
.slot-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: 10px;
  margin-top: 12px;
}

.slot-row {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.slot-row select {
  min-height: 44px;
  border-radius: 11px;
}

.slot-title {
  font-size: 0.875rem;
  font-weight: 600;
}

.role-meta, .role-progress-row {
  font-size: 0.75rem;
  color: var(--sp-muted);
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, max(8rem, 120px)), 1fr));
  gap: 10px;
  margin: 12px 0;
}

.role-portrait {
  display: grid;
  grid-template-rows: 84px auto;
  border: 0;
  border-radius: 10px;
  background: var(--sp-tint);
  color: var(--sp-accent);
  padding: 6px;
  font-size: 0.75rem;
}

.role-portrait .clip-preview { height: 100%; }
.role-placeholder { place-self: center; width: 44px; height: 44px; opacity: 0.75; }

.role-bio { font-size:.8rem; overflow-wrap:anywhere; max-height:14rem; overflow:auto; }
.role-card:has(.role-bio) { grid-column:1 / -1; }
.role-card {
  min-width: 0;
  border: 1px solid var(--sp-line);
  border-radius: 14px;
  padding: 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.role-card.active {
  border-color: var(--sp-primary);
  background: var(--sp-tint);
}

.role-card-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.role-name, .role-meta { text-align: center; }
.role-name { font-size: 0.875rem; font-weight: 600; }
.role-card .sp-link { margin: 0; }
.role-card .sp-link::after { inset: 0; }
.role-card.active .role-name { color: var(--sp-accent); }
.role-card .role-tag { padding: 2px 7px; gap: 5px; }

.role-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin-top: auto;
}

.role-actions .sp-btn, .role-actions .sp-input {
  width: 100%;
  padding: 7px 6px;
  min-height: 40px;
  font-size: 0.8125rem;
}

.role-progress {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.role-progress-row {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px;
}

.role-progress .sp-bar { height: 4px; }
</style>
