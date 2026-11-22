import { hostCall } from '@jieapi/plugin-sdk';

/**
 * 插件数据的读写统一走宿主的文件接口。
 *
 * `data://` 由宿主解析到当前执行环境：本地模式是手机容器，SSH 模式是远端服务器。
 * 插件进程里的 node:fs 固定在手机容器，两边不是同一份数据，因此不用它碰数据目录。
 */
export async function readDataText(rel: string): Promise<string | null> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  try {
    const result = await hostCall<{ content: string }>('host.fs.read', { path });
    return result.content;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'NOT_FOUND' || /not a file|no such file|不存在/i.test(String((error as Error).message))) {
      return null;
    }
    throw error;
  }
}

export async function writeDataText(rel: string, content: string): Promise<void> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  await hostCall('host.fs.write', { path, content });
}

export async function readDataJson<T>(rel: string, fallback: T): Promise<T> {
  const text = await readDataText(rel);
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export async function writeDataJson(rel: string, value: unknown): Promise<void> {
  await writeDataText(rel, JSON.stringify(value, null, 2) + '\n');
}

export async function listDataDir(): Promise<string[]> {
  try {
    const result = await hostCall<{ entries: { name: string; isDir: boolean }[] }>('host.fs.list', { path: 'data://' });
    return result.entries.filter((entry) => !entry.isDir && !entry.name.startsWith('.')).map((entry) => entry.name);
  } catch {
    return [];
  }
}
