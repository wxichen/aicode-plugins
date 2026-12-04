/**
 * 目录导航的纯逻辑：进子目录、返回上一级。
 *
 * 抽出来是因为「上一级」曾经出过错——早先直接跳回根目录，
 * 从第三级点上一级会回到第一级。这类逻辑放进 .vue 里既不好测也容易看漏。
 */

export interface BreadcrumbEntry {
  id: string;
  name: string;
}

/** 根目录的 id：只有百度用绝对路径。 */
export function rootOf(platform: string): string {
  return platform === 'baidu' ? '/' : '0';
}

/** 非百度平台的上一级目录 id。 */
export function parentIdOf(breadcrumb: BreadcrumbEntry[]): string {
  // 面包屑最后一项是「当前目录」，上一级是它的前一项；没有前一项就是根。
  return breadcrumb[breadcrumb.length - 2]?.id || '0';
}

/** 百度的上一级：按绝对路径截掉最后一段。 */
export function parentPathOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const cut = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}
