# 交接说明：桌宠插件（角色包已回退）

最后更新：2026-12-04。工作区 `~/workspace/aicode-plugins`。

## 一句话状态

**角色包功能已整体回退**，只保留 UI 重做与镜像加速。版本 1.1.0 可发商店。
角色包的问题不在实现细节，而在宿主更新插件时的窗口复用机制，
无法从插件侧可靠修正。

## 当前包含

- **UI 全部重做**：`settings-ui.css` + `ui/tab-*.vue`，不依赖宿主 `aicode-*` 组件
- **镜像加速**：`host/mirrors.ts`，扩充动画下载 60s → 11.7s
- **UA + 重定向上限**：`assetPack.ts` 的真实修复
- **诊断日志**：`[config]` / `[diag]` 前缀，便于排查尺寸问题

## 已移除

- 角色包：`core/pets.ts`、`packStore.ts`、`packs.ts`、`sprite.ts`、`pets-panel.vue`
- 「角色」页签、「更新后自动重启桌宠」开关
- GitHub Release `pet-packs-v1`
- `LICENSE` / `THIRD-PARTY-NOTICES.md`（为角色素材授权而加）

角色包完整实现备份在 `git stash@{0}`，需要时可取回。

## 为什么放弃角色包

真机日志确认了完整链路：

1. 插件更新时宿主 `PluginToolManager` 调 `overlayManager.reloadPlugin()`
2. 该方法**沿用旧窗口尺寸**重建（`widthDp = previousWidth`）
3. 且 `reloadPlugin` **不触发 `hooks.boot`**（那绑定的是 `app.started`）
4. 页面侧 `aicode.overlay.resize()` 调用后，窗口长期卡在 48×56 dp 不动

尝试过且均无效的修法：等配置就绪再建窗、读回真实尺寸核对、
`fitBodyToCanvas` 自动收缩、`pet.ping/pong` 真实探活。

**根因判断**：更新场景下页面与宿主浮层通道失配
（日志反复出现 `window.__aicodeOverlayMessage is not a function`），
resize 请求未能真正生效。这属于宿主侧机制，插件无法可靠绕过。

## 未解决的遗留问题

**更新插件后桌宠尺寸不对**（有时偏大、有时偏小），
需要手动重启插件或进一次配置页恢复。影响有限，暂不处理。

若后续要再战，建议方向：

- 先查清 `window.__aicodeOverlayMessage` 为何缺失（页面脚本执行早于宿主注入？）
- 或改用「销毁重建」而非 resize：插件侧主动 `close()` 后重新 `create()`

## 发布

```bash
cd dsh-pet && npm run typecheck && npm run build && npm test
cd .. && node scripts/pack-plugin.mjs dsh-pet
# 产物：dsh-pet/dist-zip/wxichen.dsh-pet_1.1.0.zip
# 资产名必须是 {id}_{version}.zip
```

发布后同步商店 `AiCode-Plugins-Store` 的 `index.json` 里 version。
