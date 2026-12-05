/**
 * 项目记忆目录的别名。
 *
 * 目录名形如 `default-8c14e7ae`，其中 hash 是 `MD5(host:port:工作区路径)` 前 8 位，
 * 单向不可逆，宿主也不保存「目录名 → 路径」的反查表。所以插件只能自己记一层映射，
 * 并且用 hash 回算来判断某个绑定是否可信——而不是让使用者凭记忆担保。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const MAX_ALIAS_CHARS = 40;

export interface AliasRecord {
  /** 显示名，最长 40 字符。 */
  alias: string;
  /** 绑定的工作区路径（本地路径或远端绝对路径）。 */
  path: string;
  /** 远端模式的 `host:port`；本地模式为空。 */
  host: string;
  /** 由 hash 回算确认过，可信；false 表示只是记录了信息、未验证。 */
  verified: boolean;
  updatedAt: number;
}

export type AliasMap = Record<string, AliasRecord>;

/** 宿主命名规则：`<项目名>-<MD5(identity) 前 8 位>`。 */
export function projectHash(identity: string): string {
  return createHash('md5').update(identity, 'utf8').digest('hex').slice(0, 8);
}

export function dirBaseName(dirName: string): string {
  const match = /^(.*)-[0-9a-f]{8}$/.exec(dirName);
  return match ? match[1] : dirName;
}

export function dirHash(dirName: string): string {
  const match = /-([0-9a-f]{8})$/.exec(dirName);
  return match ? match[1].trim() : '';
}

/**
 * 回算目录名的 hash，判断 `path` + `host` 是否指向这个目录。
 *
 * 本地后端用工作区路径自身作为 identity；远端后端用 `host:port:路径`。
 * 两种都试一次：使用者填了 host 时按远端规则校验，没填时按本地规则校验。
 */
export function verifyBinding(dirName: string, record: { path: string; host: string }): boolean {
  const target = dirHash(dirName);
  if (!target || !record.path) return false;
  const workspacePath = record.path.replace(/\/+$/, '');
  const expectedName = workspacePath.split('/').filter(Boolean).pop() ?? 'default';
  if (expectedName !== dirBaseName(dirName)) return false;

  const identities = record.host
    ? [`${record.host}:${workspacePath}`]
    : [workspacePath];
  return identities.some((identity) => projectHash(identity) === target);
}

export function aliasesPath(dataDir: string): string {
  return path.join(dataDir, 'aliases.json');
}

export function readAliases(dataDir: string): AliasMap {
  const file = aliasesPath(dataDir);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: AliasMap = {};
    for (const [dir, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const item = value as Record<string, unknown>;
      result[dir] = {
        alias: typeof item.alias === 'string' ? item.alias : '',
        path: typeof item.path === 'string' ? item.path : '',
        host: typeof item.host === 'string' ? item.host : '',
        verified: item.verified === true,
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0
      };
    }
    return result;
  } catch {
    // 文件损坏时按空处理，不让别名影响记忆读写。
    return {};
  }
}

function writeAliases(dataDir: string, map: AliasMap): void {
  const file = aliasesPath(dataDir);
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function setAlias(
  dataDir: string,
  dirName: string,
  input: { alias?: string; path?: string; host?: string }
): { record: AliasRecord; verified: boolean } {
  const map = readAliases(dataDir);
  const previous = map[dirName];
  const alias = (input.alias ?? previous?.alias ?? '').trim().slice(0, MAX_ALIAS_CHARS);
  const workspacePath = (input.path ?? previous?.path ?? '').trim();
  const host = (input.host ?? previous?.host ?? '').trim();

  // 没给路径就沿用旧值；两者都空时无法验证，按未确认处理。
  const verified = workspacePath ? verifyBinding(dirName, { path: workspacePath, host }) : false;
  const record: AliasRecord = {
    alias: alias || dirBaseName(dirName),
    path: workspacePath,
    host,
    verified,
    updatedAt: Date.now()
  };
  map[dirName] = record;
  writeAliases(dataDir, map);
  return { record, verified };
}

export function removeAlias(dataDir: string, dirName: string): AliasMap {
  const map = readAliases(dataDir);
  delete map[dirName];
  writeAliases(dataDir, map);
  return map;
}

/**
 * 列表里展示用的名字：已确认绑定用别名，未确认时退回目录名的可读部分。
 * 加 `?` 标记，让「这是猜的」一眼可见。
 */
export function displayName(dirName: string, record: AliasRecord | undefined): string {
  if (!record?.alias) return dirBaseName(dirName);
  return record.verified ? record.alias : `${record.alias}?`;
}
