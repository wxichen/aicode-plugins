/**
 * 素材地址解析。
 *
 * 素材有两种来源：
 * - 随插件包分发的核心池，位于 `assets/animations/`；
 * - 用户按需下载的扩充包，落在插件数据目录里，由进程转成 base64 分片交给页面。
 *
 * 页面拿不到插件数据目录的直链，因此扩充素材统一走 `assetUrl` 消息：
 * 向进程要一个资源，进程回 `assetChunk` 分片，这里拼成 Blob 再播放。
 */

import { type AnimationCatalog, type AnimationEntry, normalizeCatalog } from '../core/catalog';
import { CATALOG_JSON } from '../catalog-data';

/**
 * 页面内缓存的素材对象地址；blob URL 用完必须回收。
 * 带 LRU 上限：素材包有 91 段，全留着会让 blob 一直占内存。
 */
let urlLimit = 32, byteLimit=32*1048576, bytes=0;
const sizes=new Map<string,number>();
export function limitUrls(limit:number, maxBytes=32*1048576):void {
  urlLimit=limit;byteLimit=maxBytes;
  while(objectUrls.size>limit || (objectUrls.size>1 && bytes>byteLimit)) releaseUrl(objectUrls.keys().next().value!);
}
export function urlCount(){return objectUrls.size;}
const objectUrls = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

/** 核心素材的包内地址：页面在 /plugin/pages/ 下，素材在上一级的 assets/ 里。 */
export function bundledUrl(file: string): string {
  return new URL('../assets/animations/' + encodeURIComponent(file), window.location.href).href;
}

/** 把 base64 分片拼成 Blob URL。 */
export function base64ToBlobUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType || 'video/webm' }));
}

export function releaseUrl(name: string): void {
  const url = objectUrls.get(name);
  if (!url) return;
  objectUrls.delete(name);
  bytes-=sizes.get(name)??0;sizes.delete(name);
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
}

export function clearAssets(): void {
  pending.clear();
  for (const name of objectUrls.keys()) releaseUrl(name);
}

export function cachedUrl(name: string): string | undefined {
  const url=objectUrls.get(name);
  if(url){objectUrls.delete(name); objectUrls.set(name,url);}
  return url;
}

export function rememberUrl(name: string, url: string, size=0): void {
  releaseUrl(name);
  objectUrls.set(name, url);
  sizes.set(name,size);bytes+=size;
  while (objectUrls.size > urlLimit || bytes>byteLimit) {
    const oldest = objectUrls.keys().next().value;
    if (!oldest || oldest === name) break;
    releaseUrl(oldest);
  }
}

export function setPending(name: string, task: Promise<string>): void {
  pending.set(name, task);
  void task.finally(() => {
    if (pending.get(name) === task) pending.delete(name);
  }).catch(() => {});
}

export function pendingUrl(name: string): Promise<string> | undefined {
  return pending.get(name);
}

export interface CatalogSource {
  catalog: AnimationCatalog;
  items: AnimationEntry[];
}

export function loadCatalog(): CatalogSource {
  return { catalog: CATALOG_JSON, items: normalizeCatalog(CATALOG_JSON) };
}
