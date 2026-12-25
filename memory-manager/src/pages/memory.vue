<template>
  <div class="aicode-page">
    <header class="aicode-page-header">
      <aicode-icon-button label="返回" :disabled="saving && view === 'edit'" @click="handleBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12"></line>
          <polyline points="12 19 5 12 12 5"></polyline>
        </svg>
      </aicode-icon-button>
      <h1 class="aicode-page-title">{{ pageTitle }}</h1>
      <button v-if="view === 'list'" class="top-action" :disabled="busy" @click="openCreate">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>新建
      </button>
      <aicode-icon-button v-if="view === 'detail'" class="edit-action" label="编辑" @click="openEdit(currentItem as MemoryItem)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
        </svg>
      </aicode-icon-button>
      <button v-if="view === 'edit'" class="top-action" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
    </header>

    <div class="page-content">
      <p v-if="errorLine" class="aicode-error" role="alert">{{ errorLine }}</p>
      <p v-if="notice" class="aicode-text" role="status">{{ notice }}</p>

      <section v-show="view === 'list'" class="view list" :aria-busy="busy">
        <aicode-segmented v-model="activeScope" :options="tabOptions" />
        <div v-if="!errorLine" class="summary">
          <span role="status">{{ busy ? '正在读取记忆…' : `共 ${itemCount} 条记忆` }}</span>
          <span v-if="itemCount && !busy">左滑删除</span>
        </div>

        <aicode-group v-if="activeScope === 'global'" :collapsible="false">
          <template v-if="globalItems.length">
            <template v-for="(item, index) in globalItems" :key="item.fileName">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-swipe-row :disabled="busy" @delete="removeItem(item)">
                <aicode-row :title="item.name" :subtitle="item.description || '（无描述）'"
                  icon="book" @click="openDetail(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else-if="!busy && !errorLine" text="暂无全局记忆，点右上角「新建」添加" />
        </aicode-group>

        <aicode-group v-else :collapsible="false">
          <button v-if="projectCandidates.length > 1" type="button" class="dir-picker" :disabled="busy"
            @click="dirSheetOpen = true">
            <span class="dir-picker-main">
              <span class="dir-picker-label">记忆目录</span>
              <span class="dir-picker-value">{{ projectDir || '未选择' }}</span>
            </span>
            <svg class="dir-picker-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          <p v-if="projectNote" class="aicode-text">{{ projectNote }}</p>
          <template v-if="projectItems.length">
            <template v-for="(item, index) in projectItems" :key="item.fileName">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-swipe-row :disabled="busy" @delete="removeItem(item)">
                <aicode-row :title="item.name" :subtitle="item.description || '（无描述）'"
                  icon="file" @click="openDetail(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else-if="!busy && !errorLine && !projectNote" text="当前项目暂无记忆，点右上角「新建」添加" />
        </aicode-group>
      </section>

      <section v-show="view === 'detail'" class="view detail">
        <aicode-group title="信息" :collapsible="false">
          <aicode-info-row label="范围" :value="currentItem ? scopeLabel(currentItem.scope) : ''" />
          <aicode-divider flat></aicode-divider>
          <aicode-info-row label="文件" :value="currentItem ? currentItem.fileName : ''" />
        </aicode-group>
        <aicode-group title="描述" :collapsible="false">
          <p class="aicode-text">{{ currentItem?.description || '（无描述）' }}</p>
        </aicode-group>
        <aicode-group title="正文" :collapsible="false">
          <aicode-markdown :text="currentItem?.content || ''" />
        </aicode-group>
      </section>

      <section v-show="view === 'edit'" class="view">
        <aicode-group title="基本信息" :collapsible="false">
          <aicode-field label="名称">
            <aicode-input v-model="form.name" :disabled="saving || !!editingItem"
              placeholder="例如 project-conventions" />
          </aicode-field>
          <aicode-field label="描述">
            <aicode-input v-model="form.description" :disabled="saving"
              placeholder="一句话摘要，会注入系统提示词" />
          </aicode-field>
          <div class="scope-row">
            <span class="scope-label">作用域</span>
            <aicode-segmented v-model="form.scope" :options="scopeOptions" :disabled="saving || !!editingItem" />
          </div>
        </aicode-group>
        <aicode-group title="正文" :collapsible="false">
          <aicode-field label="">
            <aicode-textarea aria-label="正文" v-model="form.content" :disabled="saving" placeholder="记忆的具体内容" />
          </aicode-field>
        </aicode-group>
        <p v-if="editNote" class="aicode-text edit-note">{{ editNote }}</p>
      </section>
    </div>

    <aicode-bottom-sheet v-model="dirSheetOpen" title="选择项目目录">
      <aicode-group :collapsible="false">
        <template v-for="(name, index) in projectCandidates" :key="name">
          <div v-if="index > 0" class="aicode-divider"></div>
          <aicode-row :title="name" :subtitle="candidateSubtitle(name)"
            :badge="name === projectDir ? '当前' : ''" :chevron="false"
            @click="chooseDir(name)"></aicode-row>
        </template>
      </aicode-group>
    </aicode-bottom-sheet>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

interface MemoryItem {
  scope: 'global' | 'project';
  fileName: string;
  name: string;
  description: string;
  content: string;
}

interface ListResult {
  items: MemoryItem[];
  root: string;
  note: string;
}

interface ContextResult {
  aicodeRoot: string;
  globalRoot: string;
  projectRoot: string | null;
  projectNote: string;
  projectCandidates: string[];
  candidateCounts: Record<string, number>;
  currentProjectDir: string;
}

export default defineComponent({
  data() {
    return {
      view: 'list' as 'list' | 'detail' | 'edit',
      activeScope: 'global' as 'global' | 'project',
      globalItems: [] as MemoryItem[],
      projectItems: [] as MemoryItem[],
      currentItem: null as MemoryItem | null,
      editingItem: null as MemoryItem | null,
      form: { name: '', description: '', content: '', scope: 'global' as 'global' | 'project' },
      workspace: '',
      home: '',
      projectDir: '',
      projectNote: '',
      projectCandidates: [] as string[],
      candidateCounts: {} as Record<string, number>,
      dirSheetOpen: false,
      busy: false,
      saving: false,
      errorLine: '',
      notice: '',
      editNote: '',
      disposed: false,
      refreshVersion: 0,
      backStop: null as (() => void) | null
    };
  },

  computed: {
    pageTitle(): string {
      if (this.view === 'edit') return this.editingItem ? '编辑记忆' : '新建记忆';
      if (this.view === 'detail') return this.currentItem ? this.currentItem.name : '记忆管理';
      return '记忆管理';
    },
    itemCount(): number {
      return this.activeScope === 'global' ? this.globalItems.length : this.projectItems.length;
    },
    scopeOptions(): { value: string; label: string }[] {
      return [
        { value: 'project', label: '当前项目' },
        { value: 'global', label: '全局' }
      ];
    },
    tabOptions(): { value: string; label: string }[] {
      return [
        { value: 'global', label: '全局记忆' },
        { value: 'project', label: '项目记忆' }
      ];
    }
  },

  async mounted() {
    const context = await aicode.context();
    if (this.disposed) return;
    this.workspace = 'workspace' in context ? context.workspace : '';
    this.home = 'home' in context ? context.home : '';
    await this.refresh();
    if (this.disposed) return;
    const stop = await aicode.ui.onBack(() => this.handleBack());
    if (this.disposed) stop();
    else this.backStop = stop;
  },

  beforeUnmount() {
    this.disposed = true;
    this.refreshVersion++;
    this.backStop?.();
  },

  methods: {
    scopeLabel(scope: 'global' | 'project'): string {
      return scope === 'project' ? '项目' : '全局';
    },
    handleBack(): boolean {
      if (this.view === 'list') {
        aicode.ui.close().catch(() => {});
        return true;
      }
      if (this.view === 'edit') {
        if (this.saving) return true;
        this.errorLine = '';
        this.view = this.editingItem ? 'detail' : 'list';
        this.editingItem = null;
        this.editNote = '';
        return true;
      }
      this.view = 'list';
      return true;
    },
    async refresh() {
      if (this.disposed) return;
      const request = ++this.refreshVersion;
      this.busy = true;
      this.errorLine = '';
      try {
        const context = await aicode.invoke<ContextResult>('pages.memory.context', {
          workspace: this.workspace,
          home: this.home,
          projectDir: this.projectDir
        });
        if (request !== this.refreshVersion) return;
        this.projectNote = context.projectNote;
        this.projectCandidates = context.projectCandidates;
        this.candidateCounts = context.candidateCounts;
        if (!this.projectDir && context.currentProjectDir) this.projectDir = context.currentProjectDir;

        const paths = { workspace: this.workspace, home: this.home, projectDir: this.projectDir };
        const [global, project] = await Promise.all([
          aicode.invoke<ListResult>('pages.memory.list', { ...paths, scope: 'global' }),
          aicode.invoke<ListResult>('pages.memory.list', { ...paths, scope: 'project' })
        ]);
        if (request !== this.refreshVersion) return;
        this.globalItems = global.items;
        this.projectItems = project.items;
        if (project.note) this.projectNote = project.note;
      } catch (error) {
        if (request === this.refreshVersion) this.errorLine = (error as Error).message || String(error);
      } finally {
        if (request === this.refreshVersion) this.busy = false;
      }
    },
    openCreate() {
      this.notice = '';
      this.errorLine = '';
      this.editingItem = null;
      this.form = {
        name: '',
        description: '',
        content: '',
        scope: this.activeScope
      };
      this.editNote = '保存后需新开会话，记忆才会进入系统提示词。';
      this.view = 'edit';
    },
    openDetail(item: MemoryItem) {
      if (this.busy) return;
      this.notice = '';
      this.errorLine = '';
      this.currentItem = item;
      this.view = 'detail';
    },
    openEdit(item: MemoryItem | null) {
      if (!item) return;
      this.editingItem = item;
      this.form = {
        name: item.name,
        description: item.description,
        content: item.content,
        scope: item.scope
      };
      this.editNote = '保存后需新开会话，修改才会进入系统提示词。';
      this.view = 'edit';
    },
    async save() {
      if (this.saving) return;
      this.errorLine = '';
      const name = this.form.name.trim();
      if (!name) {
        this.errorLine = '请填写记忆名称';
        return;
      }
      this.saving = true;
      try {
        const scope = this.editingItem ? this.editingItem.scope : this.form.scope;
        await aicode.invoke('pages.memory.save', {
          scope,
          workspace: this.workspace,
          home: this.home,
          projectDir: this.projectDir,
          name,
          description: this.form.description.trim(),
          content: this.form.content,
          fileName: this.editingItem?.fileName ?? ''
        });
        this.notice = '已保存。新开会话后 AI 才会读到这条记忆。';
        this.editingItem = null;
        this.currentItem = null;
        this.view = 'list';
        this.activeScope = scope;
        await this.refresh();
        aicode.toast('已保存').catch(() => {});
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.saving = false;
      }
    },
    candidateSubtitle(name: string): string {
      const count = this.candidateCounts[name] ?? 0;
      return count > 0 ? `${count} 条记忆` : '暂无记忆';
    },
    async chooseDir(name: string) {
      this.dirSheetOpen = false;
      if (this.busy || (name === this.projectDir && !this.errorLine)) return;
      if (name !== this.projectDir) {
        this.projectDir = name;
        this.projectItems = [];
        this.projectNote = '';
      }
      await this.refresh();
    },
    async removeItem(item: MemoryItem) {
      if (this.busy) return;
      this.busy = true;
      this.errorLine = '';
      try {
        await aicode.invoke('pages.memory.remove', {
          scope: item.scope,
          workspace: this.workspace,
          home: this.home,
          projectDir: this.projectDir,
          fileName: item.fileName
        });
        this.notice = `已删除「${item.name}」。`;
        if (this.currentItem?.fileName === item.fileName) {
          this.currentItem = null;
          this.view = 'list';
        }
        await this.refresh();
        aicode.toast('已删除').catch(() => {});
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.busy = false;
      }
    }
  }
});
</script>

<style scoped>
:global(body) { margin: 0; background: var(--aicode-page-bg); }
.aicode-page {
  --gutter: clamp(12px, 4vw, 24px);
  box-sizing: border-box;
  width: 100%; max-width: 800px; margin: 0 auto;
  font-family: var(--aicode-font-sans, system-ui);
  overflow-wrap: anywhere;
}
.aicode-page-header { min-height: 72px; padding: 0 var(--gutter) 0 calc(var(--gutter) - 10px); }
.aicode-page-title { font-weight: 700; font-size: calc(21px * var(--aicode-font-scale)); }
.top-action, .edit-action {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-height: 44px; padding: 0 14px; border: none; border-radius: 12px;
  font: inherit; font-size: calc(14px * var(--aicode-font-scale)); font-weight: 600;
  background: var(--aicode-primary); color: var(--aicode-on-primary); cursor: pointer;
}
.top-action svg { width: 18px; height: 18px; }
.top-action:active { filter: brightness(.9); }
.top-action:disabled { opacity: .55; }
.edit-action { width: 44px; height: 44px; padding: 0; color: var(--aicode-primary); background: var(--aicode-primary-soft); }
.page-content { padding: 0 var(--gutter) calc(24px + env(safe-area-inset-bottom)); }
.page-content > p, .edit-note {
  padding: 12px 14px; margin: 0 0 12px; border-radius: 12px; font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.6; background: var(--aicode-primary-soft); color: var(--aicode-on-surface);
}
.page-content > .aicode-error { color: var(--aicode-error); background: var(--aicode-card-surface); }
.view { display: flex; flex-direction: column; gap: 14px; }
.view :deep(.aicode-group-header) { padding: 4px 4px 8px; font-weight: 600; color: var(--aicode-on-surface); }
.view :deep(.aicode-card) { border-radius: 16px; border: 1px solid var(--aicode-outline-soft); }
.view :deep(.aicode-segmented) { height: auto; min-height: 48px; align-items: stretch; }
.view :deep(.aicode-segment) { height: auto; padding: 8px 4px; }
.view :deep(.aicode-segment[aria-pressed='true']) { color: var(--aicode-primary); }
.summary {
  display: flex; justify-content: space-between; gap: 8px; padding: 0 4px; margin: 2px 0 -6px;
  font-size: calc(13px * var(--aicode-font-scale)); color: var(--aicode-on-surface-variant);
  font-variant-numeric: tabular-nums;
}
.list :deep(.aicode-row) { padding: 14px; }
.list :deep(.aicode-row-main) { gap: 4px; }
.list :deep(.aicode-row-icon) {
  width: 36px; height: 36px; border-radius: 11px; margin-right: 10px;
  color: var(--aicode-primary); background: var(--aicode-primary-soft);
}
.list :deep(.aicode-row-icon svg) { width: 19px; height: 19px; }
.list :deep(.aicode-row-title) { font-weight: 600; }
.list :deep(.aicode-row-subtitle) {
  font-size: calc(13px * var(--aicode-font-scale)); white-space: normal; line-height: 1.55;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
}
.list .aicode-divider { margin-left: 60px; }
.list :deep(.aicode-empty) { padding: 36px 20px; text-align: center; }
.detail :deep(.aicode-info-row > span:first-child) { flex: none; }
.detail :deep(pre) { overflow-x: auto; }
.detail :deep(img) { max-width: 100%; }
.aicode-page :deep(button:focus-visible) { outline: 2px solid var(--aicode-primary); outline-offset: -2px; }
@media (prefers-reduced-motion: reduce) {
  .view :deep(.aicode-segmented-thumb) { transition: none; }
}

.dir-picker {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 12px 16px;
  border: none;
  background: var(--aicode-primary-soft);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dir-picker:disabled {
  opacity: 0.55;
  cursor: default;
}

.dir-picker-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dir-picker-label {
  color: var(--aicode-on-surface-variant);
  font-size: calc(12px * var(--aicode-font-scale));
}

.dir-picker-value {
  overflow: hidden;
  font-size: calc(15px * var(--aicode-font-scale));
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dir-picker-chevron {
  flex: none;
  width: 20px;
  height: 20px;
  color: var(--aicode-on-surface-variant);
}

.scope-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px 16px;
  flex-wrap: wrap;
}
.scope-row :deep(.aicode-segmented) { flex: 1 1 210px; min-width: 0; }
.scope-label { font-size: calc(14px * var(--aicode-font-scale)); color: var(--aicode-on-surface-variant); }
</style>
