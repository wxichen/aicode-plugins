#!/usr/bin/env node
/**
 * 把插件打成可导入的 .zip，并在打包前按宿主限制体检：
 * 16 MiB / 512 文件 / 单文件 4 MiB / 解压后 32 MiB / 路径层级 8 / 段长 200。
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipArchive } from 'archiver';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
const outputDir = path.join(ROOT, 'plugin-packages');
const zipName = `${manifest.id}_${manifest.version}.zip`;
const zipPath = path.join(outputDir, zipName);

const LIMITS = {
  files: 512,
  fileBytes: 4 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  zipBytes: 16 * 1024 * 1024,
  depth: 8,
  segment: 200
};

const INCLUDE = ['plugin.json', 'dist', 'skills', 'assets', 'schemas'];

function collect(rel, out) {
  const abs = path.join(ROOT, rel);
  const info = statSync(abs);
  if (info.isDirectory()) {
    for (const entry of readdirSync(abs).sort()) {
      if (entry.startsWith('.')) continue;
      collect(path.join(rel, entry), out);
    }
    return out;
  }
  out.push({ rel, abs, size: info.size });
  return out;
}

function check(files) {
  const problems = [];
  if (files.length > LIMITS.files) problems.push(`文件数 ${files.length} 超过 ${LIMITS.files}`);
  let total = 0;
  const seen = new Set();
  for (const file of files) {
    total += file.size;
    if (file.size > LIMITS.fileBytes) problems.push(`${file.rel} 超过 4 MiB`);
    const depth = file.rel.split('/').length;
    if (depth > LIMITS.depth) problems.push(`${file.rel} 层级 ${depth} 超过 ${LIMITS.depth}`);
    for (const segment of file.rel.split('/')) {
      if (segment.length > LIMITS.segment) problems.push(`${file.rel} 路径段过长`);
      if (!segment || segment === '.' || segment === '..') problems.push(`${file.rel} 路径不合法`);
    }
    if (file.rel.includes('\\') || file.rel.startsWith('/')) problems.push(`${file.rel} 不是相对路径`);
    const key = file.rel.toLowerCase();
    if (seen.has(key)) problems.push(`${file.rel} 与已有文件仅大小写不同`);
    seen.add(key);
  }
  if (total > LIMITS.totalBytes) problems.push(`解压后 ${(total / 1048576).toFixed(1)} MiB 超过 32 MiB`);
  return { problems, total };
}

function checkManifest(files) {
  const problems = [];
  const present = new Set(files.map((file) => file.rel));
  const requireFile = (rel, label) => {
    if (!rel) return;
    if (!present.has(rel)) problems.push(`清单引用的文件不存在：${label} → ${rel}`);
  };
  const contributes = manifest.contributes || {};
  requireFile(manifest.runtime?.entry, 'runtime.entry');
  requireFile(manifest.icon, 'icon');
  requireFile(contributes.configPage || manifest.configPage, 'configPage');
  for (const skill of contributes.skills || []) requireFile(skill.file, `skills.${skill.id}`);
  for (const tool of contributes.tools || []) requireFile(tool.inputSchema, `tools.${tool.id}`);
  for (const entry of contributes.uiEntries || []) requireFile(entry.page, `uiEntries.${entry.id}`);
  for (const entry of contributes.workspaceTools || []) requireFile(entry.pageFile, `workspaceTools.${entry.id}`);
  return problems;
}

const files = INCLUDE.filter((rel) => existsSync(path.join(ROOT, rel))).flatMap((rel) => collect(rel, []));
const { problems: sizeProblems, total } = check(files);
const manifestProblems = checkManifest(files);
const problems = [...manifestProblems, ...sizeProblems.filter((problem) => !manifestProblems.includes(problem))];

if (problems.length) {
  console.error('打包前检查未通过：');
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
rmSync(zipPath, { force: true });
await new Promise((resolve, reject) => {
  const output = createWriteStream(zipPath);
  const archive = new ZipArchive({ zlib: { level: 9 } });
  output.on('close', resolve);
  archive.on('warning', (error) => (error.code === 'ENOENT' ? console.warn(error.message) : reject(error)));
  archive.on('error', reject);
  archive.pipe(output);
  for (const file of files) {
    archive.file(file.abs, { name: file.rel, date: new Date(0) });
  }
  archive.finalize();
});

const zipSize = statSync(zipPath).size;
if (zipSize > LIMITS.zipBytes) {
  rmSync(zipPath, { force: true });
  console.error(`压缩包 ${(zipSize / 1048576).toFixed(2)} MiB 超过 16 MiB，已删除`);
  process.exit(1);
}

writeFileSync(
  path.join(outputDir, `${manifest.id}-${manifest.version}.json`),
  JSON.stringify(
    { id: manifest.id, version: manifest.version, zip: zipName, files: files.length, uncompressedBytes: total, zipBytes: zipSize, builtAt: new Date().toISOString() },
    null,
    2
  ) + '\n'
);

console.log(`打包完成：${path.relative(ROOT, zipPath)}`);
console.log(`  文件 ${files.length} / ${LIMITS.files}`);
console.log(`  解压后 ${(total / 1048576).toFixed(2)} MiB / 32 MiB`);
console.log(`  压缩包 ${(zipSize / 1048576).toFixed(2)} MiB / 16 MiB`);
