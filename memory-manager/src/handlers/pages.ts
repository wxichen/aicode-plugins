/** 记忆管理页调用的 handler。页面只渲染，文件读写都在本进程完成，本地项目记忆经宿主接口映射。 */

import { log, type PluginArgs } from '@jieapi/plugin-sdk';
import {
  aicodeRoot,
  globalRoot,
  isLocalWorkspace,
  projectCandidateDetails,
  projectsDirName,
  resolveProject,
  type ProjectResolution,
  type StoreKind
} from './paths';
import { hostDelete, hostList, hostMkdir, hostRead, hostWrite } from './hostfs';
import {
  deleteMemoryFile,
  formatMemory,
  listMemories,
  memoryFileName,
  parseMemory,
  readMemoryFile,
  safeFileName,
  writeMemoryFile,
  type Memory
} from './store';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function workspaceOf(args: PluginArgs): string {
  // 页面从 context().workspace 取；SSH 模式下它是远端路径，本地模式是容器路径 ~/workspace。
  return text(args.workspace);
}

function homeOf(args: PluginArgs): string {
  return text(args.home);
}

function projectRootOf(args: PluginArgs): ProjectResolution {
  return resolveProject(workspaceOf(args), homeOf(args), text(args.projectDir) || undefined);
}

function rootOf(scope: 'global' | 'project', args: PluginArgs): ProjectResolution {
  if (scope === 'global') return { root: globalRoot(), store: 'node', candidates: [], note: '' };
  const resolved = projectRootOf(args);
  if (!resolved.root) throw new Error(resolved.note || '无法定位项目记忆目录');
  return resolved;
}

function scopeOf(value: unknown): 'global' | 'project' {
  const scope = text(value);
  if (scope !== 'global' && scope !== 'project') throw new Error(`scope 需为 global 或 project`);
  return scope;
}

async function listHostMemories(root: string, scope: 'global' | 'project'): Promise<Memory[]> {
  await hostMkdir(root);
  const entries = await hostList(root);
  if (!entries) return [];
  const items: Memory[] = [];
  for (const entry of entries) {
    if (entry.isDir || !entry.name.toLowerCase().endsWith('.md')) continue;
    const raw = await hostRead(`${root}/${entry.name}`);
    if (raw === null) continue;
    items.push(parseMemory(raw, entry.name, scope));
  }
  return items.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

async function listStore(root: string, store: StoreKind, scope: 'global' | 'project'): Promise<Memory[]> {
  return store === 'host' ? listHostMemories(root, scope) : listMemories(root, scope);
}

async function readStore(root: string, store: StoreKind, fileName: string): Promise<string | null> {
  const safe = safeFileName(fileName);
  return store === 'host' ? hostRead(`${root}/${safe}`) : readMemoryFile(root, safe);
}

async function writeStore(root: string, store: StoreKind, fileName: string, content: string): Promise<void> {
  const safe = safeFileName(fileName);
  if (store === 'host') {
    await hostMkdir(root);
    await hostWrite(`${root}/${safe}`, content);
  }
  else writeMemoryFile(root, safe, content);
}

async function deleteStore(root: string, store: StoreKind, fileName: string): Promise<boolean> {
  const safe = safeFileName(fileName);
  return store === 'host' ? hostDelete(`${root}/${safe}`) : deleteMemoryFile(root, safe);
}

/** 页面需要知道自己在哪、能读写哪些目录，以及为什么读不到。 */
async function context(args: PluginArgs) {
  const workspace = workspaceOf(args);
  const project = resolveProject(workspace, homeOf(args), text(args.projectDir) || undefined);
  const local = isLocalWorkspace(workspace, homeOf(args));
  const candidates = local ? [] : projectCandidateDetails(workspace);
  // 多个候选时不预设，但把目录情况给页面：空目录排在后面，最近写入的排前面。
  const sorted = [...candidates].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    aicodeRoot: aicodeRoot(),
    globalRoot: globalRoot(),
    projectRoot: project.root,
    projectNote: project.note,
    projectCandidates: sorted.map((item) => item.dir),
    candidateCounts: Object.fromEntries(sorted.map((item) => [item.dir, item.count])),
    currentProjectDir: projectsDirName(project.root, project.store)
  };
}

async function list(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  let resolved: ProjectResolution;
  try {
    resolved = rootOf(scope, args);
  } catch (error) {
    // 项目记忆定位不了不是错误，页面据此展示说明而不是报错。
    return { items: [] as Memory[], root: '', note: (error as Error).message };
  }
  return { items: await listStore(resolved.root!, resolved.store, scope), root: resolved.root!, note: '' };
}

async function read(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const fileName = safeFileName(text(args.fileName));
  const resolved = rootOf(scope, args);
  const raw = await readStore(resolved.root!, resolved.store, fileName);
  if (raw === null) throw new Error(`记忆不存在：${fileName}`);
  return { raw };
}

async function save(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const name = text(args.name);
  if (!name) throw new Error('请填写记忆名称');
  const description = text(args.description);
  const content = typeof args.content === 'string' ? args.content : '';
  const resolved = rootOf(scope, args);
  const root = resolved.root!;

  // 新建时按名字生成文件名；编辑时沿用原文件名，改名会连带改文件名。
  const previous = text(args.fileName);
  const fileName = memoryFileName(name);
  await writeStore(root, resolved.store, fileName, formatMemory(name, description, content));

  if (previous && previous !== fileName) {
    await deleteStore(root, resolved.store, previous);
  }
  return { fileName };
}

async function remove(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const resolved = rootOf(scope, args);
  const removed = await deleteStore(resolved.root!, resolved.store, text(args.fileName));
  return { removed };
}

async function revision(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  let resolved: ProjectResolution;
  try {
    resolved = rootOf(scope, args);
  } catch {
    return { signature: '' };
  }
  const items = await listStore(resolved.root!, resolved.store, scope);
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
