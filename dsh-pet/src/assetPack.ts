/**
 * 扩充素材包：把核心池之外的动画下载到插件数据目录。
 *
 * 素材总量约 52 MiB，远超插件包 32 MiB 的解压上限，因此只把 15 个核心动画
 * 打进包内，其余按需下载。下载源是插件仓库的 Release 资产，也可在设置里
 * 换成自建镜像（同一目录结构即可）。
 *
 * 设计要点：
 * - 逐个素材下载并落盘，不做大 zip 解压，进度可见、失败可续；
 * - 单文件失败不影响其余，最终报告成功与失败数量；
 * - 已存在的文件按大小校验，避免重复下载；
 * - 下载失败时页面继续用核心池，功能不中断。
 */

import { measure } from '../../feedback-client/client';
import { registerLocal } from './framing';
import { preparedZip, forgetZip } from './host/role-zip';
import { assetFiles, BINARY_LIMIT, checkWebm, removeParts, writeDownload } from './host/asset-files';
import { hostCall, log } from '@jieapi/plugin-sdk';
import { get as httpsGet } from 'node:https';
import type { ClientRequest } from 'node:http';
import {
  normalizeCatalog,
  normalizeRolePack,
  missingRoleAssets,
  roleAssetName,
  type AnimationEntry,
  type RoleEntry
} from './core';
import { CATALOG_JSON } from './catalog-data';
import { ROLES_JSON } from './roles-data';
import { getSettings } from './host/store';
import { assetAgent, buildCandidates, fetchWithFallback, loadMirrors, type Mirror } from './host/mirrors';
import { clearAssetCache, postOverlay } from './host/overlay';

const ASSET_DIR = 'data://assets';
const DEFAULT_REPO = 'https://github.com/wxichen/aicode-plugins';
/** 素材包发布在独立 tag 上，避免与插件版本耦合。 */
const ASSET_TAG = 'pet-assets-v1';
/** 一次并发下载数；移动端网络下过高会互相抢带宽。 */
const CONCURRENCY = 2;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** 原始源单文件超时。 */
const FILE_TIMEOUT_MS = 60_000;
/** 镜像请求的短超时：镜像只是加速手段，卡住就该立刻换源。 */
const MIRROR_TIMEOUT_MS = 8000;

let catalog: AnimationEntry[] = [];
let installed = new Set<string>();
let roles: RoleEntry[] = [];
const failures=new Set<string>();
const localManifest=(id:string)=>`${ASSET_DIR}/${id}.json`;
let running = false;
let cancelled = false;
/**
 * 当前正在下载什么：`null` = 空闲，`''` = 扩充素材包，其余是角色 ID。
 * 设置页用它区分「哪个角色在下载、其余角色不该显示下载中」。
 */
let activeRole: string | null = null;
/** 角色下载队列：一次性点几个角色 / 一键全下时依次处理。 */
const roleQueue: string[] = [];
let queueRunning = false;
/** 排队中的角色当前是否正在下载（供设置页展示“排队中”）。 */
export function queuedRoles(): string[] {
  return [...roleQueue];
}
/** 正在进行的下载请求；取消时直接 destroy，不等它自然超时。 */
const activeRequests = new Set<ClientRequest>();
/** 素材名在当前下载请求中时禁止删除，防止下载完成后重新出现。 */
const downloadingAssets = new Set<string>();

/** 取消时抛这个，便于和普通网络错误区分。 */
class CancelledError extends Error {
  constructor() {
    super('已取消');
    this.name = 'CancelledError';
  }
}

export async function loadAssetState(): Promise<void> {
  // 清单随构建内联：data:// 目录里没有 catalog.json（也没必要写一份），
  // 之前只读文件导致「没有素材清单」。
  catalog = normalizeCatalog(CATALOG_JSON);
  roles = normalizeRolePack(ROLES_JSON).roles;
  installed = new Set(await listInstalled());
}

async function listInstalled(): Promise<string[]> {
  try {
    const entries = await assetFiles();
    const extra=entries.filter(e=>!e.isDir && /^local-[a-z0-9]+\.json$/.test(e.name)).slice(0,24);
    for(const file of extra){
      try{
        const raw=await hostCall<{content:string}>('host.fs.read',{path:`${ASSET_DIR}/${file.name}`});
        const role=normalizeRolePack({roles:[JSON.parse(raw.content)]}).roles[0];
        if(role && role.id+'.json'===file.name && role.assets.every(a=>Object.values(localNames).includes(a))){roles.push(role);registerLocal(role);}
      }catch{log('本地角色清单无法读取');}
    }
    return entries.filter((item) => !item.isDir && item.name.endsWith('.webm')).map((item) => item.name.slice(0, -5));
  } catch {
    return [];
  }
}

export function installedAssets(): string[] {
  return [...installed];
}

export function isInstalled(name: string): boolean {
  return installed.has(name);
}

/** 测试用：不碰宿主 fs，直接用内存里的已下名单与角色清单初始化。 */
export function setAssetStateForTest(installedNames: string[]): void {
  catalog = normalizeCatalog(CATALOG_JSON);
  roles = normalizeRolePack(ROLES_JSON).roles;
  installed = new Set(installedNames);
}

/** 下载源：优先用设置里的自建地址，否则用仓库 Release 的 raw 资产。 */
function baseUrlFor(file: string): string {
  const source = getSettings().assetSource;
  if (source.provider === 'custom' && source.baseUrl) {
    return source.baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(file);
  }
  return `${DEFAULT_REPO}/releases/download/${ASSET_TAG}/${encodeURIComponent(file)}`;
}

/**
 * 用 Node 自己发请求拿原始字节。
 *
 * 不能走 `host.http.request`：它把响应体按字符串交回，而 webm 是二进制，
 * 经 JSON 编码后无法还原（实测 UTF-8 解码即报错）。插件进程与 Bash 同级，
 * 有完整网络能力，直接 https 请求最稳妥。
 */
function fetchBytes(url: string, timeoutMs = 60_000, hops = 0): Promise<Buffer> {
  if (cancelled) return Promise.reject(new CancelledError());
  // 重定向最多跟 5 跳：GitHub 正常只跳一次，无上限遇到环会打爆调用栈。
  if (hops > 5) return Promise.reject(new Error('重定向次数过多'));
  return new Promise((resolve, reject) => {
    const request = httpsGet(
      url,
      // 部分 CDN 对无 UA 的请求会挂起；带上 UA 与 GitHub 行为一致。
      { agent: assetAgent, timeout: timeoutMs, headers: { 'User-Agent': 'aicode-dsh-pet/1.1 (plugin)' } },
      (response) => {
      // 收到响应头时正文仍在下载；直到 close 才能移出可取消集合。
      const status = response.statusCode ?? 0;
      // GitHub Release 资产会 302 到对象存储，这里手动跟一次。
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.resume();
        try {
          resolve(fetchBytes(new URL(location, url).toString(), timeoutMs, hops + 1));
        } catch (error) {
          reject(error);
        }
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error('HTTP ' + status));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_FILE_BYTES) {
          request.destroy(new Error('文件超过 ' + MAX_FILE_BYTES + ' 字节'));
          return;
        }
        chunks.push(chunk);
      });
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      }
    );
    activeRequests.add(request);
    request.on('timeout', () => {
      activeRequests.delete(request);
      request.destroy(new Error('下载超时'));
    });
    request.on('error', (error) => {
      activeRequests.delete(request);
      // 取消导致的 aborted 转成 CancelledError，便于上层识别。
      reject(cancelled ? new CancelledError() : error);
    });
    request.on('close', () => activeRequests.delete(request));
  });
}

/**
 * 取一个素材：开启镜像时先试镜像，全部失败再回退原始源。
 *
 * 与角色包共用 `host/mirrors.ts`，但这里额外尊重「已取消」：
 * 镜像逐个尝试会拉长单文件耗时，取消必须能立刻中断，不能等候选跑完。
 */
async function fetchAsset(url: string, expected: number): Promise<Buffer> {
  if (cancelled) throw new CancelledError();
  const source = getSettings().assetSource;
  const fetchChecked = async (target: string, timeout = FILE_TIMEOUT_MS) => {
    const data = await fetchBytes(target, timeout);
    checkWebm(data, expected);
    return data;
  };
  if (source.provider === 'custom' || source.mirror === false) {
    return fetchChecked(url);
  }
  const mirrors = await loadMirrors();
  if (cancelled) throw new CancelledError();
  const candidates = buildCandidates(url, mirrors);
  candidates.push({ url, mirror: null });
  const { bytes } = await fetchWithFallback(
    candidates,
    (target, mirrorTimeout) => fetchChecked(target, mirrorTimeout > 0 ? mirrorTimeout : FILE_TIMEOUT_MS),
    { mirrorTimeoutMs: MIRROR_TIMEOUT_MS }
  );
  return bytes;
}

/** 逐个下载：每个素材一个请求，成功即落盘并更新状态。 */
async function downloadOne(entry: AnimationEntry): Promise<boolean | 'cancelled'> {
  if (cancelled) return 'cancelled';
  // 用 catalog 里的 ASCII 资产名：Release 资产不能含中文。
  const url = baseUrlFor(entry.asset);
  try {
    const bytes = await fetchAsset(url, entry.bytes);
    if (cancelled) return 'cancelled';
    await writeDownload(entry.name, bytes);
    clearAssetCache(entry.name);
    installed.add(entry.name);
    return true;
  } catch (error) {
    // 取消不算失败，也不要写日志噪声。
    if (error instanceof CancelledError || cancelled) return 'cancelled';
    log(`下载 ${entry.name} 异常：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export interface DownloadProgress {
  total: number;
  done: number;
  ok: number;
  failed: number;
  current: string;
}

let progress: DownloadProgress = { total: 0, done: 0, ok: 0, failed: 0, current: '' };

export function assetStatus(): Record<string, unknown> {
  let total = 0;
  let downloaded = 0;
  for (const item of catalog) {
    if (item.core) continue;
    total++;
    if (installed.has(item.name)) downloaded++;
  }
  return {
    running: isDownloading(),
    /** 正在下载的角色 ID；'' 表示扩充素材包，null 表示空闲。 */
    roleId: activeRole,
    /** 角色排队队列（含正在下载的角色之后要处理的所有角色）。 */
    queue: queuedRoles(),
    total,
    installed: downloaded,
    missing: total - downloaded,
    progress,
    core: catalog.length - total
  };
}

/**
 * 后台启动下载，立即返回。
 *
 * 设置页的取消按钮必须在下载过程中可点、并且立刻有反应；
 * 若等整个下载跑完才返回，界面上看就是「点了取消没反应」。
 */
export function startDownloadInBackground(): Record<string, unknown> {
  if (isDownloading()) return { ok: true, started: false, message: '正在下载中' };
  // 先把 cancelled 复位再交给后台任务，避免上一次的取消标志影响本次。
  cancelled = false;
  void downloadAssetPack().catch(() => {});
  return { ok: true, started: true };
}

export function isDownloading(): boolean {
  return running || queueRunning;
}

export function cancelDownload(): void {
  cancelled = true;
  // 队列也清掉：不然后台循环会接着跑下一个角色，用户点取消却又开一个。
  roleQueue.length = 0;
  // 真正中断进行中的请求：只设标志位的话，每个 worker 都要等当前文件
  // 下载完（最长 60 秒）才检查，用户点取消会像没反应。
  for (const request of activeRequests) {
    try {
      request.destroy(new CancelledError());
    } catch {
      // 忽略。
    }
  }
  activeRequests.clear();
}

/**
 * 下载全部缺失素材。分批并发，逐条推送进度，结束时汇报结果。
 * 已在下载中时直接返回，避免重复触发。
 */
export async function downloadAssetPack(): Promise<Record<string, unknown>> {
  if (isDownloading()) return { ok: false, code: 'BUSY', message: '正在下载中' };
  if (catalog.length === 0) {
    return { ok: false, code: 'NO_CATALOG', message: '没有素材清单，无法确定要下载什么' };
  }
  const pending = catalog.filter((item) => !item.core && !installed.has(item.name));
  if (pending.length === 0) {
    return { ok: true, done: true, message: '素材已经是完整的' };
  }

  running = true;
  cancelled = false;
  activeRole = '';
  progress = { total: pending.length, done: 0, ok: 0, failed: 0, current: '' };
  await hostCall('host.fs.mkdir', { path: ASSET_DIR }).catch(() => {});

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (cancelled) return;
      const index = cursor;
      cursor += 1;
      const entry = pending[index];
      if (!entry) return;
      progress.current = entry.name;
      downloadingAssets.add(entry.name);
      const result = await retryOnce(entry.name,()=>downloadOne(entry));
      downloadingAssets.delete(entry.name);
      if (result === 'cancelled' || cancelled) return;
      progress.done += 1;
      if (result) progress.ok += 1;
      else progress.failed += 1;
      await postOverlay({ type: 'pet.assetProgress', progress }, 'all').catch(() => {});
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()));
  } finally {
    running = false;
    activeRole = null;
    progress.current = '';
    await postOverlay({
      type: 'pet.assets',
      names: installedAssets(),
      progress,
      cancelled
    }, 'all').catch(() => {});
  }

  return {
    ok: !cancelled && progress.failed === 0,
    cancelled,
    total: progress.total,
    okCount: progress.ok,
    failed: progress.failed,
    message: cancelled
      ? '已取消，已下载的部分会保留'
      : progress.failed > 0
        ? `${progress.ok} 个成功，${progress.failed} 个失败`
        : '全部下载完成'
  };
}

function assetRemovalBlock(name: string): string | null {
  if (downloadingAssets.has(name)) return '素材正在下载中，暂时不能删除';
  const role = roles.find((item) => item.assets.some((clip) => roleAssetName(item.id, clip) === name));
  if (!role) return null;
  if (getSettings().roles.slots.includes(role.id)) return `${role.name} 正在桌宠槽位中使用，不能删除素材`;
  if (activeRole === role.id) return `${role.name} 正在下载，不能删除素材`;
  if (roleQueue.includes(role.id)) return `${role.name} 正在排队，不能删除素材`;
  return null;
}

async function publishInstalledAssets(): Promise<void> {
  await postOverlay({ type: 'pet.assets', names: installedAssets() }, 'all').catch(() => {});
}

/** 删除一个已下载素材；核心素材不允许删，角色素材（`roleId--动画名`）亦可删。 */
export async function removeAsset(name: string): Promise<{ ok: boolean; message?: string }> {
  const entry = catalog.find((item) => item.name === name);
  if (entry?.core) return { ok: false, message: '核心素材随插件包分发，不能单独删除' };
  if (!entry && !roles.some((role) => role.assets.some((clip) => roleAssetName(role.id, clip) === name))) {
    return { ok: false, message: '没有这个素材' };
  }
  const blocked = assetRemovalBlock(name);
  if (blocked) return { ok: false, message: blocked };
  try {
    const result = await hostCall<{ ok?: boolean; deleted?: boolean }>('host.fs.delete', { path: `${ASSET_DIR}/${name}.webm` });
    if (result?.ok === false || result?.deleted === false) throw new Error('宿主未确认删除');
    await removeParts(name);
    installed.delete(name);
    failures.delete(name);
    clearAssetCache(name);
    await publishInstalledAssets();
    return { ok: true };
  } catch (error) {
    const actual = await hostCall<{ exists?: boolean }>('host.fs.stat', { path: `${ASSET_DIR}/${name}.webm` }).catch(() => null);
    if (actual?.exists === false) {
      installed.delete(name);
      clearAssetCache(name);
      await publishInstalledAssets();
    }
    return { ok: false, message: `素材删除失败：${name}（${error instanceof Error ? error.message : String(error)}）` };
  }
}

/* ------------------------------------------------------------ 角色素材 */

/** 角色包在 jsDelivr 的公开镜像（中文文件名已验证可取）。 */
const ROLE_CDN = 'https://cdn.jsdelivr.net/gh/linyucion/dsh-pet-ai-sisters@v4.3.0/pet';
/** 备用源：GitHub raw（支持中文路径，已验证可取）。 */
const ROLE_RAW = 'https://raw.githubusercontent.com/linyucion/dsh-pet-ai-sisters/v4.3.0/pet';

/**
 * 角色素材的下载候选：自定义源优先；否则各镜像（按实测速度排好）、
 * GitHub raw 原源、jsDelivr 兜底。
 *
 * raw 直连实测 ~2s，经镜像（如 gh-proxy）还能更快；
 * jsDelivr 同一文件要 25s+，只作为最后的兑底。
 */
async function roleAssetCandidates(roleId: string, animation: string): Promise<Array<{ url: string; mirror: Mirror | null }>> {
  const source = getSettings().assetSource;
  const path = `${roleId}-animation/${encodeURIComponent(animation)}.webm`;
  if (source.provider === 'custom' && source.baseUrl) {
    const base = source.baseUrl.replace(/\/+$/, '');
    return [{ url: `${base}/${path}`, mirror: null }];
  }
  const rawUrl = `${ROLE_RAW}/${path}`;
  const candidates: Array<{ url: string; mirror: Mirror | null }> = [];
  if (source.mirror !== false) {
    try {
      candidates.push(...buildCandidates(rawUrl, await loadMirrors()));
    } catch {
      // 拿不到镜像不影响下载，退化为原始源。
    }
  }
  // 原始源（或镜像都不匹配时的兜底），最后 jsDelivr。
  candidates.push({ url: rawUrl, mirror: null });
  candidates.push({ url: `${ROLE_CDN}/${path}`, mirror: null });
  return candidates;
}

async function retryOnce(name:string,fn:()=>Promise<boolean|'cancelled'>){
  let ok=await fn();
  if(ok===false && !cancelled)ok=await fn();
  if(typeof ok==='boolean' && !cancelled)measure('download',ok);
  if(ok===false)failures.add(name);else if(ok===true)failures.delete(name);
  return ok;
}
function metadata(){
  const info=new Map<string,{bytes:number;owner:string;role?:RoleEntry;clip?:AnimationEntry;asset?:string}>();
  for(const clip of catalog)if(!clip.core)info.set(clip.name,{owner:'默认角色',clip,bytes:clip.bytes});
  for(const role of roles)for(const asset of role.assets)info.set(roleAssetName(role.id,asset),{owner:role.name,bytes:role.bytes[asset],role,asset});
  return info;
}
export async function audit(){
  const map=metadata(),sizes:Record<string,number>=Object.create(null),bad=new Set(failures),present=new Set<string>();
  await hostCall('host.fs.mkdir', {path:ASSET_DIR}).catch(()=>{});
  for(const file of await assetFiles()){
    if(file.isDir||!file.name.endsWith('.webm'))continue;
    const name=file.name.slice(0,-5),entry=map.get(name);if(!entry)continue;
    present.add(name);sizes[entry.owner]=(sizes[entry.owner]||0)+Number(file.size||0);
    if (file.size <= 0 || (entry.bytes && file.size !== entry.bytes) || (file.size > BINARY_LIMIT && !file.split)) bad.add(name);
  }
  for(const [name,e] of map)if(!present.has(name)&&(installed.has(name)||e.role&&getSettings().roles.slots.includes(e.role.id)))bad.add(name);
  const estimates=Object.fromEntries([...bad].map(n=>[n,n.startsWith('local-')?0:map.get(n)?.bytes||0]));
  return {sizes,bad:[...bad],names:[...present],estimates};
}
export async function retryAsset(name:string){
  if(isDownloading())throw new Error('请等待当前下载完成');
  const e=metadata().get(name);if(!e||e.role?.id.startsWith('local-'))throw new Error('本地角色请重新导入');
  running=true;activeRole=e.role?.id||'';cancelled=false;downloadingAssets.add(name);
  try{
    await hostCall('host.fs.mkdir', {path:ASSET_DIR}).catch(()=>{});
    const ok=await retryOnce(name,()=>e.clip?downloadOne(e.clip):downloadRoleOne(e.role!,e.asset!));
    if(ok!==true)throw new Error('下载未完成');
    await postOverlay({type:'pet.invalidate',name},'all');return {ok:true};
  }finally{downloadingAssets.delete(name);running=false;activeRole=null;}
}
const localNames:Record<string,string>={idle:'待机呼吸休闲',click:'点击回应',turn:'东张西望',drag:'拖拽',random:'随机动作',sleep:'睡觉',work:'工作'};
let importing=false;
export async function importLocal(path:string,name:string,zipId='',persona=''){
  if(importing||isDownloading())throw new Error('素材正在处理');
  if(!name||name.length>24||roles.some(r=>r.name===name))throw new Error('请输入不重复的角色名（1–24 字）');
  if(!zipId && (!path||path.includes('..')||path.includes('://')||/[\0\r\n]/.test(path)))throw new Error('请输入有效的工作区目录');
  if(roles.filter(r=>r.id.startsWith('local-')).length>=24)throw new Error('最多导入 24 个本地角色');
  importing=true;
  try{
    const zip=zipId?preparedZip(zipId):null;
    const {entries}=zip?{entries:[...zip.files].map(([name,b])=>({name,size:b.length,isDir:false}))}:await hostCall<{entries:{name:string;size:number;isDir:boolean}[]}>('host.fs.list',{path});
    const files=new Map<string,string>(),bytes:Record<string,number>={};
    for(const [key,clip] of Object.entries(localNames)){
      const file=entries.find(e=>e.name===key+'.webm'&&!e.isDir);
      if(!file)continue;
      if(file.size>BINARY_LIMIT)throw new Error(`${key}.webm 超过宿主单次读取上限 512 KiB`);
      const data=zip?{base64:zip.files.get(key+'.webm')!.toString('base64')}:await hostCall<{base64:string}>('host.fs.readBinary',{path:`${path}/${key}.webm`});
      const buf=Buffer.from(data.base64,'base64');
      checkWebm(buf, file.size);
      files.set(clip,data.base64);bytes[clip]=buf.length;
    }
    if(!files.has(localNames.idle))throw new Error('目录中缺少 idle.webm');
    // 宿主每次最多列出 500 项，给全部内置下载项、分片目录和本地清单留出空间。
    const localCount = roles.filter(r => r.id.startsWith('local-')).length;
    if (metadata().size + localCount + files.size + 2 > 500) throw new Error('素材目录已满，请先移除不再使用的本地角色');
    const id='local-'+Date.now().toString(36),pick=(key:string)=>[files.has(localNames[key])?localNames[key]:localNames.idle];
    const role=normalizeRolePack({roles:[{id,name,persona:persona.slice(0,500),assets:[...files.keys()],bytes,charHeight:360,animations:{idle:pick('idle'),clicks:pick('click'),turn:pick('turn'),drag:pick('drag'),categories:[{id:'local',weight:1,actions:pick('random')}],sleep:[{start:pick('sleep'),loop:pick('sleep'),end:pick('idle')}],events:Object.fromEntries(Object.keys(roles[0]?.animations.events||{}).map(key=>[key,pick('work')]))}}]}).roles[0];
    await hostCall('host.fs.mkdir',{path:ASSET_DIR}).catch(()=>{});
    for(const [clip,base64] of files){
      const result=await hostCall<{ok?:boolean}>('host.fs.writeBinary',{path:`${ASSET_DIR}/${roleAssetName(id,clip)}.webm`,base64});
      if(result?.ok===false)throw new Error('写入本地素材失败');
    }
    const result=await hostCall<{ok?:boolean}>('host.fs.write',{path:localManifest(id),content:JSON.stringify(role)});
    if(result?.ok===false)throw new Error('角色清单写入失败');
    if(zip && zipId)forgetZip();
    roles.push(role);registerLocal(role);for(const clip of role.assets)installed.add(roleAssetName(id,clip));return {id};
  }finally{importing=false;}
}

export function roleCatalog(): RoleEntry[] {
  return roles;
}

/** 角色素材是否已完整下载（按 `<roleId>--动画名` 判定）。 */
export function roleInstalled(role: RoleEntry): boolean {
  return missingRoleAssets(role, installed).length === 0;
}

/** 已下载完整的角色列表与在装角色映射。 */
export function installedRoles(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const role of roles) out[role.id] = roleInstalled(role);
  return out;
}

async function downloadRoleOne(role: RoleEntry, animation: string): Promise<boolean | 'cancelled'> {
  if (cancelled) return 'cancelled';
  const storeName = roleAssetName(role.id, animation);
  const candidates = await roleAssetCandidates(role.id, animation);
  let lastError = '';
  for (const candidate of candidates) {
    if (cancelled) return 'cancelled';
    try {
      const timeout = candidate.mirror ? MIRROR_TIMEOUT_MS : FILE_TIMEOUT_MS;
      const bytes = await fetchBytes(candidate.url, timeout);
      if (cancelled) return 'cancelled';
      checkWebm(bytes, role.bytes[animation]);
      await writeDownload(storeName, bytes);
      clearAssetCache(storeName);
      installed.add(storeName);
      return true;
    } catch (error) {
      if (error instanceof CancelledError || cancelled) return 'cancelled';
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  log(`下载角色素材 ${role.name}/${animation} 失败：${lastError || '所有源不可用'}`);
  return false;
}

/**
 * 下载某个角色的全部缺失素材（含进度与取消）。
 * 复用与扩充素材同一套并发/取消/进度通道：设置页只维护一个下载状态。
 */
export async function downloadRole(roleId: string, preview = false): Promise<Record<string, unknown>> {
  if (running) return { ok: false, code: 'BUSY', message: '正在下载中' };
  const role = roles.find((item) => item.id === roleId);
  if (!role) return { ok: false, code: 'NO_ROLE', message: '没有这个角色' };
  if(role.id.startsWith('local-')) return {ok:false,message:'本地角色请从原始目录重新导入'};
  const pending = missingRoleAssets(role, installed).filter(name => !preview || name === role.animations.idle[0]);
  if (pending.length === 0) {
    return { ok: true, done: true, message: `${role.name} 的素材已经完整` };
  }

  running = true;
  cancelled = false;
  activeRole = roleId;
  progress = { total: pending.length, done: 0, ok: 0, failed: 0, current: '' };
  await hostCall('host.fs.mkdir', { path: ASSET_DIR }).catch(() => {});

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (cancelled) return;
      const index = cursor;
      cursor += 1;
      const animation = pending[index];
      if (!animation) return;
      progress.current = animation;
      const storeName = roleAssetName(role.id, animation);
      downloadingAssets.add(storeName);
      const result = await retryOnce(storeName,()=>downloadRoleOne(role, animation)).finally(() => downloadingAssets.delete(storeName));
      if (result === 'cancelled' || cancelled) return;
      progress.done += 1;
      if (result) progress.ok += 1;
      else progress.failed += 1;
      await postOverlay({ type: 'pet.assetProgress', progress }, 'all').catch(() => {});
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()));
  } finally {
    running = false;
    activeRole = null;
    progress.current = '';
    await postOverlay({
      type: 'pet.assets',
      names: installedAssets(),
      progress,
      cancelled
    }, 'all').catch(() => {});
  }

  return {
    ok: !cancelled && progress.failed === 0,
    cancelled,
    total: progress.total,
    okCount: progress.ok,
    failed: progress.failed,
    message: cancelled
      ? '已取消，已下载的部分会保留'
      : progress.failed > 0
        ? `${progress.ok} 个成功，${progress.failed} 个失败`
        : `${role.name} 素材已下载完成`
  };
}

/**
 * 后台启动角色下载；多个请求会进入队列依次下载，不互相阻塞。
 * 与扩充素材包共用 running 状态：正在下载扩充素材时拒绝。
 */
export function startRoleDownloadInBackground(roleId: string): Record<string, unknown> {
  if (running && !queueRunning && activeRole) return { started: false, message: '正在下载预览' };
  if (running && activeRole === '') return { ok: true, started: false, message: '正在下载扩充素材' };
  if (!roles.some((item) => item.id === roleId)) {
    return { ok: false, code: 'NO_ROLE', message: '没有这个角色' };
  }
  if (activeRole === roleId || roleQueue.includes(roleId)) {
    return { ok: true, started: false, queued: true, message: '该角色已在下载或排队中' };
  }
  if (isDownloading()) {
    // 已有角色在下载：排到队列里，等当前完成后继续。
    roleQueue.push(roleId);
    void postQueueState();
    return { ok: true, started: true, queued: true };
  }
  cancelled = false;
  void runRoleQueue(roleId).catch(() => {});
  return { ok: true, started: true };
}

/** 批量下载角色（一键下载全部）：未完整下载的角色全部入队。 */
export function startAllRoleDownloadsInBackground(): Record<string, unknown> {
  if (running && !queueRunning && activeRole) return { started: false, message: '正在下载预览' };
  if (running && activeRole === '') return { ok: true, started: false, message: '正在下载扩充素材' };
  const missing = roles.filter((role) => !role.id.startsWith('local-') && missingRoleAssets(role, installed).length > 0).map((role) => role.id);
  if (missing.length === 0) return { ok: true, started: false, message: '所有角色都已下载完整' };
  const first = missing.find((id) => id !== activeRole && !roleQueue.includes(id));
  for (const id of missing) {
    if (id === activeRole || roleQueue.includes(id)) continue;
    roleQueue.push(id);
  }
  if (!isDownloading() && first) {
    roleQueue.shift();
    cancelled = false;
    void runRoleQueue(first).catch(() => {});
  } else {
    void postQueueState();
  }
  return { ok: true, started: true, queued: missing.length };
}

/** 把当前队列状态推给设置页，让“排队中”即时可见。 */
async function postQueueState(): Promise<void> {
  await postOverlay({ type: 'pet.roleQueue', queue: queuedRoles(), activeRole }, 'all').catch(() => {});
}

/** 依次跑完角色队列：每个角色一次 downloadRole，中间刷队列状态。 */
async function runRoleQueue(firstRoleId: string): Promise<void> {
  queueRunning = true;
  let next: string | undefined = firstRoleId;
  try {
    while (next) {
      const job = downloadRole(next);
      void postQueueState();
      await job;
      // 出队后立即启动，取消时不能有游离在队列与活动任务之间的角色。
      next = roleQueue.shift();
    }
  } finally {
    queueRunning = false;
    await postQueueState();
  }
}

/** 删除某个角色的全部已下素材（保留设置与预设）。 */
export async function removeRoleAssets(roleId: string): Promise<{ ok: boolean; removed: number; message?: string }> {
  const role = roles.find((item) => item.id === roleId);
  if (!role) return { ok: false, removed: 0, message: '没有这个角色' };
  if (getSettings().roles.slots.includes(role.id) || activeRole === role.id || roleQueue.includes(role.id)) {
    return { ok: false, removed: 0, message: '角色正在使用或下载中' };
  }
  let removed = 0;
  for (const animation of role.assets) {
    const storeName = roleAssetName(role.id, animation);
    if (!installed.has(storeName)) continue;
    const result = await removeAsset(storeName);
    if (!result.ok) return { ok: false, removed, message: result.message };
    removed += 1;
  }
  if(/^local-[a-z0-9]+$/.test(roleId)){
    await hostCall('host.fs.delete',{path:localManifest(roleId)});
    roles=roles.filter(r=>r!==role);
  }
  return { ok: true, removed };
}
