/** 插件入口：只做 handler 注册。 */

import { definePlugin } from '@jieapi/plugin-sdk';
import { handlers } from './handlers/pages';

definePlugin({ handlers });
