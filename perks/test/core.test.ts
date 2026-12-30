import {
  badgeText,
  computeTime,
  formatBeijing,
  formatRemaining,
  normalizeManifest,
  parseManifestText
} from '../src/core/model';
import { normalizeSettings, pullManifest, readCache, shouldRefresh, REFRESH_INTERVAL_MS } from '../src/core/store';
import {
  loadMirrorBases,
  manifestCandidates,
  parseMirrors,
  RAW_MANIFEST,
  STATIC_MIRRORS
} from '../src/core/mirrors';
import { planProviderSync, sanitizeModelName, syncTargetOf } from '../src/core/sync';
import { diffNewPerks, readNotifiedIds, writeNotifiedIds } from '../src/core/notify';
import type { PerkCache, PerkItem } from '../src/core/types';
import { importToProvider, loadInitialState } from '../src/pages/bridge';

let failed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) return;
  failed++;
  console.error(`FAIL: ${name}${detail ? ' - ' + detail : ''}`);
}
function eq(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

// ---- 时间与倒计时 ----
const expire = Date.parse('2026-12-22T02:00:00+08:00');

{
  const now = Date.parse('2026-12-20T12:00:00+08:00');
  const t = computeTime({ expireAt: '2026-12-22T02:00:00+08:00', urgentHours: 24 }, now);
  eq('两天前状态 active', t.status, 'active');
  eq('两天前 urgent=false', t.urgent, false);
  eq('北京时间格式化明晨', formatBeijing(expire, true), '2026-12-22 02:00');
}

{
  const now = Date.parse('2026-12-21T12:00:00+08:00');
  const t = computeTime({ expireAt: '2026-12-22T02:00:00+08:00', urgentHours: 24 }, now);
  eq('24h 内状态 urgent', t.status, 'urgent');
  eq('24h 内徽标是今日/明日截止', badgeText(t, now), '明日 02:00 截止');
}

{
  const now = Date.parse('2026-12-22T00:30:00+08:00');
  const t = computeTime({ expireAt: '2026-12-22T02:00:00+08:00', urgentHours: 24 }, now);
  eq('当天徽标是今日截止', badgeText(t, now), '今日 02:00 截止');
}

{
  const now = Date.parse('2026-12-22T02:00:01+08:00');
  const t = computeTime({ expireAt: '2026-12-22T02:00:00+08:00', urgentHours: 24 }, now);
  eq('到期后状态 expired', t.status, 'expired');
  eq('到期后徽标', badgeText(t, now), '已结束');
}

{
  const t = computeTime({ urgentHours: 24 }, Date.now());
  eq('无截止时间状态 unknown', t.status, 'unknown');
  eq('无截止时间徽标', badgeText(t, Date.now()), '长期');
}

{
  eq('剩余 1 天 1 小时', formatRemaining(25 * 3600 * 1000), '1 天 1 小时');
  eq('剩余 2 小时 5 分', formatRemaining(2 * 3600 * 1000 + 5 * 60 * 1000), '2 小时 5 分');
  eq('剩余 30 分钟', formatRemaining(30 * 60 * 1000), '30 分钟');
  eq('已过期剩余为空', formatRemaining(0), '');
}

// 设备时区无关：用 UTC 时间戳算出来的状态不依赖本地偏移
{
  const t = computeTime({ expireAt: '2027-01-02T00:00:00+08:00', urgentHours: 24 }, Date.parse('2027-01-01T07:00:00Z'));
  eq('哈基米截止前 9 小时为 urgent', t.status, 'urgent');
  eq('哈基米剩余 9 小时', formatRemaining(t.remainingMs), '9 小时');
}

// ---- 清单规范化 ----
{
  const raw = {
    schema: 1,
    updatedAt: '2026-12-20T20:00:00+08:00',
    items: [
      {
        id: 'a',
        kind: 'api',
        title: 'A',
        models: ['m1', 'm1', ' m2 ', '', 'x'.repeat(300)],
        links: [{ label: 'bad', url: 'javascript:alert(1)' }, { label: 'ok', url: 'https://example.com' }],
        steps: ['s1'],
        providerId: 'freehub',
        importable: true,
        apiKey: 'key-1'
      },
      { id: 'a', kind: 'web', title: '重复 id' },
      { id: 'b', kind: 'unknown', title: '', summary: 'x' },
      { id: 'c', kind: 'weird', title: 'C', modelGroups: [{ name: 'Chat', models: ['m1', 'm2'] }, { name: 'Empty', models: [] }] }
    ]
  };
  const result = normalizeManifest(raw);
  check('清单解析成功', !!result.manifest, result.error);
  const items = result.manifest!.items;
  eq('丢弃重复 id 与无标题项', items.map((i) => i.id), ['a', 'c']);
  eq('模型去重去空并截断 200', items[0].models.length, 3);
  eq('模型截断后长度', items[0].models[2].length, 200);
  eq('非法链接被丢弃', items[0].links.map((l) => l.url), ['https://example.com']);
  eq('未知 kind 回退 web', items[1].kind, 'web');
  eq('空模型分组被丢弃', items[1].modelGroups.length, 1);
  eq('分组展开为扁平模型', items[1].models, ['m1', 'm2']);
  eq('默认 urgentHours 24', items[0].urgentHours, 24);
  eq('api 类 importable 保留', items[0].importable, true);
}

{
  const bad = parseManifestText('{not json');
  check('非法 JSON 报错', bad.manifest === null && bad.error.includes('JSON'));
  const wrong = normalizeManifest({ schema: 2, items: [] });
  check('schema 不支持报错', wrong.manifest === null && wrong.error.includes('schema'));
  const noItems = normalizeManifest({ schema: 1 });
  check('缺少 items 报错', noItems.manifest === null && noItems.error.includes('items'));
}

// ---- 排序规则：过期项由页面按 computeTime 分拣 ----
{
  const now = Date.parse('2026-12-20T12:00:00+08:00');
  const items = normalizeManifest({
    schema: 1,
    items: [
      { id: 'expired', title: 'E', expireAt: '2026-12-19T00:00:00+08:00' },
      { id: 'live', title: 'L', expireAt: '2026-12-22T02:00:00+08:00' },
      { id: 'forever', title: 'F' }
    ]
  }).manifest!.items;
  const expired = items.filter((i) => computeTime(i, now).status === 'expired').map((i) => i.id);
  eq('过期项被分拣出来', expired, ['expired']);
}

// ---- 设置与刷新间隔 ----
{
  eq('设置默认未同步', normalizeSettings({}).lastSyncOk, false);
  eq('设置读取上次同步时间', normalizeSettings({ lastSyncOk: true, lastSyncAt: 123 }).lastSyncAt, 123);
  const cache: PerkCache = {
    manifest: { schema: 1, updatedAt: '', items: [] },
    fetchedAt: 1000,
    source: 'x'
  };
  eq('无缓存时刷新', shouldRefresh(null, 1), true);
  eq('缓存新鲜时不刷新', shouldRefresh(cache, 1000 + REFRESH_INTERVAL_MS - 1), false);
  eq('超过间隔刷新', shouldRefresh(cache, 1000 + REFRESH_INTERVAL_MS), true);
}

// ---- 镜像优选 ----
{
  const parsed = parseMirrors({
    mirrors: [
      { key: 'slow', base: 'https://slow.example/', speed: 1, latency: 300, status: 'ok' },
      { key: 'fast', base: 'https://fast.example/', speed: 30, latency: 100, status: 'ok' },
      { key: 'dead', base: 'https://dead.example/', speed: 99, latency: 10, status: 'fail' },
      { key: 'http', base: 'http://insecure.example/', speed: 99, latency: 10, status: 'ok' }
    ]
  });
  eq('镜像按速度降序且过滤失败/非 https', parsed.map((m) => m.key), ['fast', 'slow']);
  eq('base 补齐尾部斜杠', parsed[0].base, 'https://fast.example/');
  check('空输入返回空数组', parseMirrors(null).length === 0 && parseMirrors({}).length === 0);
}
{
  const list = manifestCandidates(['https://fast.example/'], 12345);
  eq('候选第一个是原始 raw', list[0], RAW_MANIFEST + '?t=12345');
  eq('候选第二个是优选镜像', list[1], 'https://fast.example/' + RAW_MANIFEST + '?t=12345');
  check('候选包含静态回退', STATIC_MIRRORS.every((base) => list.includes(base + RAW_MANIFEST + '?t=12345')));
  eq('候选去重', new Set(list).size, list.length);
  check('候选带缓存破坏参数', list.every((u) => u.endsWith('?t=12345')));
}
(async () => {
  const parsedBody = JSON.stringify({ mirrors: [{ key: 'fast', base: 'https://fast.example/', speed: 9, latency: 1, status: 'ok' }] });
  const httpOk = {
    request: async () => ({ status: 200, headers: {}, body: parsedBody })
  };
  eq('拉镜像列表成功取前几名', await loadMirrorBases(httpOk), ['https://fast.example/']);
  const httpFail = {
    request: async () => { throw new Error('network down'); }
  };
  eq('镜像列表失败返回空数组', await loadMirrorBases(httpFail), []);
})();

// ---- 远程拉取 ----
(async () => {
  const writes: Record<string, string> = {};
  const fsLike = {
    read: async (path: string) => {
      if (!(path in writes)) throw new Error('ENOENT');
      return { content: writes[path] };
    },
    write: async (path: string, content: string) => {
      writes[path] = content;
    }
  };
  const goodManifest = JSON.stringify({
    schema: 1,
    updatedAt: '2026-12-20T20:00:00+08:00',
    items: [{ id: 'x', kind: 'web', title: '测试福利', expireAt: '2026-12-22T02:00:00+08:00' }]
  });
  const calls: string[] = [];
  let failFirst = false;
  const httpLike = {
    request: async (options: { url: string }) => {
      calls.push(options.url);
      if (failFirst && options.url === RAW_MANIFEST) return { status: 502, headers: {}, body: '' };
      return { status: 200, headers: {}, body: goodManifest };
    }
  };
  const result = await pullManifest({ http: httpLike, fs: fsLike, now: () => 12345 }, [RAW_MANIFEST]);
  eq('远程拉取成功写入缓存', JSON.parse(writes['data://cache.json']).fetchedAt, 12345);
  eq('远程拉取返回条目数', result.cache.manifest.items.length, 1);
  eq('远程拉取使用地址', calls[0], RAW_MANIFEST);

  const cached = await readCache(fsLike);
  eq('读取缓存条目数', cached?.manifest.items.length, 1);

  // 非 2xx 视为失败
  let rejected = false;
  try {
    await pullManifest({ http: { request: async () => ({ status: 404, headers: {}, body: 'no' }) }, fs: fsLike }, [RAW_MANIFEST]);
  } catch {
    rejected = true;
  }
  check('非 2xx 抛错', rejected);

  // 非法清单视为失败且不覆盖旧缓存
  rejected = false;
  try {
    await pullManifest({ http: { request: async () => ({ status: 200, headers: {}, body: '{"schema":9}' }) }, fs: fsLike }, [RAW_MANIFEST]);
  } catch {
    rejected = true;
  }
  check('非法清单抛错', rejected);
  eq('失败后旧缓存未被覆盖', JSON.parse(writes['data://cache.json']).manifest.items.length, 1);

  const fixture = JSON.parse(goodManifest);
  const pull = (body: string, wait = Promise.resolve()) => pullManifest({
    fs: fsLike, now: () => 12345,
    http: { request: async () => { await wait; return { status: 200, headers: {}, body }; } }
  }, RAW_MANIFEST);
  for (const data of [{ ...fixture, updatedAt: undefined }, { ...fixture, items: [{}] }]) {
    const saved = writes['data://cache.json'];
    check('缺日期或没有有效条目不写缓存', await pull(JSON.stringify(data)).then(() => false, () => true));
    eq('仍保留先前缓存', writes['data://cache.json'], saved);
  }
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const slow = pull(goodManifest, blocked);
  const newer = JSON.stringify({ ...fixture, updatedAt: '2026-12-21T12:00:00Z' });
  await pull(newer);
  release();
  await slow;
  eq('较慢旧请求不能覆盖新缓存', (await readCache(fsLike))?.manifest.updatedAt, '2026-12-21T12:00:00Z');
  let deleted = false;
  Object.assign(globalThis, { aicode: {
    fs: fsLike,
    secrets: { get: async () => ({ value: JSON.stringify({ freehub: ['old'] }) }) },
    providers: {
      listModels: async () => ({ models: ['old'] }),
      addModel: async () => ({ models: ['old', 'new'] }),
      setApiKey: async () => ({ hasKey: false }),
      deleteModel: async () => { deleted = true; }
    }
  } });
  const first = await loadInitialState();
  check('过期缓存首屏直接可用且后台刷新', first.source === 'cache' && first.needsRefresh);
  const api = { kind: 'api', importable: true, providerId: 'freehub', models: ['new'], apiKey: 'fixture' } as PerkItem;
  const unconfirmed = await importToProvider(api, 'freehub');
  check('写入未确认不能报成功或清理旧模型', !unconfirmed.ok && !deleted && unconfirmed.message.includes('确认'));
  writes['data://cache.json'] = JSON.stringify(result.cache);

  // 候选回退：第一个失败换第二个
  failFirst = true;
  const calls2: string[] = [];
  const result2 = await pullManifest(
    {
      http: {
        request: async (options: { url: string }) => {
          calls2.push(options.url);
          if (options.url === RAW_MANIFEST) return { status: 502, headers: {}, body: '' };
          return { status: 200, headers: {}, body: goodManifest };
        }
      },
      fs: fsLike
    },
    [RAW_MANIFEST, 'https://gh-proxy.com/mirror']
  );
  eq('候选回退成功', result2.usedUrl, 'https://gh-proxy.com/mirror');
  eq('候选回退尝试了两次', calls2.length, 2);

  // 镜像返回旧清单（updatedAt 早于缓存）时拒绝采用，继续试下一个候选
  {
    const staleBody = JSON.stringify({
      schema: 1,
      updatedAt: '2026-12-19T20:00:00+08:00',
      items: [{ id: 'old', kind: 'web', title: '旧条目' }]
    });
    const freshBody = JSON.stringify({
      schema: 1,
      updatedAt: '2026-12-21T20:00:00+08:00',
      items: [{ id: 'fresh', kind: 'web', title: '新条目' }]
    });
    // 先写一份 updatedAt 较新的缓存，模拟设备上已有较新清单
    writes['data://cache.json'] = JSON.stringify({
      manifest: { schema: 1, updatedAt: '2026-12-21T00:00:00+08:00', items: [{ id: 'cached', kind: 'web', title: '缓存条目' }] },
      fetchedAt: 1000,
      source: 'cache'
    });
    const tried: string[] = [];
    const out = await pullManifest(
      {
        http: {
          request: async (options: { url: string }) => {
            tried.push(options.url);
            if (options.url.includes('stale.example')) return { status: 200, headers: {}, body: staleBody };
            return { status: 200, headers: {}, body: freshBody };
          }
        },
        fs: fsLike,
        now: () => 2000
      },
      ['https://stale.example/x', 'https://fresh.example/x']
    );
    eq('旧清单被跳过，采用新清单', out.cache.manifest.items[0].id, 'fresh');
    check('旧清单被尝试后继续下一个候选', tried.length === 2);
    eq('缓存更新为新清单', JSON.parse(writes['data://cache.json']).manifest.items[0].id, 'fresh');

    // 全部候选都只有旧清单时抛错并保留原缓存
    let staleRejected = false;
    try {
      await pullManifest(
        {
          http: { request: async () => ({ status: 200, headers: {}, body: staleBody }) },
          fs: fsLike,
          now: () => 3000
        },
        ['https://stale.example/x']
      );
    } catch {
      staleRejected = true;
    }
    check('全部是旧清单时抛错', staleRejected);
    eq('旧清单不覆盖新缓存', JSON.parse(writes['data://cache.json']).manifest.items[0].id, 'fresh');
  }

  // 第一个镜像返回与缓存同版本的旧内容（updatedAt 相同）时，继续找后面更新的镜像
  {
    const sameVersionBody = JSON.stringify({
      schema: 1,
      updatedAt: '2026-12-21T16:50:00+08:00',
      items: [{ id: 'same', kind: 'web', title: '同版本旧内容' }]
    });
    const newerBody = JSON.stringify({
      schema: 1,
      updatedAt: '2026-12-21T17:00:00+08:00',
      items: [{ id: 'newer', kind: 'web', title: '更新内容' }]
    });
    writes['data://cache.json'] = JSON.stringify({
      manifest: { schema: 1, updatedAt: '2026-12-21T16:50:00+08:00', items: [{ id: 'same', kind: 'web', title: '同版本旧内容' }] },
      fetchedAt: 1000,
      source: 'cache'
    });
    const triedSame: string[] = [];
    const out = await pullManifest(
      {
        http: {
          request: async (options: { url: string }) => {
            triedSame.push(options.url);
            if (options.url.includes('mirror-a')) return { status: 200, headers: {}, body: sameVersionBody };
            return { status: 200, headers: {}, body: newerBody };
          }
        },
        fs: fsLike,
        now: () => 4000
      },
      ['https://mirror-a.example/x', 'https://mirror-b.example/x']
    );
    check('同版本旧镜像被尝试后继续下一个', triedSame.length === 2);
    eq('最终采用更新版本', out.cache.manifest.items[0].id, 'newer');
    eq('采用更新版本的地址', out.usedUrl, 'https://mirror-b.example/x');
  }

  // ---- 同步计划 ----
  {
    const plan = planProviderSync({
      providerId: 'freehub',
      models: ['a', 'b', ' c ', 'b', ''],
      apiKey: '  key  ',
      previous: ['b', 'old']
    });
    eq('同步计划添加模型', plan.add, ['a', 'b', 'c']);
    eq('同步计划清理旧模型', plan.remove, ['old']);
    eq('同步计划 Key 去空白', plan.key, 'key');
    eq('模型名去换行', sanitizeModelName(' a\nb\t'), 'ab');
  }
  {
    const item: PerkItem = {
      id: 'api1',
      kind: 'api',
      title: 'A',
      vendor: '',
      summary: '',
      urgentHours: 24,
      modelGroups: [],
      models: ['m'],
      steps: [],
      links: [],
      providerId: 'freehub',
      apiKey: 'k',
      importable: true
    };
    const target = syncTargetOf(item, ['old']);
    check('可导入条目得到同步目标', !!target && target.providerId === 'freehub' && target.previous[0] === 'old');
    check('非 api 条目不同步', syncTargetOf({ ...item, kind: 'web' }) === null);
    check('未标记 importable 不同步', syncTargetOf({ ...item, importable: false }) === null);
  }
  {
    const many = Array.from({ length: 510 }, (_, i) => `m${i}`);
    const plan = planProviderSync({ providerId: 'freehub', models: many, previous: [] });
    eq('超 499 截断', plan.add.length, 499);
    eq('跳过数量', plan.skipped.length, 11);
  }
  // ---- 新增福利去重 ----
  {
    const manifest = {
      schema: 1 as const,
      updatedAt: '',
      items: [
        { id: 'a', kind: 'web' as const, title: '旧福利', vendor: '', summary: '', urgentHours: 24, modelGroups: [], models: [], steps: [], links: [], importable: false },
        { id: 'new', kind: 'web' as const, title: '新福利', vendor: '', summary: '', urgentHours: 24, modelGroups: [], models: [], steps: [], links: [], importable: false }
      ]
    };
    // 首次同步（没有任何历史）：不算新增
    const first = diffNewPerks(manifest, [], []);
    eq('首次同步不提醒', first.titles, []);
    eq('首次同步记下全部 id', first.ids.slice().sort(), ['a', 'new']);
    // 之前有 a，现在多了 new → 提醒 new
    const second = diffNewPerks(manifest, ['a'], ['a']);
    eq('新增一条提醒标题', second.titles, ['新福利']);
    eq('新增后记下 new', second.ids.includes('new'), true);
    // 再跑一次：new 已在 notified 里 → 不再提醒
    const third = diffNewPerks(manifest, ['a'], ['a', 'new']);
    eq('已提醒过不再提醒', third.titles, []);
    // 老缓存丢了（previousIds 空），但 notified 里有 → 仍不提醒
    const fourth = diffNewPerks(manifest, [], ['a', 'new']);
    eq('缓存清掉也不重复提醒', fourth.titles, []);
    // notified 里有 a 但没有 new（比如页面没跑过）：提醒 new
    const fifth = diffNewPerks(manifest, ['a'], ['a']);
    eq('未提醒过的新福利照样提醒', fifth.titles, ['新福利']);
  }
  await (async () => {
    const store: Record<string, string> = {};
    const fs = {
      read: async (path: string) => {
        if (!(path in store)) throw new Error('ENOENT');
        return { content: store[path] };
      },
      write: async (path: string, content: string) => { store[path] = content; }
    };
    eq('空文件读出空数组', await readNotifiedIds(fs), []);
    await writeNotifiedIds(fs, ['a', 'b', 'a']);
    eq('写出去重', await readNotifiedIds(fs), ['a', 'b']);
    eq('写到默认路径', Object.keys(store), ['data://notified.json']);
  })();

  if (failed > 0) {
    console.error(`核心逻辑测试失败 ${failed} 项`);
    process.exit(1);
  }
  console.log('核心逻辑测试通过');
})();
