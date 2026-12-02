'use strict';

/**
 * 核心纯逻辑单测：状态机迁移、尺寸换算、物理、素材清单。
 *
 * 用 Node 内置 test runner；被测算子由 esbuild 打包成 CommonJS 后再 require，
 * 这样测试跑的是真实构建产物，而不是另写一份实现。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BUNDLE = path.join(__dirname, '.core-bundle.cjs');

function buildCore() {
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'));
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'core', 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: BUNDLE,
    logLevel: 'error'
  });
  return require(BUNDLE);
}

const core = buildCore();

// ---------------------------------------------------------------- 素材清单

test('catalog: 内置清单结构完整', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  assert.ok(items.length >= 100, `条目数异常: ${items.length}`);

  const names = new Set(items.map((item) => item.name));
  assert.strictEqual(names.size, items.length, '存在重名素材');

  for (const item of items) {
    assert.ok(item.file.endsWith('.webm'), `${item.name} 文件后缀异常`);
    assert.ok(!item.file.includes('..'), `${item.name} 路径逃逸`);
    assert.strictEqual(item.box.length, 4);
    assert.strictEqual(item.char.length, 3);
    assert.ok(item.char[2] > 8, `${item.name} 角色高度异常`);
  }

  const coreItems = items.filter((item) => item.core);
  assert.strictEqual(coreItems.length, 15, `核心素材应为 15 个，实际 ${coreItems.length}`);
});

test('catalog: 含文字的动画标记为不镜像', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const noMirror = items.filter((item) => item.noMirror).map((item) => item.name).sort();
  assert.deepStrictEqual(noMirror, [
    '写代码',
    '写福字',
    '吃Token',
    '收红包',
    '是啊，吃什么',
    '深度思考碎碎念'
  ].sort());
});

test('catalog: 损坏条目被安全跳过而不是抛错', () => {
  const items = core.normalizeCatalog({
    items: [
      { name: 'ok', file: 'idle/ok.webm', cat: 'idle', box: [0, 0, 640, 360], char: [320, 340, 280] },
      { name: '', file: 'bad.webm' },
      { name: 'escape', file: '../../etc/passwd' },
      { name: 'ok', file: 'dup.webm' },
      { name: 'badcat', file: 'x.webm', cat: 'nope', box: 'oops', char: [1, 2] }
    ]
  });
  assert.deepStrictEqual(items.map((item) => item.name), ['ok', 'badcat']);
  assert.strictEqual(items[1].cat, 'random');
});

test('catalog: 挑选动画会排除上一次播过的', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  for (let i = 0; i < 40; i += 1) {
    const picked = core.pickAnimation(items, { cat: 'random', exclude: '写代码', random: () => i / 40 });
    assert.ok(picked);
    assert.notStrictEqual(picked.name, '写代码');
  }
});

// ---------------------------------------------------------------- 尺寸换算

test('geometry: size 决定角色高度而不是画布宽度', () => {
  const entry = {
    name: '待机',
    file: 'idle/待机.webm',
    cat: 'idle',
    core: true,
    noMirror: false,
    box: [184, 48, 264, 292],
    char: [322, 332, 272],
    bytes: 1
  };
  const geo = core.computeGeometry({ size: 200, entry });
  // 角色视觉高度应接近 size 的九成，而不是原来按 9/16 算出的 112
  assert.ok(geo.bodyHeight >= 175 && geo.bodyHeight <= 190, `角色高度异常: ${geo.bodyHeight}`);
  assert.ok(geo.width >= 96 && geo.width <= 720, `窗口宽度越界: ${geo.width}`);
  assert.ok(geo.height >= 96 && geo.height <= 1200, `窗口高度越界: ${geo.height}`);
});

test('geometry: 尺寸随 size 单调增长且在边界内', () => {
  const entry = {
    name: 'sit',
    file: 'random/sit.webm',
    cat: 'random',
    core: false,
    noMirror: false,
    box: [196, 20, 244, 320],
    char: [320, 328, 264],
    bytes: 1
  };
  let last = 0;
  for (const size of [140, 200, 280, 320]) {
    const geo = core.computeGeometry({ size, entry });
    assert.ok(geo.bodyHeight > last, `size=${size} 高度未增长`);
    last = geo.bodyHeight;
  }
  assert.ok(core.computeGeometry({ size: 9999, entry }).width <= 720);
  assert.ok(core.computeGeometry({ size: -50, entry }).bodyHeight > 0);
});

test('geometry: 取景参数不越出源画布', () => {
  const params = core.drawParams({
    name: 'edge',
    file: 'x.webm',
    cat: 'random',
    core: false,
    noMirror: false,
    box: [600, 300, 200, 200],
    char: [320, 340, 280],
    bytes: 1
  });
  assert.ok(params.sx >= 0 && params.sy >= 0);
  assert.ok(params.sx + params.sw <= 640);
  assert.ok(params.sy + params.sh <= 360);
});

// ---------------------------------------------------------------- 物理

test('physics: 软上限保证快慢甩动仍可区分', () => {
  const a = core.softClampSpeed(2000);
  const b = core.softClampSpeed(3000);
  assert.ok(a > 0 && a < 3600);
  assert.ok(b > a, '更快的手势应得到更大的速度');
  assert.ok(b < 3600, '不得超过上限');
});

test('physics: 静止松手不产生抛掷速度', () => {
  const trail = [];
  for (let i = 0; i < 10; i += 1) trail.push({ t: i * 0.01, x: 100, y: 100 });
  const v = core.estimateReleaseVelocity(trail, 0.1);
  assert.strictEqual(v.vx, 0);
  assert.strictEqual(v.vy, 0);
});

test('physics: 快速右甩得到向右的初速', () => {
  const trail = [];
  for (let i = 0; i < 8; i += 1) trail.push({ t: i * 0.016, x: 100 + i * 40, y: 200 });
  const v = core.estimateReleaseVelocity(trail, 0.112);
  assert.ok(v.vx > 1000, `右甩初速偏低: ${v.vx}`);
  assert.ok(Math.abs(v.vy) < 1);
});

test('physics: 松手前长时间停顿视为原地放下', () => {
  const trail = [
    { t: 0, x: 0, y: 0 },
    { t: 0.02, x: 100, y: 0 },
    { t: 0.04, x: 200, y: 0 }
  ];
  const v = core.estimateReleaseVelocity(trail, 0.5);
  assert.strictEqual(v.vx, 0);
  assert.strictEqual(v.vy, 0);
});

test('physics: 抛掷会在边界反弹并在落地后停稳', () => {
  const bounds = { left: 0, top: 0, right: 300, bottom: 500 };
  let state = { x: 150, y: 100, vx: 900, vy: 0 };
  let bounced = false;
  let rest = false;
  for (let i = 0; i < 2000; i += 1) {
    const step = core.throwStep(state, 1 / 60, bounds);
    state = { x: step.x, y: step.y, vx: step.vx, vy: step.vy };
    bounced = bounced || step.bounced;
    assert.ok(state.x >= bounds.left - 0.001 && state.x <= bounds.right + 0.001, '越过水平边界');
    assert.ok(state.y >= bounds.top - 0.001 && state.y <= bounds.bottom + 0.001, '越过垂直边界');
    if (core.isAtRest(state, bounds, bounced)) {
      rest = true;
      break;
    }
  }
  assert.ok(bounced, '从未发生反弹');
  assert.ok(rest, '未能停稳');
});

// ---------------------------------------------------------------- 状态机

function run(events, now = 0) {
  let machine = { ...core.INITIAL };
  let t = now;
  for (const event of events) {
    t += 100;
    const next = core.transition(machine, event, t);
    if (next) machine = next;
  }
  return machine;
}

test('state: 启动后进入待机', () => {
  assert.strictEqual(run([{ type: 'ready' }]).phase, 'idle');
});

test('state: 睡眠时点击与工作事件都被忽略', () => {
  const machine = run([{ type: 'ready' }, { type: 'sleep' }]);
  assert.strictEqual(machine.phase, 'sleepEnter');
  assert.strictEqual(core.transition(machine, { type: 'tap' }, 500), null);
  assert.strictEqual(core.transition(machine, { type: 'toolStarted' }, 500), null);
});

test('state: 睡眠动画播完进入睡眠循环，醒来回到待机', () => {
  let machine = run([{ type: 'ready' }, { type: 'sleep' }]);
  machine = core.transition(machine, { type: 'clipEnd' }, 600);
  assert.strictEqual(machine.phase, 'sleep');
  machine = core.transition(machine, { type: 'wake' }, 700);
  assert.strictEqual(machine.phase, 'sleepExit');
  machine = core.transition(machine, { type: 'clipEnd' }, 800);
  assert.strictEqual(machine.phase, 'idle');
});

test('state: 拖拽期间冻结自动切换', () => {
  let machine = run([{ type: 'ready' }]);
  machine = core.transition(machine, { type: 'dragStart' }, 300);
  assert.strictEqual(machine.phase, 'drag');
  assert.strictEqual(machine.frozen, true);
  assert.strictEqual(core.transition(machine, { type: 'idleTick' }, 400), null);
  assert.strictEqual(core.transition(machine, { type: 'tap' }, 400), null);
  machine = core.transition(machine, { type: 'dragEnd', settled: false }, 500);
  assert.strictEqual(machine.phase, 'fly');
  machine = core.transition(machine, { type: 'land' }, 600);
  assert.strictEqual(machine.phase, 'random');
  assert.strictEqual(machine.frozen, false);
});

test('state: 工具并发计数正确回到待机', () => {
  let machine = run([{ type: 'ready' }, { type: 'runStarted' }]);
  assert.strictEqual(machine.phase, 'thinking');
  machine = core.transition(machine, { type: 'toolStarted' }, 400);
  machine = core.transition(machine, { type: 'toolStarted' }, 500);
  assert.strictEqual(machine.tools, 2);
  machine = core.transition(machine, { type: 'toolFinished' }, 600);
  machine = core.transition(machine, { type: 'toolFinished' }, 700);
  assert.strictEqual(machine.tools, 0);
  machine = core.transition(machine, { type: 'runFinished', status: 'success' }, 800);
  assert.strictEqual(machine.phase, 'success');
  machine = core.transition(machine, { type: 'clipEnd' }, 900);
  assert.strictEqual(machine.phase, 'idle');
});

test('state: 每轮运行 runId 自增，便于丢弃过期事件', () => {
  const machine = run([{ type: 'ready' }, { type: 'runStarted' }, { type: 'runFinished', status: 'success' }]);
  assert.strictEqual(machine.runId, 1);
});

test('state: 取消的一轮不显示成功动画', () => {
  const machine = run([{ type: 'ready' }, { type: 'runStarted' }, { type: 'runFinished', status: 'cancelled' }]);
  assert.strictEqual(machine.phase, 'idle');
});

test('state: 循环阶段判定与分类映射一致', () => {
  assert.strictEqual(core.isLooping('idle'), true);
  assert.strictEqual(core.isLooping('click'), false);
  assert.strictEqual(core.categoryOf('idle'), 'idle');
  assert.strictEqual(core.categoryOf('drag'), 'drag');
  assert.strictEqual(core.categoryOf('thinking'), null);
});

// ---------------------------------------------------------------- 设置迁移

test('settings: 旧版顶层字段被迁进新分组', () => {
  const settings = core.normalizeSettings({
    pet: { enabled: false, size: 200, autoStart: true },
    bubbleDurationMs: 8000,
    idleWhisper: true,
    whisperIntervalMinutes: 45,
    petName: '旧名字'
  });
  assert.strictEqual(settings.pet.enabled, false);
  assert.strictEqual(settings.bubble.durationMs, 8000);
  assert.strictEqual(settings.behavior.idleWhisper, true);
  assert.strictEqual(settings.behavior.whisperIntervalMinutes, 45);
  assert.strictEqual(settings.petName, '旧名字');
});

test('settings: 旧 size 语义映射到角色高度且落在新范围', () => {
  const legacy = core.normalizeSettings({ pet: { size: 200 } });
  assert.ok(legacy.pet.size >= core.SIZE_MIN && legacy.pet.size <= core.SIZE_MAX);
  // 旧默认 200 画布宽 -> 约 156 的角色高
  assert.ok(Math.abs(legacy.pet.size - 156) <= 2, `映射结果异常: ${legacy.pet.size}`);
});

test('settings: 越界与错误类型回落到默认值', () => {
  const settings = core.normalizeSettings({
    pet: { size: 'huge', snap: 'yes' },
    bubble: { durationMs: 999999, maxQueued: 99 },
    behavior: { idleMinMs: 50000, idleMaxMs: 1000 },
    throwPower: 9
  });
  assert.strictEqual(settings.pet.size, core.DEFAULT_SETTINGS.pet.size);
  assert.strictEqual(settings.pet.snap, core.DEFAULT_SETTINGS.pet.snap);
  assert.strictEqual(settings.bubble.durationMs, 30000);
  assert.strictEqual(settings.bubble.maxQueued, 8);
  assert.strictEqual(settings.throwPower, 2);
  assert.ok(settings.behavior.idleMaxMs >= settings.behavior.idleMinMs, '上下限顺序未纠正');
});

test('settings: 空输入得到完整结构且字段齐全', () => {
  const settings = core.normalizeSettings(null);
  // 缺少 pet.snap 会被判为旧格式，size 走迁移折算；其余字段应与默认一致。
  assert.deepStrictEqual(
    { ...settings, pet: { ...settings.pet, size: core.DEFAULT_SETTINGS.pet.size } },
    core.DEFAULT_SETTINGS
  );
});

test('settings: 新格式直接采用 size 不折算', () => {
  const settings = core.normalizeSettings({ pet: { size: 200, snap: false } });
  assert.strictEqual(settings.pet.size, 200);
  assert.strictEqual(settings.pet.snap, false);
});

test('settings: 禁用动画列表去重并限制长度', () => {
  const list = new Array(500).fill('写代码');
  const settings = core.normalizeSettings({ behavior: { disabledAnimations: list } });
  assert.deepStrictEqual(settings.behavior.disabledAnimations, ['写代码']);
});

// ------------------------------------------------- 素材包命名（Release 资产名）

test('catalog: 非核心素材都有可发布的 ASCII 资产名', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const pending = items.filter((item) => !item.core);
  assert.ok(pending.length > 0, '没有需要下载的素材');

  const seen = new Set();
  for (const item of pending) {
    // Release 资产名不能含中文：实测会被 GitHub 截断成 default.webm
    assert.match(item.asset, /^[a-z]+-\d{3}\.webm$/, `${item.name} 的资产名不是 ASCII：${item.asset}`);
    assert.ok(!seen.has(item.asset), `资产名重复：${item.asset}`);
    seen.add(item.asset);
  }
});

test('catalog: 核心素材不必有独立资产名但也有映射', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  for (const item of items) {
    assert.ok(typeof item.asset === 'string' && item.asset.endsWith('.webm'), `${item.name} 缺少资产名`);
  }
});
