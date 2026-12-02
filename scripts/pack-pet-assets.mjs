#!/usr/bin/env node
/**
 * 打桌宠扩充素材包。
 *
 * catalog.json 是唯一事实来源：`core: true` 的随插件包发布，其余进素材包。
 * 素材源目录按顺序取：环境变量 PET_ASSETS_SRC → 命令行参数 → ./pet-assets-src。
 *
 * 产物：
 * - dist-assets/<name>.zip        整包（人工归档）
 * - dist-assets/files/<名>.webm   散文件（插件实际下载的资产名）
 *
 * 同时把版本与文件数写进 GITHUB_OUTPUT，供工作流引用。
 */

import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'dsh-pet');
const CATALOG_PATH = path.join(PLUGIN_DIR, 'assets', 'catalog.json');
const OUT_DIR = path.join(ROOT, 'dist-assets');
const FILE_DIR = path.join(OUT_DIR, 'files');

/** GitHub 单个 Release 资产的实际上限是 2 GiB，这里留一点余量。 */
const MAX_ASSET_BYTES = 1900 * 1024 * 1024;

function fail(message) {
  console.error('打包失败：' + message);
  process.exit(1);
}

/**
 * 素材源解析顺序：
 * 1. 环境变量 PET_ASSETS_SRC（本地已备好素材时最快）
 * 2. 命令行参数
 * 3. 仓库内 pet-assets-src/
 * 4. 都没有时从上游仓库下载（CI 用这条，仓库不必存 46 MiB 素材）
 */
function resolveLocalSource() {
  const candidates = [process.env.PET_ASSETS_SRC, process.argv[2], path.join(ROOT, 'pet-assets-src')].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      const has = readdirSync(dir).some((n) => n.endsWith('.webm'));
      if (has) return path.resolve(dir);
    }
  }
  return null;
}

/** 上游把动画按分类放在 videos/{idle,turn,drag,click,move,random}/ 下。 */
const UPSTREAM = {
  repo: 'FLT18355/dsh-pet-inAndroid',
  // 该仓库以素材完整著称，且与 catalog 的包围盒数据同源。
  pathInArchive: 'assets/characters/shenshen/videos'
};

async function downloadUpstream(targetDir) {
  const url = `https://codeload.github.com/${UPSTREAM.repo}/tar.gz/refs/heads/main`;
  console.log('本地没有素材，从上游下载：' + url);
  const response = await fetch(url);
  if (!response.ok) fail(`下载上游素材失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const { execFileSync } = await import('node:child_process');
  const tmp = path.join(OUT_DIR, '.upstream');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const archive = path.join(tmp, 'upstream.tar.gz');
  writeFileSync(archive, buffer);
  // 只解出 videos 目录，避免把 71 MiB 全部落盘。
  // 通配符匹配压缩包内任意前缀下的 videos/，不依赖根目录名。
  execFileSync('tar', ['-xzf', archive, '-C', tmp, '--wildcards', '*/' + UPSTREAM.pathInArchive + '/*'], {
    stdio: 'inherit'
  });
  const extracted = path.join(tmp, UPSTREAM.pathInArchive);
  if (!existsSync(extracted)) {
    // 上游改了目录结构时，按名字找一次。
    const { execFileSync: exec } = await import('node:child_process');
    const found = exec('find', [tmp, '-type', 'd', '-name', 'videos'], { encoding: 'utf8' }).trim().split('\n')[0];
    if (!found) fail('上游压缩包里没有找到 videos 目录。');
    cpSync(found, extracted, { recursive: true });
  }
  // 拍平分类目录
  mkdirSync(targetDir, { recursive: true });
  for (const sub of readdirSync(extracted, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const dir = path.join(extracted, sub.name);
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.webm')) cpSync(path.join(dir, file), path.join(targetDir, file));
    }
  }
  rmSync(tmp, { recursive: true, force: true });
  return targetDir;
}

/**
 * 极简 zip 写入器：store 模式逐条 deflate，支持 UTF-8 文件名。
 * 只用于把素材打成归档，不追求压缩率。
 */
async function writeZip(target, entries) {
  const { deflateRawSync } = await import('node:zlib');
  const chunks = [];
  const central = [];
  let offset = 0;
  let index = 0;

  const crcTable = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    return table;
  })();
  const crc32 = (buf) => {
    let c = -1;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };

  for (const entry of entries) {
    const data = readFileSync(entry.path);
    const name = Buffer.from(entry.name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    // 压缩没变小就存原样。
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const crc = crc32(data);
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);           // version needed
    local.writeUInt16LE(0x0800, 6);       // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);           // time
    local.writeUInt16LE(0, 12);           // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, name, payload);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(payload.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);

    offset += local.length + name.length + payload.length;
    index += 1;
  }

  const centralSize = central.reduce((sum, buf) => sum + buf.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(index, 8);
  end.writeUInt16LE(index, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  writeFileSync(target, Buffer.concat([...chunks, ...central, end]));
}

const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));
const items = Array.isArray(catalog.items) ? catalog.items : [];
const pending = items.filter((item) => !item.core);
if (pending.length === 0) fail('catalog 里没有非核心素材，无需打包。');

const localSource = resolveLocalSource();
const sourceDir = localSource ?? (await downloadUpstream(path.join(OUT_DIR, '.src')));
mkdirSync(FILE_DIR, { recursive: true });

const missing = [];
let copied = 0;
let bytes = 0;
for (const item of pending) {
  const from = path.join(sourceDir, item.name + '.webm');
  if (!existsSync(from)) {
    missing.push(item.name);
    continue;
  }
  const to = path.join(FILE_DIR, item.name + '.webm');
  cpSync(from, to);
  bytes += statSync(to).size;
  copied += 1;
}

if (missing.length > 0) {
  fail(
    `源目录缺少 ${missing.length} 个素材（例如 ${missing.slice(0, 3).join('、')}）。` +
      '素材包必须完整，否则插件下载会逐个失败。'
  );
}

if (bytes > MAX_ASSET_BYTES) fail(`素材包 ${(bytes / 1024 / 1024).toFixed(0)} MiB 超过 Release 单资产上限。`);

// 整包 zip：用系统 zip（CI 与容器都有），缺失时退回到 Node 内置的 zlib deflate。
// 素材本身是压缩过的 VP9，zip 主要起归档作用，两种实现产物体积接近。
const zipName = `dsh-pet-animations-${pending.length}.zip`;
const zipPath = path.join(OUT_DIR, zipName);
rmSync(zipPath, { force: true });
const names = readdirSync(FILE_DIR);
await writeZip(zipPath, names.map((n) => ({ name: n, path: path.join(FILE_DIR, n) })));

const zipBytes = statSync(zipPath).size;
const version = `v1 (${pending.length} 个，${(bytes / 1024 / 1024).toFixed(0)} MiB)`;

const summary = {
  version,
  count: copied,
  bytes,
  zip: zipName,
  zipBytes
};
writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(summary, null, 2));

// 供工作流读取
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `count=${copied}\n`);
}

console.log(
  `完成：${copied} 个素材，合计 ${(bytes / 1024 / 1024).toFixed(1)} MiB；` +
    `整包 ${zipName} ${(zipBytes / 1024 / 1024).toFixed(1)} MiB`
);
console.log(`散文件在 ${path.relative(ROOT, FILE_DIR)}/，供插件逐个下载。`);
