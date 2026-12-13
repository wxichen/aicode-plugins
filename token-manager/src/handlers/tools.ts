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
  deleteCredentialById,
  toView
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
  // 统一用 toView：带稳定 id 与 token 类型，AI 不会把同主机的两条看成一模一样
  const git = readCredentials(root).map((entry, index) =>
    reveal
      ? { ...toView(entry, index), value: entry.password }
      : toView(entry, index)
  );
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
  return {
    // 明确告诉调用方每条用 id 区分，不要用「看起来一样」来判断
    hint: '同主机的多条凭据用 id 区分；masked 只保留末 4 位，长度固定不代表 token 相同或不同',
    git,
    secrets,
    mcp
  };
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
    // 与其它工具统一：都用 git 数组，带着稳定 id 与掩码，不回显明文
    git: entries
  };
}

async function removeGit(args: PluginArgs) {
  const root = aicodeRoot();
  const id = text(args.id);
  if (id) {
    return { git: deleteCredentialById(root, id) };
  }
  const index = Number(args.index);
  if (!Number.isInteger(index) || index < 0) throw new Error('需要提供 id（推荐）或非负整数 index');
  return { git: deleteCredential(root, index) };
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
