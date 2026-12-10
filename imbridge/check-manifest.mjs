#!/usr/bin/env node
/**
 * 打包前的清单校验。按 AiCode 插件规范检查常见硬性限制，
 * 避免打出一个装不上的包再来回返工。
 *
 * 用法：node check-manifest.mjs [--fix-length]
 */

import { readFileSync, writeFileSync } from 'node:fs';

const TOP_LEVEL = new Set([
  '$schema', 'manifestVersion', 'id', 'name', 'version', 'publisher', 'repository',
  'description', 'license', 'icon', 'engines', 'runtime', 'configPage', 'contributes'
]);

const SLOTS = new Set([
  'settings.general', 'settings.ai', 'settings.environment', 'settings.permissions',
  'settings.data', 'settings.help', 'drawer.footer', 'chat.topbar', 'chat.empty',
  'session.menu', 'files.tree.menu', 'editor.selection.menu', 'backup.data'
]);

const errors = [];
const warnings = [];

function err(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

/** 取一个「字符串或语言对象」字段的所有文本值。 */
function texts(field, path) {
  if (typeof field === 'string') return [[path, field]];
  if (!field || typeof field !== 'object' || Array.isArray(field)) {
    err(`${path} 必须是字符串或语言对象`);
    return [];
  }
  const keys = Object.keys(field);
  if (keys.length === 0) err(`${path} 不能为空对象`);
  if (keys.length > 16) err(`${path} 的语言条目超过 16 种`);
  return keys.map((k) => [`${path}.${k}`, String(field[k])]);
}

const raw = readFileSync('plugin.json', 'utf8');
let m;
try {
  m = JSON.parse(raw);
} catch (e) {
  console.error('plugin.json 不是合法 JSON：', e.message);
  process.exit(1);
}

// 顶层字段白名单
for (const key of Object.keys(m)) {
  if (!TOP_LEVEL.has(key)) err(`不支持的顶层字段：${key}`);
}

if (m.manifestVersion !== 1) err('manifestVersion 必须是整数 1');

// id / publisher
if (typeof m.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,31}$/.test(m.id)) {
  err(`id 格式不对：${m.id}（应为 发布者.插件名，各段小写字母开头、只含小写字母数字连字符）`);
}
if (m.publisher !== String(m.id).split('.')[0]) {
  err(`publisher 必须等于 id 的第一段：${m.publisher} vs ${String(m.id).split('.')[0]}`);
}

// 版本
if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(m.version)) {
  err(`version 不是语义化版本：${m.version}`);
}

// 名称与描述长度
for (const [path, text] of texts(m.name, 'name')) {
  if ([...text].length > 80) err(`${path} 超过 80 字符（实际 ${[...text].length}）`);
  if (text.includes('\n')) err(`${path} 不能换行`);
}
for (const [path, text] of texts(m.description, 'description')) {
  const len = [...text].length;
  if (len > 600) err(`${path} 超过 600 字符上限（实际 ${len}）`);
  if (len === 0) warn(`${path} 是空字符串`);
}

// repository
if (!/^https:\/\/[^\s?#]+$/.test(String(m.repository ?? ''))) {
  err(`repository 必须是干净的 https 地址：${m.repository}`);
}
if (/@/.test(String(m.repository ?? '').replace(/^https:\/\//, ''))) {
  err('repository 不能包含账号');
}

// license
if (typeof m.license !== 'string' || m.license.length === 0 || m.license.length > 100) {
  err('license 必须是 1-100 字符的字符串');
}

// icon
if (m.icon !== undefined) {
  const icon = String(m.icon);
  const builtin = /^[a-z][a-z0-9-]{0,31}$/.test(icon);
  const file = /\.(png|webp)$/.test(icon);
  if (!builtin && !file) err(`icon 只能是内置图标名或包内 .png/.webp：${icon}`);
}

// engines
const range = m.engines?.pluginApi;
if (typeof range !== 'string') {
  err('engines.pluginApi 必填');
} else if (!/^(\^1\.0\.0|~1\.0\.0|>=1\.0\.0 <2\.0\.0|1\.0\.0)$/.test(range)) {
  err(`engines.pluginApi 只支持 ^1.0.0 / ~1.0.0 / >=1.0.0 <2.0.0 / 1.0.0：${range}`);
}

// runtime
const runtime = m.runtime;
if (runtime) {
  if (!['javascript', 'python'].includes(runtime.type)) err(`runtime.type 不支持：${runtime.type}`);
  const entry = String(runtime.entry ?? '');
  const okExt = runtime.type === 'python' ? /\.py$/.test(entry) : /\.(js|mjs|cjs)$/.test(entry);
  if (!okExt) err(`runtime.entry 扩展名与 type 不匹配：${entry}`);
}
if (m.contributes?.tools || m.contributes?.hooks || !runtime) {
  if (!runtime) err('声明了 tools/hooks 时必须提供 runtime');
}

// contributes 支持的键
const CONTRIBUTES = new Set([
  'skills', 'agents', 'tools', 'hooks', 'mcp', 'providers', 'executionBackends',
  'workflows', 'sessions', 'workspaceTools', 'uiEntries', 'shizuku', 'overlay',
  'backup', 'configPage', 'modelAccess'
]);
const contributes = m.contributes;
if (!contributes || typeof contributes !== 'object') {
  err('contributes 必填');
} else {
  for (const key of Object.keys(contributes)) {
    if (!CONTRIBUTES.has(key)) err(`不支持的 contributes 字段：${key}`);
  }
}

// uiEntries 槽位
for (const [i, entry] of (contributes?.uiEntries ?? []).entries()) {
  const slot = entry.slot;
  if (!SLOTS.has(slot)) err(`uiEntries[${i}].slot 不支持：${slot}`);
  const hasPage = Boolean(entry.page);
  const hasHandler = Boolean(entry.handler);
  if (slot === 'backup.data') {
    if (hasPage || hasHandler) err(`uiEntries[${i}] backup.data 不能带 page/handler`);
  } else if (hasPage === hasHandler) {
    err(`uiEntries[${i}] page 与 handler 必须且只能有一个`);
  }
  if (slot.startsWith('settings.') && hasHandler) {
    err(`uiEntries[${i}] settings.* 槽位只接受 page`);
  }
  if ((slot === 'files.tree.menu' || slot === 'editor.selection.menu') && hasPage) {
    err(`uiEntries[${i}] ${slot} 只接受 handler`);
  }
}
const perSlot = {};
for (const entry of (contributes?.uiEntries ?? [])) {
  perSlot[entry.slot] = (perSlot[entry.slot] ?? 0) + 1;
}
for (const [slot, n] of Object.entries(perSlot)) {
  if (slot === 'backup.data' ? n > 1 : n > 2) err(`槽位 ${slot} 声明了 ${n} 个入口，超出上限`);
}

// 各贡献的 description 长度
const walkDescriptions = (node, path) => {
  if (!node || typeof node !== 'object') return;
  if (node.description !== undefined) {
    for (const [p, text] of texts(node.description, `${path}.description`)) {
      if ([...text].length > 600) err(`${p} 超过 600 字符（实际 ${[...text].length}）`);
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description') continue;
    if (Array.isArray(v)) v.forEach((item, i) => walkDescriptions(item, `${path}.${k}[${i}]`));
    else if (v && typeof v === 'object') walkDescriptions(v, `${path}.${k}`);
  }
};
walkDescriptions(contributes ?? {}, 'contributes');

// 版本号变了但描述没变，通常是忘记同步描述
try {
  const stamp = JSON.parse(readFileSync('.manifest-stamp.json', 'utf8'));
  const descNow = JSON.stringify(m.description);
  if (stamp.version !== m.version && stamp.description === descNow) {
    warn(`版本从 ${stamp.version} 改到 ${m.version}，但 description 一个字都没改——确认是否需要同步说明`);
  }
} catch {
  // 第一次运行没有记录，跳过
}

// 输出
if (warnings.length) {
  console.log('警告:');
  for (const w of warnings) console.log('  -', w);
}
if (errors.length) {
  console.log('\n错误:');
  for (const e of errors) console.log('  -', e);
  console.log(`\n共 ${errors.length} 处问题，先修好再打包。`);
  process.exit(1);
}
// 记录本次版本与描述，供下次比对
try {
  writeFileSync(
    '.manifest-stamp.json',
    JSON.stringify({ version: m.version, description: JSON.stringify(m.description) }, null, 2) + '\n'
  );
} catch {
  // 写不了不影响校验结果
}

console.log(`清单校验通过（${m.id}@${m.version}）`);
