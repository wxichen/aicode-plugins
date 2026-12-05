/** 记忆管理页调用的 handler。页面只渲染，所有文件读写都在本进程完成。 */

import { log, type PluginArgs } from '@jieapi/plugin-sdk';
import {
  aicodeRoot,
  globalRoot,
  listProjectDirs,
  projectCandidateDetails,
  resolveProject,
  type ProjectResolution
} from './paths';
import {
  dirBaseName,
  displayName,
  readAliases,
  removeAlias,
  setAlias,
  verifyBinding
} from './aliases';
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
import {
  dropLabel,
  labelKey,
  labelOf,
  readLabels,
  renameLabel,
  setLabel
} from './labels';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function workspaceOf(args: PluginArgs): string {
  // 页面从 context().workspace 取；SSH 模式下它是远端路径，本地模式是容器路径。
  return text(args.workspace);
}

/** 插件数据目录，别名文件放在这里（随卸载清理）。 */
function dataDir(): string {
  const dir = process.env.AICODE_DATA_DIR;
  if (!dir) throw new Error('缺少 AICODE_DATA_DIR，无法保存别名');
  return dir;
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
  const aliases = readAliases(dataDir());

  // 唯一候选时自动尝试绑定：哈希回算通过才标记为已确认，否则只记录不认。
  if (!text(args.projectDir) && candidates.length === 1 && workspace) {
    const dirName = candidates[0].dir;
    const existing = aliases[dirName];
    if (!existing || !existing.verified) {
      const record = { path: workspace, host: existing?.host ?? '' };
      if (verifyBinding(dirName, record)) {
        setAlias(dataDir(), dirName, { alias: existing?.alias ?? dirBaseName(dirName), ...record });
      }
    }
  }

  const refreshed = readAliases(dataDir());
  // 目录别名只用于区分存储位置，不是项目名；项目标签逐条记忆单独管理。
  const sorted = [...candidates].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    aicodeRoot: aicodeRoot(),
    globalRoot: globalRoot(),
    projectRoot: project.root,
    projectNote: project.note,
    projectCandidates: sorted.map((item) => ({
      dir: item.dir,
      count: item.count,
      alias: displayName(item.dir, refreshed[item.dir]),
      verified: refreshed[item.dir]?.verified === true
    })),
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

  const items = listMemories(root, scope);
  const labels = readLabels(dataDir());
  const dirName = scope === 'project' ? root.split('/').pop() ?? '' : '';

  // 项目标签是逐条记忆的属性，与它所在的目录无关：同一目录里常混着多个项目。
  return {
    items: items.map((item) => ({
      ...item,
      projectDir: dirName,
      label: labelOf(labels, labelKey(scope, dirName, item.fileName))
    })),
    root,
    note: ''
  };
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

  // 标签按文件名存，改名时必须迁移，否则标签静默丢失。
  const dirName = scope === 'project' ? root.split('/').pop() ?? '' : '';
  const label = text(args.label);
  if (previous && previous !== fileName) {
    renameLabel(dataDir(), labelKey(scope, dirName, previous), labelKey(scope, dirName, fileName));
  }
  if (label) setLabel(dataDir(), labelKey(scope, dirName, fileName), label);

  return { fileName };
}

async function remove(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const root = rootOf(scope, args);
  const fileName = text(args.fileName);
  const removed = deleteMemoryFile(root, fileName);
  if (removed) {
    const dirName = scope === 'project' ? root.split('/').pop() ?? '' : '';
    dropLabel(dataDir(), labelKey(scope, dirName, fileName));
  }
  return { removed };
}

async function labelSet(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const fileName = safeFileName(text(args.fileName));
  const root = rootOf(scope, args);
  const dirName = scope === 'project' ? root.split('/').pop() ?? '' : '';
  const result = setLabel(dataDir(), labelKey(scope, dirName, fileName), text(args.label));
  return { label: result.label };
}

async function aliasList() {
  const map = readAliases(dataDir());
  return {
    aliases: listProjectDirs().map((dir) => ({
      dir,
      alias: displayName(dir, map[dir]),
      verified: map[dir]?.verified === true,
      path: map[dir]?.path ?? '',
      host: map[dir]?.host ?? ''
    }))
  };
}

async function aliasSet(args: PluginArgs) {
  const dirName = text(args.dir);
  if (!dirName) throw new Error('请指定记忆目录');
  if (!listProjectDirs().includes(dirName)) throw new Error(`记忆目录不存在：${dirName}`);
  const result = setAlias(dataDir(), dirName, {
    alias: text(args.alias),
    path: text(args.path),
    host: text(args.host)
  });
  return { ...result, dir: dirName, display: displayName(dirName, result.record) };
}

async function aliasClear(args: PluginArgs) {
  const dirName = text(args.dir);
  if (!dirName) throw new Error('请指定记忆目录');
  removeAlias(dataDir(), dirName);
  return aliasList();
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
  'pages.memory.revision': revision,
  'pages.alias.list': aliasList,
  'pages.alias.set': aliasSet,
  'pages.alias.clear': aliasClear,
  'pages.label.set': labelSet
};
