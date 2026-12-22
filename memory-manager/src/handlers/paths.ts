/**
 * 记忆目录定位与格式对齐。
 *
 * 插件运行时进程固定在手机本地容器里（SSH 模式下同样是默认本地容器），而容器的
 * `/root/.aicode` 绑定挂载到 App 私有目录，所以本进程能直接看到记忆文件。
 * 页面桥的 `~/.aicode` 在 SSH 模式下指向服务器、读不到记忆，故读写一律走本进程。
 *
 * 目录约定（与宿主 GlobalMemorySource / ProjectMemorySource 一致）：
 * - 全局：`<aicodeDir>/memory/*.md`
 * - 项目（本地模式）：`<workspace>/.aicode/memory/*.md`
 * - 项目（SSH 模式）：`<aicodeDir>/memory/projects/<项目名>-<8位hash>/*.md`
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export type Scope = 'global' | 'project';

export interface ProjectResolution {
  /** 可读写的目录；无法唯一确定时为 null。 */
  root: string | null;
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
export function projectsDirName(root: string | null): string {
  if (!root) return '';
  return path.dirname(root) === projectsRoot() ? path.basename(root) : '';
}

/**
 * 项目级记忆目录。
 *
 * 本地与 SSH 两种模式靠「工作区在本容器里是否真实存在」区分，这是可核实的事实，
 * 不依赖页面上下文里的 home（SSH 模式下那是远端路径）。
 * SSH 模式下目录名含「host:port:路径」的 hash，插件拿不到该项，只能按 `<项目名>-` 前缀匹配；
 * 命中多个时不做猜测，让使用者选定，避免把记忆写进另一个服务器对应项目的目录。
 */
export function resolveProject(workspace: string, projectDirName?: string): ProjectResolution {
  const workspacePath = workspace.replace(/\/+$/, '');

  if (projectDirName) {
    const chosen = path.join(projectsRoot(), projectDirName);
    return existsSync(chosen)
      ? { root: chosen, candidates: [], note: '' }
      : { root: null, candidates: [], note: `记忆目录不存在：${projectDirName}` };
  }

  if (!workspacePath) return { root: null, candidates: [], note: '当前没有选择工作区，无法管理项目记忆' };

  if (existsSync(workspacePath)) {
    return { root: path.join(workspacePath, '.aicode', 'memory'), candidates: [], note: '' };
  }

  const candidates = projectCandidates(workspacePath);
  if (candidates.length === 1) {
    return { root: path.join(projectsRoot(), candidates[0]), candidates, note: '' };
  }
  if (candidates.length > 1) {
    return {
      root: null,
      candidates,
      note: `项目名「${projectBaseName(workspacePath)}」对应 ${candidates.length} 个记忆目录，请选择要管理哪一个`
    };
  }
  return {
    root: null,
    candidates: [],
    note: '该项目还没有记忆。记忆只在生成它的执行环境里，先在对话中让我保存一条项目记忆，再来这里管理。'
  };
}
