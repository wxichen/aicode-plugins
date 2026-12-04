# 云取网盘插件 交接文档

> 最后更新：1.4.0（已交付并验证可用）。下一阶段目标：视频解析、文件管理写操作、HLS、剪贴板识别。

## 一、工程位置与基本命令

```
源码：~/workspace/aicode-plugins/yunget/
侧载：~/.aicode/plugin-dev/wxichen.yunget/   （SSH 模式下侧载无效，只能打包手动导入）
产物：yunget/dist-zip/wxichen.yunget_<version>.zip
```

```bash
cd ~/workspace/aicode-plugins/yunget
npm run typecheck    # vue-tsc，含 .vue 模板
npm run build        # 产出 dist/main.js 与 dist/pages/
npm test             # 37 项单测 + 21 项端到端
cd .. && node scripts/pack-plugin.mjs yunget    # 打包，产物在 yunget/dist-zip/
```

发布前必查：`python3 -c "import json,jsonschema;jsonschema.validate(json.load(open('plugin.json')),json.load(open('/tmp/plugin.schema.json')))"`
（schema 在 /tmp，可能已被清；可重新从 `https://raw.githubusercontent.com/jieapi/AiCode/main/plugins/schema/plugin.schema.json` 取）

## 二、架构与关键约束（改动前必读）

### 1. 上传/下载都不经过插件进程
插件进程跑在**手机容器**，工作区文件与下载目录在**执行环境**（SSH 时是远端服务器）。
- 上传：`src/net/exec.ts` 用 curl 让执行环境自己读文件发送，插件只算签名、写请求头。
- 下载：`src/jobs/download.ts` 用 `host.terminal.run` 起命令，按 `.part` 体积算进度。

### 2. 路径给 shell 用之前必须处理 `~`
`shellQuote('~/Downloads/x')` 会让 `~` 不展开，curl 写成字面目录 → 下载失败。
用 `download.ts` 里的 `shellPath()`，把 `~/` 换成 `"$HOME"'/...`。**这个坑踩过两次。**

### 3. 完成判定必须以文件为准
退出码 0 不代表成功。必须 `stat` 目标文件存在且非空，否则会误报「已完成」。

### 4. 各平台"未登录也返回 success"
夸克 `account/info` 未登录时返回 `success:true` + 空 `data`。
`verify()` 必须检查 `data` 里有账号标识（nickname/mobilekps/user_id）。

### 5. 分享内子目录
`resolveShare(shareId, password, parentId)` 支持进子目录，10 家都已实现。
分享文件取链一般要先转存（夸克 `21001` 表示需要先转存）。

### 6. 环境探测按执行环境隔离
`src/jobs/engine.ts` 的探测结果缓存 5 分钟；SSH 下与本地容器是两套环境。

## 三、已实现的功能

### 10 家平台
quark / uc / xunlei / pan123 / pan115 / c139 / guangya / lanzou / ilanzou / baidu

每家实现 `resolveShare` / `listDir` / `downloadUrl` / `upload` / `verify`。
鉴权差异：
| 平台 | 鉴权要点 |
|---|---|
| 夸克/UC | Cookie，`__puus` 需回写；OSS V1 签名分片上传 |
| 迅雷 | 10 盐 captcha_sign + 设备指纹；S3 上传；短信登录 |
| 123 | token；`auth-key/auth-value` 签名；预签名上传 + S3 兜底；账号密码登录 |
| 115 | Cookie(UID/CID/SEID/KID)；`crypto115.ts` 私有 RSA+XOR 双向加解密；单次表单上传 |
| 139 | 分享 AES-CBC；个人盘 mcloud-sign；分片 PUT 到 OBS |
| 光鸭 | 必须带 `did`/`dt`/`traceparent`；OSS 分片；短信登录 |
| 蓝奏云 | HTML 手动重定向 + 分 host cookie jar + acw_sc__v2 置换；单次 multipart |
| 蓝奏优享 | AES-ECB 时间戳；七牛上传 |
| 百度 | SAPI 三级取链 + RC4；4 MiB 分块上传 |

### 7 个 AI 工具
`status` / `resolve` / `list` / `download` / `upload` / `login` / `jobs`

### 页面
- `src/pages/config.vue`：账号管理（三种登录方式切换）、下载目录、能力说明
- `src/pages/files.vue`：个人网盘 / 分享链接 / 下载任务三视图，含多选下载、目录面包屑

## 四、真实账号验证状态

| 能力 | 验证情况 |
|---|---|
| 夸克 列目录/取链/下载/上传 | ✅ 真实账号验证通过 |
| 夸克 分享解析 + 子目录 | ✅ 验证通过（分享 b0e1c6e0252c） |
| 夸克 空账号（0 文件） | ✅ 正常返回，不误判 |
| 其余 8 家 | ⚠️ 有端到端替身测试，无真实账号验证 |
| 蓝奏云 | ⚠️ 连替身测试都没有，只有 acw_sc__v2 置换的纯逻辑单测 |

## 五、下一阶段任务（用户已确认全做）

按优先级与依赖排序。

### P1 视频解析（`src/net/video/`，新建）
用户确认要：B站、抖音、小红书、快手、微博、AcFun、Pixiv。

**已核实的协议（B 站）**：
```
1. GET https://api.bilibili.com/x/web-interface/view?bvid=<BV号>
   → data.title / data.cid / data.pages[]（多 P）
2. GET https://api.bilibili.com/x/player/playurl
   ?bvid=<bvid>&cid=<cid>&qn=80&fnval=1&fnver=0&fourk=1&platform=html5&high_quality=1
   → data.durl[0].url（单文件，可直接下载）
```
- 刻意用 `fnval=1`（单文件低清）而不是 DASH：DASH 音视频分离，需要 ffmpeg 合轨。
- 不需要 WBI 签名。
- **⚠️ 当前容器 IP 被 B 站 412 风控**（`request was banned`），完整浏览器指纹也绕不过。
  所以这条在容器里**无法验证**，需在用户手机上实测。

**已核实的协议（抖音）**：
```
GET https://www.iesdouyin.com/share/video/<id>/   （移动端 UA）
→ HTML 里抠 window._ROUTER_DATA，取 aweme_detail
→ video.playAddr / play_addr，图片集在 images[].video.playAddr
→ 无水印直链可再经 aweme/v1/play 端点探测
```
- 抖音页面的 JSON 接口一律要签名，走 SSR 抠 JSON 是唯一免签名路径。
- 容器里该页面返回 200（65KB），**可以验证**。

**待办**：小红书/快手/微博/AcFun/Pixiv 尚未提取协议，源码在
`~/workspace/yunget-ref/core/src/main/kotlin/com/yunget/app/data/network/video/`（7 个 Parser，共 3622 行）。

新增工具建议：`parseVideo({url})` → 返回 `{platform, title, author, cover, duration, url, isHls}`。

### P2 文件管理写操作
用户要：新建文件夹、重命名、移动、删除、复制、生成分享、转存别人分享。

协议源码：`~/workspace/yunget-ref/yunget-mygo/internal/parser/drive_ops_complete.go`（990 行）
与 `drive_ops_upload_move_sms.go` 里的 `MoveDriveItems`。

已实现的部分可参考：`RenameDriveItem`、`CreateShareLink`、`SaveShareToDrive`、`DeleteDriveItems`。
夸克/UC 的写操作大多在 `/1/clouddrive/` 下，115 是 webapi 表单，139 需 mcloud-sign，迅雷需 captcha。

建议新增工具：`mkdir` / `rename` / `move` / `delete` / `copy` / `share` / `transfer`。
**删除属破坏性操作，工具描述要写明，且应要求 AI 先向用户确认。**

### P3 HLS 下载（`src/jobs/hls.ts` 已写好，**尚未接入**）
已完成：
- `parsePlaylist()` 解析 master/media playlist，识别 `#EXT-X-KEY` 加密
- `fetchPlaylist()` 自动下钻 master → 最高带宽的 media playlist
- `buildHlsCommand()` 生成下载+合并脚本，有 ffmpeg 用 `-c copy` 转封装，无则按序拼接 ts

**待办**：
1. 在 `startDownload` 里判断 `target.isHls`（需先在 `DownloadTarget` 加字段）走 HLS 分支
2. 验证 `buildHlsCommand` 生成脚本的正确性（本地起 http 服务造 m3u8 测）
3. 加密 HLS（AES-128）目前直接报错，若要支持需实现 key 拉取 + 解密

### P4 剪贴板识别
`aicode.clipboard.read()` → 用 `parseShareLink()` 检测 → 提示一键解析。
页面侧实现即可，无需新工具。

## 六、已知待办与小问题

1. **下载引擎 aria2 分支未经真实 aria2 验证**（容器里没装 aria2c）。
   分支逻辑：`aria2c -x16 -s16` 优先，失败回退 curl。
   `--header` 逐项传参已实现（aria2 读不懂 curl 的 `-K` 格式）。
   回退路径的 `mv` 缺失 bug 已修（curl 写 `.part` 后必须 mv 到目标名）。
2. **HLS 未接入主流程**，见 P3。
3. **`exec.ts` 的 `postFormFile` 远端分支**只支持 `fileField='file'` 的默认值，
   蓝奏用 `upload_file` 字段名，需确认远端路径也传了该参数（已实现，但未真机验证）。
4. **B 站 412**：容器 IP 被封，需在手机上验证。
5. **其余 9 家平台**缺真实账号验证，尤其蓝奏云最依赖页面结构。

## 七、协作与交付约定

- 用户在 **SSH 模式**下使用，侧载无效，每次都要打包成 zip 手动发送。
- 用户会贴截图反馈，从截图能看出：任务状态、进度字节、错误行。
- **不要谎报成功**：这个项目已经因为「误报已完成」被用户抓到两次。
  每次声称修好之前，必须自己先复现问题、修完再复现一次验证。
- 用户明确要求「先实测再改」，不要凭猜测改代码。
- 打包后同步侧载目录（虽然 SSH 下不用，但保持一致）：
  `rsync -a --delete --exclude node_modules --exclude src --exclude test --exclude .git --exclude dist-zip yunget/ ~/.aicode/plugin-dev/wxichen.yunget/`

## 八、测试怎么写

- `test/build-bundle.mjs`：把纯逻辑打成 CJS（链接解析、签名、加解密）
- `test/build-proto.mjs`：把各平台客户端打成 CJS
- `test/run.cjs`：单测（链接解析、签名、HTTP、哈希）
- `test/e2e.cjs`：端到端，本地起替身网盘，校验真实请求形态（URL/头/body）
  - 已覆盖 8 家：quark / pan123 / baidu / xunlei / pan115 / c139 / guangya / ilanzou
  - **lanzou 未覆盖**：它依赖真实 HTML 页面结构（手动重定向、acw_sc__v2 置换、表单抠参数），
    替身成本高，目前只有纯逻辑单测（`acwScV2` 置换）
- 各客户端有测试专用入口 `__setBase` / `__setHost` / `__setOssBase`，生产代码不走

**参考实现源码**（只读，不要修改）：
`~/workspace/yunget-ref/` —— Kotlin 在 `core/src/main/kotlin/`，Go 在 `yunget-mygo/internal/parser/`
