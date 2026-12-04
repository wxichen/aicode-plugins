/** 把各平台客户端打成 CJS 供端到端测试使用。 */
import { build } from 'esbuild';

await build({
  stdin: {
    contents: `
      export { QuarkClient } from './src/net/quark';
      export { Pan123Client, makeSign } from './src/net/pan123';
      export { BaiduClient } from './src/net/baidu';
      export { XunleiClient } from './src/net/xunlei';
      export { Pan115Client } from './src/net/pan115';
      export { C139Client } from './src/net/c139';
      export { GuangYaClient } from './src/net/guangya';
      export { LanzouClient } from './src/net/lanzou';
      export { ILanzouClient } from './src/net/ilanzou';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: 'test/.proto-bundle.cjs',
  external: ['@jieapi/plugin-sdk'],
  logLevel: 'warning'
});
