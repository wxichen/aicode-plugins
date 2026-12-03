import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadHandlers } from './load-handlers.mjs';

/** 折返到远端根目录的桩文件系统：进程里的 node:fs 看不到它，只有走 host.fs 才通。 */
function remoteFs(files) {
  const store = new Map(Object.entries(files));
  const list = (dir) => {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`;
    const names = new Set();
    for (const key of store.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const head = rest.split('/')[0];
      if (head) names.add(head);
    }
    return [...names].map((name) => ({
      name,
      isDir: [...store.keys()].some((key) => key === `${prefix}${name}/` || key.startsWith(`${prefix}${name}/`)),
      size: store.get(`${prefix}${name}`)?.length || 0
    }));
  };
  const host = {
    'host.fs.stat': ({ path }) => {
      if (store.has(path)) return { exists: true, isDir: false, size: store.get(path).length };
      const dir = list(path);
      if (dir.length) return { exists: true, isDir: true, size: 0 };
      return { exists: false, isDir: false, size: 0 };
    },
    'host.fs.list': ({ path }) => {
      if (!store.has(path) && !list(path).length) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      }
      return { entries: list(path) };
    },
    'host.fs.read': ({ path }) => {
      if (!store.has(path)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      return { content: store.get(path), size: store.get(path).length };
    },
    'host.fs.write': ({ path, content }) => {
      store.set(path, content);
      return null;
    },
    'host.fs.readBinary': ({ path }) => {
      if (!store.has(path)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      return { base64: Buffer.from(store.get(path)).toString('base64'), size: store.get(path).length };
    },
    'host.fs.writeBinary': ({ path, base64 }) => {
      store.set(path, Buffer.from(base64, 'base64'));
      return null;
    }
  };
  return { host, store };
}

const CARD_DIR = '/srv/work/cards-01';
const files = {
  [`${CARD_DIR}/output/xhs-01-cover.png`]: Buffer.from('cover'),
  [`${CARD_DIR}/output/xhs-02-detail.png`]: Buffer.from('detail'),
  [`${CARD_DIR}/output/pair-preview.png`]: Buffer.from('skip me'),
  [`${CARD_DIR}/output/notes.md`]: 'not an image'
};

test('作品登记：只走宿主文件接口，远端目录也能收卡片图', async () => {
  const { host, store } = remoteFs(files);
  const { libraryHandler } = await loadHandlers(host);

  const added = await libraryHandler({ action: 'add', path: CARD_DIR, skill: 'social-card', title: '测试组图' });
  assert.equal(added.ok, true);
  assert.equal(added.kind, 'image');
  assert.deepEqual(
    JSON.parse(store.get('data://library.json')).works[0].files,
    ['output/xhs-01-cover.png', 'output/xhs-02-detail.png']
  );

  const list = await libraryHandler({ action: 'list' });
  assert.equal(list.count, 1);
  assert.equal(list.works[0].missing, false, '远端文件在，不能报缺失');
  assert.match(list.works[0].thumb, /^data:image\/png;base64,/, '卡片封面应带上 data URL');
});

test('作品列表：文件被删后标出缺失，重复登记复用同一条', async () => {
  const { host, store } = remoteFs({ ...files });
  const { libraryHandler } = await loadHandlers(host);

  const first = await libraryHandler({ action: 'add', path: CARD_DIR, title: '第一次' });
  const second = await libraryHandler({ action: 'add', path: CARD_DIR, title: '改名后' });
  assert.equal(second.id, first.id);
  assert.equal(JSON.parse(store.get('data://library.json')).works.length, 1);

  store.delete(`${CARD_DIR}/output/xhs-01-cover.png`);
  const list = await libraryHandler({ action: 'list' });
  assert.equal(list.works[0].missing, true);
  assert.equal(list.works[0].thumb, null);
});

test('HTML 作品：远端路径下生成预览图要说清楚只能在本地做', async () => {
  const { host } = remoteFs({ '/srv/work/deck/index.html': '<!doctype html>' });
  const { libraryHandler } = await loadHandlers(host);

  const added = await libraryHandler({ action: 'add', path: '/srv/work/deck/index.html', skill: 'ppt' });
  assert.equal(added.kind, 'html');

  await assert.rejects(() => libraryHandler({ action: 'thumb', id: added.id }), /只能在本地模式下生成/);
});

test('HTML 作品：本地路径交给截图脚本，缺 Playwright 时报告依赖而不是路径', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guizang-thumb-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><h1>hi</h1>');

  // 这条作品指向进程能看到的真实文件，模拟本地模式
  const deck = path.join(dir, 'index.html');
  const library = { works: [{ id: 'local01', root: dir, entry: 'index.html', kind: 'html', files: ['index.html'] }] };
  const { host } = remoteFs({ 'data://library.json': JSON.stringify(library) });
  host['host.fs.stat'] = ({ path: target }) =>
    target === deck
      ? { exists: true, isDir: false, size: 26 }
      : { exists: false, isDir: false, size: 0 };
  const { libraryHandler } = await loadHandlers(host);

  await assert.rejects(
    () => libraryHandler({ action: 'thumb', id: 'local01' }),
    (error) => {
      assert.match(error.message, /Playwright/, `应提示缺套件，实际：${error.message}`);
      assert.doesNotMatch(error.message, /只能在本地模式/);
      return true;
    }
  );
});
