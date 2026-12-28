/**
 * 插件入口：只做 handler 注册。
 *
 * - tools.*：AI 可调用的网盘能力
 * - ui.*：设置页、文件浏览与任务页
 */

import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { withFeedback } from '../../feedback-client/client';
import { tools } from './handlers/tools';
import { pages } from './handlers/pages';

withFeedback(definePlugin, hostCall, require('../plugin.json'))({
  handlers: {
    ...tools,
    ...pages
  }
});
