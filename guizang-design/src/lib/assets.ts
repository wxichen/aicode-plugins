import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ASSET_DIR } from './paths';

export const SKILL_IDS = ['ppt', 'social-card', 'page', 'humanizer', 'voice'] as const;
export type SkillId = (typeof SKILL_IDS)[number];

const MAX_READ_BYTES = 512 * 1024;

export function isSkillId(value: unknown): value is SkillId {
  return typeof value === 'string' && (SKILL_IDS as readonly string[]).includes(value);
}

/** 只在 base 内部解析相对路径：拒绝绝对路径、`..`、点文件。 */
export function safeJoin(base: string, rel: string): string {
  if (!rel || path.isAbsolute(rel) || rel.includes('\0')) {
    throw new Error(`路径必须是包内相对路径：${rel}`);
  }
  const normalized = path.normalize(rel).replace(/\\/g, '/');
  if (normalized.startsWith('..') || normalized.split('/').some((part) => part === '..' || part.startsWith('.'))) {
    throw new Error(`路径不允许跳出包内目录：${rel}`);
  }
  const target = path.resolve(base, normalized);
  const prefix = path.resolve(base) + path.sep;
  if (target !== path.resolve(base) && !target.startsWith(prefix)) {
    throw new Error(`路径不允许跳出包内目录：${rel}`);
  }
  return target;
}

export interface AssetEntry {
  path: string;
  size: number;
}

async function walk(base: string, dir = ''): Promise<AssetEntry[]> {
  const entries = await readdir(path.join(base, dir), { withFileTypes: true });
  const out: AssetEntry[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await walk(base, rel)));
      continue;
    }
    out.push({ path: rel, size: (await stat(path.join(base, rel))).size });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const skillDir = (id: SkillId): string => path.join(ASSET_DIR, 'skills', id);

export async function listSkillFiles(id: SkillId): Promise<AssetEntry[]> {
  return walk(skillDir(id));
}

export async function readSkillFile(id: SkillId, rel: string): Promise<{ path: string; content: string; size: number }> {
  const file = safeJoin(skillDir(id), rel);
  const info = await stat(file);
  if (!info.isFile()) throw new Error(`不是文件：${rel}`);
  if (info.size > MAX_READ_BYTES) throw new Error(`文件超过 512 KiB：${rel}`);
  return { path: rel, content: await readFile(file, 'utf8'), size: info.size };
}

export { skillDir };

export interface ExampleItem {
  id: string;
  skill: string;
  title: string;
  summary: string;
  kind: string;
  entry: string;
  files: string[];
  thumb?: string;
}

export async function listExamples(): Promise<ExampleItem[]> {
  const manifest = JSON.parse(await readFile(path.join(ASSET_DIR, 'examples/manifest.json'), 'utf8')) as {
    examples: ExampleItem[];
  };
  return manifest.examples.map((example) => ({ ...example, files: example.files || [example.entry] }));
}
