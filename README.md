# dsh-go-tokenworks

[![License: AGPL-3.0-only](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

[dsh-go](https://github.com/ccch1mneyyy/dsh-go) 的 **词元工坊（TokenWorks）** 插件：用学校账号登录，
把学校大模型公共服务平台的模型接进 dsh-go；并通过加密中继连接 TokenWorks 桌面端，
把它的工作区、会话带「远程」标签放进 dsh-go 的普通「对话列表」，用 **dsh-go 原生聊天界面**打开。

> 本项目是非官方社区项目。应用补丁基于 [ccch1mneyyy](https://github.com/ccch1mneyyy) 开发的
> [DSH Go](https://github.com/ccch1mneyyy/dsh-Go)，增加了词元远程会话、本地历史和科大登录引导。
> 请只用于你有权使用的账号与服务，并遵守学校和平台的使用规定。

## 仓库里有什么

| 目录 | 内容 |
| --- | --- |
| `lib/` | dsh-go 插件：OIDC 设备码 + DPoP 登录、LLM 适配器、companion 远端客户端、iWAN 运行时、session-source HTTP 路由 |
| `dsh-go-patch/` | 对 dsh-go v1.9.2 的锁定差量（patch + lock + 说明），包括会话来源 API、启动同步、本地历史和原版 ChatScreen 接入 |
| `vendor/` | 带许可证的第三方运行时：@cloudbywu/dsh-ustc-iwan 0.1.8、companion-protocol、channel-core |
| `docs/` | [DETAIL.md](docs/DETAIL.md)、[VERIFICATION.md](docs/VERIFICATION.md)、[THIRD-PARTY.md](docs/THIRD-PARTY.md)、[PUBLISHING.md](docs/PUBLISHING.md) |

## 功能

- **学校模型 provider**：登录后把学校大模型公共服务平台的模型注册为 DSH provider `tokenworks`，
  在聊天页右上角的**模型按钮** →「中国科大 · 大模型公共服务平台」里选模型。支持流式输出、工具调用、
  推理档位与用量统计。
  - 注意：**设置 → 模型** 页的「4 个渠道」只统计内建/订阅/pi-ai 自定义渠道，不包含插件注册的 provider，
    所以那里会显示「0 个可用」；这不代表模型不可用。
- **远程桌面会话**：用 companion-v1 协议 + 端到端加密中继连接桌面版 TokenWorks（6 位核对码确认信任）。
  连接后，工作区与会话出现在普通对话列表的「远程会话」区，**工作区和会话行都带「远程」标签**；
  点开用 dsh-go 的原生聊天组件渲染（原生 Markdown、工具折叠、原生 Composer）。
  不再在插件面板里另画一套「移动版词元工坊」的会话。
- **iWAN**：内置 @cloudbywu/dsh-ustc-iwan 的 Host 运行时（分流代理，默认 127.0.0.1:18118，
  USTC 流量走 iWAN SOCKS 21080）。
- **安全**：学校统一身份认证（OIDC 设备码，浏览器里完成，不在 App 里输入密码）；DPoP 绑定令牌；
  刷新令牌轮换；退出时撤销；个人模型 Key 和 access token 只在内存。

## 安装

从 [Releases](https://github.com/cloudbywu/dsh-go-tokenworks/releases) 下载：

| 文件 | 用途 |
| --- | --- |
| `dsh-go-1.9.2-arm64-remote-session-source.apk` | 带「远程会话来源」的 dsh-go 1.9.2 补丁 APK，**已内置 dsh-go-tokenworks 0.1.0 插件**（Android arm64，debug 签名） |
| `dsh-go-tokenworks-0.1.0.tgz` | 独立插件包，用于官方 dsh-go 或手动安装 |
| `0001-remote-session-source.patch` / `0002-ustc-onboarding.patch` / `dsh-go.lock.json` | 对 dsh-go v1.9.2 的远程会话来源差量、首启页差量与锁文件 |

### 1. 推荐：直接安装自带插件的补丁 APK

Release 的 `dsh-go-1.9.2-arm64-remote-session-source.apk` 已自带 `dsh-go-tokenworks 0.1.0`：
它位于内置 rootfs 的 `/opt/dsh/node_modules/dsh-go-tokenworks`，启动时自动加入 web profile 的
`dsh.profile.bundles` 与 `dependencies`，**不需要再「从本地导入」tgz**。它同时带有 dsh-go 1.9.2
的「远程会话来源」补丁（versionCode `1797263003`）。

- 平板上若已装官方 dsh-go：签名不同无法覆盖，需先卸载（会清空 App 数据，需要重新登录）。
- 旧版同签名自建 APK 可直接覆盖；runtimeVersion 已提升为 `…-tw1`，启动后会自动升级 runtime。
- 验证：设置 → 诊断 → 运行环境 的「内置版本 / 已安装版本」都以 `-tw1` 结尾；
  设置 → 插件 → 已安装 中应看到「词元工坊 0.1.0」，输入框上方出现「词元工坊」胶囊和状态条。

首次启动第 5 步已改为 **「连接中国科大 · 词元计划」**：主按钮「用科大统一身份认证登录」打开内置词元工坊的 OIDC 设备码登录；登录成功后还会询问 **「登录 ustc-iwan 吗？」**，可直接选择「登录 ustc-iwan」（继续走学校 iWAN 授权）或「暂不，进入 DSH Go」。

### 2. 手动安装插件（可选）

官方 dsh-go 或不用上面的补丁 APK 时，可单独安装 `dsh-go-tokenworks-0.1.0.tgz`：

1. 把 `dsh-go-tokenworks-0.1.0.tgz` 放到平板的 `/sdcard/Download/`。
2. dsh-go → 设置 → 插件 → 已安装 → **从本地导入** → 选择 tgz → 安装。
3. **重启引擎**（设置 → 本机引擎 → 重启）。重启后输入框上方出现「词元工坊」胶囊和状态条，
   「全部功能」里出现「词元工坊」「词元远程」两个面板。

> 用「从本地导入」覆盖同版本插件可能不生效。这样升级时请先卸载旧插件再导入新 tgz。

#### 从源码构建（可选）

`dsh-go-patch/` 里是对 dsh-go v1.9.2 的远程会话来源差量（0001）和科大统一身份认证首启页改动（0002）；连插件一起内置的构建细节见
[dsh-go-patch/README.md](dsh-go-patch/README.md)。

```sh
git clone https://github.com/ccch1mneyyy/dsh-go && cd dsh-go
git checkout a043d6df6afbe773ac643c2e166096b5beec5675
git apply <本仓库>/dsh-go-patch/0001-remote-session-source.patch
git apply <本仓库>/dsh-go-patch/0002-ustc-onboarding.patch
cd app
flutter pub get
flutter build apk --release --flavor arm64 --target-platform android-arm64 \
  --build-name 1.9.2 --build-number 1797263015 \
  --dart-define=DSH_APP_VERSION=1.9.2+1797263015 \
  --dart-define-from-file=../tooling/star-prompt-on.json
```

需要 Flutter 3.47.7，并先准备 `runtime/out/arm64-v8a` 运行环境产物：
详见 [dsh-go-patch/README.md](dsh-go-patch/README.md)。补丁锁在
dsh-go commit `a043d6df6afbe773ac643c2e166096b5beec5675`（tag v1.9.2）。

### 3. 登录

1. 点输入框上方的「词元工坊」胶囊 → 面板 → 「开始登录」。
2. 面板显示设备码与登录链接 → 「打开登录页」→ 在系统浏览器里用学校账号完成登录（App 里不输入密码）。
3. 回到 App 自动变为已登录并拉取模型配置。
4. **聊天页右上角的模型按钮** → 「中国科大 · 大模型公共服务平台」→ 选模型（如 V4.1 Flash 线路 1）。
5. 若不在校园网：在「词元工坊」面板里做 iWAN 登录（「开始 iWAN 登录」→ 打开登录页 → 授权页长按
   「打开应用」→ 复制链接 → 回面板粘贴「回调链接」→ 提交）。状态显示「iWAN 已连接」后重试。

### 4. 连接 TokenWorks 电脑（远程会话）

1. 电脑上的 TokenWorks：设置 → 远程控制 → 允许手机 App 远程控制；并与手机登录同一个学校账号。
2. 在当前源码构建的 App 中，打开「对话列表」→「远程会话」→「点此连接远程端」，也可以从「全部功能」进入「词元远程」。登录远程身份后，选择电脑并点「请求信任」。
3. 电脑上弹出确认框，核对 6 位核对码后点「信任」。
4. 连上后打开「对话列表」：顶部是「远程会话」区，按工作区分组；工作区行带「远程」+ 路径，
   每个会话行也带「远程」。点一条会话，就是用 dsh-go 原生聊天界面打开的远程会话。
5. 点击会话页右上角「远程」可管理连接。断开后，抽屉和会话页都会显示「未连接」和「点此连接远程端」。重新连接后可继续当前会话。

登录远程身份或重启引擎恢复登录时，插件会尝试连接已信任且在线的电脑。首次配对仍需在电脑上确认。手动断开后，当前引擎不会因刷新配置而立即重连。

启动后，应用会为桌面导出的近期会话同步最近 30 条记录。点击时直接进入原版 `ChatScreen`，先显示本地消息，再跟进桌面更新。上滑按需读取早期消息。记录长期保存在 App 私有目录的 `remote-sessions.sqlite`，按账号和电脑分隔。断开、退出账号和重启都会保留已同步的记录，清除应用数据或卸载会删除记录。

新版本的远程会话页可以从右上角切换桌面模型，输入区的图片按钮可发送单张 PNG、JPEG 或 WebP。支持单次审批、拒绝和回答问题。需要在电脑处理的请求会有提示。桌面端必须允许相应操作。

发送结果未知时，相同内容重试会沿用原操作编号。消息超出桌面上限时会保留草稿。每次同步按远程账号、电脑与会话隔离，磁盘历史不会定期清理。

## 已知边界

- 桌面列表导出最近 50 个会话，同一工作区可滚动查看全部已导出会话。首次同步和获取更早的消息需要网络。
- 当前 companion 协议不提供完整的思考过程、分支复制、通用文件上传及本机回合统计。图片大小以连接时协商的上限为准。
- 桌面限定、涉及提权或详情不完整的审批须在电脑处理。工具输入或输出被桌面裁短时，客户端会显示摘录标记。
- dsh-go 设置 → 模型 页的渠道计数不统计插件 provider（见上）。
- 连接意外中断后可从「点此连接远程端」重连。没有后台持续重试。
- iWAN 只带 Host 运行时 + 面板里的原生登录步骤，没有独立的网页设置卡片。
- 插件在 Android PRoot 内没有 Android Keystore，私钥以 0600 文件存在 App 私有目录。
- 适配器只声明 text 输入；`api` 为 `openai-responses` 的模型会被跳过。
- APK 为 debug 签名；需要先卸载官方 App（数据会清空）。

## 数据与安全

- 状态目录：`<DSH_HOME>/dsh-go/tokenworks-plugin/`（默认 `~/.dsh`）：
  `auth.json`（账号、模型目录）、`secrets.json`（刷新令牌、DPoP 私钥，0600）、
  `remote.json`、`remote-secrets.json`（每台电脑的 P-256 身份密钥，0600）。
- 访问令牌只在内存；个人模型 Key 只在内存，不落盘、不进日志。
- 退出登录会调用撤销接口并清掉本地令牌与所有远程信任。
- 不读取、不记录学校密码；登录页由系统浏览器打开。

## 开发与测试

```sh
npm run test:unit             # 单元测试（无需外部仓库）
node --test test/*.test.mjs   # companion-e2e 需要本地 TokenWorks 源码 + server/relay
npm pack                      # 生成 dsh-go-tokenworks-0.1.0.tgz
```

`test/companion-e2e.test.mjs` 通过 `TOKENWORKS_ROOT`、`TOKENWORKS_MOBILE` 环境变量指向本地的 tokenworks-mobile
与 tokenworks 源码（需要先构建其 server/relay）。
插件 kit 检查：`node <dsh-go>/sdk/plugin-kit/bin/check.mjs . --load`。

补丁的验证：`git apply --check` 到锁定的 dsh-go 提交，或用 `dsh-go-patch/dsh-go.lock.json` 里的 sha256
核对 `0001-remote-session-source.patch`。CI 见 `.github/workflows/ci.yml`。

## 许可

Copyright © 2026 dsh-go-tokenworks contributors

除另有声明的文件和组件外，本项目自有代码按 [GNU Affero 通用公共许可证第 3 版](LICENSE)
（`AGPL-3.0-only`）发布。[项目源码](https://github.com/cloudbywu/dsh-go-tokenworks)包含插件、
[上游版本锁和补丁](dsh-go-patch/)及[构建说明](dsh-go-patch/README.md)。

上游 SDK、示例和第三方组件保留各自的许可与署名，详见[第三方声明](docs/THIRD-PARTY.md)。
DSH Go 名称、标识及吉祥物不在 AGPL 授权范围内，发布修改版前请按
[上游素材条款](https://github.com/ccch1mneyyy/dsh-Go/blob/a043d6df6afbe773ac643c2e166096b5beec5675/ASSETS.md)处理。
此前已按 MIT 发布的插件版本保留当时的授权。
