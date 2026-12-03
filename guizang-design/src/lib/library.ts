import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readDataJson, listPath, statPath, writeDataJson, type HostEntry } from './store';

export type WorkKind = 'html' | 'image' | 'pdf' | 'file';

export interface Work {
  id: string;
  skill: string;
  title: string;
  theme: string;
  column: string;
  note: string;
  /** 作品根目录：HTML 作品是文件所在目录，卡片任务是一个目录。 */
  root: string;
  /** 相对 root 的预览入口。 */
  entry: string;
  /** 相对 root 的文件列表。 */
  files: string[];
  kind: WorkKind;
  createdAt: string;
  updatedAt: string;
}

export interface WorkView extends Work {
  missing: boolean;
}

export const WORK_SKILLS = ['ppt', 'social-card', 'page'] as const;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export function kindOf(file: string): WorkKind {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.html') return 'html';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  return 'file';
}

export function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

export async function readLibrary(): Promise<Work[]> {
  const data = await readDataJson<{ works?: Work[] }>('library.json', {});
  return Array.isArray(data.works) ? data.works : [];
}

/** 作品的路径都按当前执行环境解析，主机侧读目录统一走宿主文件接口。 */
async function collect(target: string): Promise<{ root: string; entry: string; files: string[] }> {
  const abs = path.resolve(target);
  const info = await statPath(abs);
  if (!info.exists) {
    throw new Error(`找不到 ${abs}：路径不存在，或者不在当前执行环境里`);
  }
  if (!info.isDir) {
    return { root: path.dirname(abs), entry: path.basename(abs), files: [path.basename(abs)] };
  }

  let entries: HostEntry[] = [];
  try {
    entries = await listPath(path.join(abs, 'output'));
  } catch {
    entries = [];
  }
  const pngs = entries
    .filter((entry) => !entry.isDir)
    .map((entry) => entry.name)
    .filter((name) => IMAGE_EXT.has(path.extname(name).toLowerCase()) && !/pair-preview/.test(name))
    .sort();
  if (pngs.length) {
    const cover =
      pngs.find((file) => /^xhs-0?1\b/.test(file)) || pngs.find((file) => /cover/.test(file)) || pngs[0];
    return {
      root: abs,
      entry: `output/${cover}`,
      files: [cover, ...pngs.filter((file) => file !== cover)].map((file) => `output/${file}`)
    };
  }

  const names = (await listPath(abs)).filter((entry) => !entry.isDir).map((entry) => entry.name);
  const html = names.includes('index.html') ? 'index.html' : names.find((file) => file.endsWith('.html'));
  if (html) return { root: abs, entry: html, files: [html] };
  throw new Error(`${abs} 里没有 HTML，也没有 output/ 下的图片；请指定具体文件再登记`);
}

export async function addWork(
  target: string,
  meta: { skill?: string; title?: string; theme?: string; column?: string; note?: string }
): Promise<Work> {
  const { root, entry, files } = await collect(target);
  const works = await readLibrary();
  const isDir = (await statPath(path.resolve(target))).isDir;
  const previous = works.find(
    (work) => work.root === root && (work.entry === entry || (isDir && work.files.length > 1))
  );
  const work: Work = {
    id: previous?.id || randomUUID().slice(0, 8),
    skill: meta.skill || previous?.skill || '',
    title: meta.title || previous?.title || path.basename(root),
    theme: meta.theme || previous?.theme || '',
    column: meta.column || previous?.column || '',
    note: meta.note || previous?.note || '',
    root,
    entry,
    files,
    kind: kindOf(entry),
    createdAt: previous?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await writeDataJson('library.json', { works: [work, ...works.filter((item) => item !== previous)] });
  return work;
}

export async function removeWork(id: string): Promise<boolean> {
  const works = await readLibrary();
  const next = works.filter((work) => work.id !== id);
  if (next.length === works.length) return false;
  await writeDataJson('library.json', { works: next });
  return true;
}

/** 展示用：标出文件是否还在（用户可能删了或挪了任务目录）。 */
export async function listWorks(): Promise<WorkView[]> {
  const works = await readLibrary();
  return Promise.all(
    works.map(async (work) => {
      const missing = !(await statPath(path.join(work.root, work.entry))).exists;
      return { ...work, missing };
    })
  );
}
