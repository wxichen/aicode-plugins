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

import { CATALOG_CANVAS, type AnimationCatalog, type AnimationEntry, normalizeCatalog } from '../core/catalog';

/** 页面内缓存的素材对象地址；blob URL 用完必须回收。 */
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
  URL.revokeObjectURL(url);
}

export function cachedUrl(name: string): string | undefined {
  return objectUrls.get(name);
}

export function rememberUrl(name: string, url: string): void {
  releaseUrl(name);
  objectUrls.set(name, url);
}

export function setPending(name: string, task: Promise<string>): void {
  pending.set(name, task);
  void task.finally(() => pending.delete(name)).catch(() => {});
}

export function pendingUrl(name: string): Promise<string> | undefined {
  return pending.get(name);
}

/**
 * 计算一条素材在画布上的绘制参数。
 * 素材只画 box 区域，等比缩放到目标尺寸，绝不拉伸——旧实现在窗口尺寸
 * 来不及跟上时会把人偶拉扁，这里用等比包含从根上避免。
 */
export interface PaintRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export function paintRect(
  entry: AnimationEntry | null,
  canvasWidth: number,
  canvasHeight: number,
  /** 底部留给气泡等 UI 的高度（CSS 像素）；角色只在剩余区域内居中。 */
  bottomInset = 0
): PaintRect {
  const [canvasW, canvasH] = CATALOG_CANVAS;
  const box = entry?.box ?? [0, 0, canvasW, canvasH];
  const sx = Math.max(0, Math.min(canvasW - 1, box[0]));
  const sy = Math.max(0, Math.min(canvasH - 1, box[1]));
  const sw = Math.max(1, Math.min(canvasW - sx, box[2]));
  const sh = Math.max(1, Math.min(canvasH - sy, box[3]));

  const usableHeight = Math.max(1, canvasHeight - Math.max(0, bottomInset));
  const scale = Math.min(canvasWidth / sw, usableHeight / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  return {
    sx,
    sy,
    sw,
    sh,
    dx: (canvasWidth - dw) / 2,
    dy: (usableHeight - dh) / 2,
    dw,
    dh
  };
}

export interface CatalogSource {
  catalog: AnimationCatalog;
  items: AnimationEntry[];
  coreNames: Set<string>;
}

/**
 * 读取并规整包内 catalog.json。
 * 某些受限环境（例如以 file:// 打开的调试页）不支持 fetch，退回到 XHR。
 */
async function loadJson(url: string): Promise<unknown> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } catch (fetchError) {
    const text = await new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onload = () => (xhr.status === 0 || xhr.status >= 200 ? resolve(xhr.responseText) : reject(new Error('HTTP ' + xhr.status)));
      xhr.onerror = () => reject(new Error('网络请求失败'));
      xhr.send();
    }).catch(() => {
      throw fetchError;
    });
    return JSON.parse(text);
  }
}

export async function loadCatalog(): Promise<CatalogSource> {
  const url = new URL('../assets/catalog.json', window.location.href).href;
  const raw = await loadJson(url);
  const items = normalizeCatalog(raw);
  return {
    catalog: (raw ?? {}) as AnimationCatalog,
    items,
    coreNames: new Set(items.filter((item) => item.core).map((item) => item.name))
  };
}
