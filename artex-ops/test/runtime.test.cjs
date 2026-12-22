'use strict';

/**
 * 端到端测试：以 JSON-RPC 驱动真实的 dist/main.js，模拟 AiCode 宿主接口。
 *
 * 覆盖：
 * - 本地容器模式：ui.status / ui.saveConfig / 工具调用（state、mission、OOB 回连、探针、recon）
 * - SSH 远程模式：host.bash 返回远端主机名触发 remote bridge 部署（host.fs.write +
 *   host.terminal.run/poll + host.ports.forward + host.http.request），工具请求经桥落到
 *   「远端」目录与监听
 * - 配置页状态、重启桥、无法启动桥时的错误信息
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');

const entry = path.join(__dirname, '..', 'dist', 'main.js');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-runtime-test-'));
const LOCAL_DATA = path.join(ROOT, 'data-local');
const REMOTE_DATA = path.join(ROOT, 'data-remote');
const REMOTE_FS = path.join(ROOT, 'remote-fs');
fs.mkdirSync(LOCAL_DATA, { recursive: true });
fs.mkdirSync(REMOTE_DATA, { recursive: true });
fs.mkdirSync(REMOTE_FS, { recursive: true });

let passed = 0;
function ok(label) {
  passed += 1;
  console.log('  ok  ' + label);
}
function assert(cond, message) {
  if (!cond) throw new Error('断言失败: ' + message);
}

// 可控的「执行环境」：local 时 host.bash 返回本机 hostname；remote 时返回远端假主机名。
const LOCAL_HOST = os.hostname();
const REMOTE_HOST = 'artex-remote-server';
let envMode = 'local';

// host.fs.* 一律映射到 REMOTE_FS 之类的临时目录，确保测试不碰真实文件。
function fsMap(p) {
  const raw = String(p);
  if (raw.startsWith('~')) return path.join(REMOTE_FS, raw.slice(1));
  if (path.isAbsolute(raw)) return path.join(REMOTE_FS, 'abs', raw);
  return path.join(REMOTE_FS, raw);
}

const tabs = new Map();
let tabSeq = 0;
const forwards = new Map();
let child;
let buffer = '';
let seq = 0;
const pending = new Map();
let childEnv;

function send(message) {
  child.stdin.write(JSON.stringify(message) + '\n');
}

function httpRequestViaNode(params) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(String(params.url));
    } catch (error) {
      reject(error);
      return;
    }
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname + parsed.search,
        method: String(params.method || 'GET').toUpperCase(),
        headers: params.headers || {},
        timeout: Math.min(60000, (Number(params.timeout) || 30) * 1000),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode || 0,
            headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])),
            body: text,
            truncated: false,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (params.body !== undefined && params.body !== null && req.method !== 'GET' && req.method !== 'HEAD') req.write(String(params.body));
    req.end();
  });
}

const hostHandlers = new Map();
hostHandlers.set('host.bash', async (params) => {
  const command = String(params.command || '');
  if (envMode === 'remote') {
    // 模拟远端服务器的 shell：只回我们探针关心的字段。
    if (command.includes('hostname')) {
      return { output: 'host=' + REMOTE_HOST + '\nhome=/home/deployer\nnode=v22.0.0\n', exitCode: 0, truncated: false };
    }
    if (command.includes('node -v')) return { output: 'v22.0.0\n', exitCode: 0, truncated: false };
    return { output: '', exitCode: 0, truncated: false };
  }
  if (command.includes('hostname')) {
    return { output: 'host=' + LOCAL_HOST + '\nhome=' + os.homedir() + '\nnode=' + process.version + '\n', exitCode: 0, truncated: false };
  }
  if (command.includes('node -v')) return { output: process.version + '\n', exitCode: 0, truncated: false };
  return { output: '', exitCode: 0, truncated: false };
});

hostHandlers.set('host.fs.read', async (params) => {
  const real = fsMap(params.path);
  const content = fs.readFileSync(real, 'utf8');
  return { content, size: Buffer.byteLength(content) };
});
hostHandlers.set('host.fs.write', async (params) => {
  const real = fsMap(params.path);
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, String(params.content || ''), 'utf8');
  return { ok: true };
});
hostHandlers.set('host.fs.mkdir', async (params) => {
  fs.mkdirSync(fsMap(params.path), { recursive: true });
  return { ok: true };
});
hostHandlers.set('host.fs.stat', async (params) => ({ exists: fs.existsSync(fsMap(params.path)), isDir: false, size: 0 }));
hostHandlers.set('host.fs.delete', async () => ({ ok: true }));

hostHandlers.set('host.terminal.run', async (params) => {
  const command = String(params.command || '');
  const tabId = 'tab-' + ++tabSeq;
  const tab = { output: '', state: 'running', exitCode: null, child: null };
  tabs.set(tabId, tab);
  // 桥命令形如 `node <script> --port 0 --token <tok>`；测试里在工作目录直接拉起。
  const match = /^node "?([^" ]+)"? --port 0 --token ([a-f0-9]+)$/.exec(command);
  if (match) {
    const script = fsMap(match[1]);
    const proc = spawn(process.execPath, [script, '--port', '0', '--token', match[2]], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HOME: REMOTE_FS },
    });
    tab.child = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      tab.output += chunk;
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      tab.output += chunk;
    });
    proc.on('exit', (code) => {
      tab.state = 'finished';
      tab.exitCode = code === null ? 1 : code;
    });
    return { tabId, state: 'running' };
  }
  tab.state = 'finished';
  tab.exitCode = 127;
  tab.output = 'unsupported command in test: ' + command;
  return { tabId, state: 'finished' };
});
hostHandlers.set('host.terminal.poll', async (params) => {
  const tab = tabs.get(String(params.tabId));
  if (!tab) return { output: '', offset: 0, state: 'finished', exitCode: 1, truncated: false };
  const offset = Number(params.offset) || 0;
  const fresh = tab.output.slice(offset);
  return { output: fresh, offset: tab.output.length, state: tab.state, exitCode: tab.exitCode ?? undefined, truncated: false };
});
hostHandlers.set('host.terminal.close', async (params) => {
  const tab = tabs.get(String(params.tabId));
  if (tab && tab.child) tab.child.kill('SIGTERM');
  tab && (tab.state = 'finished');
  return { ok: true };
});
hostHandlers.set('host.terminal.stop', async (params) => {
  const tab = tabs.get(String(params.tabId));
  if (tab && tab.child) tab.child.kill('SIGINT');
  return { ok: true };
});

hostHandlers.set('host.ports.forward', async (params) => {
  const port = Number(params.port) || 0;
  const id = 'fwd-' + port + '-' + Math.random().toString(16).slice(2, 8);
  forwards.set(id, port);
  return { id, localPort: port, remoteHost: '127.0.0.1', remotePort: port, url: 'http://127.0.0.1:' + port, direct: envMode !== 'remote' };
});
hostHandlers.set('host.ports.close', async (params) => {
  forwards.delete(String(params.id));
  return { closed: true };
});
hostHandlers.set('host.ports.list', async () => []);

hostHandlers.set('host.http.request', async (params) => httpRequestViaNode(params));
hostHandlers.set('host.log', async () => ({ ok: true }));
hostHandlers.set('host.notify', async () => ({ ok: true }));
hostHandlers.set('host.app.info', async () => ({ packageName: 'com.aicode', versionName: '1.14.0', languageTag: 'zh-CN', isForeground: true }));

function startPlugin() {
  const dataDir = envMode === 'remote' ? REMOTE_DATA : LOCAL_DATA;
  childEnv = { ...process.env, AICODE_DATA_DIR: dataDir, AICODE_WORKSPACE: path.join(ROOT, 'workspace') };
  child = spawn(process.execPath, [entry], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...childEnv, AICODE_IPC_SOCKET: '', AICODE_IPC_TOKEN: '' },
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.method && message.id !== undefined) {
        const handler = hostHandlers.get(message.method);
        if (!handler) {
          send({ jsonrpc: '2.0', id: message.id, error: { code: 'METHOD_UNKNOWN', message: message.method } });
          continue;
        }
        Promise.resolve(handler(message.params || {}))
          .then((result) => send({ jsonrpc: '2.0', id: message.id, result }))
          .catch((error) => send({ jsonrpc: '2.0', id: message.id, error: { code: error.code || 'HOST_ERROR', message: error.message } }));
        continue;
      }
      if (message.method === 'ipc.ready') continue;
      if (message.id !== undefined) {
        const waiter = pending.get(String(message.id));
        if (!waiter) continue;
        pending.delete(String(message.id));
        if (message.error) {
          const error = new Error(message.error.message);
          error.code = message.error.code;
          waiter.reject(error);
        } else {
          waiter.resolve(message.result === undefined ? null : message.result);
        }
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
}

function invoke(handler, args) {
  const id = 'invoke-' + ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method: 'tool.invoke', params: { handler, args: args || {} } });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('invoke timeout: ' + handler));
      }
    }, 60000);
  });
}

function stopPlugin() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    const proc = child;
    child = null;
    proc.once('exit', () => resolve());
    proc.kill('SIGTERM');
    setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 2000);
  });
}

function startFixture() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><head><title>Lab</title></head><body><script src="/app.js"></script></body></html>');
        return;
      }
      if (url.pathname === '/app.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        res.end("fetch('/api/v2/orders?id=1');");
        return;
      }
      if (url.pathname === '/search') {
        const q = url.searchParams.get('q') || '';
        if (q.includes("'")) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end('You have an error in your SQL syntax near ' + q);
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('no results');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function waitFor(fn, ms, label) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('等待超时: ' + label);
}

async function main() {
  const fixture = await startFixture();
  const base = 'http://127.0.0.1:' + fixture.port;
  try {
    // ── 本地容器模式 ──
    console.log('\n[local mode]');
    envMode = 'local';
    startPlugin();
    await new Promise((r) => setTimeout(r, 400));

    const status = await invoke('ui.status');
    assert(status.mode === 'local', 'ui.status mode 应为 local，得到 ' + status.mode);
    assert(status.networkMode === 'auto', '默认 networkMode 应为 auto');
    assert(status.nodeAvailable === true, 'node 应可用');
    assert(status.oob.listening === true, 'ui.status 应自动拉起 OOB 监听，得到 ' + JSON.stringify(status.oob));
    ok('ui.status（本地容器模式，自动拉起监听）');

    const mission = await invoke('tools.pt_mission', { action: 'start', goal: '本机靶场测试', scope: ['127.0.0.1'] });
    assert(mission.mission && mission.mission.id, 'mission 应创建');
    ok('tools.pt_mission start');

    const probe = await invoke('tools.pt_oob_new', { kind: 'http' });
    assert(probe.listener.listening === true, 'OOB 应监听');
    assert(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+$/.test(probe.url), 'OOB URL 异常: ' + probe.url);
    // 真实回连
    await httpRequestViaNode({ url: probe.url });
    const polled = await waitFor(async () => {
      const result = await invoke('tools.pt_oob_poll', { id: probe.id });
      return result.count >= 1 ? result : null;
    }, 5000, 'OOB 回连');
    assert(polled.count >= 1, '应记录回连');
    ok('tools.pt_oob_new / pt_oob_poll（真实回连）');

    const sqli = await invoke('tools.pt_probe', { action: 'run', classId: 'sqli', url: base + '/search', param: 'q', oob: false });
    assert(sqli.verdict === 'hit', 'sqli 应命中');
    ok('tools.pt_probe（本地直发）');

    const recon = await invoke('tools.pt_recon', { action: 'scan', url: base + '/' });
    assert(recon.endpoints.some((row) => row.path === '/api/v2/orders'), '应发现 /api/v2/orders');
    ok('tools.pt_recon');

    const saved = await invoke('ui.saveConfig', { config: { networkMode: 'local', oob: { bindHost: '127.0.0.1', port: 0, publicHost: '', publicPort: 0, dnsDomain: '' } } });
    assert(saved.ok === true && saved.config.networkMode === 'local', '保存配置失败');
    ok('ui.saveConfig');

    const restarted = await invoke('ui.restartBridge');
    assert(restarted.ok === true, '重启本地监听失败');
    ok('ui.restartBridge（本地）');

    await stopPlugin();

    // ── SSH 远程模式 ──
    console.log('\n[remote mode]');
    envMode = 'remote';
    // 预置 remote 配置：auto 应自动识别远端
    fs.writeFileSync(path.join(REMOTE_DATA, 'config.json'), JSON.stringify({ networkMode: 'auto', oob: { bindHost: '127.0.0.1', port: 0, publicHost: '203.0.113.10', publicPort: 0, dnsDomain: '' } }));
    startPlugin();
    await new Promise((r) => setTimeout(r, 400));

    const statusRemote = await invoke('ui.status');
    assert(statusRemote.mode === 'remote', 'ui.status mode 应为 remote，得到 ' + statusRemote.mode);
    assert(statusRemote.bridge.running === true, 'ui.status 应自动拉起远端桥，得到 ' + JSON.stringify(statusRemote.bridge));
    ok('ui.status（识别 SSH 远程并自动拉起桥）');

    // 触发桥部署：pt_probe 会拿起远端 transport
    const sqliRemote = await invoke('tools.pt_probe', { action: 'run', classId: 'sqli', url: base + '/search', param: 'q', oob: false });
    assert(sqliRemote.verdict === 'hit', '远端模式下 sqli 应命中');
    const bridgeFile = fsMap('~/.aicode/artex-ops-bridge/bridge.cjs');
    assert(fs.existsSync(bridgeFile), '桥脚本应写入执行环境');
    ok('SSH 远程模式：桥部署到执行环境并完成探针请求');

    const statusAfter = await invoke('ui.status');
    assert(statusAfter.bridge.running === true, '桥应处于运行中');
    assert(typeof statusAfter.bridge.port === 'number' && statusAfter.bridge.port > 0, '桥端口应存在');
    ok('ui.status（桥运行状态）');

    // 远端 OOB：监听跑在桥上，回连地址用 publicHost
    const probeRemote = await invoke('tools.pt_oob_new', { kind: 'http' });
    assert(probeRemote.listener.listening === true, '远端 OOB 应监听');
    assert(probeRemote.url.startsWith('http://203.0.113.10:'), '远端 OOB URL 应使用 publicHost，得到 ' + probeRemote.url);
    ok('远程 OOB 探测点（publicHost）');

    // 重启桥（ui.restartBridge）
    const restartedRemote = await invoke('ui.restartBridge');
    assert(restartedRemote.ok === true, '重启远端桥失败: ' + JSON.stringify(restartedRemote));
    ok('ui.restartBridge（远端）');

    await stopPlugin();

    // ── 远端桥失败（远端没有 node）──
    console.log('\n[remote failure]');
    envMode = 'remote';
    hostHandlers.set('host.bash', async (params) => {
      const command = String(params.command || '');
      if (command.includes('hostname')) return { output: 'host=' + REMOTE_HOST + '\nhome=/home/deployer\nnode=missing\n', exitCode: 0, truncated: false };
      if (command.includes('node -v')) return { output: 'command not found\n', exitCode: 127, truncated: false };
      return { output: '', exitCode: 0, truncated: false };
    });
    startPlugin();
    await new Promise((r) => setTimeout(r, 400));
    let failed = false;
    try {
      await invoke('tools.pt_probe', { action: 'run', classId: 'sqli', url: base + '/search', param: 'q', oob: false });
    } catch (error) {
      failed = /node|桥/.test(String(error.message));
    }
    assert(failed, '远端缺少 node 时应报错并提示桥不可用');
    ok('远端缺少 node 时明确报错');

    // 桥启动失败时状态页不崩，错误体现在 bridge.error / error
    const failStatus = await invoke('ui.status');
    assert(failStatus.bridge.running === false, '桥应显示未运行');
    assert(String(failStatus.bridge.error || failStatus.error || '').includes('node'), '状态应带失败原因: ' + JSON.stringify(failStatus.bridge));
    ok('桥失败时状态页给出错误且不崩溃');
    await stopPlugin();
  } finally {
    fixture.server.close();
    await stopPlugin();
  }
  console.log('\nPASS ' + passed + ' 项');
}

main()
  .then(() => {
    try {
      fs.rmSync(ROOT, { recursive: true, force: true });
    } catch {}
    process.exit(0);
  })
  .catch(async (error) => {
    console.error(error);
    await stopPlugin().catch(() => {});
    try {
      fs.rmSync(ROOT, { recursive: true, force: true });
    } catch {}
    process.exit(1);
  });
