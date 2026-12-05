/** 记忆管理页调用的 handler。页面只渲染，所有文件读写都在本进程完成。 */

import { log, type PluginArgs } from '@jieapi/plugin-sdk';
import {
  aicodeRoot,
  globalRoot,
  projectCandidateDetails,
  resolveProject,
  type ProjectResolution
} from './paths';
import {
  deleteMemoryFile,
  formatMemory,
  listMemories,
  memoryFileName,
  readMemoryFile,
  safeFileName,
  writeMemoryFile,
  type Memory
} from './store';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function workspaceOf(args: PluginArgs): string {
  // 页面从 context().workspace 取；SSH 模式下它是远端路径，本地模式是容器路径。
  return text(args.workspace);
}

function projectRootOf(args: PluginArgs): ProjectResolution {
  return resolveProject(workspaceOf(args), text(args.projectDir) || undefined);
}

function rootOf(scope: 'global' | 'project', args: PluginArgs): string {
  if (scope === 'global') return globalRoot();
  const resolved = projectRootOf(args);
  if (!resolved.root) throw new Error(resolved.note || '无法定位项目记忆目录');
  return resolved.root;
}

function scopeOf(value: unknown): 'global' | 'project' {
  const scope = text(value);
  if (scope !== 'global' && scope !== 'project') throw new Error(`scope 需为 global 或 project`);
  return scope;
}

/** 页面需要知道自己在哪、能读写哪些目录，以及为什么读不到。 */
async function context(args: PluginArgs) {
  const workspace = workspaceOf(args);
  const project = resolveProject(workspace, text(args.projectDir) || undefined);
  const candidates = projectCandidateDetails(workspace);
  // 多个候选时不预设，但把目录情况给页面：空目录排在后面，最近写入的排前面。
  const sorted = [...candidates].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    aicodeRoot: aicodeRoot(),
    globalRoot: globalRoot(),
    projectRoot: project.root,
    projectNote: project.note,
    projectCandidates: sorted.map((item) => item.dir),
    candidateCounts: Object.fromEntries(sorted.map((item) => [item.dir, item.count])),
    currentProjectDir: project.root ? project.root.split('/').pop() ?? '' : ''
  };
}

async function list(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  let root: string;
  try {
    root = rootOf(scope, args);
  } catch (error) {
    // 项目记忆定位不了不是错误，页面据此展示说明而不是报错。
    return { items: [] as Memory[], root: '', note: (error as Error).message };
  }
  return { items: listMemories(root, scope), root, note: '' };
}

async function read(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const fileName = safeFileName(text(args.fileName));
  const raw = readMemoryFile(rootOf(scope, args), fileName);
  if (raw === null) throw new Error(`记忆不存在：${fileName}`);
  return { raw };
}

async function save(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const name = text(args.name);
  if (!name) throw new Error('请填写记忆名称');
  const description = text(args.description);
  const content = typeof args.content === 'string' ? args.content : '';
  const root = rootOf(scope, args);

  // 新建时按名字生成文件名；编辑时沿用原文件名，改名会连带改文件名。
  const previous = text(args.fileName);
  const fileName = memoryFileName(name);
  writeMemoryFile(root, fileName, formatMemory(name, description, content));

  if (previous && previous !== fileName) {
    deleteMemoryFile(root, previous);
  }
  return { fileName };
}

async function remove(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const removed = deleteMemoryFile(rootOf(scope, args), text(args.fileName));
  return { removed };
}

async function revision(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  let root: string;
  try {
    root = rootOf(scope, args);
  } catch {
    return { signature: '' };
  }
  const items = listMemories(root, scope);
  return {
    signature: items.map((item) => `${item.fileName}:${item.name}:${item.description.length}`).join('\n')
  };
}

export const handlers = {
  'pages.memory.context': async (args: PluginArgs) => context(args),
  'pages.memory.list': list,
  'pages.memory.read': read,
  'pages.memory.save': async (args: PluginArgs) => {
    const result = await save(args);
    log(`saved memory ${result.fileName}`);
    return result;
  },
  'pages.memory.remove': remove,
  'pages.memory.revision': revision
};
