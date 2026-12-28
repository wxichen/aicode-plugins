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

// 随机动作必须是一次性的：loop 播放会让 clipEnd 永不触发，卡在同一个动作上
// （用户反馈「待机一直循环一个动作，很少主动用其它动作」）。
test('regression: random/turn/move 不循环（播完回 idle 才会换下一个）', () => {
  assert.strictEqual(core.isLooping('idle'), true);
  assert.strictEqual(core.isLooping('random'), false, 'random 不应循环');
  assert.strictEqual(core.isLooping('turn'), false, 'turn 不应循环');
  assert.strictEqual(core.isLooping('move'), false, 'move 不应循环');
  assert.strictEqual(core.isLooping('drag'), true);
});

test('framing: 精细取景按指定边裁剪，镜像时左右留白不互换', () => {
  const idle = { cat: 'idle', char: [320, 300, 200], box: [230, 100, 180, 200] };
  const options = { size: 96, areaFineTune: true, areaPercent: 100, areaInset: { top: 0, bottom: 0, left: 0, right: 0 } };
  const base = core.maxActionSize([idle], options);
  const tuned = { ...options, areaInset: { top: -6, bottom: -12, left: 16, right: -4 } };
  const frame = core.maxActionSize([idle], tuned);
  assert.deepEqual(frame, core.maxActionSize([idle], { ...tuned, areaPercent: 0 }));
  assert.equal(frame.height, base.height - 18);
  assert.equal(frame.width, base.width + 12);
  for (const mirror of [false, true]) {
    const r = core.framedRect(idle, frame, frame.width * 2, frame.height * 2, 2, mirror);
    const cx = (r.dx + r.dw / 2) / 2;
    assert.ok(Math.abs((mirror ? frame.width - cx : cx) - base.centerX - 16) <= 0.5);
    assert.equal(r.dh, 192);
    assert.equal((r.dy + r.dh) / 2, base.footY - 6);
  }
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
  assert.ok(body.includes('setTimeout') && body.includes('due - now'), '绘制应按下一帧期限补偿定时器误差');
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

test('framing: 宿主复用偏小的旧窗口时等比适配，更新后恢复目标取景', () => {
  const items = core.normalizeCatalog(require('../assets/catalog.json'));
  const frame = core.maxActionSize(items, { ...core.DEFAULT_SETTINGS.pet, size: 96 });
  const entry = items.find((item) => item.cat === 'idle');
  for (const [w, h] of [[48, 56], [frame.width, frame.height], [480, 600]]) {
    const r = core.framedRect(entry, frame, w * 2, h * 2, 2, false);
    const ratio = Math.min(1, w / frame.width, h / frame.height);
    assert.ok(Math.abs(r.dh / r.sh * entry.char[2] - 192 * ratio) < 1e-6);
    assert.ok(r.dx >= 0 && r.dy >= 0 && r.dx + r.dw <= w * 2 && r.dy + r.dh <= h * 2);
    assert.equal(frame.size, 96);
  }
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

test('framing: 默认与扩展角色切换取景不变高，紧凑容纳待机、完整容纳全部动作', () => {
  const roles = core.normalizeRolePack(require('../assets/roles.json')).roles;
  const sets = [core.normalizeCatalog(require('../assets/catalog.json')), ...roles.map(core.roleAnimationEntries)];
  for (const items of sets) for (const size of [20, 64, 96, 100]) {
    let previous = { width: 0, height: 0 };
    for (const areaPercent of [0, 50, 100]) {
      const opts = { ...core.DEFAULT_SETTINGS.pet, areaPercent, size };
      const frame = core.maxActionSize(items, opts);
      const pad = core.workStatusPad(12);
      const primary = core.maxActionSize(items, { ...opts, statusPad: pad });
      assert.equal(primary.width, frame.width);
      assert.ok(primary.height >= frame.height && primary.height <= frame.height + pad * 2);
      assert.ok(frame.width >= Math.max(48, previous.width) && frame.height >= Math.max(48, previous.height));
      previous = frame;
      for (const entry of items) {
        const r = core.framedRect(entry, frame, frame.width * 2, frame.height * 2, 2, false);
        assert.ok(Math.abs(r.dh / r.sh * entry.char[2] - size * 2) < 1e-6, entry.name);
        assert.ok(Math.abs(r.dy + (entry.char[1] - r.sy) * r.dh / r.sh - frame.footY * 2) <= 0.501, entry.name);
        if (areaPercent === 100 || entry.cat === 'idle') {
          assert.ok(r.dx >= 0 && r.dy >= 0 && r.dx + r.dw <= frame.width * 2 && r.dy + r.dh <= frame.height * 2, entry.name);
        }
      }
    }
  }
});

test('regression: 启动时要主动拉设置，不依赖 overlay 推送', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const pull = src.slice(src.indexOf('async function pullSettings'), src.indexOf('onMounted(() =>'));
  assert.match(pull, /attempt \? 'pet.hello' : 'pet.ready'/, '首次报到和超时重试不应同时请求快照');
  assert.match(pull, /initReceived/, '完整快照到达后才停止重试');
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
  assert.ok(body.includes('overlays.delete(surface)'), '未回应时应丢弃失效的 id');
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
  assert.ok(src.includes('notifyPong('), '应通知探活成功');
});

// ------------------------------------------------- 回归：更新后读不到配置

test('regression: 配置读取失败时不得标记为已加载', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'host', 'store.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export function load()'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  // 插件更新后进程可能早于文件系统就绪；一次读失败就置 loaded，
  // 会让整个生命周期都用默认值（size=200），表现为尺寸不对。
  const guard = body.indexOf('if (!await ensureSettings()) return;');
  assert.ok(guard >= 0 && guard < body.indexOf('loaded = true'), '应先确认设置读取成功，再完成初始化');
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

// 按住 / 拖动不改当前动作：不播拖拽素材（开头是拎起前摇），也不切回待机。
test('regression: 按住/拖动不改动作、不触发动作', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  assert.ok(!/DRAG_SEG_LIFT/.test(src), '不应再有拎起分段常量');
  assert.ok(!/playDragSegment/.test(src), '不应再有分段播放');
  assert.ok(!/dragStage/.test(src), '不应再有拖拽分段阶段');
  assert.ok(!/dragClip/.test(src), '不应再预热拖拽素材');
  const m = src.match(/if \(next === 'drag'\)[\s\S]{0,260}/);
  assert.ok(m, '缺少 drag 进入处理');
  assert.ok(!/playPhase\('/.test(m[0]), '进入 drag 不应切换任何动画');
  assert.match(src, /window\.addEventListener\('pointerdown', onImmediatePointerDown/);
  assert.doesNotMatch(src, /@pointerdown|canvas\.addEventListener\('pointerdown'/, '不能重复触发按下处理');
  const down = src.match(/function onImmediatePointerDown[\s\S]*?\n\}/);
  assert.ok(down && !/dispatch\(|playClickSound\(|gesture\(/.test(down[0]), '按住不应触发动作或声音');
  // 宿主发来的 dragStart / longPress 不得 dispatch 状态机事件。
  const dragStart = src.match(/case 'dragStart':[\s\S]*?break;/);
  assert.ok(dragStart && !/dispatch\(/.test(dragStart[0]), 'dragStart 不应改动作');
  const longPress = src.match(/case 'longPress':[\s\S]*?break;/);
  assert.ok(longPress && !/dispatch\(/.test(longPress[0]), 'longPress 不应改动作');
});

// 长按后宿主不发松手事件，只能靠超时兜底；兜底只清拖拽标记，不改动作。
test('regression: 长按兜底不大于 1 秒且不改动作', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const m = src.match(/function scheduleLongPressReset[\s\S]*?\n\}/);
  assert.ok(m, '缺少 scheduleLongPressReset');
  const body = m[0];
  const delay = body.match(/\},\s*(\d+)\s*\)/);
  assert.ok(delay, '未找到超时数值');
  assert.ok(Number(delay[1]) <= 1000, `长按兜底 ${delay[1]}ms 应不大于 1000ms`);
  assert.ok(!/beginLowering\(\)/.test(body), '兜底不应改动作');
  assert.ok(/dragActive\.value = false/.test(body), '兜底应清理拖拽标记');
});

// 点按不是放下：不应播放下段动画。
test('regression: 点按走点击回应而不是放下段', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const m = src.match(/function onHostClick[\s\S]*?\n\}/);
  assert.ok(m, '缺少 onHostClick');
  assert.ok(!/beginLowering/.test(m[0]), '点按不应播放放下段');
  assert.ok(/dispatch\(\{\s*type:\s*'tap'\s*\}\)/.test(m[0]), '点按应仍触发点击回应');
});

/* ---------------------------------------------------------- 角色包（Sisters） */

test('roles: 角色包 16 位、每人 17 段、id 唯一且含标准锚点', () => {
  const fs = require('node:fs');
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'roles.json'), 'utf8'));
  const pack = core.normalizeRolePack(raw);
  assert.strictEqual(pack.roles.length, 16, '角色数应为 16');
  const ids = new Set(pack.roles.map((r) => r.id));
  assert.strictEqual(ids.size, 16, '角色 id 应唯一');
  for (const role of pack.roles) {
    assert.strictEqual(role.assets.length, 17, `${role.id} 应有 17 段素材`);
    assert.strictEqual(new Set(role.assets).size, 17, `${role.id} 素材名应唯一`);
    assert.ok(role.animations.idle.length > 0 && role.animations.turn.length > 0, `${role.id} 缺少基础映射`);
    assert.ok(role.animations.sleep.length > 0, `${role.id} 缺少睡眠映射`);
    assert.ok(role.size >= 440, `${role.id} 体型异常`);
  }
  assert.ok(!ids.has('default'), 'default 是内置角色，不应出现在角色包里');
});

test('roles: 素材名带前缀避重名，解析可还原', () => {
  const name = core.roleAssetName('gemini', '待机呼吸休闲');
  assert.strictEqual(name, 'gemini--待机呼吸休闲');
  assert.deepStrictEqual(core.parseRoleAssetName(name), { roleId: 'gemini', animation: '待机呼吸休闲' });
  assert.strictEqual(core.parseRoleAssetName('待机呼吸休闲'), null, '无前缀应返回 null');
});

test('roles: 缺失计算与已下载判定', () => {
  const role = { id: 'gemini', assets: ['待机呼吸休闲', '东张西望'] };
  assert.deepStrictEqual(core.missingRoleAssets(role, new Set()), ['待机呼吸休闲', '东张西望']);
  assert.deepStrictEqual(core.missingRoleAssets(role, new Set(['gemini--待机呼吸休闲'])), ['东张西望']);
  assert.deepStrictEqual(core.missingRoleAssets(role, new Set(['gemini--待机呼吸休闲', 'gemini--东张西望'])), []);
});

test('roles: 槽位解析（0 缺省 default，1/2 缺省空）', () => {
  assert.strictEqual(core.resolveSlotRoleId(['default', '', ''], 0), 'default');
  assert.strictEqual(core.resolveSlotRoleId(['', '', ''], 0), 'default');
  assert.strictEqual(core.resolveSlotRoleId(['default', 'gemini', ''], 1), 'gemini');
  assert.strictEqual(core.resolveSlotRoleId(['default', 'gemini', ''], 2), '');
  assert.strictEqual(core.resolveSlotRoleId(['gemini'], 2), '');
});

test('roles: 按映射选素材（idle/turn/drag/click/work/sleep）', () => {
  const role = core.normalizeRolePack(JSON.parse(require('node:fs').readFileSync(path.join(ROOT, 'assets', 'roles.json'), 'utf8'))).roles.find((r) => r.id === 'gemini');
  assert.strictEqual(core.pickRoleAnimation(role, 'idle'), 'gemini--待机呼吸休闲');
  assert.strictEqual(core.pickRoleAnimation(role, 'turn'), 'gemini--东张西望');
  assert.strictEqual(core.pickRoleAnimation(role, 'drag'), 'gemini--被鼠标拖拽悬空反馈');
  const click = core.pickRoleAnimation(role, 'click');
  assert.ok(click && click.startsWith('gemini--'), 'click 应返回带前缀的角色素材');
  const sleeping = core.pickRoleAnimation(role, 'sleep');
  assert.ok(sleeping && sleeping.includes('睡觉'), 'sleep 应落在睡眠素材上');
  const worked = core.pickRoleAnimation(role, 'thinking');
  assert.ok(worked && worked.startsWith('gemini--'), 'thinking 应有素材');
});

test('点播结束按最新快照恢复，不重放过期任务', () => {
  const from = { ...core.INITIAL, phase: 'click' };
  for (const [active, tools, sleeping, phase] of [[true, 2, false, 'working'], [true, 0, false, 'thinking'], [false, 0, false, 'idle'], [true, 1, true, 'sleep']]) {
    assert.equal(core.transition(from, { type: 'resume', active, tools, sleeping }, 10).phase, phase);
  }
});

test('roles: 各角色工作映射、睡眠分段、禁用过滤与权重', () => {
  const { roles } = core.normalizeRolePack(require('../assets/roles.json'));
  for (const role of roles) {
    const key = (name) => `${role.id}--${name}`;
    ['thinking', 'working', 'result', 'waiting', 'success', 'error'].forEach((phase, index) => {
      assert.equal(core.pickRoleAnimation(role, phase), key(role.animations.events.workStatus[index]));
    });
    for (const [phase, stage] of [['sleepEnter', 'start'], ['sleep', 'loop'], ['sleepExit', 'end']]) {
      assert.equal(core.pickRoleAnimation(role, phase), key(role.animations.sleep[0][stage][0]));
    }
    const [a, b] = role.animations.clicks;
    role.animations.categories = [{ weight: 0, actions: [a] }, { weight: 1, actions: [b] }];
    assert.equal(core.pickRoleAnimation(role, 'random'), key(b));
    assert.equal(core.pickRoleAnimation(role, 'random', null, () => false), null);
    assert.equal(core.pickRoleAnimation(role, 'click', null, (name) => name === key(a)), key(a));
  }
});

test('场景：跨夜免打扰按手机时区判断，结束边界恢复', () => {
  const s = core.normalizeSettings({quietHours:{enabled:true, start:'23:00',end:'08:00',offset:-480}});
  const time = (h,m=0) => Date.UTC(2026,5,1,h,m);
  assert.equal(core.quietNow(s,time(14,59)),false);
  assert.equal(core.quietNow(s,time(15)),true);
  assert.equal(core.quietNow(s,time(23,59)),true);
  assert.equal(core.quietNow(s,time(0)),false);
  assert.equal(core.muted(s,time(2),time(1)),true);
  assert.equal(core.muted(s,time(2),time(2)),false);
  for (const scene of ['focus','night','quiet']) assert.ok(core.muted({...s,scene},0,time(3)));
});

test('极简场景与槽位覆盖不改变全局设置', () => {
  const s = core.normalizeSettings({scene:'minimal', roles:{slots:['default','gemini','']},pet:{snap:true,size:85},slots:[{},{size:42,follow:false,sound:'off',frequency:0}]});
  assert.deepEqual(core.visibleSlots(s),['default','','']);
  assert.equal(core.forSlot(s,1).pet.size,42);
  assert.equal(core.forSlot(s,1).pet.clickSound,false);
  assert.equal(core.forSlot(s,1).workStatusEnabled,false);
  assert.equal(core.forSlot(s,0).pet.size,85);
  assert.equal(s.slots[1].frequency,0);
  s.scene = 'daily';
  assert.equal(core.visibleSlots(s)[1],'gemini');
});

test('随机池：按角色过滤、权重边界、禁用和避免重复', () => {
  const s = core.normalizeSettings({randomPool:['a','b','x--c'],animationWeights:{b:4}});
  const items = ['a','b','c'].map(name => ({name,cat:'random'}));
  const pick = (ticket,last=null) => core.customRandom(items,s,()=>true,last,ticket).name;
  assert.equal(pick(.19),'a');
  assert.equal(pick(.21),'b');
  assert.equal(pick(.8,'b'),'a');
  assert.equal(core.customRandom(items,s,i=>i.name!=='b',null,.9).name,'a');
  assert.equal(core.customRandom([{name:'y--a',cat:'random'}],s,()=>true,null),null);
});

test('陪伴：自然日去重、离线不扣分、等级台词和徽章可恢复', () => {
  const b = core.restoreBond({mood:74});
  const start = Date.UTC(2026,5,1,15,59);
  for (const dt of [0, 5000, 60000, 864000000]) core.visit(b,start+dt,-480);
  assert.equal(b.days,3);
  assert.equal(b.mood,74);
  const first = core.bondLine(b,'feed','小蓝');
  for(let i=0;i<10;i++) core.care(b,8);
  assert.equal(b.mood,100);
  assert.equal(b.interactions,10);
  assert.equal(core.milestones(b).level,2);
  assert.notEqual(core.bondLine(b,'feed','小蓝'),first);
  assert.ok(core.milestones(b).badges.includes('初次互动'));
  assert.deepEqual(core.restoreBond(JSON.parse(JSON.stringify(b))),b);
});

test('settings: 角色槽位归一化与旧配置兼容', () => {
  const def = core.normalizeSettings({});
  assert.deepStrictEqual(def.roles.slots, ['default', '', ''], '默认只有主槽位');

  const legacy = core.normalizeSettings({ pet: { size: 36 }, petName: '旧配置' });
  assert.deepStrictEqual(legacy.roles.slots, ['default', '', ''], '旧配置应补默认槽位');

  const custom = core.normalizeSettings({ roles: { slots: ['gemini', 'claude-fish', 'qwen'] } });
  assert.deepStrictEqual(custom.roles.slots, ['gemini', 'claude-fish', 'qwen']);

  const dirty = core.normalizeSettings({ roles: { slots: ['BAD!!', '', ''] } });
  assert.strictEqual(dirty.roles.slots[0], 'default', '非法槽位应回落 default');
  assert.strictEqual(dirty.roles.slots[2], '', '空槽位保持空');
});

test('roles: 角色条目转成 catalog 兼容形式（box/char 用实测值）', () => {
  const role = core.normalizeRolePack(
    JSON.parse(require('node:fs').readFileSync(path.join(ROOT, 'assets', 'roles.json'), 'utf8'))
  ).roles.find((r) => r.id === 'gemini');
  const entries = core.roleAnimationEntries(role);
  assert.strictEqual(entries.length, role.assets.length);
  const idle = entries.find((e) => e.name === 'gemini--待机呼吸休闲');
  assert.ok(idle, '应有待机条目');
  assert.strictEqual(idle.cat, 'idle');
  assert.strictEqual(idle.core, false);
  // box 不能是整画布：否则窗口按全画布反推会把角色缩到很小的尺寸（同伴比主桌宠小）。
  assert.ok(idle.box[2] < 640 && idle.box[3] < 360, `待机 box 应瘦于整画布: ${idle.box}`);
  assert.ok(idle.char[2] > 200 && idle.char[2] <= 360, `char 高度异常: ${idle.char}`);
});

test('regression: 插件声明 3 个浮层 surface（多角色上限）', () => {
  const fs = require('node:fs');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  const surfaces = manifest.contributes.overlay.surfaces;
  assert.strictEqual(surfaces.length, 3, '应声明 3 个 surface');
  assert.deepStrictEqual(surfaces.map((s) => s.id), ['pet', 'pet2', 'pet3']);
  for (const s of surfaces) assert.strictEqual(s.page, 'pages/pet.html');
});

/* ------------------------------------------------- 多窗口：主/同伴分工 */

test('regression: 同伴窗口不显示工作状态文字', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  assert.ok(/const isPrimaryWindow = ref\(true\)/.test(src), '缺 isPrimaryWindow 状态');
  const m = src.match(/const showWorkStatus = computed\([\s\S]*?\);/);
  assert.ok(m, '缺 showWorkStatus');
  assert.ok(/isPrimaryWindow\.value/.test(m[0]), 'showWorkStatus 必须按主窗口过滤');
  const apply = src.match(/function applyWorkStatus\([\s\S]*?\n\}/);
  assert.ok(apply && /if \(!isPrimaryWindow\.value(?: \|\| [^)]*)?\) \{[^}]*return;/.test(apply[0]), '同伴窗口应直接忽略工作状态');
});

test('regression: 启动时先等角色数据再入 idle（不全先闪默认角色）', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const boot = src.slice(src.indexOf('async function boot()'));
  const body = boot.slice(0, boot.indexOf('\n}\n'));
  assert.ok(/enterIdleWhenReady\(\)/.test(body), 'boot 应通过启动闸门进入 idle');
  assert.ok(!/dispatch\(\{ type: 'ready' \}\)/.test(body), 'boot 不应直接 dispatch ready');
  assert.ok(/roleReady/.test(src), '应有 roleReady 标记');
});

// 素材 >480KB 会被进程按分片推：页面必须按 total 逐片拉齐再拼，
// 否则截断视频解码失败，随机动作卡在 random 阶段，画面永远循环上一个动画。
test('regression: 素材分片按 total 拉齐再拼接', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const settle = src.match(/function settleAsset[\s\S]*?\n\}/);
  assert.ok(settle, '缺少 settleAsset');
  assert.ok(/asset\.chunk/.test(settle[0]), '应收齐后续分片（asset.chunk）');
  assert.ok(/total/.test(settle[0]), '应按 total 判断是否收齐');
  assert.ok(/got\s*<\s*total/.test(settle[0]), '未收齐不应 resolve');
  assert.ok(/parts\.join\(''\)/.test(settle[0]), '应拼接全部分片');
});

// 一次性阶段（random 等）加载失败时必须回 idle，否则状态机卡住、不再抽下一个动作。
test('regression: 随机动作加载失败也要回 idle 续上下一次', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  assert.ok(/function recoverPhase/.test(src), '缺少失败兜底 recoverPhase');
  const fn = src.match(/function recoverPhase[\s\S]*?\n\}/);
  assert.ok(fn, '缺少 recoverPhase');
  assert.ok(/clipEnd/.test(fn[0]), '一次性阶段失败应 dispatch clipEnd 回 idle');
  const play = src.match(/async function playPhase[\s\S]*?\n\}/);
  assert.ok(play, '缺少 playPhase');
  assert.ok(/recoverPhase\(target\)/.test(play[0]), 'playPhase 失败路径应调用 recoverPhase');
});

// 动作间隔输入框删空时不能立刻重置成默认值：用草稿文本，change 时才收敛并保存。
test('regression: 动作间隔输入删空不重置', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'ui', 'tab-behavior.vue'), 'utf8');
  assert.ok(!/idleMinSec/.test(src) && !/idleMaxSec/.test(src), '不应再用 Number(value) || 18 的 computed setter');
  assert.ok(/idleMinText/.test(src), '应有草稿文本 idleMinText');
  assert.ok(/commitIdleMin/.test(src), '应有确认提交函数');
  assert.ok(/emitSave\(\)/.test(src), '确认提交后应保存');
});

// 角色数据（pet.role）若先于 boot 里的异步目录加载到达，applyRole 已经把
// items 换成角色素材；boot 完成时不能再无条件写回默认 catalog，否则角色条目
// 被冲掉、窗口回落成默认蓝毛小女仆（同伴 2 过一会才刷新恢复）。
test('regression: 角色数据先到时 boot 不得用默认 catalog 覆盖角色条目', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pet.vue'), 'utf8');
  const boot = src.slice(src.indexOf('async function boot()'));
  const body = boot.slice(0, boot.indexOf('\n}\n'));
  assert.ok(/role\.value\s*\?/.test(body), 'boot 应按 role.value 决定是否重建角色条目');
  assert.ok(!/items\.value = loaded\.items/.test(body), 'boot 不应无条件用默认 catalog 覆盖 items');
  assert.ok(/roleAnimationEntries\(role\.value\)/.test(body), '角色已就绪时应重建角色条目');
  // 初始化完成前不得入 idle（否则默认角色先播）。
  assert.ok(/bootFinished/.test(src), '应有 bootFinished 门闩');
});

// 桌宠越多刷新越慢：多窗口的同步/推送/关闭之前都是逐个 await 串行。
// 必须并行处理，否则每个窗口的存活探活（最多 600ms）与创建都会排队累加。
test('regression: 多窗口同步/推送/关闭必须并行（不逐个串行 await）', () => {
  const fs = require('node:fs');
  const overlay = fs.readFileSync(path.join(ROOT, 'src', 'host', 'overlay.ts'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8');
  // syncOverlayWindows 本体做单飞去重，实际逻辑在 doSyncOverlayWindows 里。
  const sync = overlay.match(/async function doSyncOverlayWindows[\s\S]*?\n\}/);
  assert.ok(sync, '缺少 doSyncOverlayWindows');
  assert.ok(/Promise\.all\(/.test(sync[0]), '存活探活与关闭应当并行处理各 surface');
  assert.ok(/syncInFlight/.test(overlay), 'syncOverlayWindows 应做单飞，避免并发重复建窗');
  const close = overlay.match(/export async function closeOverlay[\s\S]*?\n\}/);
  assert.ok(close && /Promise\.all\(/.test(close[0]), 'closeOverlay 应当并行关闭各窗口');
  const roles = index.match(/async function publishRoles[\s\S]*?\n\}/);
  assert.ok(roles && /Promise\.all\(/.test(roles[0]), 'publishRoles 应当并行推给各窗口');
  // 保存/重置路径不应在 applyEnabledState 之后再重复推一遍设置与角色。
  const save = index.match(/'ui\.settings\.save'[\s\S]*?\n  \},/);
  assert.ok(save, '缺少 ui.settings.save');
  assert.ok(!/await publishSettings\(\)/.test(save[0]), 'applyEnabledState 已推送，不应重复 publishSettings');
  assert.ok(!/await publishRoles\(\)/.test(save[0]), 'applyEnabledState 已推送，不应重复 publishRoles');
});

// 刚创建的窗口页面脚本还没加载，不会回 pet.pong；宽限期内不能因 600ms 超时
// 误删 id 然后重建（表现为启动时 3 个桌宠分多轮才全部出现）。
test('regression: 刚创建的窗口在宽限期内不因等不到 pong 被判失效', () => {
  const fs = require('node:fs');
  const overlay = fs.readFileSync(path.join(ROOT, 'src', 'host', 'overlay.ts'), 'utf8');
  assert.ok(/overlayCreatedAt/.test(overlay), '应记录窗口创建时间');
  assert.ok(/OVERLAY_GRACE_MS/.test(overlay), '应有创建宽限期');
  const alive = overlay.match(/export async function aliveOverlayId[\s\S]*?\n\}/);
  assert.ok(alive, '缺少 aliveOverlayId');
  const grace = alive[0].indexOf('overlayCreatedAt');
  const ping = alive[0].indexOf('pet.ping');
  assert.ok(grace >= 0 && ping > grace, '宽限期判断必须在发 ping 之前');
  // 启动流程不再对刚建好的窗口额外探活一次。
  const lifecycle = fs.readFileSync(path.join(ROOT, 'src', 'host', 'lifecycle.ts'), 'utf8');
  const start = lifecycle.match(/export async function startAutomatically[\s\S]*?\n\}/);
  assert.ok(start, '缺少 startAutomatically');
  assert.ok(!/aliveOverlayId\('pet'\)/.test(start[0]), '启动不应再对刚建窗口探活');
  assert.ok(/windows\.alive\.pet/.test(start[0]), '应复用 syncOverlayWindows 的存活结果');
});

// 偶现某同伴（如 GPT）没建出来就一直缺失、只能重启：之前 startAutomatically 只要
// 主窗口 alive 就返回成功，保存设置也只同步一次，没有人再补建。
test('regression: 启动必须等所有槽位窗口都存活，不只看主窗口', () => {
  const fs = require('node:fs');
  const lifecycle = fs.readFileSync(path.join(ROOT, 'src', 'host', 'lifecycle.ts'), 'utf8');
  const start = lifecycle.match(/export async function startAutomatically[\s\S]*?\n\}/);
  assert.ok(start, '缺少 startAutomatically');
  assert.ok(/PET_SURFACES\.every|allAlive/.test(start[0]), '应检查所有槽位窗口，而非只看主窗口');
  // 缺失窗口要有周期补建（创建偶发失败后自动拉起，不用重启）。
  assert.ok(/WINDOW_HEAL_MS/.test(lifecycle), '应有缺失窗口的周期补建定时器');
  assert.ok(/startWindowHeal/.test(lifecycle), '缺失窗口补建应接入 restartTimers');
  assert.ok(/restartTimers\(\);[\s\S]*startWhisper/.test(lifecycle) || /startWhisper\(\);[\s\S]*startWindowHeal\(\)/.test(lifecycle), '重启定时器时应启动补建');
  // 同一批次的窗口并发创建；只有并发失败的槽位才串行补建。
  const overlay = fs.readFileSync(path.join(ROOT, 'src', 'host', 'overlay.ts'), 'utf8');
  const sync = overlay.match(/async function doSyncOverlayWindows[\s\S]*?\n\}/);
  assert.ok(sync && sync[0].includes('Promise.all(toCreate.map(create))'), '创建窗口应并发进行');
  assert.ok(sync && /for \(const surface of toCreate\)/.test(sync[0]), '失败槽位应有串行补建');
  assert.ok(sync && sync[0].includes('aliveMap[surface] === false'), '只应补建失败槽位');
  assert.ok(sync[0].includes('epoch !== windowEpoch'), '关闭窗口后应放弃当前批次');
  // 并发 alive 探活应共享同一轮 ping，避免覆盖 pongWaiters 回调。
  assert.ok(/aliveInFlight/.test(overlay), '并发探活应去重');
});
