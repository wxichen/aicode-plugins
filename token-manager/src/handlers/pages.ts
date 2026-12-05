/** 页面调用的 handler。所有读写都在本进程完成。 */

import { hostCall, log, type PluginArgs } from '@jieapi/plugin-sdk';
import {
  deleteCredential,
  readCredentials,
  toView,
  upsertCredential,
  verifyCredential,
  type CredentialView
} from './git';
import { clearHeaders, listServers, setHeader } from './mcp';
import { aicodeRoot } from './paths';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function raw(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function workspaceOf(args: PluginArgs): string {
  return text(args.workspace);
}

function scopeOf(value: unknown): 'global' | 'project' {
  const scope = text(value);
  if (scope !== 'global' && scope !== 'project') throw new Error('scope 需为 global 或 project');
  return scope;
}

// ── Git 凭据 ─────────────────────────────────────────────

async function gitList(): Promise<{ entries: CredentialView[]; path: string }> {
  const root = aicodeRoot();
  return { entries: readCredentials(root).map(toView), path: `${root}/git-credentials` };
}

async function gitReveal(args: PluginArgs) {
  const root = aicodeRoot();
  const index = Number(args.index);
  const entries = readCredentials(root);
  const entry = entries[index];
  if (!entry) throw new Error('凭据不存在');
  return { password: entry.password };
}

async function gitSave(args: PluginArgs) {
  const root = aicodeRoot();
  const entries = upsertCredential(root, {
    host: text(args.host),
    username: text(args.username),
    password: raw(args.password),
    scheme: text(args.scheme) || 'https'
  });
  log(`git credential saved for ${text(args.host)}`);
  return { entries };
}

async function gitDelete(args: PluginArgs) {
  const root = aicodeRoot();
  return { entries: deleteCredential(root, Number(args.index)) };
}

async function gitVerify(args: PluginArgs) {
  return verifyCredential(aicodeRoot(), Number(args.index));
}

// ── 加密密钥库 ───────────────────────────────────────────

/** 键名限制为可见 ASCII，避免与宿主其它键冲突或产生不可读的列表。 */
const SECRET_KEY = /^[A-Za-z0-9._-]{1,64}$/;

async function secretList() {
  const { keys } = await hostCall<{ keys: string[] }>('host.secrets.list');
  const items: { key: string; value: string }[] = [];
  for (const key of keys) {
    const { value } = await hostCall<{ value: string }>('host.secrets.get', { key });
    items.push({ key, value });
  }
  return { keys: items.sort((a, b) => a.key.localeCompare(b.key)) };
}

async function secretSave(args: PluginArgs) {
  const key = text(args.key);
  if (!SECRET_KEY.test(key)) throw new Error('键名只允许字母、数字、点、下划线与连字符，最长 64');
  const value = raw(args.value);
  if (!value) throw new Error('请填写密钥内容');
  if (Buffer.byteLength(value, 'utf8') > 64 * 1024) throw new Error('值超过 64 KiB 上限');
  await hostCall('host.secrets.set', { key, value });
  return secretList();
}

async function secretDelete(args: PluginArgs) {
  const key = text(args.key);
  if (!SECRET_KEY.test(key)) throw new Error('键名不合法');
  await hostCall('host.secrets.delete', { key });
  return secretList();
}

// ── MCP 鉴权头 ───────────────────────────────────────────

async function mcpList(args: PluginArgs) {
  return { servers: listServers(aicodeRoot(), workspaceOf(args), false) };
}

async function mcpReveal(args: PluginArgs) {
  const servers = listServers(aicodeRoot(), workspaceOf(args), true);
  const server = servers.find((item) => item.name === text(args.server) && item.scope === scopeOf(args.scope));
  if (!server) throw new Error('未找到该 MCP 服务器');
  return { headers: server.headers };
}

async function mcpSave(args: PluginArgs) {
  setHeader(aicodeRoot(), workspaceOf(args), {
    scope: scopeOf(args.scope),
    server: text(args.server),
    name: text(args.name),
    value: raw(args.value)
  });
  return mcpList(args);
}

async function mcpClear(args: PluginArgs) {
  clearHeaders(aicodeRoot(), workspaceOf(args), {
    scope: scopeOf(args.scope),
    server: text(args.server)
  });
  return mcpList(args);
}

// ── 模型供应商（只读） ───────────────────────────────────

async function providerList() {
  const { providers } = await hostCall<{ providers: Record<string, unknown>[] }>(
    'host.model.listProviders'
  );
  // 宿主明确不返回 Key 与地址，这里只做状态展示。
  return {
    providers: providers.map((item) => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      type: String(item.type ?? ''),
      enabled: Boolean(item.enabled),
      hasKey: Boolean(item.hasKey),
      isPlugin: Boolean(item.isPlugin),
      isDefault: Boolean(item.isDefault),
      modelCount: Number(item.modelCount ?? 0)
    }))
  };
}

export const handlers = {
  'pages.git.list': gitList,
  'pages.git.reveal': gitReveal,
  'pages.git.save': gitSave,
  'pages.git.delete': gitDelete,
  'pages.git.verify': gitVerify,
  'pages.secret.list': secretList,
  'pages.secret.save': secretSave,
  'pages.secret.delete': secretDelete,
  'pages.mcp.list': mcpList,
  'pages.mcp.reveal': mcpReveal,
  'pages.mcp.save': mcpSave,
  'pages.mcp.clear': mcpClear,
  'pages.provider.list': providerList
};
