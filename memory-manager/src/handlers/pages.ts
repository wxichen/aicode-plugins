import { createHash } from 'node:crypto';
import type { PluginArgs } from '@jieapi/plugin-sdk';
import {
  aicodeRoot, globalRoot, isLocalWorkspace, projectCandidateDetails, projectsDirName, resolveProject,
  type ProjectResolution, type Scope, type StoreKind
} from './paths';
import { hostDelete, hostList, hostMkdir, hostRead, hostWrite } from './hostfs';
import {
  deleteMemoryFile, formatMemory, memoryNames, memoryFileName, parseMemory, readMemoryFile,
  safeFileName, writeMemoryFile, type Memory
} from './store';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function scopeOf(value: unknown): Scope {
  if (value !== 'global' && value !== 'project') throw new Error('scope 需为 global 或 project');
  return value;
}

function resolve(scope: Scope, args: PluginArgs): ProjectResolution {
  if (scope === 'global') return { root: globalRoot(), store: 'node', candidates: [], note: '' };
  return resolveProject(text(args.workspace), text(args.home), text(args.projectDir));
}

function location(scope: Scope, args: PluginArgs) {
  const { root, store, note } = resolve(scope, args);
  if (!root) throw new Error(note || '无法定位项目记忆目录');
  if (args.root !== undefined && args.root !== root) throw new Error('记忆目录已变化，请刷新');
  return { root, store };
}

type Location = { root: string; store: StoreKind };

async function names({ root, store }: Location) {
  if (store === 'node') return memoryNames(root).sort();
  await hostMkdir(root);
  const entries = await hostList(root) ?? [];
  return entries.filter(entry => !entry.isDir && /\.md$/i.test(entry.name)).map(entry => entry.name).sort();
}

async function readStore({ root, store }: Location, file: string) {
  const safe = safeFileName(file);
  return store === 'host' ? hostRead(`${root}/${safe}`) : readMemoryFile(root, safe);
}

async function deleteStore({ root, store }: Location, file: string) {
  const safe = safeFileName(file);
  return store === 'host' ? hostDelete(`${root}/${safe}`) : deleteMemoryFile(root, safe);
}

function version(raw: string) {
  return createHash('sha256').update(raw).digest('hex');
}

async function context(args: PluginArgs) {
  const workspace = text(args.workspace);
  const project = resolve('project', args);
  const candidates = isLocalWorkspace(workspace, text(args.home)) ? [] : projectCandidateDetails(workspace);
  const sorted = candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    aicodeRoot: aicodeRoot(), globalRoot: globalRoot(), projectRoot: project.root, projectNote: project.note,
    projectCandidates: sorted.map(item => item.dir),
    candidateCounts: Object.fromEntries(sorted.map(item => [item.dir, item.count])),
    currentProjectDir: projectsDirName(project.root, project.store)
  };
}

async function list(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const { root, store, note } = resolve(scope, args);
  if (!root) return { items: [], root: '', note };
  if (args.root && args.root !== root) throw new Error('记忆目录已变化，请刷新');
  const loc = { root, store };
  const files = await names(loc);
  const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
  const batch = files.slice(offset, offset + 24);
  const items: (Omit<Memory, 'content'> & { version: string })[] = [];
  let cursor = 0;
  async function worker() {
    while (cursor < batch.length) {
      const fileName = batch[cursor++];
      const raw = await readStore(loc, fileName);
      if (raw === null) continue;
      const { name, description } = parseMemory(raw, fileName, scope);
      items.push({ fileName, scope, name, description, version: version(raw) });
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  const end = offset + batch.length;
  return { items: items.sort((a, b) => a.name.localeCompare(b.name)), root, note, next: end < files.length ? end : null, total: files.length };
}

async function read(args: PluginArgs) {
  const scope = scopeOf(args.scope);
  const fileName = safeFileName(text(args.fileName));
  const loc = location(scope, args);
  const raw = await readStore(loc, fileName);
  if (raw === null) throw new Error(`记忆不存在：${fileName}`);
  return { ...parseMemory(raw, fileName, scope), root: loc.root, version: version(raw) };
}

const queues = new Map<string, Promise<unknown>>();
async function mutate<T>(args: PluginArgs, run: (loc: Location, scope: Scope) => Promise<T>) {
  const scope = scopeOf(args.scope);
  const loc = location(scope, args);
  const key = `${loc.store}:${loc.root}`;
  const pending = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => run(loc, scope));
  queues.set(key, pending);
  try {
    return await pending;
  } finally {
    if (queues.get(key) === pending) queues.delete(key);
  }
}

function save(args: PluginArgs) {
  return mutate(args, async (loc, scope) => {
    const { root, store } = loc;
    const name = text(args.name);
    if (!name) throw new Error('请填写记忆名称');
    const previous = args.fileName ? safeFileName(text(args.fileName)) : '';
    const original = previous ? await readStore(loc, previous) : null;
    if (previous && (args.root !== root || original === null || version(original) !== args.version)) {
      return { conflict: 'changed', disk: original };
    }
    const fileName = original !== null && parseMemory(original, previous, scope).name === name
      ? previous : safeFileName(memoryFileName(name));
    const create = fileName !== previous;
    if (create && await readStore(loc, fileName) !== null) return { conflict: 'exists', fileName };
    const raw = formatMemory(name, text(args.description), typeof args.content === 'string' ? args.content : '');
    if (store === 'host') {
      if (create) await hostMkdir(root);
      await hostWrite(`${root}/${fileName}`, raw, create);
    } else writeMemoryFile(root, fileName, raw, create);
    if (await readStore(loc, fileName) !== raw) throw new Error('写入后核对失败，请重新读取或另存');
    if (previous && create) {
      try {
        const latest = await readStore(loc, previous);
        if (latest !== null && (latest !== original || !await deleteStore(loc, previous))) {
          return { fileName, warning: '新文件已保存，旧文件仍在，请核对后处理。' };
        }
      } catch {
        return { fileName, warning: '新文件已保存，旧文件清理未确认，请核对后处理。' };
      }
    }
    return { fileName };
  });
}

function remove(args: PluginArgs) {
  return mutate(args, async loc => {
    const fileName = safeFileName(text(args.fileName));
    const current = await readStore(loc, fileName);
    if (current === null) return { removed: false };
    if (args.root !== loc.root || version(current) !== args.version) throw new Error('记忆已变化，请刷新后再删除');
    return { removed: await deleteStore(loc, fileName) };
  });
}

async function revision(args: PluginArgs) {
  const { root, store } = resolve(scopeOf(args.scope), args);
  if (!root) return { signature: '' };
  const hash = createHash('sha256');
  for (const file of await names({ root, store })) {
    const raw = await readStore({ root, store }, file);
    hash.update(JSON.stringify([file, raw === null ? null : version(raw)]));
  }
  return { signature: hash.digest('hex') };
}

export const handlers = {
  'pages.memory.context': context,
  'pages.memory.list': list,
  'pages.memory.read': read,
  'pages.memory.save': save,
  'pages.memory.remove': remove,
  'pages.memory.revision': revision
};
