/** 插件入口：只做 handler 注册。 */

import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { withFeedback } from '../../feedback-client/client';
import { handlers } from './handlers/pages';

// 宿主当前版本的二进制 IPC 通道未绑定 host.* 请求处理器：SDK 一旦经该通道发 hostCall
// 就会收到 BINARY_UNSUPPORTED。清掉通道变量后 SDK 改走 NDJSON（宿主完整支持）。
delete process.env.AICODE_IPC_SOCKET;
delete process.env.AICODE_IPC_TOKEN;

withFeedback(definePlugin, hostCall, require('../plugin.json'))({ handlers });
