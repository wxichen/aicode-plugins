/**
 * 记忆目录定位与格式对齐。
 *
 * 插件运行时进程固定在手机本地容器里（SSH 模式下同样是默认本地容器），而容器的
 * `/root/.aicode` 绑定挂载到 App 私有目录，所以本进程能直接看到全局记忆与 SSH 项目记忆。
 *
 * 本地工作区的项目记忆在宿主 `<项目目录>/.aicode/memory`，而插件进程启动时不绑定工作区
 * （PRoot 容器里的 `/root/workspace` 只是 rootfs 内的空目录），node:fs 读不到，
 * 必须交给宿主的 `host.fs.*` 按容器路径 `~/workspace/...` 映射过去。
 *
 * 目录约定（与宿主 GlobalMemorySource / ProjectMemorySource 一致）：
 * - 全局：`<aicodeDir>/memory/*.md`
 * - 项目（本地模式）：`<项目目录>/.aicode/memory/*.md`（宿主侧，经 `host.fs.*` 映射）
 * - 项目（SSH 模式）：`<aicodeDir>/memory/projects/<项目名>-<8位hash>/*.md`
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export type Scope = 'global' | 'project';

/** `host`：本地工作区，目录在宿主私有空间，走 `host.fs.*`；`node`：本进程可直接读写。 */
export type StoreKind = 'node' | 'host';

export interface ProjectResolution {
  /** 可读写的目录；无法唯一确定时为 null。本地工作区为 `workspace/.aicode/memory` 等容器路径。 */
  root: string | null;
  store: StoreKind;
  /** SSH 模式下同名项目对应的多个目录（不同服务器），供使用者选定。 */
  candidates: string[];
  /** 无法确定时的说明，直接展示给使用者。 */
  note: string;
}

/**
 * AI 配置根目录。`AICODE_DATA_DIR` 形如 `<aicodeDir>/plugins/data/<pluginId>`，
 * 向上三级即 `<aicodeDir>`。不从页面上下文的 `home` 推导——SSH 模式下那是服务器 home。
 */
export function aicodeRoot(): string {
  const dataDir = process.env.AICODE_DATA_DIR;
  if (!dataDir) throw new Error('缺少 AICODE_DATA_DIR，无法定位记忆目录');
  return path.resolve(dataDir, '..', '..', '..');
}

export function globalRoot(): string {
  return path.join(aicodeRoot(), 'memory');
}

function projectsRoot(): string {
  return path.join(aicodeRoot(), 'memory', 'projects');
}

/** 宿主按 `<项目名>-<MD5(host:port:路径) 前 8 位>` 命名项目目录。 */
const PROJECT_KEY = /^(.*)-[0-9a-f]{8}$/;

function listDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function projectBaseName(workspacePath: string): string {
  return workspacePath.replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? '';
}

/**
 * 本地容器模式的工作区根固定为 `$HOME/workspace`（宿主 PluginPageEnvironment.workspaceRoot），
 * 远程 / 插件后端返回的是实际工作区路径。端口上下文给的是当前执行环境的 `home`：
 * SSH 模式下为服务器 home，本地为容器 `/root`。
 */
export function isLocalWorkspace(workspace: string, home: string): boolean {
  const ws = workspace.replace(/\/+$/, '');
  if (!ws) return false;
  const h = home.replace(/\/+$/, '');
  if (h) return ws === `${h}/workspace`;
  return existsSync(ws);
}

/** SSH 模式下该工作区名对应的候选目录名。 */
export function projectCandidates(workspace: string): string[] {
  const base = projectBaseName(workspace);
  if (!base) return [];
  return listDirs(projectsRoot()).filter((name) => {
    const match = PROJECT_KEY.exec(name);
    return match !== null && match[1] === base;
  });
}

export interface ProjectCandidate {
  /** 目录名，形如 `default-8c14e7ae`。 */
  dir: string;
  /** 该目录下的记忆条数。 */
  count: number;
  /** 目录内最新的修改时间（epoch 毫秒），空目录为 0。 */
  updatedAt: number;
}

/** 候选目录的详细情况：目录名含 hash，光看名字分不出该用哪个，用条数与修改时间辅助判断。 */
export function projectCandidateDetails(workspace: string): ProjectCandidate[] {
  return projectCandidates(workspace).map((dir) => {
    const full = path.join(projectsRoot(), dir);
    let count = 0;
    let updatedAt = 0;
    try {
      for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
        count += 1;
        const stamp = statSync(path.join(full, entry.name)).mtimeMs;
        if (stamp > updatedAt) updatedAt = stamp;
      }
    } catch {
      // 读不到就当空目录，不影响其它候选
    }
    return { dir, count, updatedAt };
  });
}

/**
 * `projects/` 下的目录名，供页面回传 projectDir；本地工作区的记忆目录不在 projects/ 下，返回空串。
 * 不能直接取根目录的 basename——本地模式会是 `memory`，回传后被当成 projects/ 下的目录名而找不到。
 */
export function projectsDirName(root: string | null, store: StoreKind): string {
  if (!root || store !== 'node') return '';
  const resolved = path.resolve(root);
  return path.dirname(resolved) === path.resolve(projectsRoot()) ? path.basename(resolved) : '';
}

/**
 * 项目级记忆目录。
 *
 * 本地模式：`<工作区>/.aicode/memory`（容器路径，经宿主的 `host.fs.*` 落到真实项目目录）；
 * SSH 模式：本进程直连 `memory/projects/<名>-<8位hash>`。目录名含 hash，插件拿不到该项，
 * 只能按 `<项目名>-` 前缀匹配；命中多个时不猜测，让使用者选定。
 */
export function resolveProject(workspace: string, home: string, projectDirName?: string): ProjectResolution {
  const workspacePath = workspace.replace(/\/+$/, '');

  if (projectDirName) {
    const chosen = path.join(projectsRoot(), projectDirName);
    return workspacePath && !isLocalWorkspace(workspacePath, home) && projectCandidates(workspacePath).includes(projectDirName) && existsSync(chosen)
      ? { root: chosen, store: 'node', candidates: [], note: '' }
      : { root: null, store: 'node', candidates: [], note: `记忆目录不存在：${projectDirName}` };
  }

  if (!workspacePath) return { root: null, store: 'node', candidates: [], note: '当前没有选择工作区，无法管理项目记忆' };

  if (isLocalWorkspace(workspacePath, home)) {
    return { root: `${workspacePath}/.aicode/memory`, store: 'host', candidates: [], note: '' };
  }

  const candidates = projectCandidates(workspacePath);
  if (candidates.length === 1) {
    return { root: path.join(projectsRoot(), candidates[0]), store: 'node', candidates, note: '' };
  }
  if (candidates.length > 1) {
    return {
      root: null,
      store: 'node',
      candidates,
      note: `项目名「${projectBaseName(workspacePath)}」对应 ${candidates.length} 个记忆目录，请选择要管理哪一个`
    };
  }
  return {
    root: null,
    store: 'node',
    candidates: [],
    note: '该项目还没有记忆。记忆只在生成它的执行环境里，先在对话中让我保存一条项目记忆，再来这里管理。'
  };
}
