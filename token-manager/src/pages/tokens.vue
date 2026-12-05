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
      <aicode-icon-button v-if="view === 'list' && activeTab !== 'provider'" label="新建" @click="openCreate">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </aicode-icon-button>
      <button v-if="view === 'edit'" class="aicode-text-button" :disabled="saving" @click="submit">保存</button>
    </header>

    <div class="page-content">
      <p v-if="errorLine" class="aicode-error" role="alert">{{ errorLine }}</p>
      <p v-if="notice" class="aicode-text" role="status">{{ notice }}</p>

      <section v-show="view === 'list'" class="view">
        <aicode-segmented v-model="activeTab" :options="tabOptions" class="tabs" />

        <!-- Git 凭据 -->
        <aicode-group v-if="activeTab === 'git'" :collapsible="false">
          <template v-if="git.length">
            <template v-for="(item, index) in git" :key="item.index">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-swipe-row :disabled="busy" @delete="removeGit(item)">
                <aicode-row :title="item.host" :subtitle="item.username + ' · ' + item.masked"
                  :badge="item.scheme" :chevron="false" @click="openGit(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else text="暂无 Git 凭据" />
        </aicode-group>

        <!-- 加密密钥库 -->
        <aicode-group v-else-if="activeTab === 'secret'" :collapsible="false">
          <template v-if="secrets.length">
            <template v-for="(item, index) in secrets" :key="item.key">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-swipe-row :disabled="busy" @delete="removeSecret(item)">
                <aicode-row :title="item.key" :subtitle="secretMask(item.value)"
                  :chevron="false" @click="openSecret(item)"></aicode-row>
              </aicode-swipe-row>
            </template>
          </template>
          <aicode-empty v-else text="密钥库为空" />
        </aicode-group>

        <!-- MCP 请求头 -->
        <aicode-group v-else-if="activeTab === 'mcp'" :collapsible="false">
          <template v-if="mcp.length">
            <template v-for="(item, index) in mcp" :key="item.scope + ':' + item.name">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-row :title="item.name"
                :subtitle="(item.transport === 'http' ? item.url : item.command) + ' · ' + item.headers.length + ' 个头'"
                :badge="item.scope === 'project' ? '项目' : '全局'" :chevron="false" @click="openMcp(item)"></aicode-row>
            </template>
          </template>
          <aicode-empty v-else text="暂无 MCP 服务器" />
        </aicode-group>

        <!-- 模型供应商（只读） -->
        <aicode-group v-else :collapsible="false">
          <template v-if="providers.length">
            <template v-for="(item, index) in providers" :key="item.id">
              <div v-if="index > 0" class="aicode-divider"></div>
              <aicode-row :title="item.name || item.id"
                :subtitle="item.modelCount + ' 个模型'"
                :badge="item.hasKey ? '已配置 Key' : '无 Key'" :chevron="false"></aicode-row>
            </template>
          </template>
          <aicode-empty v-else text="暂无模型供应商" />
          <p class="hint">模型供应商的 Key 只能在「设置 → AI 供应商」中修改，插件无法读取或写入。</p>
        </aicode-group>
      </section>

      <!-- 详情 -->
      <section v-show="view === 'detail'" class="view">
        <aicode-group title="信息" :collapsible="false">
          <aicode-info-row v-for="row in detailRows" :key="row.label" :label="row.label" :value="row.value" />
        </aicode-group>
        <aicode-group v-if="revealed" title="明文" :collapsible="false">
          <p class="secret-value">{{ revealed }}</p>
        </aicode-group>
        <div class="actions">
          <aicode-button v-if="canReveal" compact :disabled="busy" @click="reveal">{{ revealed ? '隐藏' : '显示密钥' }}</aicode-button>
          <aicode-button v-if="canVerify" compact :disabled="busy" @click="verify">{{ verifying ? '校验中…' : '校验' }}</aicode-button>
          <aicode-button compact :disabled="busy" @click="openEditFromDetail">编辑</aicode-button>
        </div>
      </section>

      <!-- 编辑 -->
      <section v-show="view === 'edit'" class="view">
        <aicode-group title="基本信息" :collapsible="false">
          <aicode-field v-for="field in editFields" :key="field.key" :label="field.label">
            <aicode-input v-if="field.kind !== 'secret'" v-model="form[field.key]"
              :disabled="saving || field.locked" :placeholder="field.placeholder || ''" />
            <aicode-input v-else v-model="form[field.key]" type="text"
              :disabled="saving" :placeholder="field.placeholder || ''" />
          </aicode-field>
        </aicode-group>
        <p v-if="editNote" class="hint">{{ editNote }}</p>
      </section>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

interface GitEntry {
  index: number;
  scheme: string;
  host: string;
  username: string;
  masked: string;
  length: number;
}

interface SecretEntry {
  key: string;
  value: string;
}

interface McpHeader {
  name: string;
  value: string;
  maskValue: string;
}

interface McpServer {
  name: string;
  scope: 'global' | 'project';
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  enabled: boolean;
  headers: McpHeader[];
}

interface ProviderEntry {
  id: string;
  name: string;
  enabled: boolean;
  hasKey: boolean;
  isPlugin: boolean;
  modelCount: number;
}

type Tab = 'git' | 'secret' | 'mcp' | 'provider';

interface EditField {
  key: 'host' | 'username' | 'password' | 'key' | 'value' | 'name' | 'headerValue' | 'server';
  label: string;
  kind?: 'secret';
  placeholder?: string;
  locked?: boolean;
}

export default defineComponent({
  data() {
    return {
      view: 'list' as 'list' | 'detail' | 'edit',
      activeTab: 'git' as Tab,
      workspace: '',
      git: [] as GitEntry[],
      secrets: [] as SecretEntry[],
      mcp: [] as McpServer[],
      providers: [] as ProviderEntry[],
      currentGit: null as GitEntry | null,
      currentSecret: null as SecretEntry | null,
      currentMcp: null as McpServer | null,
      editingSecretKey: '',
      editingGitIndex: null as number | null,
      revealed: '',
      verifying: false,
      busy: false,
      saving: false,
      errorLine: '',
      notice: '',
      editNote: '',
      form: {
        host: '',
        username: '',
        password: '',
        key: '',
        value: '',
        name: '',
        headerValue: '',
        server: ''
      } as Record<string, string>,
      backStop: null as (() => void) | null
    };
  },

  computed: {
    pageTitle(): string {
      if (this.view === 'edit') return this.editTitle;
      if (this.view === 'detail') return this.detailTitle;
      return '令牌管理';
    },
    editTitle(): string {
      if (this.activeTab === 'git') return this.editingGitIndex === null ? '新增 Git 凭据' : '编辑 Git 凭据';
      if (this.activeTab === 'secret') return this.editingSecretKey ? '编辑密钥' : '新增密钥';
      return '编辑请求头';
    },
    detailTitle(): string {
      if (this.currentGit) return this.currentGit.host;
      if (this.currentSecret) return this.currentSecret.key;
      if (this.currentMcp) return this.currentMcp.name;
      return '令牌管理';
    },
    tabOptions(): { value: string; label: string }[] {
      return [
        { value: 'git', label: 'Git' },
        { value: 'secret', label: '密钥库' },
        { value: 'mcp', label: 'MCP' },
        { value: 'provider', label: '供应商' }
      ];
    },
    detailRows(): { label: string; value: string }[] {
      if (this.currentGit) {
        return [
          { label: '主机', value: this.currentGit.host },
          { label: '用户名', value: this.currentGit.username },
          { label: '协议', value: this.currentGit.scheme },
          { label: '口令', value: this.revealed || this.currentGit.masked }
        ];
      }
      if (this.currentSecret) {
        return [{ label: '键名', value: this.currentSecret.key }];
      }
      if (this.currentMcp) {
        const base = [
          { label: '作用域', value: this.currentMcp.scope === 'project' ? '项目' : '全局' },
          { label: '类型', value: this.currentMcp.transport === 'http' ? 'HTTP' : 'stdio' },
          { label: '地址', value: this.currentMcp.url || this.currentMcp.command },
          { label: '请求头', value: this.currentMcp.headers.map((h) => `${h.name}: ${h.maskValue}`).join('\n') || '无' }
        ];
        return base;
      }
      return [];
    },
    canReveal(): boolean {
      return !!(this.currentGit || this.currentMcp);
    },
    canVerify(): boolean {
      return !!this.currentGit;
    },
    editFields(): EditField[] {
      if (this.activeTab === 'git') {
        return [
          { key: 'host', label: '主机', placeholder: 'github.com', locked: this.editingGitIndex !== null },
          { key: 'username', label: '用户名', placeholder: 'your-name', locked: this.editingGitIndex !== null },
          { key: 'password', label: '访问令牌', kind: 'secret', placeholder: '粘贴 token' }
        ];
      }
      if (this.activeTab === 'secret') {
        return [
          { key: 'key', label: '键名', placeholder: '如 github-token', locked: !!this.editingSecretKey },
          { key: 'value', label: '内容', kind: 'secret', placeholder: '粘贴密钥' }
        ];
      }
      return [
        { key: 'server', label: '服务器', locked: true },
        { key: 'name', label: '请求头', placeholder: 'Authorization' },
        { key: 'headerValue', label: '值', kind: 'secret', placeholder: 'Bearer xxx（留空则删除该头）' }
      ];
    }
  },

  async mounted() {
    const context = await aicode.context();
    this.workspace = 'workspace' in context ? context.workspace : '';
    await this.refresh();
    this.backStop = await aicode.ui.onBack(() => this.handleBack());
  },

  watch: {
    // 各标签的数据源不同，切过去时才去取，避免一次全查。
    activeTab(this: { view: string; revealed: string; notice: string; refresh(): Promise<void> }) {
      this.view = 'list';
      this.revealed = '';
      this.notice = '';
      void this.refresh();
    }
  },

  beforeUnmount() {
    this.backStop?.();
  },

  methods: {
    mask(value: string): string {
      if (!value) return '（空）';
      if (value.length <= 4) return '*'.repeat(value.length);
      return '*'.repeat(Math.min(value.length - 4, 24)) + value.slice(-4);
    },
    secretMask(value: string): string {
      return this.mask(value);
    },
    handleBack(): boolean {
      if (this.view === 'list') {
        aicode.ui.close().catch(() => {});
        return true;
      }
      this.view = 'list';
      this.revealed = '';
      return true;
    },
    async refresh() {
      this.busy = true;
      this.errorLine = '';
      try {
        if (this.activeTab === 'git') {
          const r = await aicode.invoke<{ entries: GitEntry[] }>('pages.git.list');
          this.git = r.entries;
        } else if (this.activeTab === 'secret') {
          const r = await aicode.invoke<{ keys: SecretEntry[] }>('pages.secret.list');
          this.secrets = r.keys;
        } else if (this.activeTab === 'mcp') {
          const r = await aicode.invoke<{ servers: McpServer[] }>('pages.mcp.list', { workspace: this.workspace });
          this.mcp = r.servers;
        } else {
          const r = await aicode.invoke<{ providers: ProviderEntry[] }>('pages.provider.list');
          this.providers = r.providers;
        }
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.busy = false;
      }
    },
    resetForm() {
      this.form = { host: '', username: '', password: '', key: '', value: '', name: '', headerValue: '', server: '' };
    },
    openCreate() {
      this.resetForm();
      this.editingSecretKey = '';
      this.editingGitIndex = null;
      this.editNote = this.activeTab === 'git'
        ? '保存后 git 立即使用新凭据。写入前会自动备份原文件。'
        : this.activeTab === 'secret'
          ? '密钥由 Android Keystore 加密保存，仅本插件可读。'
          : '';
      this.view = 'edit';
    },
    openGit(item: GitEntry) {
      this.currentGit = item;
      this.currentSecret = null;
      this.currentMcp = null;
      this.revealed = '';
      this.view = 'detail';
    },
    openSecret(item: SecretEntry) {
      this.currentGit = null;
      this.currentSecret = item;
      this.currentMcp = null;
      this.revealed = '';
      this.view = 'detail';
    },
    openMcp(item: McpServer) {
      this.currentGit = null;
      this.currentSecret = null;
      this.currentMcp = item;
      this.revealed = '';
      this.view = 'detail';
    },
    openEditFromDetail() {
      if (this.currentGit) {
        this.editingGitIndex = this.currentGit.index;
        this.form.host = this.currentGit.host;
        this.form.username = this.currentGit.username;
        this.form.password = '';
        this.editNote = '留空则保持原令牌不变。写入前会自动备份原文件。';
      } else if (this.currentSecret) {
        this.editingSecretKey = this.currentSecret.key;
        this.form.key = this.currentSecret.key;
        this.form.value = this.currentSecret.value;
        this.editNote = '';
      } else if (this.currentMcp) {
        this.currentMcp = this.currentMcp;
        this.form.server = this.currentMcp.name;
        this.form.name = this.currentMcp.headers[0]?.name ?? '';
        this.form.headerValue = '';
        this.editNote = '留空则删除该请求头。';
      }
      this.view = 'edit';
    },
    async reveal() {
      if (this.revealed) {
        this.revealed = '';
        return;
      }
      this.busy = true;
      try {
        if (this.currentGit) {
          const r = await aicode.invoke<{ password: string }>('pages.git.reveal', { index: this.currentGit.index });
          this.revealed = r.password;
        } else if (this.currentMcp) {
          const r = await aicode.invoke<{ headers: McpHeader[] }>('pages.mcp.reveal', {
            server: this.currentMcp.name,
            scope: this.currentMcp.scope,
            workspace: this.workspace
          });
          this.revealed = r.headers.map((h) => `${h.name}: ${h.value}`).join('\n');
        }
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.busy = false;
      }
    },
    async verify() {
      if (!this.currentGit) return;
      this.verifying = true;
      try {
        const r = await aicode.invoke<{ ok: boolean; message: string }>('pages.git.verify', {
          index: this.currentGit.index
        });
        this.notice = (r.ok ? '校验通过：' : '校验未通过：') + r.message;
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.verifying = false;
      }
    },
    async submit() {
      if (this.saving) return;
      this.saving = true;
      this.errorLine = '';
      try {
        if (this.activeTab === 'git') {
          if (this.editingGitIndex !== null && !this.form.password) {
            this.errorLine = '请填写新的访问令牌';
            return;
          }
          const r = await aicode.invoke<{ entries: GitEntry[] }>('pages.git.save', {
            host: this.form.host,
            username: this.form.username,
            password: this.form.password
          });
          this.git = r.entries;
          this.notice = '已保存 Git 凭据';
        } else if (this.activeTab === 'secret') {
          const r = await aicode.invoke<{ keys: SecretEntry[] }>('pages.secret.save', {
            key: this.form.key,
            value: this.form.value
          });
          this.secrets = r.keys;
          this.notice = '已保存密钥';
        } else {
          const r = await aicode.invoke<{ servers: McpServer[] }>('pages.mcp.save', {
            scope: this.currentMcp?.scope ?? 'global',
            server: this.form.server,
            name: this.form.name,
            value: this.form.headerValue,
            workspace: this.workspace
          });
          this.mcp = r.servers;
          this.notice = '已更新请求头';
        }
        this.view = 'list';
        this.revealed = '';
        aicode.toast('已保存').catch(() => {});
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.saving = false;
      }
    },
    async removeGit(item: GitEntry) {
      if (this.busy) return;
      this.busy = true;
      try {
        const r = await aicode.invoke<{ entries: GitEntry[] }>('pages.git.delete', { index: item.index });
        this.git = r.entries;
        this.notice = `已删除「${item.host}」的凭据`;
      } catch (error) {
        this.errorLine = (error as Error).message || String(error);
      } finally {
        this.busy = false;
      }
    },
    async removeSecret(item: SecretEntry) {
      if (this.busy) return;
      this.busy = true;
      try {
        const r = await aicode.invoke<{ keys: SecretEntry[] }>('pages.secret.delete', { key: item.key });
        this.secrets = r.keys;
        this.notice = `已删除密钥「${item.key}」`;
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

.tabs {
  margin-top: 4px;
}

.hint {
  color: var(--aicode-on-surface-variant);
  font-size: calc(13px * var(--aicode-font-scale));
  line-height: 1.5;
  margin: 8px 0 0;
  padding: 0 16px;
}

.secret-value {
  font-family: var(--aicode-font-mono);
  font-size: calc(13px * var(--aicode-font-scale));
  word-break: break-all;
  white-space: pre-wrap;
  margin: 0;
}

.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
