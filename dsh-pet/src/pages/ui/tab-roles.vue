<template>
  <div>
    <div class="sp-block">
      <h2>角色槽位</h2>
      <p class="sp-hint">
        最多 3 位角色同屏（宿主每个插件最多 3 个浮层）。主桌宠必填，同伴可留空。
        槽位选好角色后点「保存设置」才会创建/替换该窗口。
      </p>

      <div class="slot-list">
        <div v-for="(slot, index) in slots" :key="index" class="slot-row">
          <div class="slot-head">
            <span class="slot-title">{{ index === 0 ? '主桌宠' : '同伴 ' + index }}</span>
            <span v-if="slot === '' && index > 0" class="slot-empty">未启用</span>
          </div>
          <!-- 应用内选择器：不用原生 select（安卓弹窗样式与页面差异很大） -->
          <button
            class="slot-trigger"
            type="button"
            :aria-expanded="openSlot === index"
            @click="toggleSlot(index)"
          >
            <span>{{ currentSlotLabel(index) }}</span>
            <span class="slot-caret">{{ openSlot === index ? '▴' : '▾' }}</span>
          </button>
          <div v-if="openSlot === index" class="slot-options">
            <button
              v-for="item in slotOptions(index)"
              :key="item.value"
              type="button"
              class="slot-option"
              :class="{ active: item.value === slot }"
              :disabled="item.disabled"
              @click="pickSlot(index, item.value)"
            >
              <span>{{ item.label }}</span>
              <span v-if="item.value === slot" class="slot-check">✓</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="sp-block">
      <h2>角色库（{{ roles.length }} 位）</h2>
      <p class="sp-hint">
        角色素材不随插件包分发（体积远超包上限），每位角色需单独下载。下载后可在槽位里选用。
      </p>

      <div class="sp-actions">
        <button
          class="sp-btn primary"
          :disabled="allRolesInstalled"
          @click="emitDownloadAll"
        >{{ allRolesInstalled ? '全部角色已下载' : roleDownloadBusy ? '继续下载其余角色' : '下载全部角色' }}</button>
        <button v-if="roleDownloadBusy" class="sp-btn ghost" :disabled="busy" @click="emitCancelDownloads">取消</button>
      </div>

      <div class="role-grid">
        <div
          v-for="role in roles"
          :key="role.id"
          class="role-card"
          :class="{ installed: role.installed, active: usedRoleIds.has(role.id) }"
        >
          <div class="role-card-head">
            <span class="role-name">{{ role.name }}</span>
            <span class="role-tag" :class="{ ok: role.installed }">
              {{ role.installed ? '已下载' : roleDownloadedText(role) }}
            </span>
          </div>
          <div class="role-meta">{{ role.id }} · {{ role.assetCount }} 段 · {{ role.size }}dp</div>
          <!-- 下载进度：只对当前正在下载的这个角色显示，其余角色不受影响 -->
          <div v-if="isDownloadingRole(role.id) && roleProgress" class="role-progress">
            <div class="role-progress-row">
              <span>{{ roleProgress.done }} / {{ roleProgress.total }}</span>
              <span>{{ roleProgress.current }}</span>
            </div>
            <div class="sp-bar"><i :style="{ width: roleProgressPercent + '%' }"></i></div>
          </div>
          <div class="role-actions">
            <button
              v-if="!role.installed"
              class="sp-btn ghost"
              :disabled="isQueuedRole(role.id) || role.installed"
              @click="emitDownloadRole(role.id)"
            >{{ actionLabel(role) }}</button>
            <button
              v-else
              class="sp-btn ghost"
              :disabled="busy || isDownloadingRole(role.id)"
              @click="emitRemoveRole(role.id)"
            >删除素材</button>
          </div>
        </div>
      </div>
      <p v-if="roleHint" class="sp-hint">{{ roleHint }}</p>
    </div>

    <div class="sp-block">
      <h2>默认角色</h2>
      <p class="sp-hint">
        内置的蓝毛小女仆素材随插件包自带（不用下载）。如果想换回她，把主桌宠槽位选为「默认角色」即可。
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 「角色」页签：3 个槽位选择 + 16 位角色素材下载/删除。 */
import { computed, ref } from 'vue';
import type { PetSettings } from '../../core/settings';

export interface RoleSummary {
  id: string;
  name: string;
  size: number;
  persona: string;
  installed: boolean;
  /** 已下载的素材数（用于进度显示）。 */
  downloadedCount?: number;
  assetCount: number;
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
  (event: 'download-all-roles'): void;
  (event: 'cancel-downloads'): void;
  (event: 'remove-role', roleId: string): void;
}>();

const slots = computed<string[]>(() => {
  const s = props.settings.roles.slots;
  return [s[0] ?? 'default', s[1] ?? '', s[2] ?? ''];
});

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

function slotOptions(index: number): Array<{ label: string; value: string; disabled?: boolean }> {
  const list: Array<{ label: string; value: string; disabled?: boolean }> = [];
  if (index === 0) {
    list.push({ label: '默认角色（蓝毛小女仆）', value: 'default' });
  } else {
    list.push({ label: '不启用', value: '' });
    list.push({ label: '默认角色（蓝毛小女仆）', value: 'default' });
  }
  const current = props.settings.roles.slots[index] ?? '';
  for (const role of props.roles) {
    // 没下载完的角色不能选：素材缺段时窗口只能回退成默认角色，
    // 选了也白选（表现为“选了 GPT 却显示两个蓝毛小女仆”）。
    // 当前已选中的保留在列表里（否则 select 会显示空白）。
    if (!role.installed && role.id !== current) continue;
    list.push({
      label: `${role.name}${role.installed ? '' : '（未下载）'}`,
      value: role.id,
      disabled: !role.installed
    });
  }
  return list;
}

/** 当前展开的槽位选择器；null 表示都收起。 */
const openSlot = ref<number | null>(null);

function toggleSlot(index: number): void {
  openSlot.value = openSlot.value === index ? null : index;
}

function currentSlotLabel(index: number): string {
  const value = props.settings.roles.slots[index] ?? (index === 0 ? 'default' : '');
  const found = slotOptions(index).find((item) => item.value === value);
  return found?.label ?? '请选择';
}

function pickSlot(index: number, value: string): void {
  const next = [...props.settings.roles.slots] as [string, string, string];
  next[index] = value;
  props.settings.roles.slots = next;
  openSlot.value = null;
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
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.slot-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.slot-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 9px 11px;
  font-size: 0.84rem;
  font-family: inherit;
  color: inherit;
  background: var(--aicode-bg, #fafafa);
  border: 1px solid rgba(120, 120, 120, 0.28);
  border-radius: 10px;
  text-align: left;
  cursor: pointer;
}

.slot-caret {
  opacity: 0.55;
  font-size: 0.72rem;
}

.slot-options {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  border: 1px solid rgba(120, 120, 120, 0.2);
  border-radius: 10px;
  background: var(--aicode-surface, #fff);
}

.slot-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 8px 9px;
  font-size: 0.82rem;
  font-family: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 8px;
  text-align: left;
  cursor: pointer;
}

.slot-option.active {
  background: rgba(74, 91, 214, 0.08);
  color: var(--aicode-primary, #4a5bd6);
}

.slot-option[disabled] {
  opacity: 0.45;
  cursor: default;
}

.slot-check {
  font-size: 0.8rem;
}

.slot-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.slot-title {
  font-size: 0.82rem;
  font-weight: 600;
}

.slot-empty {
  font-size: 0.72rem;
  opacity: 0.55;
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  margin-top: 8px;
}

.role-card {
  border: 1px solid rgba(120, 120, 120, 0.28);
  border-radius: 10px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.role-card.installed {
  border-color: var(--aicode-primary, #4a5bd6);
}

.role-card.active {
  background: rgba(74, 91, 214, 0.08);
}

.role-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
}

.role-name {
  font-size: 0.82rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.role-tag {
  font-size: 0.66rem;
  padding: 1px 5px;
  border-radius: 6px;
  border: 1px dashed rgba(120, 120, 120, 0.4);
  opacity: 0.7;
}

.role-tag.ok {
  border-style: solid;
  border-color: var(--aicode-primary, #4a5bd6);
  opacity: 1;
}

.role-meta {
  font-size: 0.68rem;
  opacity: 0.6;
}

.role-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.role-actions .sp-btn {
  padding: 3px 7px;
  font-size: 0.7rem;
}

.role-progress {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.role-progress-row {
  display: flex;
  justify-content: space-between;
  font-size: 0.66rem;
  opacity: 0.65;
}

.role-progress .sp-bar {
  height: 4px;
}
</style>
