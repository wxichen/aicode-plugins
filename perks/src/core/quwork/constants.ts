/** QuWork（qurvis）反代网关常量。模型平面与平台 API 是两个不同的 host。 */

/** 插件提供商局部 ID。 */
export const QUWORK_PROVIDER_ID = 'quwork';
export const QUWORK_PROVIDER_NAME = 'QuWork';

/** 模型平面（OpenAI 兼容）：/v1/chat/completions、/v1/models。 */
export const QUWORK_MODEL_BASE = 'https://llm.quwork.cn/v1';

/** 平台 API：登录、发码、邀请码、积分。 */
export const QUWORK_PLATFORM_BASE = 'https://llm.rrzu.com';

/** 客户端配置源（模型上下文/上限/视觉能力）。 */
export const QUWORK_MODEL_CONFIG_URL =
  'https://img1.rrzuji.cn/qurvis-package/latest/qurvis-desktop-model-config.json';

/** 本地反代网关地址；plugin.json 里的 baseUrl 必须与它一致。 */
export const QUWORK_GATEWAY_HOST = '127.0.0.1';
export const QUWORK_GATEWAY_PORT = 18981;
export const QUWORK_GATEWAY_BASE_URL = `http://${QUWORK_GATEWAY_HOST}:${QUWORK_GATEWAY_PORT}/v1`;

/** 默认邀请码：远程清单 mock 可覆盖。 */
export const QUWORK_DEFAULT_INVITE_CODE = '985960';

/** 登录平台标识（客户端固定 qurvis）。 */
export const QUWORK_PLATFORM = 'qurvis';

/** 客户端版本头；只发给模型平面与已登录后的平台接口，发码/登录不带。 */
export const QUWORK_CLIENT_VERSION = '1.7.5';

/** 模型平面请求头。模型平面只认 pi 形态的 User-Agent（不带会回 405 HTML）。 */
export function quworkClientUserAgent(nodeVersion = process.versions.node, platform = 'win32', arch = 'x64'): string {
  const version = String(nodeVersion).replace(/^v/, '');
  return `pi/1.5.0 (${platform}; node/v${version}; ${arch})`;
}

/** 平台已登录接口用的头（发码/登录不带这些，带上会触发风控）。 */
export function quworkPlatformHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    'X-QurWork-Env': 'prod',
    'X-QurWork-Version': QUWORK_CLIENT_VERSION
  };
}

/** 模型平面请求头。 */
export function quworkModelHeaders(apiKey: string): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'X-QurWork-Env': 'prod',
    'X-QurWork-Version': QUWORK_CLIENT_VERSION,
    'User-Agent': quworkClientUserAgent()
  };
}
