/**
 * 记忆的项目标签。
 *
 * 记忆文件本身只有 name / description / content，没有「属于哪个项目」的字段。
 * 同一个记忆目录里常混着多个项目的记忆（目录名是宿主给的，像 `default-8c14e7ae`，
 * 与项目无关），所以这一层只能由插件自己记，且必须区分到「单条记忆」粒度。
 *
 * 键形如 `<目录名>/<文件名>`：目录名区分存储位置，文件名区分具体记忆。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MAX_LABEL_CHARS = 32;

export type LabelMap = Record<string, string>;

export function labelsPath(dataDir: string): string {
  return path.join(dataDir, 'labels.json');
}

/** 键：`<scope>/<dirOrEmpty>/<fileName>`，全局记忆的 dir 段为空。 */
export function labelKey(scope: 'global' | 'project', dir: string, fileName: string): string {
  return `${scope}/${scope === 'project' ? dir : ''}/${fileName}`;
}

export function readLabels(dataDir: string): LabelMap {
  const file = labelsPath(dataDir);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: LabelMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) result[key] = value.trim();
    }
    return result;
  } catch {
    // 文件损坏时按空处理，标签只是辅助信息，不影响记忆读写。
    return {};
  }
}

function writeLabels(dataDir: string, map: LabelMap): void {
  const file = labelsPath(dataDir);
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

/** 设置或清除一条记忆的标签；label 为空串表示清除。 */
export function setLabel(
  dataDir: string,
  key: string,
  label: string
): { label: string; map: LabelMap } {
  const map = readLabels(dataDir);
  const trimmed = label.trim().slice(0, MAX_LABEL_CHARS);
  if (trimmed) map[key] = trimmed;
  else delete map[key];
  writeLabels(dataDir, map);
  return { label: trimmed, map };
}

/**
 * 记忆改名或删除时同步迁移/清理标签，避免旧键残留。
 * 改名后文件名变了，若不迁移，标签会静默丢失。
 */
export function renameLabel(dataDir: string, fromKey: string, toKey: string): void {
  const map = readLabels(dataDir);
  if (!(fromKey in map)) return;
  map[toKey] = map[fromKey];
  delete map[fromKey];
  writeLabels(dataDir, map);
}

export function dropLabel(dataDir: string, key: string): void {
  const map = readLabels(dataDir);
  if (!(key in map)) return;
  delete map[key];
  writeLabels(dataDir, map);
}

/** 标签的展示值：无标签时为空串，界面据此不显示徽标。 */
export function labelOf(map: LabelMap, key: string): string {
  return map[key] ?? '';
}
