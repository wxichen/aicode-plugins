import { type PluginHandler, hostCall } from '@jieapi/plugin-sdk';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ASSET_DIR } from '../lib/paths';
import { isSkillId, listExamples, listSkillFiles, readSkillFile, safeJoin, SKILL_IDS } from '../lib/assets';
import { listDataDir, readDataText } from '../lib/store';

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少参数 ${key}`);
  return value.trim();
}

/** 写入目标只允许当前工作区或插件数据目录，避免把文件写到任意位置。 */
function assertWritable(target: string): string {
  if (target.startsWith('data://')) {
    if (target.slice('data://'.length).split('/').some((part) => part === '..' || part.startsWith('.'))) {
      throw new Error(`数据目录路径不合法：${target}`);
    }
    return target;
  }
  const resolved = path.resolve(target);
  const workspace = process.env.AICODE_WORKSPACE;
  if (!resolved.startsWith('/')) throw new Error(`目标需要用绝对路径：${target}`);
  if (workspace && resolved !== path.resolve(workspace) && !resolved.startsWith(path.resolve(workspace) + path.sep)) {
    throw new Error(`目标必须位于工作区内：${target}`);
  }
  return resolved;
}

async function resolveSource(kind: string, skillName: string | undefined, rel: string): Promise<string> {
  if (kind === 'skill') {
    if (!isSkillId(skillName)) throw new Error(`name 只能是 ${SKILL_IDS.join(' / ')}`);
    return safeJoin(path.join(ASSET_DIR, 'skills', skillName), rel);
  }
  if (kind === 'example') return safeJoin(path.join(ASSET_DIR, 'examples'), rel);
  throw new Error('kind 只能是 skill / example / data');
}

async function readText(file: string, rel: string): Promise<{ content: string; size: number }> {
  const info = await stat(file).catch(() => {
    throw new Error(`找不到 ${rel}`);
  });
  if (!info.isFile()) throw new Error(`不是文件：${rel}`);
  if (info.size > 512 * 1024) throw new Error(`文件超过 512 KiB：${rel}`);
  return { content: (await readFile(file)).toString('utf8'), size: info.size };
}

export const packageHandler: PluginHandler = async (args) => {
  const action = requireString(args, 'action');
  const kind = typeof args.kind === 'string' ? args.kind : 'skill';
  const skillName = typeof args.name === 'string' ? args.name : undefined;

  if (action === 'list') {
    if (kind === 'skill') {
      if (!isSkillId(skillName)) throw new Error(`name 只能是 ${SKILL_IDS.join(' / ')}`);
      return { kind, name: skillName, files: await listSkillFiles(skillName) };
    }
    if (kind === 'example') return { kind, examples: await listExamples() };
    return { kind, files: await listDataDir() };
  }

  if (action === 'read') {
    const rel = requireString(args, 'path');
    if (kind === 'data') {
      const content = await readDataText(rel);
      if (content === null) throw new Error(`找不到 ${rel}`);
      if (Buffer.byteLength(content) > 512 * 1024) throw new Error(`文件超过 512 KiB：${rel}`);
      return { kind, path: rel, content, size: Buffer.byteLength(content) };
    }
    if (kind === 'example') {
      const file = safeJoin(path.join(ASSET_DIR, 'examples'), rel);
      return { kind, path: rel, ...(await readText(file, rel)) };
    }
    if (!isSkillId(skillName)) throw new Error(`name 只能是 ${SKILL_IDS.join(' / ')}`);
    return { kind, name: skillName, ...(await readSkillFile(skillName, rel)) };
  }

  if (action === 'copy') {
    const rel = requireString(args, 'path');
    const to = assertWritable(requireString(args, 'to'));
    if (kind === 'data') throw new Error('data 目录的文件不需要再复制，直接 read 即可');
    const source = await resolveSource(kind, skillName, rel);
    const info = await stat(source).catch(() => {
      throw new Error(`找不到 ${rel}`);
    });
    if (!info.isFile()) throw new Error(`不是文件：${rel}`);
    // 走宿主的文件接口：SSH 模式下工作区在远端，插件进程的本地写盘会落到手机容器里
    await hostCall('host.fs.writeBinary', {
      path: to,
      base64: (await readFile(source)).toString('base64')
    });
    return { ok: true, from: rel, to, size: info.size, summary: `已复制到 ${to}` };
  }

  throw new Error('action 只能是 list / read / copy');
};
