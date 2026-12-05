/** 插件入口：注册页面 handler 与 AI 工具。 */

import { definePlugin } from '@jieapi/plugin-sdk';
import { handlers } from './handlers/pages';
import { tools } from './handlers/tools';

definePlugin({
  handlers: {
    ...handlers,
    ...tools
  }
});
