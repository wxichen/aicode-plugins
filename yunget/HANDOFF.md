# 云取网盘插件 交接文档

> 最后更新：1.6.0（已打包，未发布）。1.6.0 做了下载并发（平台安全上限 + 自适应）；
> 1.5.0 做了1.5.0 做完了「文件管理写操作」与「剪贴板识别」，
> 并清掉了 HANDOFF 遗留的 aria2、蓝奏云替身、postFormFile 三项。
> 视频解析按用户决定**本轮不做**（不是遗漏）。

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
npm test             # 76 项单测 + 43 项端到端 + 8 项执行环境命令验证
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

### 14 个 AI 工具

读取：`status` / `resolve` / `list` / `download` / `upload` / `login` / `jobs`

管理：`mkdir` / `rename` / `move` / `delete` / `share` / `transfer` / `copy`

### 页面
- `src/pages/config.vue`：账号管理（三种登录方式切换）、下载目录、能力说明
- `src/pages/files.vue`：个人网盘 / 分享链接 / 下载任务三视图，含多选下载、目录面包屑、剪贴板链接提示

## 四、真实账号验证状态

| 能力 | 验证情况 |
|---|---|
| 夸克 列目录/取链/下载/上传 | ✅ 真实账号验证通过 |
| 夸克 分享解析 + 子目录 | ✅ 验证通过（分享 b0e1c6e0252c） |
| 夸克 空账号（0 文件） | ✅ 正常返回，不误判 |
| 全部 10 家的写操作 | ⚠️ 只有端到端替身测试（校验 URL/头/body 形态），**无真实账号验证** |
| 其余 8 家读操作 | ⚠️ 有端到端替身测试，无真实账号验证 |
| 蓝奏云 | ✅ 1.5.0 补了替身测试（页面抠 uid/vei、各 task 分流、分享链接拼接） |
| 蓝奏优享 | ⚠️ 建分享无端点，已确认；转存只有替身逻辑，未真机验证 |

## 五、1.5.0 做了什么（写操作 + 剪贴板）

### 1. 文件管理写操作：7 个 AI 工具

`mkdir` / `rename` / `move` / `delete` / `share` / `transfer` / `copy`，
工具总数从 7 个增到 14 个。实现分三层：

- `src/net/capabilities.ts`：支持矩阵。每个 true/false 都能在参考源码里找到（或无）对应函数。
- `src/net/<platform>.ts`：每家按真实端点实现，方法名与矩阵里的 op 一一对应。
- `src/net/index.ts` 的 `ensureOp()`：先查矩阵、再查客户端有没有该方法，双重保险，避免"矩阵说支持但没写"。

**实际支持矩阵（与早先 HANDOFF 的说法不同，以代码为准）**：

| 操作 | 支持情况 |
|---|---|
| mkdir / rename / delete | 10 家全支持 |
| move | 10 家支持，但**蓝奏云只能移文件**（`fileOnly: true`） |
| share | 9 家；**蓝奏优享没有建分享接口** |
| transfer | 9 家；**蓝奏云没有转存接口** |
| copy | **10 家都不支持** |

**关于 copy 的结论（重要）**：旧 HANDOFF 写「copy 只有 123 有」，这是错的。
123 的 `copySave` 入参是 `shareKey` + 每项的 `fidToken`（S3KeyFlag/Etag），
语义就是「从分享转存到自己盘」，属于 transfer。10 家的源码里都不存在网盘内复制端点：
- 夸克/UC 的 `file/move` 只有 `action_type` 1=移动、2=删除，没有 copy 语义；
- 百度的 `filemanager` 只有 `opera=rename/move/delete`，`ondup=newcopy` 只是转存的同名策略；
- 115 的常量里有一行注释提到 `copy=1`，但 `move()` 实现从不发送该字段，未验证，不能当可用端点。

所以 `copy` 工具保留但一律返回 `UNSUPPORTED`：调用方会自然想到复制，明确报错比让 AI 臆测好。

### 2. 各平台实现时踩到的坑（都是实测出来的，改代码前必看）

- **夸克/UC 的 URL 尾巴不一样**：夸克的 rename/move/delete/share 要多带一个空的 `uc_param_str=`，
  UC 不带；建目录与转存两家都不带。靠 `writeUrl()` 区分，不要硬编码。
- **UC 建分享必带 `public_search`**，且与提取码强耦合（有码 0、无码 1）；夸克没有这个字段，
  改为 `support_error_code: ["41060"]`。
- **分享创建是异步的**：夸克/UC 拿 `task_id` → 轮询 task 到 `share_id` → 还要 `share/password` 换真链接。
  少最后一步会拼出一个能看不能用的链接。
- **123 转存的 mshare 子域取自 S3KeyFlag 的前缀**（`"1816216065-0"` → `1816216065`），
  不是分享码；且该端点不吃 auth-key 签名，只要 Bearer + loginuuid。
- **123 的 `operatePlace`**：rename 是字符串 `"right"`，move/trash 是数字 `1`。
- **123 建分享的 `fileIdList`**：单文件是标量，多文件才是数组；无提取码时字段整个省略。
- **123 删除要完整元数据**：`fileTrashInfoList` 每项必须带 S3KeyFlag 与 Etag，只给 id 会被拒。
- **迅雷 `space` 必须是空字符串**，传数字会 400；分享参数全用字符串（布尔也发 `"true"`），
  `params` 里的大小写两版键都要发。
- **115 的文件夹 id 在 `cid`、文件在 `fid`**；重命名要同时发 `fid`、`file_name` 与 `files_new_name[<id>]`；
  删除遇 `errno=800007` 原样重发一次即可。
- **139 的 `mcloud-sign` 永远按明文算**；创建分享的 body 多包一层 `getOutLinkReq`；
  `period` 为永久时必须**整个省略**，不能发 0 或 -1。
- **光鸭建目录要检查 `resType`**：返回 `"1"` 表示平台给了同名文件，等于没建成目录。
- **蓝奏云的文件与文件夹是两套 task**：改名 46/4、删除 6/3、移动只有文件（20）；
  分享 22（文件，读 `f_id`）/ 18（文件夹，读 `new_url`）。`onof == "0"` 时不能信 `pwd`。
- **蓝奏优享建分享没有端点**，但**有**转存（`file/transfer` + `transfer/num` 轮询 `num == 1`）。
- **百度重命名只在 `yun.baidu.com`**，move/delete 在 `pan.baidu.com`；
  建目录必须用 `api/create?a=commit`（`filemanager?opera=mkdir` 在纯 Cookie 下恒 errno=2）；
  移动的 `newname` 必须填原名，否则会被当重命名；删除要 `newVerify=1` 且 `filelist` 是字符串数组。

### 3. 剪贴板识别

- 页面打开时 `clipboard.read()` 读一次 → `ui.detectLink` 本地匹配（不发任何请求）→ 顶部提示条。
- 用户点「用这个链接」才填进输入框，仍需手动点解析；另有「读剪贴板」按钮手动再读。
- 自动路径读失败或无匹配时静默，手动路径会给一句反馈。

### 4. 下载引擎与 aria2 提示

**引擎只有两种：`aria2` 与 `curl`。**
早先 `engine.ts` 声称三级回退 `aria2c → curl-multi → curl`，但 `curl-multi`（curl 多进程分片）
**从来没有实现过**，只有类型与标签。1.5.0 已删掉这个空格子，避免后续维护者以为存在。

现状：
- 有 aria2c 就用它（16 连接并发）；没有就单连接 curl。两者都没有才报 `NO_ENGINE`。
- **没装 aria2 也能正常下载**，只是慢。这是其他用户从商店安装后的默认处境。
- `engineStatus()` 返回 `suggestAria2`，**下载任务页**会显示当前引擎；
  缺少 aria2 时用暖色文字提示可以用 aria2c 加速。
- 探测结果缓存 5 分钟，按执行环境隔离。

> 曾经把提示条放在页面最顶部、且只在缺 aria2 时出现，结果用户根本找不到。
> 现在改成「下载任务」页常驻一行引擎状态，有与没有都显示。

### 5. 目录导航（上一级的 bug）

已修的 bug：非百度平台点「上一级」会直接跳回根目录，因为旧代码写死了 `parentId = '0'`。
现在导航逻辑抽到 `src/pages/nav.ts`：

- `parentIdOf(breadcrumb)`：取面包屑倒数第二项的 id，没有前一项才是根。
- `parentPathOf(path)`：百度按绝对路径截断。

抽成纯函数是为了可测：`test/run.cjs` 里有对应的回归用例，
覆盖了「第三级点上一级回到第二级」这个具体场景。
以后改导航先跑这两条用例。

### 6. 页面上的写操作入口（新建文件夹 / 改名 / 删除）

只做了最常用的三个；`move` / `share` / `transfer` / `copy` 仍然只有 AI 工具。

- handler：`ui.mkdir` / `ui.rename` / `ui.delete` / `ui.ops`，
  **与 `tools.*` 走同一套客户端方法与同一个 `ensureOp` 能力检查**，两侧不会行为不一致。
- `ui.ops` 返回当前平台支持哪些操作，页面靠它决定按钮显不显示，避免点了才报「不支持」。
- 删除一律先弹 `window.confirm`，逐条列出条目名与「（文件夹）」标记；批量删复述数量。
- **分享链接模式下不显示写操作按钮**：那里浏览的是别人的文件，不能改也不能删。
- 勾选框现在文件夹也能选（删除需要），下载时自动只取其中的文件。

**行交互（定稿）**：

- **文件夹整行可点直接进入**，不再有「打开」按钮。
- **改名**：文件名尾部一个小铅笔图标，点它原地变输入框，回车确认 / Esc 取消。
  图标默认很淡（opacity 0.35），不抢名字的位置。
- **删除**：**左滑**该行露出红色删除按钮；再右滑或点行外收起，同一时刻只允许一行展开。
- 文件仍用「下载」按钮（下载要明确点，避免浏览时误触）。

左滑手势的判定在 `src/pages/swipe.ts`（纯函数，可测）：

- **纵向位移大于横向时必须判为「不是滑动」**，否则上下滚列表会误触删除。
  这是最容易写错的一条，`test/run.cjs` 有对应用例。
- 位移阈值 30px；滑动之后要把 `touchMoved` 置位，
  否则同一次触摸会紧接着触发 click 把文件夹打开。

**左滑的 CSS 有两个坑（都踩过，改样式前必看）**：

1. **`.swipe-row` 必须显式 `display: block` 并清零 `padding`。**
   它同时带有 `.file-row` 类，而 `.file-row` 是 `display: flex`，
   于是行主体会变成 flex 项、按内容宽度收缩而不是撑满整行，
   右侧 72px 就永远会露出删除按钮——表现为「删除按钮默认展示」。
   padding 也要从行移到 `.file-row-body`，否则删除按钮盖不满行高。
2. **改名图标不能用 `flex: 1 1 auto` 去占满剩余宽度。**
   那样图标会被推到行尾，而需求是「紧跟在文件名尾部」。
   正确做法：`.file-name-row` 用 flex 包住名字与图标，
   名字靠 `overflow:hidden + text-overflow:ellipsis` 自行收缩，图标自然紧跟在截断处。
   另注意：不要再给 `.file-name` 加 `display:flex`，那会让 ellipsis 失效、长名直接溢出。

这两条是纯 CSS 行为，单测盖不到。验证方法：`npm run build` 后把
`dist/pages/assets/ui-*.css` 内联进一个静态页，用浏览器量 `.file-row-body`
与 `.swipe-delete` 的 `getBoundingClientRect()`：
默认态主体的右边缘应等于行的右边缘（完全盖住删除按钮）。

### 7. `command too long`（重要坑，已修）

**现象**：下载报 `[wxichen.yunget] command too long`。

**根因**：早先把整条下载逻辑拼成一行交给 `host.terminal.run`。中文文件名每个字符 3 字节，
同一个长路径在命令里要出现 **4 次**，再加上带签名的直链，就超了宿主对单条命令的长度上限。
与容器无关，本地 bash 测到 32 KB 都没事，限制在宿主那一层。

**修法**：把实际逻辑写进脚本文件（`<下载目录>/.yunget-<jobId>.sh`），
命令行只留 `sh '<脚本路径>'`（实测 36 字节）。
脚本内部用 `T`/`Y`/`C`/`U` 四个变量代替重复的长路径，并以 `rm -f "$0"` 自删。

**硬约束**：任何交给宿主的命令都不能拼上路径与直链，必须走 `runScript()`。
`test/env.cjs` 里有一条「超长中文文件名 + 长直链」回归用例盯着这个。

## 六、下一阶段候选（尚未开始）

1. **视频解析**（B站/抖音/小红书/快手/微博/AcFun/Pixiv）：协议在
   `~/workspace/yunget-ref/core/src/main/kotlin/com/yunget/app/data/network/video/`。
   注意 B 站 412：容器 IP 被风控，那条链路无法在容器验证。
2. **HLS 下载接入**：`src/jobs/hls.ts` 已写好但**仍未接入**主流程，
   要接的话给 `DownloadTarget` 加 `isHls` 并在 `startDownload` 里分流。
3. **10 家平台的真实账号验证**：写操作目前只有端到端替身测试。


## 七、已知待办与小问题

### 1.5.0 已解决的（不要再当待办）

- **aria2 分支已验证**：容器装了 aria2 1.37.0，`test/env.cjs` 用真实 aria2c 跑主路径（内容一致）
  与回退路径（对 aria2 的 UA 返 403 逼出发退，curl 接上后内容仍一致）。
- **蓝奏云已有替身测试**：e2e 里覆盖了从页面抠 uid/vei、各 task 分流、分享链接拼接、
  `onof=0` 时不回传提取码。为此给 `LanzouClient` 加了 `__setHost()`。
- **`postFormFile` 远端 fileField 已实测**：`test/env.cjs` 用真实 curl 验证了默认 `file`
  与蓝奏的 `upload_file` 都能到服务端，且不残留默认字段名。

### 仍然待办

1. **页面写操作只做了三个**：`move` / `share` / `transfer` 还没有界面入口，需要时再加。
2. **HLS 未接入主流程**：`src/jobs/hls.ts` 已写好但 `DownloadTarget` 还没有 `isHls` 字段。
3. **curl 多线程分片下载未实现**：没装 aria2 的环境只能单连接。
   如果要做，需要每段一个 curl 进程 + 合并，并处理服务端不支持 Range 的情况。
4. **写操作全部缺真实账号验证**：10 家都只有替身测试。替身只能验证请求形态，
   验证不了平台是否又加固了风控或改了字段。
5. **B 站 412**：容器 IP 被封，需在手机上验证。
6. **百度的 `yun` 主机在测试里跟 `pan` 合并**：`__setHost()` 把 `yun` 指向 `pan`，
   真实环境两者是不同域名，替身测试测试不到这个差异。
7. **光鸭 / 139 的写操作未在真机跑过**，尤其光鸭的审计任务（`get_task_status` 80 次 × 750ms）
   在平台改过快时可能需要调参。

## 八、下载并发（1.6.0）

### 设计来源

并发规则参考 YunGet `internal/policy/policy.go`。核心认识：**平台并发上限的目的是防风控，
不是调性能**。源码注释写明百度压到 4 是为了降低账号风控概率。

| 网盘 | 安全上限 | 严格限流 |
|---|---|---|
| 百度 | 4 | 是 |
| 迅雷 | 8 | 是 |
| UC / 115 | 16 | 是 |
| 其余 6 家 | 32 | 否 |

**注意这两层上限是分开的**：平台安全上限表达「平台能容忍多少并发」（风控视角），
引擎能力上限表达「引擎实际能开多少」（aria2 16 / gopeed 35 / curl 1）。
`resolveThreads()` 先按引擎能力截断，再按平台安全上限压。
两层分开才能让 gopeed 在夸克这类平台用到 16 条以上。

### 实现

- `src/jobs/threads.ts`：`PLATFORM_SAFE_CAP`、`resolveThreads()`、115 的 `c=` 解析、
  降档（严格限流平台每失败一次 `>>1`，最多三次，保底 1）。
- `src/jobs/adaptive.ts`：慢启动与收敛。因 aria2 无法热改并发，采用
  「跑一档 → 量速度 → 决定是否换档重跑」，靠 `--continue=true` 复用 `.part` 不重下。
  最多三档（1/4 → 1/2 → 全量）。
- `download.ts`：aria2 的 `--max-connection-per-server` 与 `--split` 改由 `resolveThreads()` 决定；
  curl 分支记为 1 条，避免界面把设置值误当成生效值。

### 三个必须知道的硬限制

1. **aria2 的 `--max-connection-per-server` 硬上限是 16**，所以 `MAX_CONFIGURABLE = 16`。
   平台上限写 32 也没用，会被 `Math.min` 截到 16。
2. **`--min-split-size` 不能小于 1M**，否则 aria2 直接拒跑（实测 errorCode=28）。
3. **115 直链的 `c=<N>` 是 CDN 允许的并发上限**，超出直接 403，优先级高于任何用户设置。

### 实测结论（`test/env.cjs`）

用带并发统计的本地服务器验证：单连接时峰值必为 1，设 8 时峰值显著大于 1 且不超过 8。
另注：aria2 的分段是动态的，大文件 16 档实测峰值 12（不是 16），这是正常行为——
并发数是上限而非恒定值。

## 九、gopeed 引擎（1.6.0，已实测）

### 为什么只做“可选”而不是默认

实测 gopeed CLI 发出的请求头：**自带 Chrome UA，但 `Referer` 与 `Cookie` 都是空**。
它的参数只有 `-C`（并发）、`-D`（目录）、`-checksum*` 与 URL，
协议层虽然有 `ReqExtra.Header`，CLI 根本没暴露。

网盘直链几乎都要 Referer/UA，百度/夸克还要 Cookie，所以：
**有自定义请求头时必须绕开 gopeed**，否则直接 403。这点已写进 `gopeedCanHandle()`。

### 最大的坑：退出码不可靠

实测（连接拒绝、HTTP 500 都试过）：**gopeed 失败时退出码依然是 0**。
它只在 stdout 里打 `fail` 与 `reason:`。

所以 `gopeed ... || curl ...` 这种写法 **永远不会触发回退**。
正确做法是下完只看「临时目录里有没有非空文件」：没有才回退 curl。
`test/env.cjs` 有专门一条回归盯着这个。

### 其他实测事实

- 输出文件名由 gopeed 自己按 URL 末段决定，**没有 -o 参数**。
  所以先下到 `<下载目录>/.yunget-gopeed-<jobId>/`，再 `mv` 到目标名。
- `-C 8` 实测真的开 8 条并发连接（服务器侧峰值 = 8）。
- 它不认 aria2 的 `--min-split-size` 等参数，两者完全独立。

### gopeed 的并发上限（实测）

用 60MB 文件 + 慢速服务器（每 256KB 停 0.15s）逐档实测：

| `-C` 设定 | 实测峰值并发 |
|---|---|
| 16 | 16 |
| 32 | 32 |
| 64 | **35** |
| 128 | **35** |

重复测 64→128→64 三次都是 35，所以 `GOPEED_MAX_CONNECTIONS = 35`。
源码里没找到明确常量，这个值来自实测。

**这意味着**：`aria2` 被单服务器 16 条硬限；**gopeed 能到 35**。
所以可配置上限必须随引擎变化（`maxConfigurableFor()`），
否则选 gopeed 也永远只能设 16，白白浪费它的能力。

### 按账号的并发背压（src/jobs/backpressure.ts）

**要解决的问题**：平台算的是「账号总并发」而不是「单任务并发」。
两个百度任务各开 4 条，对该账号就是 8 条，正好是触发风控的量。
实测也确认了：并发跑两个任务时总连接确实是 8。

**做法**：把平台安全上限当作该账号的总预算，同组任务共享。

| 函数 | 职责 |
|---|---|
| `admit()` | 准入：预算够放行，不够**排队**（不给部分连接） |
| `usedConnections()` | 同组已占用连接数 |
| `canAddTask()` | 同组最多 3 个任务 |
| `groupBudget()` | 预算 = min(平台上限, 引擎能力) |

**为什么不降速硬跑**：给部分连接会让不同任务混在一起，速度不可预测，
也不好像用户解释。排队等前一个结束更符合直觉。

**调度实现**（download.ts）：

- 任务带 `group`（按平台），排队参数存 `pending` 表
- 任务结束/取消时调 `pumpQueue(group)` 拉起下一个
- **复用同一个 jobId**：用户看到的是同一任务从「排队」变「下载中」，
  而不是旧任务消失、冒出新任务
- 复用排队任务时保留原 `createdAt`，否则排序会把它当成新任务插队
- 同组任务超上限也是**排队而不是报错**，不让用户的任务白丢

页面会在任务行显示「排队中：该账号已用满 4 条并发」，排队任务也可取消。

### 引擎选择规则（两处都已强制）

- **未安装的引擎不允许选**：页面下拉置灰；AI 调 `configure` 时未安装报 `ENGINE_UNAVAILABLE`。
- 设置里指定的引擎被卸载后，下载时自动回退到 auto 并日志说明，
  而不是让每一单都失败。

## 十、协作与交付约定

- 用户在 **SSH 模式**下使用，侧载无效，每次都要打包成 zip 手动发送。
- 用户会贴截图反馈，从截图能看出：任务状态、进度字节、错误行。
- **不要谎报成功**：这个项目已经因为「误报已完成」被用户抓到两次。
  每次声称修好之前，必须自己先复现问题、修完再复现一次验证。
- 用户明确要求「先实测再改」，不要凭猜测改代码。
- 打包后同步侧载目录（虽然 SSH 下不用，但保持一致）：
  `rsync -a --delete --exclude node_modules --exclude src --exclude test --exclude .git --exclude dist-zip yunget/ ~/.aicode/plugin-dev/wxichen.yunget/`

## 十一、测试怎么写

- `test/build-bundle.mjs`：把纯逻辑打成 CJS（链接解析、签名、加解密）
- `test/build-proto.mjs`：把各平台客户端打成 CJS
- `test/run.cjs`：单测（链接解析、签名、HTTP、哈希、写操作能力矩阵）
- `test/e2e.cjs`：端到端，本地起替身网盘，校验真实请求形态（URL/头/body）
  - 覆盖全部 10 家，包括 **lanzou**（1.5.0 补上）：替身提供了 `/mydisk.php` 的
    uid/vei 页面与 `/doupload.php` 的各 task 响应
  - 写操作断言的是协议细节，不是「调通了」：例如 123 单文件发标量、115 的方括号字段名、
    139 永久分享不能带 `period`、百度的 `newname` 必须是原名
- `test/env.cjs`：**不打架子**，用真实 aria2c 与 curl 验证
  `download.ts` / `exec.ts` 生成的命令能跑通（含 aria2 失败回退与 multipart 字段名）
  - 缺 aria2c 或 curl 时跳过对应项，不算失败
- 各客户端有测试专用入口 `__setBase` / `__setHost` / `__setOssBase`，生产代码不走

**参考实现源码**（只读，不要修改）：
`~/workspace/yunget-ref/` —— Kotlin 在 `core/src/main/kotlin/`，Go 在 `yunget-mygo/internal/parser/`
