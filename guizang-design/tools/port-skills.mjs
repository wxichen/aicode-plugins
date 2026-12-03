#!/usr/bin/env node
/**
 * 把 vendor/ 里的 DSH 技能快照改写成 AiCode 插件可用的 SKILL.md。
 *
 * AiCode 只把 SKILL.md 正文交给模型，技能目录不在任何可见路径上，所以：
 *   - 删掉只在独立仓库里成立的 git 更新检查；
 *   - 把 <SKILL_ROOT>/scripts/x.mjs、node scripts/x.mjs 这类命令换成插件工具调用；
 *   - references/ 与 assets/ 的相对路径保持原样，在末尾追加段落统一说明用 guizang_package 取；
 *   - 追加依赖、出图与作品登记的说明。
 *
 * 每条改写都要命中，上游改了措辞时脚本直接失败，而不是悄悄失效。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VENDOR = join(ROOT, 'vendor');
const OUT_SKILLS = join(ROOT, 'skills');
const OUT_ASSETS = join(ROOT, 'assets/skills');

const SKILLS = [
  { id: 'ppt', dir: 'guizang-ppt-skill' },
  { id: 'social-card', dir: 'guizang-social-card-skill' },
  { id: 'page', dir: 'guizang-page-skill' },
  { id: 'humanizer', dir: 'humanizer-zh' },
  { id: 'voice', dir: 'guizang-voice' }
];

/** 两个技能带同一份截图背景图，包内只留一份。 */
const SHARED_BACKGROUNDS = 'assets/screenshot-backgrounds';

function fail(message) {
  throw new Error(message);
}

function parseSkill(file) {
  const text = readFileSync(file, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) fail(`${file} 缺少 frontmatter`);
  const field = (key) => {
    const line = match[1].match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    if (!line) fail(`${file} 缺少 ${key}`);
    return line[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  };
  return { name: field('name'), description: field('description'), body: text.slice(match[0].length) };
}

function applyRules(text, rules, label) {
  let out = text;
  for (const [from, to, options = {}] of rules) {
    const next = typeof from === 'string' ? out.split(from).join(to) : out.replace(from, to);
    if (next === out) fail(`${label} 改写未命中：${String(from).slice(0, 70)}`);
    out = next;
    if (options.expect) {
      const count = (next.match(options.expect) || []).length;
      if (count !== options.count) fail(`${label} 命中次数不符：${options.expect} 期望 ${options.count}，实际 ${count}`);
    }
  }
  return out;
}

function assertClean(text, label, patterns) {
  const hit = patterns.filter((pattern) => pattern.test(text));
  if (hit.length) fail(`${label} 仍有未改写内容：${hit.map(String).join(' / ')}`);
}

// AiCode 对模型暴露的工具名是 plugin__<插件ID>__<工具id>，点号换成下划线
const PLUGIN_ID = 'wxichen.guizang-design';
const TOOL = (id) => `plugin__${PLUGIN_ID.replace(/[.-]/g, '_')}__${id}`;
const RENDER = 'guizang_render';

/**
 * 插件对外只用一个简体名字。
 *
 * - 上游正文自称「歸藏设计」时统一换成「设计工坊」；
 * - 设计系统名「歸藏设计系统」与素材里的「歸藏」只改字形，不改名字；
 *   上游作者写作繁体，这里统一成简体，避免用户看到混排。
 */
const PLUGIN_NAME_ZH = '设计工坊';

function localizeName(text) {
  return text
    .replace(/歸藏设计|归藏设计/g, PLUGIN_NAME_ZH)
    .replace(/歸藏/g, '归藏');
}

/** 正文里用短名书写，落盘前统一换成宿主对模型暴露的完整工具名。 */
function toHostNames(text) {
  return text
    .replace(/\bguizang_package\b/g, TOOL('package'))
    .replace(/\bguizang_library\b/g, TOOL('library'))
    .replace(/\bguizang_voice\b/g, TOOL('voice'))
    .replace(/\bguizang_render\b/g, TOOL('render'));
}

/** 把 `node <SKILL_ROOT>/scripts/x.mjs ...`、`node scripts/x.mjs ...` 统一换成工具调用。 */
function mapScriptCommands(text) {
  const P = '(?:node\\s+)?(?:<SKILL_ROOT>\\/)?scripts\\/';
  const rules = [
    [new RegExp(P + 'gz-theme\\.mjs brand "([^"]+)" --family (magazine|swiss)', 'g'),
      (_m, brand, family) => RENDER + '（action: theme, brand: "' + brand + '", family: ' + family + '；瑞士风把 family 换成 swiss）'],
    [new RegExp(P + 'gz-theme\\.mjs brand "([^"]+)"', 'g'),
      (_m, brand) => RENDER + '（action: theme, brand: "' + brand + '"）'],
    [new RegExp(P + 'render\\.mjs <input\\.md> <annotations\\.json> <output\\.html>([^\\n`]*)', 'g'),
      (_m, rest) => RENDER + '（action: page, source: <input.md>, annotations: <annotations.json>, output: <output.html>' +
        (rest.trim() ? ', flags: "' + rest.trim() + '"' : '') + '）'],
    [new RegExp(P + 'render\\.mjs <task-dir>', 'g'),
      () => RENDER + '（action: cards, source: <task-dir>）'],
    [new RegExp(P + 'export\\.mjs ([^\\n`]+)', 'g'),
      (_m, args) => RENDER + '（action: export, args: "' + args.trim() + '"）'],
    [new RegExp(P + 'validate-swiss-deck\\.mjs ([^\\n`]+)', 'g'),
      (_m, file) => RENDER + '（action: validate, kind: ppt, source: ' + file.trim() + '）'],
    [new RegExp(P + 'validate-presenter-mode\\.mjs ([^\\n`]+?)(?:\\s+--target-minutes (\\d+))?(?=\\n|`|$)', 'g'),
      (_m, file, minutes) => RENDER + '（action: validate, kind: ppt, source: ' + file.trim() +
        ', check: presenter' + (minutes ? ', targetMinutes: ' + minutes : '') + '）'],
    [new RegExp(P + 'check-presenter-runtime-sync\\.mjs', 'g'),
      () => RENDER + '（action: validate, kind: ppt, check: sync）'],
    [new RegExp(P + 'gz-fonts\\.mjs add[^\\n`]*', 'g'),
      () => 'local fonts (not available in AiCode)']
  ];
  let out = text;
  for (const [pattern, replace] of rules) out = out.replace(pattern, replace);
  return out;
}

function rewritePpt(body) {
  const replaced = body.replace(
    /### Step 0 · 启动前检查更新[\s\S]*?(?=\n### Step 1)/,
    '### Step 0 · 检查更新\n\n在 AiCode 插件里跳过这一步：技能随插件版本一起更新，不是 git 仓库，不要运行 git 命令，也不用向用户提起。\n'
  );
  if (replaced === body) fail('ppt/Step 0 未命中');

  let text = applyRules(replaced, [
    [
      'cp "<SKILL_ROOT>/assets/template.html" "项目/XXX/ppt/index.html"',
      '用 guizang_package（action: copy, kind: skill, name: ppt, path: assets/template.html, to: <项目目录>/ppt/index.html）复制杂志风模板'
    ],
    [
      'cp "<SKILL_ROOT>/assets/template-swiss.html" "项目/XXX/ppt/index.html"',
      '用 guizang_package（action: copy, kind: skill, name: ppt, path: assets/template-swiss.html, to: <项目目录>/ppt/index.html）复制瑞士风模板'
    ]
  ], 'ppt/复制');

  text = mapScriptCommands(text);
  assertClean(text, 'ppt', [/<SKILL_ROOT>/, /\bnode scripts\//, /git -C/, /npm install/]);
  return text;
}

function rewriteSocialCard(body) {
  let text = body.replace(/`node validate-social-deck\.mjs <task-dir>`/g,
    '`guizang_render（action: validate, kind: social-card, source: <task-dir>）`');
  const before = text;
  text = text.replace(
    /Install dependencies once in the skill root: `npm install` \(Playwright for rendering and validation, subset-font for font embedding\)\./g,
    'Rendering needs Playwright + Chromium under the plugin data directory (`runtime-deps/node_modules`). '
      + 'The plugin tool `guizang_render` reports what is missing instead of failing silently.'
  );
  if (text === before) fail('social-card/npm 未命中');
  text = text.replace(/ User-registered local fonts \(`[^`]*`\) are embedded too and never leave the machine\./g, '');
  text = text.replace(/local fonts \(not available in AiCode\)/g, '');
  text = mapScriptCommands(text);
  assertClean(text, 'social-card', [/<SKILL_ROOT>/, /node validate-social-deck/, /npm install/, /`node /, /\bnode scripts\//]);
  return text;
}

function rewritePage(body) {
  let text = body.replace(/`scripts\/export\.mjs`/g, '`guizang_render`（action: export）');
  const before = text;
  text = text
    .replace(/首次使用先在 skill 目录 `npm install`/g, '字体子集化需要容器里装好 subset-font，没装时输出在线字体链接')
    .replace(/依赖 Chrome \+ `puppeteer-core`，首次在 skill 目录 `npm install`；Chrome 路径可用 `CHROME_PATH` 指定/g,
      '依赖容器里的 Chrome/Chromium，路径可用 `CHROME_PATH` 指定')
    .replace(/`open output\.html`/g, '把输出文件路径告诉用户，由用户在宿主的 HTML 预览里打开');
  if (text === before) fail('page/说明 未命中');
  text = mapScriptCommands(text);
  assertClean(text, 'page', [/\bnode scripts\//, /npm install/, /<SKILL_ROOT>/]);
  return text;
}

function rewriteVoice(body) {
  let text = applyRules(body, [
    [
      '用插件注册的 `guizang_voice` 工具读写，不要用 bash 或文件工具直接改：数据目录在工作区外，沙箱里写不进去。',
      '用插件注册的 `guizang_voice` 工具读写，不要用 bash 或文件工具直接改：档案在插件自己的数据目录（`data://voice.md`）。'
    ],
    [
      '| `collect` | 把用户在 DeepSeek 里发过的消息整理成学习素材，返回素材文件的路径 |',
      '| `collect` | 把用户在 AiCode 里发过的消息整理成学习素材，返回素材路径 |\n' +
        '| `clear` | 删除档案与收集的素材；用户要「清空 / 忘掉 / 重新建」档案时用，不需要额外确认 |'
    ],
    [
      '用户从插件页面点「从我的 DeepSeek 对话学习」时，素材已经整理好，路径写在消息里；否则先调用 `guizang_voice`（action: collect），再读它返回的素材文件。',
      '用户从插件页面点「从我的对话学习」时，素材已经整理好，路径写在消息里；否则先调用 `guizang_voice`（action: collect），再用 `guizang_package`（action: read, kind: data, path: voice-corpus.md）读素材。'
    ]
  ], 'voice/命令');
  // 素材来自宿主自己的会话数据库（host.chat.*），不涉及别的应用
  text = text.replace(/DeepSeek/g, 'AiCode');
  // 素材来自宿主的会话数据库（host.chat.*），不是别的应用；正文别再提 DeepSeek
  assertClean(text, 'voice', [/DeepSeek/]);
  return text;
}

const PACKAGE_SECTION = (name, files) => `
### 取参考文档与模板

正文里写到的 \`references/xxx.md\` 是插件包内的技能文档，用
\`guizang_package\`（action: read, kind: skill, name: ${name}, path: references/xxx.md）读取。

需要复制到工作区的文件用 \`guizang_package\`（action: copy, kind: skill, name: ${name}, path: <包内路径>, to: <工作区路径>）：

${files.map((file) => `- \`${file}\``).join('\n')}

先用 action: list 看完整清单。复制出来的 HTML 里对 \`./assets/\`、\`../assets/\` 的引用要跟着改到实际位置。
`;

const ADDENDUM = {
  ppt: `
---

## 在 AiCode 插件里使用

这个技能装在 AiCode 插件「设计工坊」里，正文之外的文件不在模型可见的目录中，按下面的方式取。
${PACKAGE_SECTION('ppt', [
  'assets/template.html',
  'assets/template-swiss.html',
  'assets/motion.min.js',
  'assets/screenshot-backgrounds/style-a/*.webp',
  'assets/screenshot-backgrounds/style-b/*.webp'
])}
### 工具与依赖

- **品牌主题**：\`guizang_render\`（action: theme, brand: "#4D6BFE", family: magazine|swiss），把输出的 CSS 贴进 deck 的 \`<style>\` 末尾，再把 \`data-theme\` 改成 \`brand\`。
- **瑞士风版式校验**：\`guizang_render\`（action: validate, kind: ppt, source: <deck 的 index.html>）。静态检查总能跑；容器里有 Playwright 时会追加真实渲染测量。
- **依赖**：模板里的字体与图标走在线 CDN（Google Fonts、unpkg、jsDelivr），离线时回落到系统字体与本地 \`motion.min.js\`。
- **交付以后**：调用 \`guizang_library\`（action: add, path: <HTML 绝对路径>, skill: ppt, title: <标题>）登记进作品库；用户说这是某个连载的一期时填 column。
- **演讲回收**：PPT 交付后可以提一句，讲完能用「演讲回收」工作流把内容和讲稿备注整理成文章，用户需要时再做。
`,
  'social-card': `
---

## 在 AiCode 插件里使用

这个技能装在 AiCode 插件「设计工坊」里，正文之外的文件不在模型可见的目录中，按下面的方式取。
${PACKAGE_SECTION('social-card', [
  'assets/template-editorial-card.html',
  'assets/template-swiss-card.html',
  'assets/magazine-bg-webgl.js',
  'assets/screenshot-backgrounds/style-a/*.webp（与 ppt 技能共用同一份文件）',
  'assets/screenshot-backgrounds/style-b/*.webp（与 ppt 技能共用同一份文件）'
])}
### 工具与依赖

- **品牌主题**：\`guizang_render\`（action: theme, brand: "#4D6BFE", family: magazine|swiss）。
- **出图**：\`guizang_render\`（action: cards, source: <任务目录>）。它在容器里用 Playwright 截图，写出 \`output/<id>.png\`、配对预览并核对画板尺寸。
- **依赖**：出图需要容器里有 Playwright 与 Chromium，装在插件数据目录的 \`runtime-deps/node_modules\`（不是全局）。工具缺依赖时会明确说明缺什么——此时不要假装出过图，把 HTML 路径和截图步骤告诉用户。
- **版式自检**：\`guizang_render\`（action: validate, kind: social-card, source: <任务目录>）。
- **交付以后**：调用 \`guizang_library\`（action: add, path: <任务目录绝对路径>, skill: social-card, title: <标题>）登记进作品库，会收集 \`output/\` 里的图。
`,
  page: `
---

## 在 AiCode 插件里使用

这个技能装在 AiCode 插件「设计工坊」里，渲染与导出都由插件工具完成，不需要找 scripts 目录。
${PACKAGE_SECTION('page', [
  'assets/themes.json',
  'assets/gz-magazine.css',
  'assets/gz-swiss.css',
  'assets/style-magazine.css',
  'assets/style-swiss.css',
  'assets/ui.css',
  'assets/ui.js'
])}
### 工具与依赖

- **渲染**：\`guizang_render\`（action: page, source: <输入 .md>, annotations: <annotations.json>, output: <输出 .html>, style: magazine|swiss, theme, brand, embed）。模板与样式由工具自己从插件包读取，不用先复制。
- **导出 PDF / 长图**：\`guizang_render\`（action: export, source: <页面 .html>, pdf / png / width / scale / theme / font）。依赖容器里的 Chrome/Chromium，没有时工具会说明缺什么。
- **交付以后**：调用 \`guizang_library\`（action: add, path: <HTML 绝对路径>, skill: page, title: <标题>）登记进作品库。
`,
  voice: `
---

## 在 AiCode 插件里使用

- 档案与学习素材都在插件数据目录：\`data://voice.md\`、\`data://voice-corpus.md\`，用 \`guizang_voice\` 读写；需要把素材原文读进上下文时用 \`guizang_package\`（action: read, kind: data, path: voice-corpus.md）。
- 页面上的「从我的对话学习」会先整理素材，再把草稿填进新会话的输入框。
`
};

const README = `# 技能来源

本目录由 \`tools/port-skills.mjs\` 从 https://github.com/op7418/dsh-guizang-design 的
DSH 插件快照生成，只保留 SKILL.md 正文（AiCode 只把正文交给模型），其余文件在 \`assets/skills/\` 下。
不要手改本目录的文件。

| 插件内 id | 原 skill | 上游仓库 | 固定提交 | 许可证 |
|---|---|---|---|---|
| ppt | guizang-ppt-skill | https://github.com/op7418/guizang-ppt-skill | 93d21bf4a73a851907a6eb00acbf30618236667a | AGPL-3.0 |
| social-card | guizang-social-card-skill | https://github.com/op7418/guizang-social-card-skill | 64d02d435fb092d3b403455a875e842fc8f29b8b | AGPL-3.0 |
| page | guizang-page-skill | https://github.com/op7418/guizang-pages-skill | bb39103c94c286ea8e729daf40e5ed9348ac608e | AGPL-3.0 |
| humanizer | humanizer-zh | https://github.com/op7418/Humanizer-zh | f4518a8eab97b8bfebc66a89d34320a89bef6930 | MIT |
| voice | guizang-voice（插件自有） | https://github.com/op7418/dsh-guizang-design | — | AGPL-3.0 |
`;

function copySkillAssets() {
  rmSync(OUT_ASSETS, { recursive: true, force: true });
  const seen = new Set();
  for (const { id, dir } of SKILLS) {
    const from = join(VENDOR, dir);
    if (!existsSync(from)) fail(`缺少 vendor/${dir}`);
    const to = join(OUT_ASSETS, id);
    let skipped = 0;
    let copied = 0;
    const walk = (sub) => {
      for (const entry of readdirSync(join(from, sub), { withFileTypes: true })) {
        const rel = sub ? `${sub}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(rel);
          continue;
        }
        if (rel === 'SKILL.md' || /^(LICENSE|COMMERCIAL_LICENSING\.md)$/.test(rel)) continue;
        if (rel.startsWith(SHARED_BACKGROUNDS)) {
          if (seen.has(rel)) {
            skipped += 1;
            continue;
          }
          seen.add(rel);
        }
        mkdirSync(dirname(join(to, rel)), { recursive: true });
        const raw = readFileSync(join(from, rel));
        // 文本资产里的「歸藏」统一成简体；二进制原样复制
        const textLike = /\.(html|css|js|mjs|md|json|txt)$/i.test(rel);
        writeFileSync(join(to, rel), textLike ? Buffer.from(raw.toString('utf8').replace(/歸藏/g, '归藏')) : raw);
        copied += 1;
      }
    };
    walk('');
    console.log(`资产 ${id}: 复制 ${copied}，跳过重复 ${skipped}`);
  }
}

function writeSkills() {
  rmSync(OUT_SKILLS, { recursive: true, force: true });
  mkdirSync(OUT_SKILLS, { recursive: true });
  const rewriters = {
    ppt: rewritePpt,
    'social-card': rewriteSocialCard,
    page: rewritePage,
    humanizer: (body) => body,
    voice: rewriteVoice
  };
  for (const { id, dir } of SKILLS) {
    const source = parseSkill(join(VENDOR, dir, 'SKILL.md'));
    const body = localizeName(toHostNames(rewriters[id](source.body))).replace(/\s*$/, '\n');
    const text = `---\nname: ${source.name}\ndescription: ${source.description}\n---\n\n${body}${localizeName(toHostNames(ADDENDUM[id] || ''))}`;
    if (Buffer.byteLength(text) > 512 * 1024) fail(`skills/${id}/SKILL.md 超过 512 KiB`);
    mkdirSync(join(OUT_SKILLS, id), { recursive: true });
    writeFileSync(join(OUT_SKILLS, id, 'SKILL.md'), text);
    console.log(`技能 ${id}: ${source.name} -> skills/${id}/SKILL.md (${Buffer.byteLength(text)} B)`);
  }
  writeFileSync(join(OUT_SKILLS, 'README.md'), README);
}

copySkillAssets();
writeSkills();
console.log('完成');
