/**
 * MCP 配置里的鉴权头维护。
 *
 * 宿主会在几秒内自动发现 `mcp.json` 的改动并重连，所以写入必须是原子替换，
 * 且只改动目标服务器的 `headers`，其余字段（command/enabled/disabledTools/auth 等）
 * 原样保留——插件不认识宿主将来新增的字段，不能覆盖它们。
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface McpHeader {
  name: string;
  value: string;
  maskValue: string;
}

export interface McpServerView {
  name: string;
  scope: 'global' | 'project';
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  enabled: boolean;
  headers: McpHeader[];
}

type RawConfig = Record<string, unknown> & { mcpServers?: Record<string, unknown> };

export function mcpPath(aicodeRoot: string, scope: 'global' | 'project', workspace: string): string {
  return scope === 'project'
    ? path.join(workspace, '.aicode', 'mcp.json')
    : path.join(aicodeRoot, 'mcp.json');
}

export function maskSecret(value: string): string {
  if (!value) return '';
  // Bearer 这类前缀保留，方便辨认，剩下的打码。
  const match = /^(Bearer|Basic|Token)\s+(.+)$/i.exec(value);
  const prefix = match ? `${match[1]} ` : '';
  const secret = match ? match[2] : value;
  if (secret.length <= 4) return prefix + '*'.repeat(secret.length);
  return prefix + '*'.repeat(Math.min(secret.length - 4, 24)) + secret.slice(-4);
}

function readConfig(file: string): RawConfig {
  if (!existsSync(file)) return { mcpServers: {} };
  const text = readFileSync(file, 'utf8').trim();
  if (!text) return { mcpServers: {} };
  const parsed = JSON.parse(text) as RawConfig;
  if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object') parsed.mcpServers = {};
  return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function listServers(
  aicodeRoot: string,
  workspace: string,
  includeValues: boolean
): McpServerView[] {
  const result: McpServerView[] = [];
  for (const scope of ['project', 'global'] as const) {
    const file = mcpPath(aicodeRoot, scope, workspace);
    let config: RawConfig;
    try {
      config = readConfig(file);
    } catch {
      continue; // 单个文件解析失败不影响另一个作用域
    }
    for (const [name, raw] of Object.entries(config.mcpServers ?? {})) {
      if (!isPlainObject(raw)) continue;
      const headers = isPlainObject(raw.headers) ? raw.headers : {};
      const url = typeof raw.url === 'string' ? raw.url : '';
      const command = typeof raw.command === 'string' ? raw.command : '';
      result.push({
        name,
        scope,
        transport: command ? 'stdio' : 'http',
        url,
        command,
        enabled: raw.enabled !== false,
        headers: Object.entries(headers)
          .filter(([, value]) => typeof value === 'string')
          .map(([key, value]) => ({
            name: key,
            value: includeValues ? String(value) : '',
            maskValue: maskSecret(String(value))
          }))
      });
    }
  }
  return result;
}

function writeConfig(file: string, config: RawConfig): void {
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** 设置某个服务器的单个请求头；value 为空串时删除该头。 */
export function setHeader(
  aicodeRoot: string,
  workspace: string,
  input: { scope: 'global' | 'project'; server: string; name: string; value: string }
): void {
  const file = mcpPath(aicodeRoot, input.scope, workspace);
  const config = readConfig(file);
  const server = config.mcpServers?.[input.server];
  if (!isPlainObject(server)) throw new Error(`未找到 MCP 服务器「${input.server}」`);

  const headers = isPlainObject(server.headers) ? { ...server.headers } : {};
  const name = input.name.trim();
  if (!name) throw new Error('请填写请求头名称');
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) throw new Error(`请求头名称不合法：${name}`);

  if (input.value) headers[name] = input.value;
  else delete headers[name];

  server.headers = headers;
  writeConfig(file, config);
}

/** 删除某个服务器的全部请求头。 */
export function clearHeaders(
  aicodeRoot: string,
  workspace: string,
  input: { scope: 'global' | 'project'; server: string }
): void {
  const file = mcpPath(aicodeRoot, input.scope, workspace);
  const config = readConfig(file);
  const server = config.mcpServers?.[input.server];
  if (!isPlainObject(server)) throw new Error(`未找到 MCP 服务器「${input.server}」`);
  server.headers = {};
  writeConfig(file, config);
}
