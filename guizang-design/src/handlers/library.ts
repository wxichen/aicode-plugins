import { type PluginHandler } from '@jieapi/plugin-sdk';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { addWork, listWorks, removeWork, WORK_SKILLS } from '../lib/library';

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少参数 ${key}`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 卡片组的封面：读第一张图，页面据此直接显示预览（CSP 允许 data:）。 */
async function coverThumb(work: { kind: string; root: string; entry: string }): Promise<string | null> {
  if (work.kind !== 'image') return null;
  const file = path.join(work.root, work.entry);
  try {
    const info = await readFile(file);
    if (info.length > 512 * 1024) return null;
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
    return `data:${mime};base64,${info.toString('base64')}`;
  } catch {
    return null;
  }
}

export const libraryHandler: PluginHandler = async (args) => {
  const action = requireString(args, 'action');

  if (action === 'add') {
    const target = requireString(args, 'path');
    if (!path.isAbsolute(target)) throw new Error('path 需要用绝对路径');
    const skill = optionalString(args, 'skill');
    if (skill && !(WORK_SKILLS as readonly string[]).includes(skill)) {
      throw new Error(`skill 只能是 ${WORK_SKILLS.join(' / ')}`);
    }
    const work = await addWork(target, {
      skill,
      title: optionalString(args, 'title'),
      theme: optionalString(args, 'theme'),
      column: optionalString(args, 'column'),
      note: optionalString(args, 'note')
    });
    return {
      ok: true,
      id: work.id,
      title: work.title,
      kind: work.kind,
      files: work.files.length,
      summary: `已登记：${work.title}（${work.id}，${work.files.length} 个文件）。用户可以在侧栏「歸藏设计 → 我的作品」里看到它。`
    };
  }

  if (action === 'remove') {
    const id = requireString(args, 'id');
    const removed = await removeWork(id);
    if (!removed) throw new Error(`作品库里没有 ${id}`);
    return { ok: true, summary: `已把 ${id} 移出作品库，作品文件没有删除。` };
  }

  if (action === 'list') {
    const works = await listWorks();
    const thumbs = await Promise.all(works.map((work) => coverThumb(work)));
    return {
      count: works.length,
      works: works.map((work, index) => ({
        thumb: thumbs[index],
        id: work.id,
        title: work.title,
        skill: work.skill,
        theme: work.theme,
        column: work.column,
        kind: work.kind,
        root: work.root,
        entry: work.entry,
        files: work.files,
        updatedAt: work.updatedAt,
        missing: work.missing
      }))
    };
  }

  throw new Error('action 只能是 add / remove / list');
};
