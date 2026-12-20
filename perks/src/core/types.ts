/** 远程清单与内置默认清单共用的数据结构。 */

export type PerkKind = 'web' | 'api' | 'signup';

export interface PerkModelGroup {
  name: string;
  models: string[];
}

export interface PerkLink {
  label: string;
  url: string;
}

export interface PerkItem {
  id: string;
  kind: PerkKind;
  title: string;
  vendor: string;
  summary: string;
  /** ISO 8601 时间，按北京时间语义展示；无截止时间时省略。 */
  expireAt?: string;
  /** 截止前多少小时内改用强提醒（默认 24）。 */
  urgentHours: number;
  modelGroups: PerkModelGroup[];
  models: string[];
  /** 获取方法：卡片上直接展示的步骤，点卡片会跳到 links 里的第一个地址。 */
  steps: string[];
  links: PerkLink[];
  /** API 类：对应的插件提供商局部 ID。 */
  providerId?: string;
  /** API 类：内置福利 Key。 */
  apiKey?: string;
  /** API 类：是否可一键导入到提供商。 */
  importable: boolean;
  note?: string;
}

export interface PerksManifest {
  schema: 1;
  updatedAt: string;
  items: PerkItem[];
}

/** 页面缓存：远程成功拉取后的规范化清单。 */
export interface PerkCache {
  manifest: PerksManifest;
  fetchedAt: number;
  source: string;
}

export interface PerksSettings {
  /** 上一轮远程更新是否成功，仅用于界面不打扰地提示。 */
  lastSyncOk: boolean;
  lastSyncAt: number;
}

/** 插件提供商 id：与插件清单里的 contributes.providers[].id 对应。 */
export const PROVIDER_ID = 'freehub';

/** 页面与设置保存的位置（data:// 下）。 */
export const CACHE_PATH = 'data://cache.json';
export const SETTINGS_PATH = 'data://settings.json';
export const SYNCED_SECRET_KEY = 'freehub.synced';

