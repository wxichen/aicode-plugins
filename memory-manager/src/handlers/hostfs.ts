/**
 * 宿主文件接口的薄封装（进程侧 `host.fs.*`）。
 *
 * 本地模式下插件进程在 PRoot 容器里，宿主项目目录（filesDir/projects/<名>）没有挂进容器，
 * 容器内的 `~/workspace` 只是 rootfs 里的空目录；只有宿主按容器路径映射的 `host.fs.*`
 * 才能落到真实项目目录。SSH 模式下 `host.fs.*` 操作远端路径，不走这里。
 */

import { hostCall } from '@jieapi/plugin-sdk';

export interface HostEntry {
  name: string;
  isDir: boolean;
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'NOT_FOUND';
}

export async function hostList(path: string): Promise<HostEntry[] | null> {
  try {
    const result = await hostCall<{ entries?: HostEntry[] }>('host.fs.list', { path });
    return Array.isArray(result?.entries) ? result.entries : [];
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function hostRead(path: string): Promise<string | null> {
  try {
    const result = await hostCall<{ content?: string }>('host.fs.read', { path });
    return typeof result?.content === 'string' ? result.content : '';
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function hostWrite(path: string, content: string): Promise<void> {
  await hostCall('host.fs.write', { path, content });
}

export async function hostMkdir(path: string): Promise<void> {
  await hostCall('host.fs.mkdir', { path });
}

export async function hostStat(path: string): Promise<{ exists: boolean; isDir: boolean; size: number }> {
  try {
    const result = await hostCall<{ exists?: boolean; isDir?: boolean; size?: number }>('host.fs.stat', { path });
    return {
      exists: result?.exists === true,
      isDir: result?.isDir === true,
      size: typeof result?.size === 'number' ? result.size : 0
    };
  } catch {
    return { exists: false, isDir: false, size: 0 };
  }
}

export async function hostDelete(path: string): Promise<boolean> {
  const before = await hostStat(path);
  if (!before.exists) return false;
  try {
    await hostCall('host.fs.delete', { path });
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
  return true;
}
