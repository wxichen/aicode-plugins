import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('技能正文：五个技能都在，且没有残留的脚本调用', () => {
  for (const id of ['ppt', 'social-card', 'page', 'humanizer', 'voice']) {
    const text = read(`skills/${id}/SKILL.md`);
    assert.ok(text.startsWith('---\nname: '), `${id} 缺少 frontmatter`);
    assert.ok(Buffer.byteLength(text) <= 512 * 1024, `${id} 超过 512 KiB`);
    assert.ok(!/<SKILL_ROOT>/.test(text), `${id} 仍有 <SKILL_ROOT>`);
    assert.ok(!/\bnode scripts\//.test(text), `${id} 仍有 node scripts/`);
    assert.ok(!/git -C/.test(text), `${id} 仍有 git 更新检查`);
  }
});

test('技能正文：调用的是宿主实际工具名', () => {
  const name = (id) => `plugin__wxichen_guizang_design__${id}`;
  const ppt = read('skills/ppt/SKILL.md');
  assert.ok(ppt.includes(name('package')), 'ppt 应引用 package 工具');
  assert.ok(ppt.includes(name('render')), 'ppt 应引用 render 工具');
  const voice = read('skills/voice/SKILL.md');
  assert.ok(voice.includes(name('voice')), 'voice 应引用 voice 工具');
  assert.match(voice, /data:\/\/voice\.md/);
  for (const id of ['ppt', 'social-card', 'page', 'voice']) {
    const text = read(`skills/${id}/SKILL.md`);
    assert.ok(!/(?<!_)\bguizang_(package|render|library|voice)\b/.test(text), `${id} 仍有短工具名`);
  }
});

test('清单：只引用存在的文件，技能与工具 id 唯一', () => {
  const manifest = JSON.parse(read('plugin.json'));
  const exists = (rel) => {
    try {
      read(rel);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(manifest.publisher, manifest.id.split('.')[0]);
  assert.equal(manifest.id, 'wxichen.guizang-design');
  assert.equal(manifest.publisher, 'wxichen');
  assert.equal(manifest.repository, 'https://github.com/wxichen/aicode-plugins');
  assert.equal(manifest.engines.pluginApi, '^1.0.0');
  assert.ok(exists(manifest.runtime.entry), 'runtime.entry 不存在');
  assert.ok(exists(manifest.contributes.configPage), 'configPage 不存在');
  assert.ok(exists(manifest.icon), 'icon 不存在');

  const skillIds = manifest.contributes.skills.map((skill) => skill.id);
  assert.equal(new Set(skillIds).size, skillIds.length);
  for (const skill of manifest.contributes.skills) assert.ok(exists(skill.file), `${skill.file} 不存在`);

  const toolIds = manifest.contributes.tools.map((tool) => tool.id);
  assert.equal(new Set(toolIds).size, toolIds.length);
  for (const tool of manifest.contributes.tools) {
    assert.ok(exists(tool.inputSchema), `${tool.inputSchema} 不存在`);
    const schema = JSON.parse(read(tool.inputSchema));
    assert.equal(schema.type, 'object');
    assert.ok(typeof tool.handler === 'string' && tool.handler.length > 0);
    const description = tool.description['zh-CN'] || tool.description.zh || tool.description.default;
    assert.ok(String(description).length <= 600);
  }

  // 每个 uiEntry 的页面与槽位组合合法
  for (const entry of manifest.contributes.uiEntries) {
    assert.ok(exists(entry.page), `${entry.page} 不存在`);
    assert.equal(Boolean(entry.page) !== Boolean(entry.handler), true, 'page 与 handler 必须二选一');
  }
});

test('技能资产：模板齐全，重复背景图只留一份', () => {
  for (const rel of ['assets/template.html', 'assets/template-swiss.html']) {
    const text = read(`assets/skills/ppt/${rel}`);
    assert.ok(/<!doctype html/i.test(text), `${rel} 不像 HTML`);
  }
  for (const rel of ['style-a/dune.webp', 'style-b/ikb-dot-gradient.webp']) {
    assert.ok(readFileSync(path.join(ROOT, 'assets/skills/ppt/assets/screenshot-backgrounds', rel)).length > 1000);
    assert.throws(() => readFileSync(path.join(ROOT, 'assets/skills/social-card/assets/screenshot-backgrounds', rel)));
  }
});

test('页面文案：中英 key 一致且非空', () => {
  const i18n = JSON.parse(read('src/pages/i18n.json'));
  assert.deepEqual(Object.keys(i18n.zh).sort(), Object.keys(i18n.en).sort());
  for (const [key, value] of Object.entries(i18n.zh)) {
    assert.ok(String(value).length > 0, `zh ${key} 为空`);
    assert.ok(String(i18n.en[key]).length > 0, `en ${key} 为空`);
  }
});

test('示例清单：条目指向真实文件', () => {
  const manifest = JSON.parse(read('assets/examples/manifest.json'));
  assert.ok(manifest.examples.length >= 6);
  for (const example of manifest.examples) {
    assert.ok(readFileSync(path.join(ROOT, 'assets/examples', example.entry)).length > 0, `${example.id} 入口缺失`);
    for (const file of example.files || []) {
      assert.ok(readFileSync(path.join(ROOT, 'assets/examples', file)).length > 0, `${example.id} 的 ${file} 缺失`);
    }
    if (example.thumb) {
      assert.ok(readFileSync(path.join(ROOT, 'assets/examples', example.thumb)).length > 0);
    }
  }
});

test('构建产物：页面与运行时都在，且没有 import.meta', () => {
  const manifest = JSON.parse(read('plugin.json'));
  const entry = readFileSync(path.join(ROOT, manifest.runtime.entry), 'utf8');
  assert.ok(!/import\.meta/.test(entry), 'CJS 产物里不能有 import.meta');
  assert.ok(entry.includes('definePlugin') || entry.includes('tool.invoke') || entry.includes('handlers'));
  const page = readFileSync(path.join(ROOT, manifest.contributes.configPage), 'utf8');
  assert.ok(page.includes('<div id="app">'), '页面缺少挂载点');
  assert.ok(!page.includes('/__aicode/theme.css') === false, '页面应引用宿主主题');
});

test('渲染依赖：提示指向插件数据目录，而不是全局安装', () => {
  const social = read('skills/social-card/SKILL.md');
  assert.match(social, /runtime-deps\/node_modules/, '出图依赖要装进插件数据目录');
  assert.ok(!/npm i -g playwright/.test(read('src/lib/render.ts')), 'ESM 解析不到全局包，不能提示全局安装');
});

test('插件名字：界面与商店用「设计工坊」，不再出现繁体', () => {
  const manifest = JSON.parse(read('plugin.json'));
  assert.equal(manifest.name['zh-CN'], '设计工坊');
  assert.equal(manifest.name.default, 'Design Studio');
  const i18n = JSON.parse(read('src/pages/i18n.json'));
  assert.equal(i18n.zh['brand.name'], '设计工坊');
  const offenders = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (/\.(md|json|ts|vue|html|css|mjs)$/.test(entry.name) && /歸/.test(read(child))) offenders.push(child);
    }
  };
  walk('src');
  walk('skills');
  walk('assets');
  assert.deepEqual(offenders, [], `这些文件仍有繁体：${offenders.join(', ')}`);
});

test('语气档案：模板里不再用渲染函数子组件（scoped 样式到不了它的内部元素）', () => {
  const page = read('src/pages/config.vue');
  assert.ok(!/defineComponent\(\{/.test(page), '模板内联渲染，不要退回渲染函数组件');
  assert.ok(!/<voice-panel/.test(page), '语气档案面板应内联在模板里');
  // pre 与状态点的样式必须是普通作用域选择器，而不是靠 :deep 穿透
  assert.match(page, /\.gz-profile pre \{/);
  assert.match(page, /\.gz-state::before \{/);
  assert.ok(!/:deep\(/.test(page), '不再需要 :deep');
});

test('页面文案：实体字符不会以字面形式显示', () => {
  const i18n = JSON.parse(read('src/pages/i18n.json'));
  for (const [key, value] of Object.entries(i18n.zh)) {
    assert.ok(!/&lt;|&gt;|&amp;/.test(String(value)), `zh ${key} 含有会被字面显示的实体`);
  }
});
