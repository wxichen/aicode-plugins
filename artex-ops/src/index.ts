// wxichen.artex-ops 运行时入口。
//
// 插件进程始终运行在手机容器；工具逻辑与状态都在进程内，网络请求、OOB 监听与
// 录制代理按当前执行环境路由：
//   - 本地容器模式：进程内 netcore（监听与代理在本进程长期存活）；
//   - SSH 远程模式：部署到远端服务器的网络桥（经宿主端口转发访问）。
// 两种模式的切换由设置页的 networkMode（auto/local/remote）控制，auto 通过宿主
// host.bash 探测到的执行环境特征与进程自身对比判断。
import { definePlugin, hostCall, log, type PluginHandler } from '@jieapi/plugin-sdk';
import os from 'node:os';
import path from 'node:path';
import { createEngine, createLocalTransport } from './engine/engine';
import type { Engine } from './engine/engine';
import type { Transport } from './engine/transport';
import { createRemoteTransport } from './bridge/transport';
import { ensureBridge, stopBridge, bridgeStatus } from './bridge/client';
import { loadConfig, saveConfig, type PluginConfig, type NetworkMode } from './host/config';

// 宿主当前版本的二进制 IPC 通道未绑定 host.* 请求处理器：SDK 一旦经该通道发 hostCall
// 就会收到 BINARY_UNSUPPORTED（页面显示「未绑定二进制 host 请求」）。清掉通道变量后
// SDK 改走 NDJSON（宿主完整支持），工具与页面调用行为不变。
delete process.env.AICODE_IPC_SOCKET;
delete process.env.AICODE_IPC_TOKEN;

const TOOL_NAMES = [
  'pt_state',
  'pt_next',
  'pt_mission',
  'pt_intent',
  'pt_asset',
  'pt_finding',
  'pt_chain_plan',
  'pt_chain_advance',
  'pt_fact_add',
  'pt_fact_list',
  'pt_oob_new',
  'pt_oob_poll',
  'pt_oob_payload',
  'pt_cred',
  'pt_defense',
  'pt_candidate',
  'pt_evidence_save',
  'pt_trace',
  'pt_worker',
  'pt_graph',
  'pt_hint',
  'pt_goal',
  'pt_coverage',
  'pt_phase',
  'pt_probe',
  'pt_authz',
  'pt_bypass',
  'pt_record',
  'pt_recon',
  'pt_nuclei',
  'pt_biz',
] as const;

interface ModeInfo {
  mode: 'local' | 'remote';
  hostname: string;
  home: string;
  nodeAvailable: boolean;
  nodeVersion: string;
}

let cachedMode: { at: number; info: ModeInfo } | null = null;
const MODE_TTL_MS = 60 * 1000;

function parseProbeOutput(output: string, localHost: string, localHome: string): ModeInfo {
  let hostname = '';
  let home = '';
  let nodeVersion = '';
  for (const line of output.split('\n')) {
    const text = line.trim();
    if (text.startsWith('host=')) hostname = text.slice(5).trim();
    else if (text.startsWith('home=')) home = text.slice(5).trim();
    else if (text.startsWith('node=')) nodeVersion = text.slice(5).trim();
  }
  const remote = hostname !== '' && hostname !== localHost;
  return {
    mode: remote ? 'remote' : 'local',
    hostname: hostname || localHost,
    home: home || localHome,
    nodeAvailable: nodeVersion !== '' && nodeVersion !== 'missing',
    nodeVersion: nodeVersion === 'missing' ? '' : nodeVersion,
  };
}

async function probeEnvInfo(): Promise<ModeInfo> {
  const localHost = os.hostname();
  const localHome = os.homedir();
  try {
    const result = await hostCall('host.bash', {
      command:
        'printf "host=%s\\n" "$(hostname)" && printf "home=%s\\n" "$HOME" && printf "node=%s\\n" "$(node -v 2>/dev/null || echo missing)"',
      timeout: 15,
    });
    return parseProbeOutput(String(result.output ?? ''), localHost, localHome);
  } catch {
    return { mode: 'local', hostname: localHost, home: localHome, nodeAvailable: true, nodeVersion: process.version };
  }
}

async function resolveMode(force = false): Promise<ModeInfo> {
  if (!force && cachedMode && Date.now() - cachedMode.at < MODE_TTL_MS) return cachedMode.info;
  const info = await probeEnvInfo();
  cachedMode = { at: Date.now(), info };
  return info;
}

async function resolveNetwork(): Promise<{ mode: 'local' | 'remote'; config: PluginConfig; info: ModeInfo }> {
  const config = await loadConfig();
  const info = await resolveMode();
  let mode: 'local' | 'remote';
  if (config.networkMode === 'local') mode = 'local';
  else if (config.networkMode === 'remote') mode = 'remote';
  else mode = info.mode === 'remote' ? 'remote' : 'local';
  return { mode, config, info };
}

// ── 引擎缓存 ───────────────────────────────────────────────────────────────
// 每个「执行环境模式 + OOB 配置」组合共用一个长期存活的引擎：本地模式下 OOB
// 监听与录制代理跑在这个引擎的 transport 上，不能在每次工具调用后关掉。

let cachedEngine: { key: string; engine: Engine; mode: 'local' | 'remote'; config: PluginConfig } | null = null;

async function getEngine(): Promise<{ engine: Engine; mode: 'local' | 'remote'; config: PluginConfig; info: ModeInfo }> {
  const { mode, config, info } = await resolveNetwork();
  const key = JSON.stringify({ mode, oob: config.oob });
  if (cachedEngine && cachedEngine.key === key) {
    return { engine: cachedEngine.engine, mode, config, info };
  }
  if (cachedEngine) {
    await cachedEngine.engine.close().catch(() => undefined);
    cachedEngine = null;
  }
  const transport: Transport =
    mode === 'remote'
      ? createRemoteTransport()
      : (createLocalTransport({ log: (text: string) => log(`net: ${text}`) }) as unknown as Transport);
  const engine = createEngine({ oob: config.oob }, transport);
  cachedEngine = { key, engine, mode, config };
  return { engine, mode, config, info };
}

async function dropEngine(): Promise<void> {
  const active = cachedEngine;
  cachedEngine = null;
  if (active) await active.engine.close().catch(() => undefined);
}

// ── 状态汇总（配置页） ─────────────────────────────────────────────────────

interface UiStatus {
  mode: 'local' | 'remote';
  networkMode: NetworkMode;
  hostname: string;
  home: string;
  nodeAvailable: boolean;
  nodeVersion: string;
  dataDir: string;
  config: PluginConfig;
  bridge: { running: boolean; version?: string; port?: number; forwardUrl?: string; error?: string };
  oob: { listening: boolean; bindHost?: string; port?: number; publicHost?: string; baseUrl?: string };
  mission: { id: string; goal: string; scope: string[]; phase: string; state: string } | null;
  counts: { facts: number; candidates: number; findings: number; assets: number; intents: number };
  error?: string;
}

function dataDirPath(): string {
  const fromEnv = process.env.AICODE_DATA_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  return path.join(os.homedir(), '.aicode', 'plugins', 'data', 'wxichen.artex-ops');
}

/**
 * 拉起当前执行环境的网络设施：远端模式下确保网络桥在跑；本地模式下确保
 * OOB 监听已按配置开启。失败不抛出，由调用方决定要不要显示错误。
 */
async function ensureNetwork(): Promise<{ mode: 'local' | 'remote'; error: string }> {
  try {
    const { mode } = await resolveNetwork();
    const { engine } = await getEngine();
    if (mode === 'remote') {
      const bridge = await ensureBridge();
      if (!bridge.running) return { mode, error: bridge.error ?? 'SSH 远程模式下网络桥不可用' };
    }
    await (engine.oob as unknown as { ensure(): Promise<unknown> }).ensure();
    return { mode, error: '' };
  } catch (e) {
    return { mode: 'local', error: e instanceof Error ? e.message : String(e) };
  }
}

async function buildStatus(): Promise<UiStatus> {
  const config = await loadConfig();
  const info = await probeEnvInfo();
  cachedMode = { at: Date.now(), info };
  let error = '';
  let effectiveMode: 'local' | 'remote' = config.networkMode === 'remote' ? 'remote' : 'local';
  let oobInfo: Record<string, unknown> = { listening: false };
  let mission: UiStatus['mission'] = null;
  const dataDir = dataDirPath();
  const counts = { facts: 0, candidates: 0, findings: 0, assets: 0, intents: 0 };
  try {
    const ensured = await ensureNetwork();
    effectiveMode = ensured.mode;
    if (ensured.error) error = ensured.error;
    const { engine } = await getEngine();
    oobInfo = (await engine.oob.status().catch(() => ({ listening: false }))) as Record<string, unknown>;
    {
      const state = engine.store.state ?? {};
      const view = engine.store.missionView?.();
      if (view && view.state === 'running') {
        mission = {
          id: String(view.id ?? ''),
          goal: String(view.goal ?? ''),
          scope: Array.isArray(view.scope) ? view.scope.map(String) : [],
          phase: String(view.phase ?? ''),
          state: String(view.state ?? ''),
        };
      }
      counts.facts = Array.isArray(state.facts) ? state.facts.length : 0;
      counts.candidates = Array.isArray(state.candidates) ? state.candidates.length : 0;
      counts.findings = Array.isArray(state.findings) ? state.findings.length : 0;
      counts.assets = Array.isArray(state.assets) ? state.assets.length : 0;
      counts.intents = Array.isArray(state.intents) ? state.intents.length : 0;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const bridge = bridgeStatus();
  return {
    mode: effectiveMode,
    networkMode: config.networkMode,
    hostname: info.hostname,
    home: info.home,
    nodeAvailable: info.nodeAvailable,
    nodeVersion: info.nodeVersion,
    dataDir,
    config,
    bridge: { running: bridge.running, version: bridge.version, port: bridge.port, forwardUrl: bridge.forwardUrl, error: bridge.error },
    oob: {
      listening: oobInfo.listening === true,
      bindHost: oobInfo.bindHost as string | undefined,
      port: (oobInfo.port as number | undefined) ?? undefined,
      publicHost: oobInfo.publicHost as string | undefined,
      baseUrl: oobInfo.baseUrl as string | undefined,
    },
    mission,
    counts,
    error: error || undefined,
  };
}

// ── handler 表 ─────────────────────────────────────────────────────────────

const handlers: Record<string, PluginHandler> = {};

// 这些工具需要当前执行环境的网络能力（出站请求、OOB 监听、录制代理或读执行环境文件）。
// 远端模式下桥起不来时明确报错，而不是让单次请求静默返回 miss/空结果。
const NETWORK_TOOLS = new Set<string>([
  'pt_oob_new',
  'pt_oob_poll',
  'pt_oob_payload',
  'pt_probe',
  'pt_authz',
  'pt_bypass',
  'pt_record',
  'pt_recon',
  'pt_nuclei',
]);

for (const toolName of TOOL_NAMES) {
  handlers[`tools.${toolName}`] = async (args) => {
    const { engine, mode } = await getEngine();
    if (mode === 'remote' && NETWORK_TOOLS.has(toolName)) {
      const bridge = await ensureBridge();
      if (!bridge.running) {
        throw new Error(
          `SSH 远程模式下网络桥不可用：${bridge.error ?? '未知错误'}。` +
            '请在服务器上确认已安装 node，或到插件设置页把网络模式改为 local。'
        );
      }
    }
    return engine.call(toolName, args ?? {});
  };
}

handlers['ui.status'] = async (): Promise<UiStatus> => buildStatus();

handlers['ui.saveConfig'] = async (args) => {
  const saved = await saveConfig(args.config ?? {});
  cachedMode = null;
  await dropEngine();
  const ensured = await ensureNetwork();
  return { ok: ensured.error === '', config: saved, error: ensured.error || undefined };
};

handlers['ui.restartBridge'] = async () => {
  const { mode } = await resolveNetwork();
  await dropEngine();
  if (mode === 'remote') {
    await stopBridge().catch(() => undefined);
    const bridge = await ensureBridge();
    return { ok: bridge.running, bridge };
  }
  // 本地模式：丢弃旧引擎会关掉旧监听，随后按当前配置重新开启。
  cachedMode = null;
  const ensured = await ensureNetwork();
  return { ok: ensured.error === '', bridge: { running: false, error: ensured.error || undefined } };
};

handlers['hooks.boot'] = async () => {
  log('artex-ops boot');
  const result = await ensureNetwork().catch((error) => ({
    mode: 'local' as const,
    error: error instanceof Error ? error.message : String(error),
  }));
  if (result.error) log(`artex-ops boot 网络设施未就绪：${result.error}`);
  return { ok: result.error === '' };
};

// 保存配置后立刻按新配置重建引擎并拉起监听/桥，不必等下一次工具调用或刷新状态。
handlers['hooks.enabled'] = handlers['hooks.boot'];

definePlugin({ handlers });
