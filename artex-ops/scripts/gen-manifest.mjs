#!/usr/bin/env node
/**
 * 从引擎导出全部 pt_* 工具的参数 schema，并生成 plugin.json 的 contributes.tools。
 *
 * 用法：node scripts/gen-manifest.mjs
 * 产物：schemas/pt_*.input.json、plugin.json（保持其它字段不变，只重写 tools 与 version 等）
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

// 用 esbuild 把引擎打成一个临时 CJS 文件，避免 ESM 与 Node 类型的耦合。
const tmpOut = path.join(ROOT, '.tmp-engine.cjs');
await build({
  entryPoints: [path.join(ROOT, 'src/engine/tools.js')],
  outfile: tmpOut,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
  external: ['@jieapi/plugin-sdk']
});

const { buildTools } = require(tmpOut);
const { Store } = require(path.join(ROOT, 'src/engine/store.js'));

const tmpDir = path.join(ROOT, '.tmp-data');
mkdirSync(tmpDir, { recursive: true });
const store = new Store({ dataDir: tmpDir });
store.load();
const oobStub = {
  info: () => ({ listening: false, bindHost: '127.0.0.1', port: 0, publicHost: '', baseUrl: '', dns: { active: false }, hits: 0 }),
  ensure: async () => oobStub.info(),
  poll: () => [],
  refresh: async () => oobStub.info(),
  status: async () => oobStub.info(),
  dnsDomain: () => '',
  close: async () => {},
};
const recorderStub = {
  info: () => ({ running: false, port: 0, url: '', upstream: '', recorded: 0, file: '' }),
  refresh: async () => recorderStub.info(),
  start: async () => recorderStub.info(),
  stop: async () => recorderStub.info(),
  clear: async () => recorderStub.info(),
  list: async () => [],
  har: async () => ({ log: { version: '1.2', creator: { name: 'artex-ops', version: '1' }, entries: [] } }),
  ingest: async () => ({ ingested: 0, total: 0 }),
};
const tools = buildTools({ store, oob: oobStub, config: {}, recorder: recorderStub });

const schemasDir = path.join(ROOT, 'schemas');
mkdirSync(schemasDir, { recursive: true });
for (const file of existsSync(schemasDir) ? readdirSync(schemasDir) : []) {
  if (file.endsWith('.input.json')) unlinkSync(path.join(schemasDir, file));
}

const TITLES = {
  pt_state: ['ARTEX State', 'ARTEX 全球态势'],
  pt_next: ['ARTEX Next', 'ARTEX 下一步'],
  pt_mission: ['ARTEX Mission', 'ARTEX 任务框架'],
  pt_intent: ['ARTEX Intent', 'ARTEX 意图队列'],
  pt_asset: ['ARTEX Asset', 'ARTEX 资产图'],
  pt_finding: ['ARTEX Finding', 'ARTEX 已确认漏洞'],
  pt_chain_plan: ['ARTEX Chain Plan', 'ARTEX 攻击链规划'],
  pt_chain_advance: ['ARTEX Chain Advance', 'ARTEX 攻击链推进'],
  pt_fact_add: ['ARTEX Fact Add', 'ARTEX 写回事实'],
  pt_fact_list: ['ARTEX Fact List', 'ARTEX 事实列表'],
  pt_oob_new: ['ARTEX OOB Probe', 'ARTEX 带外探测点'],
  pt_oob_poll: ['ARTEX OOB Poll', 'ARTEX 带外回连'],
  pt_oob_payload: ['ARTEX OOB Payload', 'ARTEX 带外 payload'],
  pt_cred: ['ARTEX Credentials', 'ARTEX 凭据库'],
  pt_defense: ['ARTEX Defense', 'ARTEX 防护画像与绕过'],
  pt_candidate: ['ARTEX Candidate', 'ARTEX 候选漏洞'],
  pt_evidence_save: ['ARTEX Evidence Save', 'ARTEX 固化证据'],
  pt_trace: ['ARTEX Trace', 'ARTEX 过程库'],
  pt_worker: ['ARTEX Worker', 'ARTEX worker'],
  pt_graph: ['ARTEX Graph', 'ARTEX 双图查询'],
  pt_hint: ['ARTEX Hint', 'ARTEX 用户提示'],
  pt_goal: ['ARTEX Goal', 'ARTEX 子目标'],
  pt_coverage: ['ARTEX Coverage', 'ARTEX 覆盖矩阵'],
  pt_phase: ['ARTEX Phase', 'ARTEX 阶段机'],
  pt_probe: ['ARTEX Probe', 'ARTEX 主动探针'],
  pt_authz: ['ARTEX Authz', 'ARTEX 认证差分'],
  pt_bypass: ['ARTEX Bypass', 'ARTEX 绕过矩阵'],
  pt_record: ['ARTEX Record', 'ARTEX 录制流量'],
  pt_recon: ['ARTEX Recon', 'ARTEX 静态资产发现'],
  pt_nuclei: ['ARTEX Nuclei', 'ARTEX nuclei 桥接'],
  pt_biz: ['ARTEX Biz', 'ARTEX 业务逻辑'],
};

const MAX_DESC = 600;
function clip(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= MAX_DESC ? s : `${s.slice(0, MAX_DESC - 1)}…`;
}

const toolEntries = [];
for (const tool of tools) {
  const localId = tool.name;
  const file = `schemas/${localId}.input.json`;
  const schema = { ...tool.parameters };
  // AiCode 工具 schema 是单个 object 根；去掉 output（宿主不消费）。
  writeFileSync(path.join(schemasDir, `${localId}.input.json`), `${JSON.stringify(schema, null, 2)}\n`, 'utf8');
  const title = TITLES[localId] ?? [localId, localId];
  toolEntries.push({
    id: localId,
    title: { default: title[0], 'zh-CN': title[1] },
    description: { default: clip(tool.description), 'zh-CN': clip(tool.description) },
    inputSchema: file,
    handler: `tools.${localId}`,
  });
}

const manifestPath = path.join(ROOT, 'plugin.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
manifest.contributes = manifest.contributes ?? {};
manifest.contributes.tools = toolEntries;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`已生成 ${toolEntries.length} 个工具 schema 并写入 plugin.json`);
try {
  require('node:fs').rmSync(tmpOut, { force: true });
  require('node:fs').rmSync(tmpDir, { recursive: true, force: true });
} catch {}
