/** 把核心纯逻辑打成一份 CJS，供 test/run.cjs 直接 require。 */
import { build } from 'esbuild';

await build({
  stdin: {
    contents: `
      export { parseShareLink, sanitizeShareInput, extractShareUrl, PLATFORM_LABEL, ALL_PLATFORMS, rootParentId } from './src/core/link';
      export { opSupport, supportedOps } from './src/net/capabilities';
      export { parentIdOf, parentPathOf, rootOf } from './src/pages/nav';
      export { swipeDirection, applySwipe, SWIPE_THRESHOLD } from './src/pages/swipe';
      export {
        resolveThreads, safeCapOf, pan115UrlCap, isStrictThrottle, threadWarning,
        ARIA2_MAX_PER_SERVER, MAX_CONFIGURABLE, DEFAULT_THREADS, PLATFORM_SAFE_CAP,
        GOPEED_MAX_CONNECTIONS, connectionCapFor, maxConfigurableFor
      } from './src/jobs/threads';
      export {
        initialConnections, judge, planFor, startAdaptive, advance, IMPROVE_RATIO
      } from './src/jobs/adaptive';
      export { pickEngine, gopeedCanHandle, engineLabel, engineBinary } from './src/jobs/engine';
      export { parseAria2Received } from './src/jobs/aria2-progress';
      export {
        admit, usedConnections, canAddTask, groupBudget, suggestShare, MAX_TASKS_PER_GROUP
      } from './src/jobs/backpressure';
      export { crc32Hex, sortedForm, buildQuery, formatSize, guessMime, xmlError, xmlValue } from './src/core/format';
      export { request, mergeCookies, replaceCookie, readCookie, parseJson } from './src/net/http';
      export { makeSign } from './src/net/pan123';
      export { readChunk, hashFile, baiduDigests } from './src/core/files';
      export { buildDeviceSign, buildCaptchaSign, parseCredential as parseXunleiCred } from './src/net/xunlei';
      export { mcloudSign } from './src/net/c139';
      export { acwScV2 } from './src/net/lanzou';
      export { encryptTimestamp, parseCredential as parseILanzouCred } from './src/net/ilanzou';
      export { normalizePhone, newDeviceSign, parseCredential as parseGuangYaCred } from './src/net/guangya';
      export { encode115, symmetricEncode, symmetricDecode } from './src/net/crypto115';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: 'test/.test-bundle.cjs',
  external: ['@jieapi/plugin-sdk'],
  logLevel: 'warning'
});
