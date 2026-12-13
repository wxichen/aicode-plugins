/** 页面调用的 handler。所有读写都在本进程完成。 */

import { log, type PluginArgs } from '@jieapi/plugin-sdk';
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
import { deleteSecret, listSecrets, saveSecret } from './secrets';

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

// ── 加密密钥库（逻辑在 secrets.ts，与 AI 工具共用） ─────

async function secretList(args: PluginArgs) {
  // 默认只给掩码；页面点「显示密钥」时才传 reveal=true
  const reveal = args.reveal === true || args.reveal === 'true';
  return { keys: await listSecrets(reveal) };
}

async function secretSave(args: PluginArgs) {
  return { keys: await saveSecret(text(args.key), raw(args.value)) };
}

async function secretDelete(args: PluginArgs) {
  return { keys: await deleteSecret(text(args.key)) };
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
  'pages.mcp.clear': mcpClear
};
