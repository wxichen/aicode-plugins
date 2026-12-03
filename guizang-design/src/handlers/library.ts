import { type PluginHandler } from '@jieapi/plugin-sdk';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { addWork, listWorks, mimeOf, readLibrary, removeWork, WORK_SKILLS } from '../lib/library';
import { snapshotPage } from '../lib/render';
import { readBinary, statPath, writeBinary } from '../lib/store';

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少参数 ${key}`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 缩略图缓存目录：`data://` 跟随执行环境，SSH 模式下不会读到手机容器里的旧图。 */
export const thumbPath = (id: string): string => `data://thumbs/${id}.png`;

/** 读一张图变成 data URL（页面 CSP 允许 data:）；超过 512 KiB 的图直接放弃。 */
async function dataUrl(file: string): Promise<string | null> {
  const info = await statPath(file);
  if (!info.exists || info.isDir || info.size > 512 * 1024) return null;
  const binary = await readBinary(file);
  if (!binary) return null;
  return `data:${mimeOf(file)};base64,${binary.base64}`;
}

async function coverThumb(work: { id: string; kind: string; root: string; entry: string }): Promise<string | null> {
  if (work.kind === 'image') return dataUrl(path.join(work.root, work.entry));
  if (work.kind === 'html') return dataUrl(thumbPath(work.id));
  return null;
}

/**
 * HTML 作品的缩略图：截图脚本跑在插件进程所在的手机容器里，只能读容器内的文件。
 * 生成的 PNG 再写进 `data://`，页面按执行环境取，SSH 模式下同样看得到。
 */
async function makeThumb(work: { id: string; root: string; entry: string }): Promise<{ ok: boolean; reason?: string }> {
  const source = path.join(work.root, work.entry);
  if ((await statPath(source)).exists === false) {
    return { ok: false, reason: `作品文件不在了：${source}` };
  }
  // 宿主看得到、进程看不到，就是 SSH 模式：截图脚本只读容器里的文件
  if (!existsSync(source)) {
    return {
      ok: false,
      reason: '预览图只能在本地模式下生成：截图脚本跑在手机容器里，读不到 SSH 服务器上的作品文件。'
    };
  }
  const temp = path.join(tmpdir(), `guizang-thumb-${work.id}.png`);
  try {
    const result = await snapshotPage({ source, output: temp, width: 960, scale: 1, clip: '4/3' });
    if (!result || result.code !== 0) {
      return { ok: false, reason: result?.output || '截图脚本没有生成文件' };
    }
    const bytes = await readFile(temp);
    if (bytes.length > 1024 * 1024) return { ok: false, reason: '缩略图超过 1 MiB，写入不了数据目录' };
    await writeBinary(thumbPath(work.id), bytes.toString('base64'));
    return { ok: true };
  } finally {
    await rm(temp, { force: true }).catch(() => {});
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
      summary: `已登记：${work.title}（${work.id}，${work.files.length} 个文件）。用户可以在侧栏「设计工坊 → 我的作品」里看到它。`
    };
  }

  if (action === 'thumb') {
    const id = requireString(args, 'id');
    const work = (await readLibrary()).find((item) => item.id === id);
    if (!work) throw new Error(`作品库里没有 ${id}`);
    if (work.kind !== 'html') throw new Error('只有 HTML 作品需要生成缩略图，卡片与图片直接用原图');
    const result = await makeThumb(work);
    if (!result.ok) throw new Error(result.reason || '缩略图生成失败');
    return { ok: true, id, thumb: thumbPath(id), summary: `已生成缩略图（${id}）。` };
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

  throw new Error('action 只能是 add / remove / list / thumb');
};
