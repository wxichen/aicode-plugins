/**
 * AI 配置根目录。`AICODE_DATA_DIR` 形如 `<aicodeDir>/plugins/data/<pluginId>`，
 * 向上三级即 `<aicodeDir>`。不从页面上下文的 home 推导——SSH 模式下那是服务器 home。
 */
import path from 'node:path';

export function aicodeRoot(): string {
  const dataDir = process.env.AICODE_DATA_DIR;
  if (!dataDir) throw new Error('缺少 AICODE_DATA_DIR，无法定位配置目录');
  return path.resolve(dataDir, '..', '..', '..');
}
