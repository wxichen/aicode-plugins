import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ASSET_DIR, DATA_DIR } from './paths';
import { skillDir } from './assets';

const exec = promisify(execFile);

/** 宿主单次工具调用上限 120 秒，留出回传余量。 */
const TIMEOUT_MS = 110_000;
const MAX_OUTPUT = 60_000;

interface RunResult {
  script: string;
  code: number;
  output: string;
}

/** 技能脚本目录：assets/skills/<id>/scripts。 */
function skillScripts(id: string): string {
  return path.join(ASSET_DIR, 'skills', id, 'scripts');
}

/** 插件自带的脚本（不属于任何技能）：assets/scripts。 */
const pluginScripts = (): string => path.join(ASSET_DIR, 'scripts');

/** 容器里的 node 位置与桌面环境不同：优先用 PATH 上的 node，再回退到当前解释器。 */
function nodeBinary(): string {
  for (const candidate of ['/root/.aicode/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return process.execPath;
}

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_OUTPUT ? `${trimmed.slice(0, MAX_OUTPUT)}\n…（输出已截断）` : trimmed;
}

/**
 * 依赖装在哪里、脚本从哪里解析第三方包。
 *
 * ESM 的裸 import 不读 NODE_PATH，全局 `npm i -g` 也解析不到，所以依赖统一装进
 * 插件数据目录的 node_modules，再把该目录的上一级挂进 NODE_PATH 交给子进程。
 */
export const DEPS_DIR = path.join(DATA_DIR, 'runtime-deps');

function modulePath(): string | undefined {
  const roots = [DEPS_DIR, ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)];
  return roots.join(path.delimiter) || undefined;
}

/** 直接 execFile 运行包内脚本，不经 shell；参数逐个传递，避免拼接注入。 */
async function runNode(script: string, args: string[], cwd: string): Promise<RunResult> {
  try {
    const { stdout, stderr } = await exec(nodeBinary(), [script, ...args], {
      cwd,
      timeout: TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ...(modulePath() ? { NODE_PATH: modulePath() } : {}) }
    });
    return { script: path.basename(script), code: 0, output: clip(`${stdout}${stderr}`) };
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean; message?: string };
    const output = clip(`${err.stdout || ''}${err.stderr || ''}`) || err.message || '';
    if (err.killed) throw new Error(`${path.basename(script)} 超过 ${TIMEOUT_MS / 1000} 秒被终止：${output}`);
    return { script: path.basename(script), code: typeof err.code === 'number' ? err.code : 1, output };
  }
}

/** Playwright 与浏览器的可用性：缺失时直接给出可操作的提示。 */
export async function renderEnvironment(): Promise<{ playwright: boolean; hint: string }> {
  const probe = await exec(
    nodeBinary(),
    ['-e', "require.resolve('playwright'); require.resolve('playwright-core');"],
    {
      timeout: 20_000,
      env: { ...process.env, ...(modulePath() ? { NODE_PATH: modulePath() } : {}) }
    }
  ).then(
    () => true,
    () => false
  );
  const installed = existsSync(path.join(DEPS_DIR, 'node_modules'));
  return {
    playwright: probe,
    hint: probe
      ? ''
      : `容器里还没有 Playwright${installed ? '（依赖目录在，但包或缺浏览器）' : ''}。出图与导出需要先准备：` +
        `在终端执行「环境安装」后，把 playwright 装到 ${DEPS_DIR}（\`cd ${DEPS_DIR} && npm i playwright && npx playwright install chromium\`，约 150 MB），然后重试。`
  };
}

export async function brandTheme(options: { brand: string; family?: 'magazine' | 'swiss'; id?: string }): Promise<RunResult> {
  const family = options.family === 'swiss' ? 'swiss' : 'magazine';
  const args = ['brand', options.brand, '--family', family];
  if (options.id) args.push('--id', options.id);
  const dir = skillScripts('ppt');
  return runNode(path.join(dir, 'gz-theme.mjs'), args, dir);
}

export async function renderPage(options: {
  source: string;
  annotations: string;
  output: string;
  style?: 'magazine' | 'swiss';
  theme?: string;
  brand?: string;
  embed?: boolean;
}): Promise<RunResult> {
  const dir = skillScripts('page');
  const args = [path.resolve(options.source), path.resolve(options.annotations), path.resolve(options.output)];
  args.push('--style', options.style === 'swiss' ? 'swiss' : 'magazine');
  if (options.theme) args.push('--theme', options.theme);
  if (options.brand) args.push('--brand', options.brand);
  if (options.embed) args.push('--embed');
  return runNode(path.join(dir, 'render.mjs'), args, dir);
}

export async function renderCards(source: string): Promise<RunResult> {
  const { playwright, hint } = await renderEnvironment();
  if (!playwright) throw new Error(hint);
  const dir = skillScripts('social-card');
  return runNode(path.join(dir, 'render.mjs'), [path.resolve(source)], dir);
}

export async function exportPage(options: {
  source: string;
  pdf?: string;
  png?: string;
  width?: number;
  scale?: number;
  theme?: string;
  font?: string;
}): Promise<RunResult> {
  const { playwright, hint } = await renderEnvironment();
  if (!playwright) throw new Error(hint);
  const dir = skillScripts('page');
  const args = [path.resolve(options.source)];
  if (options.pdf) args.push('--pdf', path.resolve(options.pdf));
  if (options.png) args.push('--png', path.resolve(options.png));
  if (options.width) args.push('--width', String(options.width));
  if (options.scale) args.push('--scale', String(options.scale));
  if (options.theme) args.push('--color', options.theme);
  if (options.font) args.push('--font', options.font);
  return runNode(path.join(dir, 'export.mjs'), args, dir);
}

export type ValidateKind = 'ppt' | 'social-card';

export async function validate(options: {
  kind: ValidateKind;
  source?: string;
  check?: 'deck' | 'presenter' | 'sync';
  targetMinutes?: number;
}): Promise<RunResult[]> {
  const results: RunResult[] = [];
  if (options.kind === 'social-card') {
    if (!options.source) throw new Error('social-card 校验需要 source（任务目录）');
    const dir = skillDir('social-card');
    results.push(await runNode(path.join(dir, 'validate-social-deck.mjs'), [path.resolve(options.source)], dir));
    return results;
  }

  const dir = skillDir('ppt');
  const check = options.check || 'deck';
  if (check === 'sync') {
    results.push(await runNode(path.join(dir, 'scripts/check-presenter-runtime-sync.mjs'), [], dir));
    return results;
  }
  if (!options.source) throw new Error('ppt 校验需要 source（deck 的 index.html）');
  const file = path.resolve(options.source);
  if (check === 'presenter') {
    const args = [file];
    if (options.targetMinutes) args.push('--target-minutes', String(options.targetMinutes));
    results.push(await runNode(path.join(dir, 'scripts/validate-presenter-mode.mjs'), args, dir));
    return results;
  }
  results.push(await runNode(path.join(dir, 'scripts/validate-swiss-deck.mjs'), [file], dir));
  return results;
}

/** 把交付的 HTML 截成缩略图；缺 Playwright 时返回 null，由调用方决定怎么降级。 */
export async function snapshotPage(options: {
  source: string;
  output: string;
  width?: number;
  scale?: number;
  clip?: string;
}): Promise<RunResult | null> {
  const { playwright, hint } = await renderEnvironment();
  if (!playwright) return { script: 'snapshot.mjs', code: 2, output: hint };
  const dir = pluginScripts();
  const args = [path.resolve(options.source), path.resolve(options.output)];
  if (options.width) args.push('--width', String(options.width));
  if (options.scale) args.push('--scale', String(options.scale));
  if (options.clip) args.push('--clip', options.clip);
  return runNode(path.join(dir, 'snapshot.mjs'), args, dir);
}

/** 卡片任务目录里的产物清单，方便工具回话时告诉模型出了几张图。 */
export async function cardOutputs(taskDir: string): Promise<string[]> {
  try {
    return (await readdir(path.join(taskDir, 'output'))).filter((file) => /\.(png|jpg|webp)$/i.test(file)).sort();
  } catch {
    return [];
  }
}
