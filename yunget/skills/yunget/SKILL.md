---
name: yunget
description: 需要解析网盘分享链接、下载网盘文件到当前环境，或把本地文件上传到网盘时使用。支持夸克、UC、迅雷、123、115、139、光鸭、蓝奏云、蓝奏优享版与百度。也用于排查网盘账号未登录、取链失败、上传分片校验失败、下载任务卡住等问题。
---

# 云取网盘

插件工具名统一带 `plugin__wxichen_yunget__` 前缀。下面用短名指代，实际调用时补前缀。

## 先看有什么可用

不确定用户登录了哪家网盘时，先调用 `status`：

- `accounts[]` 里 `loggedIn: false` 的平台无法列目录、上传或取个人盘直链；
- `downloadDir` 是**实际生效**的目录（默认 `~/Downloads`，不存在会自动创建），下载时一般不用再传 `dir`；
- `jobs.active` 是进行中的下载数。

`status` 是只读工具，不会触发额外授权之外的操作。

## 分享链接转下载

1. `resolve({link})`：把整段文本直接传进去即可，「提取码: abcd」会被自动识别；链接本身带 `?pwd=` 也行。识别不出时会报 `LINK_UNSUPPORTED`，说明不在支持范围（夸克、UC、123 网盘、百度）。
2. 从返回的 `files[]` 里挑目标。每个条目带 `id`、`name`、`size`、`isDir`，以及下载必需但不要改动、不要展示给用户的 `token` / `shareId` / `shareToken` / `userId`。
   分享常常只给一个文件夹：这时把该文件夹的 `id` 传给 `resolve({link, parentId: <文件夹 id>})` 再列一层，可以继续往下，
   直到拿到 `isDir: false` 的文件为止。进了子目录后，文件条目的 `token` 会随该层一起返回，仍然原样回传给 `download`。
3. `download({platform, id, name, size, token, shareId, shareToken, userId})`：把这些字段**原样**回传。少传 `shareToken` 或 `userId` 会导致转存失败。

下载不是同步完成的：`download` 只创建任务并返回 `jobId`、`targetPath`。用 `jobs({id})` 查进度，`state` 为 `done` 才算落盘。

## 下载个人网盘文件

1. `list({platform, parentId})` 从根目录开始：夸克/UC/123 的根是 `0`，百度是 `/`。子目录把上一层的 `id` 当 `parentId`；百度用条目里的 `path`。
2. 找文件可以直接 `list({platform, keyword})`。
3. 仍然用 `download` 下载，这次不用带 `share*` 字段。百度必须带 `path`。

## 上传文件

`upload({platform, path, parentId, name})`：

- `path` 是当前执行环境里的真实路径；SSH 模式下插件会自动通过 shell 在远端取字节与算摘要，不需要先拷到别处。
- `parentId` 省略即根目录。
- 返回 `instant: true` 表示命中秒传，没有真正传输字节。
- 上传是同步调用，大文件可能接近工具超时（120 秒）。超过约 200 MB 时先用 `bash` 在终端里分片准备，或提醒用户改从设置页上传。

## 平台与凭据

| platform | 名称 | 凭据形态 |
| --- | --- | --- |
| `quark` | 夸克 | Cookie |
| `uc` | UC | Cookie |
| `xunlei` | 迅雷 | access_token 或 `{access_token,device_id}` JSON |
| `pan123` | 123 网盘 | access_token |
| `pan115` | 115 网盘 | Cookie，需含 `UID`/`CID`/`SEID`/`KID` |
| `c139` | 139 网盘 | Cookie，需含 `authorization` 或 `auth_token` |
| `guangya` | 光鸭云盘 | access_token 或含 `device_sign` 的 JSON |
| `lanzou` | 蓝奏云 | Cookie，需含 `ylogin` 与 `phpdisk_info` |
| `ilanzou` | 蓝奏优享版 | `{"appToken":"...","uuid":"..."}` 或直接 appToken |
| `baidu` | 百度网盘 | Cookie，必须含 `BDUSS` |

用 `login({platform, credential, label})` 保存。工具会先真的读一次根目录校验，读不通就不写入。

## 登录方式

只有三家能在插件里直接完成登录，其余平台必须由用户在浏览器登录后粘贴凭据：

- **123 网盘**：账号密码登录，成功后自动保存令牌。
- **迅雷 / 光鸭**：短信验证码登录（发码 → 校验）。
- 光鸭若要求人机验证，插件内无法通过，会明确提示改用粘贴凭据。

因此当用户说「帮我登录某个网盘」时：123/迅雷/光鸭可以引导用账号或短信；其余平台要告诉用户去设置页粘贴 Cookie，不要尝试自动登录。

## 各平台限制

- **115**：取直链走客户端加密通道，单文件上限 5 GB。
- **139**：直链有效期 900 秒，每次下载前现取；分享取链需要登录态。
- **光鸭**：分享被标记「受限」时需要登录后转存，插件会报 `SHARE_RESTRICTED`。
- **蓝奏云**：分享解析依赖页面结构，平台改版时最易失效；个人盘文件取链会临时建一个分享。
- **蓝奏优享版**：匿名可解析分享，个人盘需要 appToken。
- **迅雷 / 139 / 115 / 光鸭** 在上传分片较大时耗时较长，接近工具超时的文件建议先在终端里操作。

## 常见失败

| 现象 | 原因与处理 |
| --- | --- |
| `NO_ACCOUNT` | 该平台还没登录，让用户去「设置 → 插件 → 云取网盘」添加 |
| `NEED_LOGIN` | Cookie 过期，需要重新取一次 |
| `PAN_ERROR` 带 errno/code | 平台侧拒绝：百度 `-6` 登录失效、`-12` 提取码错、`9013` 风控；夸克 `31001` 需登录、`23018` 游客超 50MB |
| 夸克/UC 取链卡在「等待转存完成」 | 网盘空间不足或文件受限，让用户清理网盘后重试 |
| 百度取链失败 | 分享项需要先转存；确认 `userId` 与 `shareToken` 都回传了 |
| 下载任务 `failed` | 看任务的 `error`；多为直链过期，重新执行一次 `download` 即可 |
| 上传分段校验失败 | 百度对分块 MD5 严格校验，通常是文件在传输中被改动，重试一次 |

## 注意

- 下载会占用用户带宽与磁盘，批量下载前先确认目标目录与文件清单。
- 不要替用户猜测 `parentId`：百度是绝对路径，猜错会传到别的目录。
- 分享链接解析与下载都只操作用户自己的账号与公开分享，不要尝试绕过平台的登录或风控。
