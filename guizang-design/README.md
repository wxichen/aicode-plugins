# 设计工坊 · AiCode 插件

把 [op7418/dsh-guizang-design](https://github.com/op7418/dsh-guizang-design)（DeepSeek Harness 插件）移植成 AiCode 插件。
插件 id 为 `wxichen.guizang-design`（发布后不可修改），界面与商店里显示的名字是「设计工坊」。

- 五个技能：网页 PPT、图文卡片、网页排版、去 AI 味、语气档案；
- 作品库：交付的作品登记进来，可以「做同款」接着做下一份；
- 内容生产工作流：一篇文章三种出口、先去 AI 味再排版、演讲回收、品牌套件、封面矩阵、中英双版本；
- 侧栏页面：概览、我的作品、内容生产工作流、语气档案、官方示例、设置。

## 构建

```bash
npm install
npm run port      # 从 vendor/ 生成 skills/ 与 assets/skills/
npm run typecheck
npm run build     # 产物：dist/main.js 与 dist/pages/
npm run package   # 体检并生成 plugin-packages/wxichen.guizang-design_<version>.zip
npm test          # 包内容检查 + handler 单测（含 SSH 路径分支）
```

`vendor/` 是上游插件的快照（技能正文与脚本），`tools/port-skills.mjs` 负责把技能正文改写成
AiCode 版本：去掉 git 更新检查、把 `<SKILL_ROOT>/scripts/*.mjs` 换成插件工具调用、
把工具名换成宿主实际暴露的 `plugin__wxichen_guizang_design__*`。上游更新时替换 `vendor/` 后重跑 `npm run port`。

## 与 DSH 版的差异

| 能力 | DSH 版 | 这个版本 |
|---|---|---|
| 技能 | `ctx.skills.registerProvider`，加载时改写正文并给出 `SKILL_ROOT` | `contributes.skills`；AiCode 只把 SKILL.md 正文交给模型，正文改成调用插件工具 |
| 参考文档 / 模板 / 背景图 | 技能目录内直接读 | `package` 工具（list / read / copy），包内 `assets/skills/` |
| 作品库 | `$DSH_HOME/guizang-design/library.json` | 宿主 `data://library.json`（跨升级保留，卸载清理） |
| 语气档案 | `guizang_voice` + DSH 会话 jsonl | `voice` 工具；素材改从 `host.chat.*` 读当前工作区会话 |
| 页面 | 侧栏 iframe + webServer 路由 | `uiEntries.drawer.footer` + `configPage` 的 Vue 页面，数据走 `aicode.invoke` |
| 作品预览 | 页面内 iframe | 卡片用封面图（data URL）；HTML 作品可生成预览图，存在 `data://thumbs/`（页面 CSP `frame-src 'none'`，不能内嵌 iframe） |
| 开新对话 | `ctx.uiWorkspace.startSession` | `aicode.chat.createSession` + `setDraft` + `openSession` |
| 脚本 | 直接 `node scripts/*.mjs` | `render` 工具在插件进程里 execFile 调用包内脚本 |
| 缩略图 | Playwright 截图存 jpg | `library`（action: thumb）用 Playwright 截 960×720 存 PNG 到 `data://thumbs/`；本地模式可用 |

## 数据与执行环境

- 插件数据的读写全部走 `host.fs` 的 `data://`：本地模式指向手机容器，SSH 模式指向远端，两侧始终一致。
- 作品登记、缺失判断与封面读取同样走 `host.fs`（`stat` / `list` / `readBinary`），用的是**当前执行环境**的真实路径；
  SSH 模式下传远端路径即可，不需要切回本地。
- 预览图例外：截图脚本跑在插件进程所在的手机容器里，SSH 模式下读不到远端作品文件，
  `library`（action: thumb）会直接说明只能在本地模式生成。
- 渲染脚本跑在插件进程所在的手机容器里，只能读容器内的文件；SSH 模式下 `render` 的工具会提前说明
  路径不可达，而不是抛一个没有上下文的 ENOENT。

## 依赖与限制

- **卡片出图与 PDF / 长图导出**需要手机容器里装好 Playwright + Chromium（约 150 MB，不进插件包）。
  ESM 的裸 import 不读 `NODE_PATH`，`npm i -g` 装到全局也解析不到，所以依赖装进插件数据目录的
  `runtime-deps/`，由 `render` 挂进子进程的 `NODE_PATH`：
  `cd <插件数据目录>/runtime-deps && npm i playwright && npx playwright install chromium`。
  `render`（action: status）会报告缺什么；作品预览图同样依赖它。
- Chromium 还需要系统运行库（libatk、libcairo、libpango 等）；缺了 `npx playwright install-deps` 会列出来。
- 模板里的字体与图标走在线 CDN（Google Fonts、unpkg、jsDelivr），离线时回落到系统字体。
- 作品 HTML 不能在插件页内预览；请用宿主的 HTML 预览打开。

## 许可证

插件本体与 ppt / social-card / page / voice 四个技能沿用上游 **AGPL-3.0**，humanizer-zh 为 **MIT**。
各技能上游仓库与固定提交见 `skills/README.md`。
