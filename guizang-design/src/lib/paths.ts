import path from 'node:path';

/** 运行期的工作目录就是插件安装目录（宿主以此启动进程）。 */
export const PLUGIN_ROOT = path.resolve(process.env.AICODE_PLUGIN_ROOT || process.cwd());

/** 技能与示例等只读资产。 */
export const ASSET_DIR = path.join(PLUGIN_ROOT, 'assets');

/** 宿主注入的数据目录（容器内路径，跨升级保留）；数据读写统一走 host.fs 的 data://。 */
export const DATA_DIR = process.env.AICODE_DATA_DIR || path.join(PLUGIN_ROOT, 'data');
