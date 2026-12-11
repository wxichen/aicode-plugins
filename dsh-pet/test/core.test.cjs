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

test('settings: 旧 size 语义映射到新范围', () => {
  const legacy = core.normalizeSettings({ pet: { size: 200 } });
  assert.ok(legacy.pet.size >= core.SIZE_MIN && legacy.pet.size <= core.SIZE_MAX);
  // 旧默认 200 画布宽按 0.78 折算 → 156，再夹到新上限 100
  assert.strictEqual(legacy.pet.size, core.SIZE_MAX);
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
  const settings = core.normalizeSettings({ pet: { size: 64, snap: false } });
  assert.strictEqual(settings.pet.size, 64);
  assert.strictEqual(settings.pet.snap, false);
  assert.strictEqual(core.SIZE_MIN, 20);
  assert.strictEqual(core.SIZE_MAX, 100);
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

// ------------------------------------------------- 回归：本次修复的五个问题

test('regression: 飞行中可重新按住拖动，不会永久卡死', () => {
  let machine = run([{ type: 'ready' }]);
  machine = core.transition(machine, { type: 'dragStart' }, 200);
  machine = core.transition(machine, { type: 'dragEnd', settled: false }, 300);
  assert.strictEqual(machine.phase, 'fly', '未进入飞行');

  // 关键：飞行中按住必须能回到 drag，否则一次异常落地就再也拖不动
  const caught = core.transition(machine, { type: 'dragStart' }, 400);
  assert.ok(caught, '飞行中无法重新拖拽');
  assert.strictEqual(caught.phase, 'drag');
  assert.strictEqual(caught.frozen, true);
});

test('regression: 落空后仍能继续播放入场动画', () => {
  let machine = run([{ type: 'ready' }]);
  machine = core.transition(machine, { type: 'dragStart' }, 100);
  machine = core.transition(machine, { type: 'dragEnd', settled: false }, 200);
  const landed = core.transition(machine, { type: 'land' }, 300);
  assert.strictEqual(landed.phase, 'random');
  assert.strictEqual(landed.frozen, false);
});

test('regression: 尺寸下限允许更小的桌宠', () => {
  assert.ok(core.SIZE_MIN <= 64, `下限仍偏大: ${core.SIZE_MIN}`);
  const tiny = core.computeGeometry({ size: core.SIZE_MIN });
  // 宿主浮层最小 48dp
  assert.ok(tiny.width >= 48 && tiny.height >= 48, '窗口尺寸越界');
  // 窗口保留 120dp 最小宽度给气泡，角色本身仍可很小
  assert.ok(tiny.width >= 48 && tiny.width <= 130, `最小窗口尺寸异常: ${tiny.width}`);
});

test('regression: 角色按设置的 size 绘制，不随画布尺寸放大', () => {
  const entry = {
    name: '待机', file: 'idle/待机.webm', asset: 'idle-001.webm', cat: 'idle',
    core: true, noMirror: false, box: [184, 48, 264, 292], char: [322, 332, 272], ms: 1, bytes: 1
  };
  // 画布足够大时，角色本体高应严格等于 size（按裁剪框/本体比例折算）
  for (const [w, h] of [[400, 500], [600, 700], [960, 900]]) {
    const rect = core.paintRect(entry, w, h, 128, 2);
    const body = rect.dh * (272 / 292);
    assert.ok(Math.abs(body - 128) < 3, `画布 ${w}x${h} 时角色本体高 ${body.toFixed(1)}，应接近 128`);
  }
});

test('regression: 角色脚底贴近画布底部', () => {
  const entry = {
    name: '待机', file: 'idle/待机.webm', asset: 'idle-001.webm', cat: 'idle',
    core: true, noMirror: false, box: [184, 48, 264, 292], char: [322, 332, 272], ms: 1, bytes: 1
  };
  const H = 300;
  const rect = core.paintRect(entry, 240, H, 128, 2);
  const scale = rect.dh / rect.sh;
  // 对齐基准是角色脚底（char[1]），不是裁剪框底边
  const footY = rect.dy + (entry.char[1] - rect.sy) * scale;
  assert.ok(footY <= H + 1, `脚底超出画布: ${footY}`);
  assert.ok(footY >= H - 10, `脚底未贴近底部: ${footY}`);
});

test('regression: 窗口尺寸与当前动画无关（不会随切动作变大变小）', () => {
  const idle = {
    name: '待机', file: 'idle/待机.webm', asset: 'idle-001.webm', cat: 'idle',
    core: true, noMirror: false, box: [184, 48, 264, 292], char: [322, 332, 272], ms: 1, bytes: 1
  };
  const wide = {
    name: '挥手', file: 'click/挥手.webm', asset: 'click-001.webm', cat: 'click',
    core: true, noMirror: false, box: [120, 8, 400, 340], char: [322, 332, 272], ms: 1, bytes: 1
  };
  const a = core.computeGeometry({ size: 200, entry: idle });
  const b = core.computeGeometry({ size: 200, entry: wide });
  const c = core.computeGeometry({ size: 200, entry: null });

  // 三段动画的可见范围差很多，但窗口必须一模一样
  assert.strictEqual(a.width, b.width, `窗口宽度随动画变化: ${a.width} vs ${b.width}`);
  assert.strictEqual(a.height, b.height, `窗口高度随动画变化: ${a.height} vs ${b.height}`);
  assert.strictEqual(a.width, c.width, '有无动画信息时窗口不一致');
  assert.strictEqual(a.height, c.height, '有无动画信息时窗口不一致');
});

test('regression: 窗口尺寸随 size 单调增长', () => {
  let lastW = 0;
  let lastH = 0;
  for (const size of [64, 96, 140, 200, 280, 360]) {
    const g = core.computeGeometry({ size });
    assert.ok(g.height >= lastH, `高度未随 size 增长: ${size}`);
    assert.ok(g.width >= lastW, `宽度未随 size 增长: ${size}`);
    lastH = g.height;
    lastW = g.width;
  }
});

// ------------------------------------------------- 本轮：尺寸范围与不裁剪

test('regression: 尺寸范围收紧，最小值更低', () => {
  assert.ok(core.SIZE_MIN <= 40, `最小值仍偏大: ${core.SIZE_MIN}`);
  assert.ok(core.SIZE_MAX <= 320, `最大值仍偏大: ${core.SIZE_MAX}`);
  assert.ok(core.normalizeSettings({ pet: { size: 5, snap: true } }).pet.size === core.SIZE_MIN);
  assert.ok(core.normalizeSettings({ pet: { size: 9999, snap: true } }).pet.size === core.SIZE_MAX);
});

test('regression: 连续点击都能触发动效，且能回到待机', () => {
  let machine = run([{ type: 'ready' }]);
  for (let i = 0; i < 5; i += 1) {
    const tapped = core.transition(machine, { type: 'tap' }, 100 + i * 50);
    assert.ok(tapped, `第 ${i + 1} 次点击被忽略`);
    assert.strictEqual(tapped.phase, 'click');
    // 播完回到待机，下一次点击才有效
    const ended = core.transition(tapped, { type: 'clipEnd' }, 200 + i * 50);
    assert.strictEqual(ended.phase, 'idle');
    machine = ended;
  }
});

test('regression: 气泡显示时窗口至少容纳气泡宽度', () => {
  const entry = {
    name: '待机', file: 'idle/待机.webm', asset: 'idle-001.webm', cat: 'idle',
    core: true, noMirror: false, box: [184, 48, 264, 292], char: [322, 332, 272], ms: 1, bytes: 1
  };
  // size 很小时内容很窄，但有气泡时必须保证窗口够宽，否则气泡左右被裁
  const narrow = core.tightWindow(entry, { size: 40 });
  const wide = core.tightWindow(entry, { size: 40, minWidth: 240 });
  assert.ok(narrow.width < 120, `无气泡时窗口应贴合内容: ${narrow.width}`);
  assert.ok(wide.width >= 240, `有气泡时窗口未放宽: ${wide.width}`);
  assert.ok(wide.width <= 720, '窗口超过上限');
});

test('regression: 按下即可进入拖拽姿态（不等宿主 dragStart）', () => {
  let machine = run([{ type: 'ready' }]);
  const lifted = core.transition(machine, { type: 'dragStart' }, 100);
  assert.ok(lifted, '按下时无法进入拖拽');
  assert.strictEqual(lifted.phase, 'drag');
  assert.strictEqual(lifted.frozen, true);

  // 长按后原地松手（只回 dragEnd）也要复位
  const released = core.transition(lifted, { type: 'dragEnd', settled: true }, 900);
  assert.strictEqual(released.phase, 'idle');
  assert.strictEqual(released.frozen, false);
});

test('regression: 绘制循环不得依赖 requestAnimationFrame', () => {
  // 实测本 WebView 里 rAF 可能长时间不回调（900ms 内 0 帧），
  // 用它驱动绘制会让动作切换延迟约 1 秒。
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const loop = src.slice(src.indexOf('function startFrameLoop'));
  const body = loop.slice(0, loop.indexOf('\n}') + 2);
  assert.ok(body.includes('setInterval'), '绘制循环应使用 setInterval');
  assert.ok(!body.includes('requestAnimationFrame'), '绘制循环不应使用 requestAnimationFrame');
});

test('regression: 绘图上下文无条件初始化', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const paint = src.slice(src.indexOf('function paint('));
  const head = paint.slice(0, paint.indexOf('clearRect'));
  // ctx2d 只在尺寸变化时赋值会导致首次渲染永久空白
  assert.ok(head.includes("canvas.getContext('2d')"), 'paint 里应能自愈获取上下文');
});

test('regression: 切换动作不得触发窗口 resize', () => {
  // resize 是宿主 IPC + 窗口重排，每切一次动作都调会造成明显卡顿。
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const fn = src.slice(src.indexOf('async function playPhase'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(!body.includes('layout()'), 'playPhase 不应调用 layout（会触发 resize）');
  assert.ok(body.includes('scheduleIdle'), 'playPhase 应只安排空闲计时');
});

test('regression: 窗口按最宽动作预留，切动作无需改尺寸', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const size = 96;
  // 所有动作的窗口需求：取最大值后，任意动作都应装得下
  let maxW = 0, maxH = 0;
  for (const entry of items) {
    const win = core.tightWindow(entry, { size });
    maxW = Math.max(maxW, win.width);
    maxH = Math.max(maxH, win.height);
  }
  for (const entry of items) {
    const win = core.tightWindow(entry, { size });
    assert.ok(win.width <= maxW, `${entry.name} 宽度超出预留`);
    assert.ok(win.height <= maxH, `${entry.name} 高度超出预留`);
    // 且不能被裁
    const rect = core.paintRect(entry, maxW * 2, maxH * 2, size * 2, 2);
    assert.ok(rect.dw <= maxW * 2 + 1.5, `${entry.name} 在预留窗口里被裁剪`);
  }
});

test('regression: 气泡宽度跟随角色本体，不铺满窗口', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const bubble = src.slice(src.indexOf('.bubble {'));
  const block = bubble.slice(0, bubble.indexOf('\n}'));
  assert.ok(block.includes('var(--bubble-w'), '气泡宽度应由 --bubble-w 决定');
  assert.ok(!/left:\s*0;/.test(block) || !/right:\s*0;/.test(block), '气泡不应左右贴满窗口');
});

test('regression: 角色大小只由 size 决定，不随动作与窗口变化', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);

  for (const size of [64, 96, 200]) {
    const dpr = 2;
    const bodies = [];
    for (const entry of items) {
      const win = core.tightWindow(entry, { size });
      const rect = core.paintRect(entry, win.width * dpr, win.height * dpr, size * dpr, 2);
      bodies.push((rect.dh / rect.sh) * entry.char[2]);
    }
    const min = Math.min(...bodies);
    const max = Math.max(...bodies);
    assert.ok(Math.abs(min - size * dpr) < 2, `size=${size} 角色最小高 ${min.toFixed(0)}，应≈${size * dpr}`);
    assert.ok(Math.abs(max - size * dpr) < 2, `size=${size} 角色最大高 ${max.toFixed(0)}，应≈${size * dpr}`);
  }
});

test('regression: 所有动作的角色位置对齐，切换不位移', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const size = 96, dpr = 2;

  // 统一画布（取所有动作的最大需求），测纯对齐性
  let W = 0, H = 0;
  for (const entry of items) {
    const win = core.tightWindow(entry, { size });
    W = Math.max(W, win.width);
    H = Math.max(H, win.height);
  }
  const centers = [];
  const feet = [];
  for (const entry of items) {
    const r = core.paintRect(entry, W * dpr, H * dpr, size * dpr, 2);
    const scale = r.dh / r.sh;
    centers.push(r.dx + (entry.char[0] - r.sx) * scale);
    feet.push(r.dy + (entry.char[1] - r.sy) * scale);
  }
  assert.ok(Math.max(...centers) - Math.min(...centers) <= 3, '角色横向未对齐');
  assert.ok(Math.max(...feet) - Math.min(...feet) <= 3, '角色纵向未对齐');
});

test('settings: 显示面积默认 100%，下限可到 0', () => {
  assert.strictEqual(core.DEFAULT_SETTINGS.pet.areaPercent, 100);
  assert.strictEqual(core.normalizeSettings({ pet: { areaPercent: -5, snap: true } }).pet.areaPercent, 0);
  assert.strictEqual(core.normalizeSettings({ pet: { areaPercent: 999, snap: true } }).pet.areaPercent, 100);
  assert.strictEqual(core.DEFAULT_SETTINGS.pet.showAreaOutline, false);
});

test('settings: 角色大小范围 20-100dp', () => {
  assert.strictEqual(core.SIZE_MIN, 20);
  assert.strictEqual(core.SIZE_MAX, 100);
});

test('regression: 调整显示面积时角色等比缩放，不向上偏移', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const GAP = core.BOTTOM_GAP_DP;
  const size = 96;
  const dpr = 2;
  const entry = items.find((i) => i.cat === 'idle');

  let maxW = 0;
  let maxH = 0;
  for (const e of items) {
    const sc = size / e.char[2];
    maxW = Math.max(maxW, e.box[2] * sc + Math.abs((e.box[0] + e.box[2] / 2 - e.char[0]) * sc) * 2);
    maxH = Math.max(maxH, Math.max((e.char[1] - e.box[1]) * sc + GAP, e.box[3] * sc + GAP));
  }
  const fullW = Math.ceil(maxW) + 16;
  const fullH = Math.ceil(maxH) + 16;

  const base = core.paintRect(entry, fullW * dpr, fullH * dpr, size * dpr, GAP * dpr);
  const baseRatio = base.dh / (fullH * dpr);

  for (const pct of [80, 60, 40]) {
    const ratio = pct / 100;
    const W = Math.round(fullW * ratio);
    const H = Math.round(fullH * ratio);
    const r = core.paintRect(entry, W * dpr, H * dpr, Math.round(size * dpr * ratio), GAP * ratio * dpr);
    const cur = r.dh / (H * dpr);
    assert.ok(Math.abs(cur - baseRatio) < 0.06, `${pct}% 时角色占窗口比例 ${baseRatio.toFixed(2)}→${cur.toFixed(2)}，未等比`);
    assert.ok(r.dy >= -2, `${pct}% 时角色被顶出窗口上沿`);
  }
});

test('regression: 显示面积只裁特效，角色大小与完整性不变', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const GAP = core.BOTTOM_GAP_DP;
  const size = 96;
  const dpr = 2;

  // 与页面一致的插值：0% ≈ 角色本体，100% = 所有动作
  let maxW = 0, maxH = 0, baseW = 0, baseH = 0;
  for (const e of items) {
    const charH = e.char[2];
    const sc = size / charH;
    baseW = Math.max(baseW, charH * sc * 0.62);
    baseH = Math.max(baseH, size);
    maxW = Math.max(maxW, e.box[2] * sc + Math.abs((e.box[0] + e.box[2] / 2 - e.char[0]) * sc) * 2);
    maxH = Math.max(maxH, Math.max((e.char[1] - e.box[1]) * sc + GAP, e.box[3] * sc + GAP));
  }
  baseW = Math.max(baseW, 60) + 12;
  baseH = Math.max(baseH, 60) + GAP + 12;

  const idle = items.find((i) => i.cat === 'idle');
  for (const pct of [100, 80, 60, 40]) {
    const r = pct / 100;
    const W = Math.round(baseW + (Math.ceil(maxW) + 16 - baseW) * r);
    const H = Math.round(baseH + (Math.ceil(maxH) + 16 - baseH) * r);

    // 角色高度必须恒等于 size（不随面积变化）
    const rect = core.paintRect(idle, W * dpr, H * dpr, size * dpr, GAP * dpr);
    const bodyH = (rect.dh / rect.sh) * idle.char[2];
    assert.ok(Math.abs(bodyH - size * dpr) < 2, `${pct}% 时角色高 ${bodyH.toFixed(0)}，应恒为 ${size * dpr}`);

    // 每个动作的角色本体都不能被裁（裁的只能是特效）
    for (const e of items) {
      const p = core.paintRect(e, W * dpr, H * dpr, size * dpr, GAP * dpr);
      const sc = p.dh / p.sh;
      const footY = p.dy + (e.char[1] - p.sy) * sc;
      const headY = footY - e.char[2] * sc;
      assert.ok(headY >= -2, `${e.name} 角色头部被裁（${pct}%）`);
      assert.ok(footY <= H * dpr + 2, `${e.name} 角色脚部被裁（${pct}%）`);
    }
  }
});

test('regression: 显示面积与桌宠大小是两个独立设置', () => {
  // 面积变化只影响窗口，不影响角色尺寸 —— 否则两者就是同一个功能
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const size = 96;
  const dpr = 2;
  const GAP = core.BOTTOM_GAP_DP;
  const entry = items.find((i) => i.cat === 'idle');

  const small = core.paintRect(entry, 200, 200, size * dpr, GAP * dpr);
  const large = core.paintRect(entry, 400, 400, size * dpr, GAP * dpr);
  const h1 = (small.dh / small.sh) * entry.char[2];
  const h2 = (large.dh / large.sh) * entry.char[2];
  assert.ok(Math.abs(h1 - h2) < 0.01, '窗口尺寸不应影响角色大小');
});

test('regression: 绘制取景必须是完整包围盒，不做源裁剪', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const size = 64;
  const dpr = 2;

  for (const entry of items) {
    const r = core.paintRect(entry, 600, 600, size * dpr, 0);
    // 取景源矩形必须等于 catalog 里的 box，任何一侧都不能缩
    assert.strictEqual(r.sx, entry.box[0], `${entry.name} 左侧被源裁剪`);
    assert.strictEqual(r.sy, entry.box[1], `${entry.name} 顶部被源裁剪`);
    assert.strictEqual(Math.round(r.sw), Math.round(entry.box[2]), `${entry.name} 宽度被源裁剪`);
    assert.strictEqual(Math.round(r.sh), Math.round(entry.box[3]), `${entry.name} 高度被源裁剪`);
  }
});

test('regression: 任意显示面积下角色本体都不被裁', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'catalog.json'), 'utf8'));
  const items = core.normalizeCatalog(raw);
  const GAP = core.BOTTOM_GAP_DP;

  for (const size of [20, 64, 100]) {
    let maxW = 0, maxH = 0, baseW = 0, baseH = 0;
    for (const e of items) {
      const charH = e.char[2], sc = size / charH;
      baseW = Math.max(baseW, charH * sc * 0.62);
      baseH = Math.max(baseH, size);
      maxW = Math.max(maxW, e.box[2] * sc + Math.abs((e.box[0] + e.box[2] / 2 - e.char[0]) * sc) * 2);
      maxH = Math.max(maxH, Math.max((e.char[1] - e.box[1]) * sc + GAP, e.box[3] * sc + GAP));
    }
    baseW = Math.max(baseW, 40) + 4;
    baseH = Math.max(baseH, 40) + 4;

    for (const pct of [100, 60, 30, 0]) {
      const ratio = pct / 100;
      const dpr = 2;
      const W = Math.max(48, Math.round(baseW + (Math.ceil(maxW) + 16 - baseW) * ratio));
      const H = Math.max(48, Math.round(baseH + (Math.ceil(maxH) + 16 - baseH) * ratio));
      const gapPx = GAP * dpr * ratio;

      for (const e of items) {
        const p = core.paintRect(e, W * dpr, H * dpr, size * dpr, gapPx);
        const sc = p.dh / p.sh;
        const footY = p.dy + (e.char[1] - p.sy) * sc;
        const headY = footY - e.char[2] * sc;
        const cx = p.dx + (e.char[0] - p.sx) * sc;
        const halfW = e.char[2] * 0.28 * sc;
        assert.ok(headY >= -2, `${e.name} 头部被裁（size=${size}, ${pct}%）`);
        assert.ok(footY <= H * dpr + 2, `${e.name} 脚部被裁（size=${size}, ${pct}%）`);
        assert.ok(cx - halfW >= -2, `${e.name} 左侧被裁（size=${size}, ${pct}%）`);
        assert.ok(cx + halfW <= W * dpr + 2, `${e.name} 右侧被裁（size=${size}, ${pct}%）`);
      }
    }
  }
});

test('settings: 精细调整默认关闭，四边内缩有范围限制且缺省回落到默认值', () => {
  assert.strictEqual(core.DEFAULT_SETTINGS.pet.areaFineTune, false);
  assert.deepStrictEqual(core.DEFAULT_SETTINGS.pet.areaInset, { top: 8, bottom: 8, left: 8, right: 8 });

  const s1 = core.normalizeSettings({ pet: { areaFineTune: true, areaInset: { top: 999, bottom: -999, left: 20 }, snap: true } });
  assert.strictEqual(s1.pet.areaFineTune, true);
  assert.strictEqual(s1.pet.areaInset.top, core.INSET_MAX);
  assert.strictEqual(s1.pet.areaInset.bottom, core.INSET_MIN);
  assert.strictEqual(s1.pet.areaInset.left, 20);
  assert.strictEqual(s1.pet.areaInset.right, 8, '缺失字段回落到默认值');

  const s2 = core.normalizeSettings({ pet: { areaInset: 'bad', snap: true } });
  assert.deepStrictEqual(s2.pet.areaInset, { top: 8, bottom: 8, left: 8, right: 8 });
});

// ------------------------------------------------- 回归：更新后窗口被裁剪

test('regression: 同步几何时不得用宿主实际尺寸覆盖目标尺寸', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const fn = src.slice(src.indexOf('async function syncOverlayGeometry'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // 插件更新后宿主返回的是旧窗口尺寸；若覆盖 windowWidth/Height，
  // layout() 会认为「尺寸已经对了」而不再纠正，画面一直是裁的。
  assert.ok(
    !/windowWidth\.value\s*=/.test(body) && !/windowHeight\.value\s*=/.test(body),
    'syncOverlayGeometry 不应覆盖窗口尺寸'
  );
});

test('regression: 调整窗口后必须核对实际生效的尺寸', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  // overlay.resize() 会返回实际生效的尺寸；宿主可能不照办（更新后旧窗口常见），
  // 必须用返回值核对，不能假定 resize 一定成功。
  assert.ok(src.includes('applyWindowSize'), '应有尺寸核对逻辑');
  assert.ok(src.includes('resizeTo'), '应有统一的 resize 封装');
  const fn = src.slice(src.indexOf('async function applyWindowSize'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(/applied\.width === targetW/.test(body), '应比对实际与目标');
});

test('regression: 角色尺寸必须收缩到画布内，窗口偏小时不被裁', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  // 插件更新后宿主可能沿用旧窗口（比所有动作的最大需求还小），
  // 此时按 size 原样绘制必然越界被裁。
  assert.ok(src.includes('fitBodyToCanvas'), '应有按画布收缩角色尺寸的实现');
  const fn = src.slice(src.indexOf('function fitBodyToCanvas'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(body.includes('paintRect'), '应用 paintRect 试算真实绘制范围');
  assert.ok(body.includes('fits(want)'), '应先判断期望尺寸是否放得下');
});

test('regression: 启动时要主动拉设置，不依赖 overlay 推送', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  // 更新后 overlayId 可能失配，pet.ready 会被丢弃，推送永远到不了；
  // 走 ui.settings.get 这条 RPC 才能拿到设置并校正窗口。
  assert.ok(src.includes('ui.settings.get'), '应主动拉设置');
  const boot = src.slice(src.indexOf('async function boot'));
  const body = boot.slice(0, boot.indexOf('\n}\n'));
  assert.ok(body.includes('pullSettings()'), 'boot 里应调用 pullSettings');
});

// ------------------------------------------------- 回归：浮层存活探活

test('regression: 存活探活必须等页面回 pong，不能只看投递成功', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'host', 'overlay.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export async function aliveOverlayId'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // 宿主对已销毁的窗口仍可能接受投递、不抛错。只看投递成功会让进程
  // 永远认为浮层还在、绝不重建——「关掉再开启，桌宠消失」即由此而来。
  assert.ok(body.includes('pet.ping'), '应发送 pet.ping');
  assert.ok(body.includes('setTimeout'), '应设置等待 pong 的超时');
  assert.ok(body.includes('overlayId = null'), '未回应时应丢弃失效的 id');
});

test('regression: 页面必须回应 pet.ping', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  assert.ok(src.includes("case 'pet.ping'"), '页面应处理 pet.ping');
  assert.ok(src.includes('pet.pong'), '页面应回复 pet.pong');
});

test('regression: 进程应把 pong 转给探活等待者', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8');
  assert.ok(src.includes("case 'pet.pong'"), '进程应处理 pet.pong');
  assert.ok(src.includes('notifyPong()'), '应通知探活成功');
});

// ------------------------------------------------- 回归：更新后读不到配置

test('regression: 配置读取失败时不得标记为已加载', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'host', 'store.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export function load()'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // 插件更新后进程可能早于文件系统就绪；一次读失败就置 loaded，
  // 会让整个生命周期都用默认值（size=200），表现为尺寸不对。
  assert.ok(body.includes('if (!result.ok)'), '应检查读取结果');
  assert.ok(/if \(!result\.ok\) \{\s*\/\/[^\n]*\n\s*return;/.test(body) || body.includes('// 不置 loaded'),
    '读取失败时应提前返回、不置 loaded');
});

test('regression: 页面拉设置要重试，不能只拉一次', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const fn = src.slice(src.indexOf('async function pullSettings'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // 更新后首次拉到的可能是默认值，进程稍后才读到真实配置；
  // 只拉一次就会一直用默认尺寸渲染。
  assert.ok(body.includes('attempt'), '应有重试次数控制');
  assert.ok(body.includes('setTimeout'), '重试之间应有间隔');
});

test('regression: 只有文件不存在才用默认值，读取异常要保留现值', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'host', 'store.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export async function loadSettings'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(body.includes('FILE_NOT_FOUND'), '应区分文件不存在');
  assert.ok(body.includes('ok: false'), '读取异常应返回 ok:false 以便重试');
});

// 语音是台词唯一出口：没配好时不该认为能出声，否则设置页不提示、
// 生命周期还会白跑一次模型调用。
test('voiceOutputReady 只在语音真的能出声时为真', () => {
  const base = core.normalizeSettings({});
  const withTts = (patch) => core.normalizeSettings({
    ...base,
    voice: { ...base.voice, tts: { ...base.voice.tts, ...patch } }
  });

  assert.equal(core.voiceOutputReady(base), false, '默认不启用，应为 false');
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'openai', hasKey: false })),
    false,
    '直连没有 Key 时不能算可用'
  );
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'openai', hasKey: true })),
    true,
    '直连配好 Key 应可用'
  );
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'mcp', mcpTool: '', hasKey: true })),
    false,
    'MCP 没填工具名应算不可用'
  );
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'mcp', mcpTool: 'speak', hasKey: false })),
    true,
    'MCP 填了工具名即可用，不依赖 Key'
  );
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'custom', baseUrl: '', hasKey: true })),
    false,
    '自定义服务缺地址应算不可用'
  );
  assert.equal(
    core.voiceOutputReady(withTts({ provider: 'custom', baseUrl: 'https://x/v1', hasKey: true })),
    true,
    '自定义服务地址与 Key 齐备应可用'
  );
});

// 工作状态文案：用户留空回退默认，{tool} 按工具名替换。
test('工作状态文案支持自定义与 {tool} 占位符', () => {
  const def = core.normalizeSettings({});
  assert.equal(core.resolveWorkText(def, 'thinking'), '思考中…', '留空应回退默认');
  assert.equal(
    core.resolveWorkText(def, 'tool', 'readFile'),
    '执行 readFile',
    '默认模板应替换工具名'
  );

  const custom = core.normalizeSettings({
    workStatus: { textEnabled: true, texts: { thinking: '想想想', tool: '调用 {tool}' } }
  });
  assert.equal(core.resolveWorkText(custom, 'thinking'), '想想想');
  assert.equal(core.resolveWorkText(custom, 'tool', 'grep'), '调用 grep');
  assert.equal(core.resolveWorkText(custom, 'done'), '完成', '未填的项仍用默认');

  // 不写占位符时应原样显示，由使用者决定是否带工具名。
  const plain = core.normalizeSettings({ workStatus: { texts: { tool: '忙着呢' } } });
  assert.equal(core.resolveWorkText(plain, 'tool', 'grep'), '忙着呢');
});

// 位置从「头顶/脚底」改成连续百分比：旧配置不能被静默丢成默认值。
test('工作状态文字位置支持百分比并兼容旧值', () => {
  const num = core.normalizeSettings({ workStatus: { textPosition: 42 } });
  assert.equal(num.workStatus.textPosition, 42, '数值应原样保留');

  const head = core.normalizeSettings({ workStatus: { textPosition: 'head' } });
  assert.equal(head.workStatus.textPosition, 6, '旧 head 应折算到上方');
  const foot = core.normalizeSettings({ workStatus: { textPosition: 'foot' } });
  assert.equal(foot.workStatus.textPosition, 88, '旧 foot 应折算到下方');

  // 范围允许越界：窗口虽为文字留了空白，不同动作包围盒差异大，需要余量。
  const low = core.normalizeSettings({ workStatus: { textPosition: -20 } });
  assert.equal(low.workStatus.textPosition, -20, '负值应原样保留');
  const beyond = core.normalizeSettings({ workStatus: { textPosition: 300 } });
  assert.equal(beyond.workStatus.textPosition, 130, '过大应钳到上限');
  const under = core.normalizeSettings({ workStatus: { textPosition: -300 } });
  assert.equal(under.workStatus.textPosition, -30, '过小应钳到下限');
});

// 留白要随字号变化：字大了还按旧值留，文字会重新压到角色上。
test('状态文字留白随字号增长', () => {
  const small = core.workStatusPad(8);
  const large = core.workStatusPad(24);
  assert.ok(large > small, '字号变大应留更多空白');
  assert.ok(small > 0, '最小字号也要有留白');
});

// 描边与投影分开可调：0 要能真的关掉，越界要钳住。
test('工作状态文字的描边与投影强度可调且钳制', () => {
  const def = core.normalizeSettings({});
  assert.equal(def.workStatus.outline, 35, '默认描边应偏轻');
  assert.equal(def.workStatus.shadow, 45, '默认投影应适中');

  const none = core.normalizeSettings({ workStatus: { outline: 0, shadow: 0 } });
  assert.equal(none.workStatus.outline, 0, '描边应能关到 0');
  assert.equal(none.workStatus.shadow, 0, '投影应能关到 0');

  const high = core.normalizeSettings({ workStatus: { outline: 300, shadow: -50 } });
  assert.equal(high.workStatus.outline, 100, '描边应钳到上限');
  assert.equal(high.workStatus.shadow, 0, '投影应钳到下限');
});

// 虚线框是常驻开关，不是「仅拖动时」。默认关闭，避免第一眼多出一圈框。
test('文字区域虚线框是常驻开关且默认关闭', () => {
  const def = core.normalizeSettings({});
  assert.equal(def.workStatus.outlineBox, false, '默认应关闭');
  const on = core.normalizeSettings({ workStatus: { outlineBox: true } });
  assert.equal(on.workStatus.outlineBox, true, '开启后应保留');
});

// 文字颜色：壁纸浅时要能改成深色字，颜色非法时不能把脏值塞进 CSS。
test('工作状态文字颜色可设置且校验格式', () => {
  assert.equal(core.normalizeSettings({}).workStatus.color, '#000000', '默认黑字');
  assert.equal(
    core.normalizeSettings({ workStatus: { color: '#16324f' } }).workStatus.color,
    '#16324f',
    '深色字应保留'
  );
  assert.equal(
    core.normalizeSettings({ workStatus: { color: '#abc' } }).workStatus.color,
    '#abc',
    '三位简写也应接受'
  );
  assert.equal(
    core.normalizeSettings({ workStatus: { color: 'red; background:url(x)' } }).workStatus.color,
    '#000000',
    '非法颜色应回退默认'
  );
});

// 字号范围改为 5–15，越界要钳住。
test('状态文字字号范围是 5-15', () => {
  assert.equal(core.WORK_STATUS_TEXT_MIN, 5, '下限应为 5');
  assert.equal(core.WORK_STATUS_TEXT_MAX, 15, '上限应为 15');

  assert.equal(core.normalizeSettings({ workStatus: { textSize: 3 } }).workStatus.textSize, 5);
  assert.equal(core.normalizeSettings({ workStatus: { textSize: 30 } }).workStatus.textSize, 15);
  assert.equal(core.normalizeSettings({ workStatus: { textSize: 11 } }).workStatus.textSize, 11);
});

// 留白要跟着新下限走：字号 5 时也要留出正数空白。
test('小字号也要有留白', () => {
  assert.ok(core.workStatusPad(5) > 0, '最小字号也许有留白');
  assert.ok(core.workStatusPad(15) > core.workStatusPad(5), '字号变大留白应变多');
});

// 描边色自动取反差：亮字配黑边、暗字配白边，否则黑字会等于没有描边。
test('描边色自动反色且可手动覆盖', () => {
  const def = core.normalizeSettings({});
  assert.equal(def.workStatus.color, '#000000', '默认应为黑字');
  assert.equal(def.workStatus.outlineColor, '', '默认应为自动（空串）');
  assert.equal(core.autoOutlineColor('#000000'), '#ffffff', '黑字应配白边');
  assert.equal(core.autoOutlineColor('#ffffff'), '#000000', '白字应配黑边');

  const manual = core.normalizeSettings({ workStatus: { outlineColor: '#ff0000' } });
  assert.equal(manual.workStatus.outlineColor, '#ff0000', '手动色应保留');
  const bad = core.normalizeSettings({ workStatus: { outlineColor: 'red' } });
  assert.equal(bad.workStatus.outlineColor, '', '非法色应回落为自动');
});
