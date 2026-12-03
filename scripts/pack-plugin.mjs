#!/usr/bin/env node
/**
 * 打插件安装包。
 *
 * 文件清单从 plugin.json 里所有「能解析为包内路径」的字符串收集，
 * 不手工维护：漏掉清单引用的文件会导致安装时报「文件不存在」。
 *
 * 用法：node scripts/pack-plugin.mjs dsh-pet
 * 产物：dist-zip/<id>_<version>.zip
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const dirName = process.argv[2];
if (!dirName) {
  console.error('用法：node scripts/pack-plugin.mjs <插件目录名>');
  process.exit(1);
}

const PLUGIN_DIR = path.join(ROOT, dirName);
const manifestPath = path.join(PLUGIN_DIR, 'plugin.json');
if (!existsSync(manifestPath)) {
  console.error('找不到 plugin.json：' + manifestPath);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const id = manifest.id;
const version = manifest.version;
if (!id || !version) {
  console.error('plugin.json 缺少 id 或 version');
  process.exit(1);
}

/** 包内路径的可疑特征：绝对路径、上级目录、反斜杠都不允许。 */
function isPackPath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('..')) return false;
  if (/^[a-z]+:\/\//i.test(value)) return false;
  // 必须带扩展名，且第一段目录在插件目录里真实存在
  if (!/\.[a-z0-9]+$/i.test(value)) return false;
  const first = value.split('/')[0];
  return existsSync(path.join(PLUGIN_DIR, first));
}

/** 递归收集某个路径下的所有文件。 */
function walk(abs, out) {
  const st = statSync(abs);
  if (st.isDirectory()) {
    for (const name of readdirSync(abs)) walk(path.join(abs, name), out);
  } else if (st.isFile()) {
    out.add(abs);
  }
}

const files = new Set();
const seen = new Set();

function collect(node) {
  if (typeof node === 'string') {
    if (isPackPath(node) && !seen.has(node)) {
      seen.add(node);
      walk(path.join(PLUGIN_DIR, node), files);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collect(item);
    return;
  }
  if (node && typeof node === 'object') {
    for (const value of Object.values(node)) collect(value);
  }
}

collect(manifest);

// 清单本身必须在包里。
files.add(manifestPath);

// 素材与清单目录：页面在运行时用相对路径拼出 catalog.json 与 animations/，
// 这些路径不会出现在 plugin.json 里，必须整目录打入。
// 少了 catalog.json 时，浮层页面 fetch 失败，表现为「初始化失败：Failed to fetch」。
const assetsDir = path.join(PLUGIN_DIR, 'assets');
if (existsSync(assetsDir)) walk(assetsDir, files);

let crcTable = null;

function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

// 清单引用的路径可能是目录（如 pages/config.html 的 assets 在同目录），
// 这里额外把页面 HTML 所在目录一并打入，避免 assets 遗漏。
const pageDirs = new Set();
for (const rel of seen) {
  if (rel.endsWith('.html')) pageDirs.add(path.join(PLUGIN_DIR, path.dirname(rel)));
}
for (const dir of pageDirs) {
  if (existsSync(dir)) walk(dir, files);
}

const outDir = path.join(PLUGIN_DIR, 'dist-zip');mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${id}_${version}.zip`);

const relFiles = [...files]
  .map((abs) => path.relative(PLUGIN_DIR, abs))
  .filter((rel) => !rel.split(path.sep).includes('node_modules'))
  .filter((rel) => {
    // 构建产物与本地缓存不入包
    if (rel === 'dist-zip' || rel.startsWith('dist-zip' + path.sep)) return false;
    return true;
  })
  .sort();

writeZip(outFile, PLUGIN_DIR, relFiles);

const size = statSync(outFile).size;
console.log(`已打包 ${relFiles.length} 个文件 -> ${path.relative(ROOT, outFile)}`);
console.log(`压缩后 ${(size / 1024 / 1024).toFixed(2)} MiB`);

/**
 * 最小 ZIP 写入器：环境里没有 zip 命令，安装包结构也很简单。
 * 用 deflate 压缩，路径统一转成正斜杠。
 */
function writeZip(target, baseDir, rels) {
  const chunks = [];
  const central = [];
  let offset = 0;

  const dosTime = 0;
  const dosDate = (1 << 5) | 1; // 1980-01-01，固定值保证产物可复现

  for (const rel of rels) {
    const data = readFileSync(path.join(baseDir, rel));
    const nameBytes = Buffer.from(rel.split(path.sep).join('/'), 'utf8');
    const crc = crc32(data);
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    // 通用标志位 0x800：文件名按 UTF-8 编码。
    // 不设这一位时，解压端会按 CP437 解码非 ASCII 文件名，
    // 结果就是包内文件变成乱码名。
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBytes, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBytes]));

    offset += local.length + nameBytes.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(rels.length, 8);
  end.writeUInt16LE(rels.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  writeFileSync(target, Buffer.concat([...chunks, centralBuf, end]));
}
