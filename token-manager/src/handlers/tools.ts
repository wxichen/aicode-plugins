/**
 * 供 AI 调用的凭据读写工具。
 *
 * 设计原则：默认不吐明文。列表只返回掩码，读明文必须显式传 reveal=true，
 * 这样 AI 在常规对话里不会顺手把 token 打进聊天记录。
 */

import { type PluginArgs } from '@jieapi/plugin-sdk';
import {
  readCredentials,
  upsertCredential,
  deleteCredential,
  maskSecret
} from './git';
import { aicodeRoot } from './paths';
import { listServers, setHeader, clearHeaders } from './mcp';
import { deleteSecret, listSecrets, saveSecret } from './secrets';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function raw(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function truthy(value: unknown): boolean {
  return value === true || value === 'true';
}

function scopeOf(value: unknown): 'global' | 'project' {
  const scope = text(value);
  if (scope !== 'global' && scope !== 'project') throw new Error('scope 需为 global 或 project');
  return scope;
}

/** 列出所有凭据与 MCP 请求头的状态，含掩码。 */
async function list(args: PluginArgs) {
  const reveal = truthy(args.reveal);
  const root = aicodeRoot();
  const git = readCredentials(root).map((entry, index) => ({
    index,
    host: entry.host,
    scheme: entry.scheme,
    username: entry.username,
    // 只有显式 reveal 才给明文，否则永远是掩码。
    value: reveal ? entry.password : maskSecret(entry.password)
  }));
  // 密钥库：默认只返回掩码，reveal 时才给明文
  const secrets = await listSecrets(reveal);

  const workspace = text(args.workspace);
  const mcp = workspace
    ? listServers(root, workspace, reveal).map((server) => ({
        name: server.name,
        scope: server.scope,
        transport: server.transport,
        enabled: server.enabled,
        headers: server.headers.map((header) => ({
          name: header.name,
          value: reveal ? header.value : header.maskValue
        }))
      }))
    : [];
  return { git, secrets, mcp };
}

/** 写入或替换一条 Git 凭据。 */
async function saveGit(args: PluginArgs) {
  const host = text(args.host);
  const password = raw(args.password);
  if (!host) throw new Error('请填写主机');
  if (!password) throw new Error('请填写访问令牌');
  const entries = upsertCredential(aicodeRoot(), {
    host,
    username: text(args.username),
    password,
    scheme: text(args.scheme) || 'https'
  });
  return {
    saved: { host: host.toLowerCase(), username: text(args.username) },
    // 回给 AI 的只有掩码，不回显刚写入的明文
    git: entries.map((item) => ({ host: item.host, username: item.username, value: item.masked }))
  };
}

async function removeGit(args: PluginArgs) {
  const index = Number(args.index);
  if (!Number.isInteger(index) || index < 0) throw new Error('index 需为非负整数');
  const entries = deleteCredential(aicodeRoot(), index);
  return { git: entries.map((item) => ({ host: item.host, username: item.username, value: item.masked })) };
}

/** 设置或删除某个 MCP 服务器的请求头。 */
async function saveMcp(args: PluginArgs) {
  const workspace = text(args.workspace);
  if (!workspace) throw new Error('缺少 workspace');
  setHeader(aicodeRoot(), workspace, {
    scope: scopeOf(args.scope),
    server: text(args.server),
    name: text(args.name),
    value: raw(args.value)
  });
  return { ok: true };
}

async function clearMcp(args: PluginArgs) {
  const workspace = text(args.workspace);
  if (!workspace) throw new Error('缺少 workspace');
  clearHeaders(aicodeRoot(), workspace, {
    scope: scopeOf(args.scope),
    server: text(args.server)
  });
  return { ok: true };
}

/** 写入或覆盖一条密钥库条目。 */
async function secretSave(args: PluginArgs) {
  const key = text(args.key);
  const value = raw(args.value);
  const keys = await saveSecret(key, value);
  // 回给 AI 的只有掩码，不回显刚写入的明文
  return { saved: key, secrets: keys };
}

async function secretRemove(args: PluginArgs) {
  const key = text(args.key);
  return { secrets: await deleteSecret(key) };
}

export const tools = {
  'tools.list': list,
  'tools.gitSave': saveGit,
  'tools.gitRemove': removeGit,
  'tools.mcpSave': saveMcp,
  'tools.mcpClear': clearMcp,
  'tools.secretSave': secretSave,
  'tools.secretRemove': secretRemove
};
