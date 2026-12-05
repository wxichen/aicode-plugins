<template>
  <div id="app" class="aicode-page">
    <header class="aicode-page-header">
      <aicode-icon-button label="返回" @click="handleBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12"></line>
          <polyline points="12 19 5 12 12 5"></polyline>
        </svg>
      </aicode-icon-button>
      <h1 class="aicode-page-title">{{ pageTitle }}</h1>
      <aicode-icon-button v-if="view === 'list'" label="新建" @click="openCreate">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </aicode-icon-button>
      <aicode-icon-button v-if="view === 'detail'" label="编辑" @click="openEdit(currentItem as MemoryItem)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
        </svg>
      </aicode-icon-button>
      <button v-if="view === 'edit'" class="aicode-text-button" :disabled="saving" @click="save">保存</button>
    </header>

    <div class="page-content">
      <p v-if="errorLine" class="aicode-error" role="alert">{{ errorLine }}</p>
      <p v-if="notice" class="aicode-text" role="status">{{ notice }}</p>

      <section v-show="view === 'list'" class="view">
        <aicode-segmented v-model="activeScope" :options="tabOptions" class="scope-tabs" />

        <aicode-group v-if="activeScope === 'global'" :collapsible="false">
          <template v-if="globalItems.length">
            <template v-for="(item, index) in globalItems" :key="item.fileName">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-swipe-row :disabled="busy" @delete="removeItem(item)">
                <aicode-row :title="item.name" :subtitle="item.description || '（无描述）'"
                  badge="全局" :selectable="false" @click="openDetail(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else text="暂无全局记忆" />
        </aicode-group>

        <aicode-group v-else :collapsible="false">
          <button v-if="projectCandidates.length > 1" type="button" class="dir-picker" :disabled="busy"
            @click="dirSheetOpen = true">
            <span class="dir-picker-main">
              <span class="dir-picker-label">记忆目录</span>
              <span class="dir-picker-value">{{ currentDirLabel }}</span>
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
                  :badge="item.label || ''" :selectable="false" @click="openDetail(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else-if="!projectNote" text="当前项目暂无记忆" />
        </aicode-group>
      </section>

      <section v-show="view === 'detail'" class="view">
        <aicode-group title="信息" :collapsible="false">
          <aicode-info-row label="范围" :value="currentItem ? scopeLabel(currentItem.scope) : ''" />
          <template v-if="currentItem?.scope === 'project'">
            <div class="aicode-divider"></div>
            <button type="button" class="meta-row meta-row-action" :disabled="busy" @click="openLabelEdit">
              <span class="meta-label">项目标签</span>
              <span class="meta-value" :class="{ 'meta-empty': !currentItem?.label }">
                {{ currentItem?.label || '未设置' }}
              </span>
            </button>
            <div class="meta-row">
              <span class="meta-label">记忆目录</span>
              <span class="meta-value meta-mono">{{ currentItem?.projectDir || '' }}</span>
            </div>
          </template>
          <div class="aicode-divider"></div>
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
          <aicode-field label="项目标签">
            <aicode-input v-model="form.label" :disabled="saving"
              placeholder="可选，如 aicode-new；留空不显示徽标" />
          </aicode-field>
          <div class="scope-row">
            <span class="scope-label">作用域</span>
            <aicode-segmented v-model="form.scope" :options="scopeOptions" :disabled="saving || !!editingItem" />
          </div>
        </aicode-group>
        <aicode-group title="正文" :collapsible="false">
          <aicode-field label="">
            <aicode-textarea v-model="form.content" :disabled="saving" placeholder="记忆的具体内容" />
          </aicode-field>
        </aicode-group>
        <p v-if="editNote" class="aicode-text">{{ editNote }}</p>
      </section>
    </div>

    <aicode-bottom-sheet v-model="dirSheetOpen" title="选择项目目录">
      <aicode-group :collapsible="false">
        <template v-for="(item, index) in projectCandidates" :key="item.dir">
          <div v-if="index > 0" class="aicode-divider"></div>
          <aicode-row :title="item.alias" :subtitle="candidateSubtitle(item)"
            :badge="item.dir === projectDir ? '当前' : ''" :chevron="false"
            @click="chooseDir(item.dir)"></aicode-row>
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
  /** 项目记忆所属目录名；全局记忆为空。 */
  projectDir?: string;
  /** 手动打的项目标签；无标签为空串，列表不显示徽标。 */
  label?: string;
}

interface CandidateItem {
  dir: string;
  count: number;
  alias: string;
  verified: boolean;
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
  projectCandidates: CandidateItem[];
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
      form: { name: '', description: '', content: '', label: '', scope: 'global' as 'global' | 'project' },
      workspace: '',
      projectDir: '',
      projectNote: '',
      projectCandidates: [] as CandidateItem[],
      dirSheetOpen: false,
      busy: false,
      saving: false,
      errorLine: '',
      notice: '',
      editNote: '',
      backStop: null as (() => void) | null
    };
  },

  computed: {
    pageTitle(): string {
      if (this.view === 'edit') return this.editingItem ? '编辑记忆' : '新建记忆';
      if (this.view === 'detail') return this.currentItem ? this.currentItem.name : '记忆管理';
      return '记忆管理';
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
    },
    currentDirLabel(): string {
      if (!this.projectDir) return '未选择';
      const hit = this.projectCandidates.find((item) => item.dir === this.projectDir);
      return hit ? `${hit.alias}（${hit.dir}）` : this.projectDir;
    }
  },

  async mounted() {
    const context = await aicode.context();
    this.workspace = 'workspace' in context ? context.workspace : '';
    await this.refresh();
    this.backStop = await aicode.ui.onBack(() => this.handleBack());
  },

  beforeUnmount() {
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
        this.view = this.editingItem ? 'detail' : 'list';
        this.editingItem = null;
        this.editNote = '';
        return true;
      }
      this.view = 'list';
      return true;
    },
    async refresh() {
      this.busy = true;
      this.errorLine = '';
      try {
        const context = await aicode.invoke<ContextResult>('pages.memory.context', {
          workspace: this.workspace,
          projectDir: this.projectDir
        });
        this.projectNote = context.projectNote;
        this.projectCandidates = context.projectCandidates;
        if (!this.projectDir && context.currentProjectDir) this.projectDir = context.currentProjectDir;

        const global = await aicode.invoke<ListResult>('pages.memory.list', {
          scope: 'global',
          workspace: this.workspace,
          projectDir: this.projectDir
        });
        const project = await aicode.invoke<ListResult>('pages.memory.list', {
          scope: 'project',
          workspace: this.workspace,
          projectDir: this.projectDir
        });
        this.globalItems = global.items;
        this.projectItems = project.items;
        if (project.note) this.projectNote = project.note;
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.busy = false;
      }
    },
    openCreate() {
      this.editingItem = null;
      this.form = {
        name: '',
        description: '',
        content: '',
        label: '',
        scope: this.activeScope
      };
      this.editNote = '保存后需新开会话，记忆才会进入系统提示词。';
      this.view = 'edit';
    },
    openDetail(item: MemoryItem) {
      this.currentItem = item;
      this.view = 'detail';
    },
    openLabelEdit() {
      if (this.currentItem) this.openEdit(this.currentItem);
    },
    openEdit(item: MemoryItem | null) {
      if (!item) return;
      this.editingItem = item;
      this.form = {
        name: item.name,
        description: item.description,
        content: item.content,
        label: item.label ?? '',
        scope: item.scope
      };
      this.editNote = '保存后需新开会话，修改才会进入系统提示词。';;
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
          projectDir: this.projectDir,
          name,
          description: this.form.description.trim(),
          content: this.form.content,
          label: this.form.label.trim(),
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
    candidateSubtitle(item: CandidateItem): string {
      return item.count > 0 ? `${item.count} 条记忆 · ${item.dir}` : `暂无记忆 · ${item.dir}`;
    },
    async chooseDir(name: string) {
      if (name === this.projectDir) {
        this.dirSheetOpen = false;
        return;
      }
      this.projectDir = name;
      this.dirSheetOpen = false;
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
.page-content {
  padding: 0 16px 24px;
}

.view {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.scope-tabs {
  margin-top: 4px;
}

.meta-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 12px 16px;
  font-size: calc(14px * var(--aicode-font-scale));
}

.meta-label {
  flex: none;
  color: var(--aicode-on-surface-variant);
}

.meta-value {
  flex: 1;
  min-width: 0;
  text-align: right;
  overflow-wrap: anywhere;
}

.meta-mono {
  font-family: var(--aicode-font-mono);
  font-size: calc(13px * var(--aicode-font-scale));
}

.meta-row-action {
  width: 100%;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.meta-row-action:disabled {
  opacity: 0.55;
  cursor: default;
}

.meta-empty {
  color: var(--aicode-on-surface-variant);
}

.dir-picker {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 12px 16px;
  border: none;
  background: none;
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
  padding: 12px 0;
}

.scope-label {
  flex: none;
  white-space: nowrap;
  font-size: 14px;
  opacity: 0.7;
}
</style>
