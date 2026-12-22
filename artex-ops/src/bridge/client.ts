// 远程桥管理：把网络桥部署到当前执行环境，用终端标签拉起，再用宿主端口
// 转发映射回插件进程所在的手机容器，最后经 HTTP RPC 提供服务。
//
// 关键约束：插件进程始终在手机容器；容器与端口转发地址之间是 127.0.0.1。
// - 本地容器模式：host.ports.forward 返回 direct=true，url 直接可用；
// - SSH 远程模式：host.fs.* / host.terminal.* 落在远端服务器，宿主管道把
//   服务器 127.0.0.1:<port> 映射为手机 127.0.0.1:<localPort>。
import { hostCall } from '@jieapi/plugin-sdk';
import crypto from 'node:crypto';
import os from 'node:os';
import { BRIDGE_SOURCE } from './bridge-source';

export interface BridgeStatus {
  running: boolean;
  port?: number;
  forwardUrl?: string;
  version?: string;
  error?: string;
  host?: string;
}

interface ReadyPayload {
  port: number;
  pid?: number;
  version?: string;
}

const BRIDGE_DIR = '.aicode/artex-ops-bridge';
const BRIDGE_FILE = `${BRIDGE_DIR}/bridge.cjs`;
const MARKER = 'ARTEX_BRIDGE_READY ';
const START_TIMEOUT_MS = 25000;
const REMOTE_MAX_RESPONSE_BYTES = 640 * 1024;

let state: {
  tabId: string;
  forwardId: string;
  localPort: number;
  port: number;
  token: string;
  version: string;
} | null = null;
let lastError = '';
let starting: Promise<BridgeStatus> | null = null;

function expandHome(file: string): string {
  const raw = String(file ?? '').trim();
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return `${os.homedir()}/${raw.slice(2)}`;
  return raw;
}

function randomToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

async function callHost<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
  return hostCall(method as never, params as never) as Promise<T>;
}

async function readFileIfExists(file: string): Promise<string | null> {
  try {
    const result = await callHost<{ content: string }>('host.fs.read', { path: file });
    return String(result.content ?? '');
  } catch {
    return null;
  }
}

async function deployBridge(): Promise<string> {
  const dir = '~/$BRIDGE_DIR'.replace('$BRIDGE_DIR', BRIDGE_DIR);
  const file = '~/$BRIDGE_FILE'.replace('$BRIDGE_FILE', BRIDGE_FILE);
  const current = await readFileIfExists(file);
  if (current === BRIDGE_SOURCE) return file;
  await callHost('host.fs.mkdir', { path: dir }).catch(() => undefined);
  await callHost('host.fs.write', { path: file, content: BRIDGE_SOURCE });
  return file;
}

function parseReady(output: string): ReadyPayload | null {
  for (const line of output.split('\n')) {
    const text = line.trim();
    const at = text.indexOf(MARKER);
    if (at < 0) continue;
    try {
      const payload = JSON.parse(text.slice(at + MARKER.length)) as { port?: number; pid?: number; version?: string };
      if (!payload.port) continue;
      return { port: Number(payload.port), pid: payload.pid, version: payload.version };
    } catch {
      continue;
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startBridge(): Promise<BridgeStatus> {
  if (state) {
    const alive = await probeAlive();
    if (alive) return currentStatus();
    await stopBridge();
  }
  lastError = '';
  const token = randomToken();
  try {
    const scriptPath = await deployBridge();
    const nodeCheck = await callHost<{ output: string; exitCode: number | null }>('host.bash', {
      command: 'node -v',
      timeout: 10,
    }).catch(() => null);
    if (nodeCheck && nodeCheck.exitCode !== 0) {
      throw new Error('当前执行环境没有可用的 node，无法启动网络桥（服务器需安装 Node.js）');
    }
    const command = `node ${scriptPath.includes(' ') ? `"${scriptPath}"` : scriptPath} --port 0 --token ${token}`;
    const started = await callHost<{ tabId: string; state: string }>('host.terminal.run', {
      command,
      title: 'artex-ops 网络桥',
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    let output = '';
    let offset = 0;
    let ready: ReadyPayload | null = null;
    while (Date.now() < deadline) {
      const poll = await callHost<{ output: string; offset: number; state: string; exitCode?: number }>('host.terminal.poll', {
        tabId: started.tabId,
        offset,
      });
      offset = poll.offset;
      output += poll.output;
      ready = parseReady(output);
      if (ready) break;
      if (poll.state === 'finished') {
        throw new Error(`网络桥进程提前退出（code ${poll.exitCode ?? '?'}）：${output.trim().slice(-300)}`);
      }
      await sleep(350);
    }
    if (!ready) {
      await callHost('host.terminal.close', { tabId: started.tabId }).catch(() => undefined);
      throw new Error(`网络桥 ${Math.round(START_TIMEOUT_MS / 1000)} 秒内未就绪：${output.trim().slice(-300)}`);
    }
    const forward = await callHost<{ id: string; localPort: number; url?: string; direct?: boolean }>('host.ports.forward', {
      port: ready.port,
      host: '127.0.0.1',
    });
    // 把桥脚本从服务器删掉也无妨，不在这里处理。
    state = {
      tabId: started.tabId,
      forwardId: forward.id,
      localPort: forward.localPort,
      port: ready.port,
      token,
      version: ready.version ?? '',
    };
    return currentStatus();
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    await stopBridge().catch(() => undefined);
    return { running: false, error: lastError };
  }
}

function currentStatus(): BridgeStatus {
  if (!state) return { running: false, error: lastError || undefined };
  return {
    running: true,
    port: state.port,
    forwardUrl: `http://127.0.0.1:${state.localPort}`,
    version: state.version,
    host: '127.0.0.1',
    error: lastError || undefined,
  };
}

async function probeAlive(): Promise<boolean> {
  if (!state) return false;
  try {
    const result = await rpcOnce('/health', {}, state);
    return Boolean(result);
  } catch {
    return false;
  }
}

export async function ensureBridge(): Promise<BridgeStatus> {
  if (starting) return starting;
  if (state) {
    const alive = await probeAlive();
    if (alive) return currentStatus();
    await stopBridge();
  }
  starting = startBridge().finally(() => {
    starting = null;
  });
  return starting;
}

export async function stopBridge(): Promise<void> {
  const active = state;
  state = null;
  if (!active) return;
  try {
    await rpc('/shutdown', {}, active).catch(() => undefined);
  } catch {}
  await callHost('host.ports.close', { id: active.forwardId }).catch(() => undefined);
  await callHost('host.terminal.close', { tabId: active.tabId }).catch(() => undefined);
}

export function bridgeStatus(): BridgeStatus {
  return currentStatus();
}

async function rpc<T = unknown>(path: string, body: Record<string, unknown>, active = state): Promise<T> {
  if (!active) throw new Error('网络桥未启动');
  try {
    return await rpcOnce<T>(path, body, active);
  } catch (error) {
    // 桥进程被杀、端口转发被回收或 SSH 重连后，旧地址不可用：自动重建一次。
    if (active === state) {
      const message = error instanceof Error ? error.message : String(error);
      const killed = /未启动|鉴权失败|failed|不可用|ECONNREFUSED|Timeout|timeout/i.test(message);
      if (killed) {
        await stopBridge().catch(() => undefined);
        const rebuilt = await ensureBridge();
        if (rebuilt.running) return rpcOnce<T>(path, body, state ?? active);
      }
    }
    throw error;
  }
}

async function rpcOnce<T = unknown>(path: string, body: Record<string, unknown>, active: { localPort: number; token: string }): Promise<T> {
  const payload = JSON.stringify(body ?? {});
  const response = await hostCall('host.http.request', {
    url: `http://127.0.0.1:${active.localPort}${path}`,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-artex-token': active.token,
    },
    body: payload,
    timeout: 60,
  } as never) as { status: number; body: string; truncated?: boolean };
  if (response.status === 403) throw new Error('网络桥鉴权失败（token 不一致）');
  if (response.status >= 400) {
    let message = String(response.body ?? '').slice(0, 300);
    try {
      const parsed = JSON.parse(response.body);
      if (parsed?.error) message = String(parsed.error);
    } catch {}
    throw new Error(message || `网络桥请求失败（HTTP ${response.status}）`);
  }
  const parsed = JSON.parse(response.body) as { ok?: boolean; result?: T; error?: string };
  if (parsed.ok === false) throw new Error(parsed.error || '网络桥返回失败');
  return (parsed.result ?? null) as T;
}

export interface BridgeRequestOptions {
  url: string;
  rawPath?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  followRedirect?: boolean;
  maxRedirects?: number;
  rejectUnauthorized?: boolean;
  maxBytes?: number;
}

export interface BridgeResponse {
  status: number;
  ms: number;
  headers: Record<string, string>;
  setCookie: string[];
  body: string;
  bytes: number;
  truncated: boolean;
  finalUrl?: string;
  error: string;
}

export async function bridgeRequest(options: BridgeRequestOptions): Promise<BridgeResponse> {
  const status = await ensureBridge();
  if (!status.running) throw new Error(status.error || '网络桥未启动');
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 9000);
  // 宿主 host.http.request 响应体上限 1 MiB：桥把 body 以 base64 返回，
  // 原始字节上限按 Base64 膨胀系数反推，确保整条 JSON 响应不超限。
  const capBytes = Math.min(Number(options.maxBytes) || REMOTE_MAX_RESPONSE_BYTES, REMOTE_MAX_RESPONSE_BYTES);
  const result = await rpc<{
    status?: number;
    ms?: number;
    headers?: Record<string, string>;
    setCookie?: string[];
    bodyBase64?: string;
    bytes?: number;
    truncated?: boolean;
    finalUrl?: string;
    error?: string;
  }>('/request', {
    url: options.url,
    rawPath: options.rawPath ?? '',
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    body: options.body ?? null,
    timeoutMs,
    followRedirect: options.followRedirect === true,
    maxRedirects: options.maxRedirects ?? 5,
    rejectUnauthorized: options.rejectUnauthorized !== false,
    maxBytes: capBytes,
  });
  const text = typeof result?.bodyBase64 === 'string' ? Buffer.from(result.bodyBase64, 'base64').toString('utf8') : '';
  return {
    status: Number(result?.status) || 0,
    ms: Number(result?.ms) || 0,
    headers: (result?.headers as Record<string, string>) ?? {},
    setCookie: Array.isArray(result?.setCookie) ? result!.setCookie! : [],
    body: text,
    bytes: Number(result?.bytes) || Buffer.byteLength(text, 'utf8'),
    truncated: result?.truncated === true,
    finalUrl: result?.finalUrl,
    error: typeof result?.error === 'string' ? result.error : '',
  };
}

export async function bridgeCall<T = unknown>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const status = await ensureBridge();
  if (!status.running) throw new Error(status.error || '网络桥未启动');
  return rpc<T>(path, body);
}

/** 在当前执行环境读写文本文件（桥未启动时不适用；文件工具走 host.fs.* 更便宜）。 */
export async function readRemoteText(file: string, maxBytes = 8 * 1024 * 1024): Promise<string> {
  const result = await bridgeCall<{ content?: string }>('/file/read', { path: file, maxBytes });
  return String(result?.content ?? '');
}

export async function writeRemoteText(file: string, content: string): Promise<{ ok: boolean; path?: string }> {
  const result = await bridgeCall<{ ok?: boolean; path?: string }>('/file/write', { path: file, content });
  return { ok: result?.ok !== false, path: result?.path };
}

export { expandHome };
