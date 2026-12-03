# aicode-plugins

AiCode 插件源码集合。每个插件一个子目录，通过本仓库的 GitHub Release 发布可直接安装的插件包。

| 插件 | 目录 | 插件 ID | 安装包资产名 |
| --- | --- | --- | --- |
| AiCode 桌宠 | `dsh-pet/` | `wxichen.dsh-pet` | `wxichen.dsh-pet_<version>.zip` |
| 设计工坊 | `guizang-design/` | `wxichen.guizang-design` | `wxichen.guizang-design_<version>.zip` |

## 构建

每个插件都是独立的 TypeScript + Vue 项目，在插件目录内构建：

```bash
cd dsh-pet
npm install
npm run typecheck   # vue-tsc，含 .vue 模板
npm run build       # 产出 dist/main.js 与 pages/
npm test            # 核心纯逻辑单测 + 端到端测试
```

构建产物 `dist/` 与 `pages/` 不入库，由打包步骤生成。

`npm run build` 还会把 `assets/catalog.json` 内联进 `src/catalog-data.ts`：
进程读不到插件包内的资源，但需要清单来校验播放请求与列出动画。

## 素材

桌宠动画来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（MIT），共 106 段 640×360 的
VP9 透明动画。全部打包会超出插件 32 MiB 的解压上限，因此：

- 15 个核心动画随插件包分发，开箱即用；
- 其余 91 个在设置页按需下载到插件数据目录，不会同步、不占包体；
- `assets/catalog.json` 记录每个动画的分类、可见像素包围盒与角色脚底锚点，
  由逐帧 alpha 分析得出，渲染时据此归一尺寸与取景。

下载源默认指向本仓库的 `pet-assets-v1` Release，可在设置里改成自建镜像。

## 发布

1. 更新插件目录下 `plugin.json` 与 `package.json` 的 `version`；
2. 构建并跑测试；
3. 只把 `plugin.json dist pages schemas assets` 打进 zip（zip 根目录直接是 `plugin.json`）；
   注意包体上限是压缩后 16 MiB、解压后 32 MiB、单文件 4 MiB；
4. 把产物重命名为 `{插件ID}_{版本}.zip`，作为 Release 资产上传；
5. 在 `AiCode-Plugins-Store` 的 `index.json` 更新该插件条目，`name` 与 `description` 需与 `plugin.json` 逐字一致。

资产名必须是 `{插件ID}_{版本}.zip`，否则 AiCode 插件商店按索引查找时会报「未找到插件资产」。
只推送代码而不发 Release，商店不会提示更新。

## 许可

MIT。

- 桌宠美术与动画素材来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。
- 桌宠插件内的音乐搜索与账号登录，接口约定参考自 [umr-xiaomai/kgka_Music_hl](https://github.com/umr-xiaomai/kgka_Music_hl)，
  为独立实现（未复制其源码）；默认接口地址是该项目的公开服务 `https://music.api.hoilai.cn`，可在插件设置里改为自建地址。
  使用前请自行确认该服务的可用性与使用条款。
