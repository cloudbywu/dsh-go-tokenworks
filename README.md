# dsh-go-tokenworks

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[dsh-go](https://github.com/ccch1mneyyy/dsh-go) 的 **词元工坊（TokenWorks）** 插件：用学校账号登录，
把学校大模型公共服务平台的模型接进 dsh-go；并通过加密中继连接 TokenWorks 桌面端，
把它的工作区、会话带「远程」标签放进 dsh-go 的普通「对话列表」，用 **dsh-go 原生聊天界面**打开。

> 非官方社区项目，与学校、TokenWorks 或 dsh-go 项目没有隶属关系。请只用于你有权使用的账号与服务，
> 并遵守学校/平台的使用规定。

## 仓库里有什么

| 目录 | 内容 |
| --- | --- |
| `lib/` | dsh-go 插件：OIDC 设备码 + DPoP 登录、LLM 适配器、companion 远端客户端、iWAN 运行时、session-source HTTP 路由 |
| `dsh-go-patch/` | 对 dsh-go v1.9.2 的锁定差量（patch + lock + 说明）：远程会话来源 API、session-source 路由、对话列表「远程会话」区、原生 RemoteSessionPage |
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
  --build-name 1.9.2 --build-number 1797263003 \
  --dart-define=DSH_APP_VERSION=1.9.2+1797263003 \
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
2. 手机 dsh-go：「全部功能」→「词元远程」→ 刷新电脑列表 → 点电脑 → 「请求信任」。
3. 电脑上弹出确认框，核对 6 位核对码后点「信任」。
4. 连上后打开「对话列表」：顶部是「远程会话」区，按工作区分组；工作区行带「远程」+ 路径，
   每个会话行也带「远程」。点一条会话，就是用 dsh-go 原生聊天界面打开的远程会话。
5. 在面板里「断开连接」；在电脑上移除本机后需要重新请求信任。

## 已知边界

- **远程会话只取最近 30 条**；没有历史分页。
- companion 协议不翻译思考过程（reasoning），也没有本机那样的回合统计（用时、步数、tokens）；
  **审批/提问卡片还没映射**到 session-source。
- 远程会话的工具行依赖插件传 `toolName` / `status` / `input` / `output` 等字段；字段缺失时会退回
  最小显示（动词为 `tool`，参数只有 description）。相关字段透传已实现，但真机上尚未成功重载新插件验证。
- dsh-go 设置 → 模型 页的渠道计数不统计插件 provider（见上）。
- 远程控制是手动连接，没有自动重连或推送。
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
node --test test/auth.test.mjs test/adapter.test.mjs test/remote-unit.test.mjs   # 单元测试（无需外部仓库）
node --test test/*.test.mjs   # 全量 14 项；companion-e2e 需要本地 TokenWorks 源码 + server/relay
npm pack                      # 生成 dsh-go-tokenworks-0.1.0.tgz
```

`test/companion-e2e.test.mjs` 通过 `TOKENWORKS_MOBILE` 等环境变量指向本地的 tokenworks-mobile
与 tokenworks 源码（需要先构建其 server/relay）。
插件 kit 检查：`node <dsh-go>/sdk/plugin-kit/bin/check.mjs . --load`。

补丁的验证：`git apply --check` 到锁定的 dsh-go 提交，或用 `dsh-go-patch/dsh-go.lock.json` 里的 sha256
核对 `0001-remote-session-source.patch`。CI 见 `.github/workflows/ci.yml`。

## 许可

MIT（见 [LICENSE](LICENSE)）。第三方组件及许可证见 [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md)。
