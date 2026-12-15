# dsh-go 远程会话来源补丁

> 锁定 dsh-go **v1.9.2** 源码提交 `a043d6df6afbe773ac643c2e166096b5beec5675`（tag `v1.9.2`，2026-12-13），
> 这里只有对它的差量：`0001-remote-session-source.patch`（5 个文件，+713/−4）。

## 它做什么

让 dsh-go 的**普通会话抽屉**里出现「远程会话」区块：

- 插件通过引擎桥的 `ctx.dshGo.sessionSource(id, { title, list, open, prompt })` 注册一个**远程会话来源**；
- App 拉取该来源导出的**工作区**和**会话**，在对话列表里按工作区分组显示，工作区行和每个会话行都带「远程」标签；
- 点击远程会话进入**使用 dsh-go 原生对话界面**的页面：`ChatHeader`、`UserBubble`、`AssistantMessage`（`MarkdownBody` 渲染标题/列表/表格）、`ToolRow` / `ToolGroup`、`NoticeRow`、`Composer` 全部复用原版组件；仅数据源换成 session-source，而不是另写一套「移动版词元工坊」的简化气泡。标题栏仍带「远程」标签。底部输入框直接发消息（走 plugin 的 prompt → 词元工坊 companion 通道）。
- 不再需要在插件自己的面板里浏览远程会话：面板只保留电脑连接/登录/iWAN 等管理操作。

## 协议（bridge v1.3 扩展，向后兼容）

引擎桥（Host 半侧，`runtime/bridge/dsh-go-bridge`）新增：

```
ctx.dshGo.sessionSource(id, {
  title: string,
  list:  async () => ({ workspaces: [{id,title,path?}], sessions: [{id,workspaceId,title,state,updatedAt,preview?}] }),
  open:  async (sessionId) => ({ title, workspaceId?, state?, items: [{
    kind: 'user'|'assistant'|'tool'|'notice', text, time?, title?, id?, seq?, turnId?,
    streaming?, toolName?, callId?, status?: 'running'|'ok'|'error'|'denied',
    input?: {text, truncated?}, output?: {text, truncated?}, level?: 'info'|'warning'|'error' }] }),
  prompt: async (sessionId, text) => void,
})
```

HTTP 路由（`createNativeRoutes`）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-go/v1/session-sources` | 已注册的来源：`{v, sources:[{pkg,id,title}]}` |
| GET | `/dsh-go/v1/session-sources/list?pkg=&id=` | 工作区 + 会话 |
| GET | `/dsh-go/v1/session-sources/open?pkg=&id=&session=` | 一个会话的最新消息 |
| POST | `/dsh-go/v1/session-sources/prompt` | `{pkg,id,session,text}` → 发送 |

`items` 的 `id/seq/time/turnId/streaming/toolName/callId/status/input/output/level` 是可选扩展（桥和插件路由都做同样的白名单/截断；input/output 最多 8000 字，带 `truncated`）。有这些字段时 App 把远程工具条目按原生 `ToolChatItem` 建模（工具名、状态、参数/结果、工具组），assistant 的 `streaming` 也能让原生流式状态生效；缺字段时退回用 `title` 的最小显示。

所有跨边界的文本/数量都在桥里截断（会话 200、工作区 80、条目 300 条、文本 8000 字），未知 kind 会按 notice 显示。

dsh_client 增加对应方法：`readDshGoSessionSources`、`readDshGoSessionSourceList`、
`openDshGoRemoteSession`、`promptDshGoRemoteSession`。

## 改动文件

- `runtime/bridge/dsh-go-bridge/lib/native/core.js` — `sessionSource` 注册表（ctx.effect 生命周期）＋ service 方法。
- `runtime/bridge/dsh-go-bridge/lib/native/routes.js` — `session-sources` 路由族。
- `packages/dsh_client/lib/src/dsh_go_api.dart` — 4 个 client 方法。
- `app/lib/ui/shell/remote_sessions_section.dart`（新增）— `RemoteSessionsSection`（抽屉区块）+ `RemoteSessionPage`（原生聊天界面：ChatHeader + 原生消息行 + Composer；把 item 转成 UserChatItem / AssistantChatItem / ToolChatItem / NoticeChatItem 后交给 `deriveRows`）。
- `app/lib/ui/shell/sessions_drawer.dart` — 在 `DrawerConversationList` 上方插入该区块（ConstrainedBox 300 高，区块内可滚动）。

## 应用 / 编译

```sh
git clone https://github.com/ccch1mneyyy/dsh-go && cd dsh-go
git checkout a043d6df6afbe773ac643c2e166096b5beec5675
git apply dsh-go-patch/0001-remote-session-source.patch
cd app && flutter pub get

# 需要和 CI 一致的 Flutter 3.47.7（Dart 3.13.4；3.47.1 的 Dart 3.13.1 不满足 pubspec 的 ^3.13.4）
flutter build apk --release --flavor arm64 --target-platform android-arm64 \
  --build-name 1.9.2 --build-number <build minute> \
  --dart-define=DSH_APP_VERSION=1.9.2+<build minute> \
  --dart-define-from-file=../tooling/star-prompt-on.json
```

要点（未写进 patch 的本机条件）：

- 完整 release 构建前需要 `runtime/build-runtime.sh arm64-v8a` 生成 `runtime/out/arm64-v8a`（App 内运行环境包）；
  没有它，App 会在首次启动提示「运行环境包不完整」。
- Windows 上 Kotlin 增量缓存会报 `Could not close incremental caches` → 暂在 `app/android/gradle.properties` 加
  `kotlin.incremental=false`（本机环境设置，不是补丁的一部分）。
- 没有官方签名密钥时 Flutter 用 debug 签名，只能卸载旧 App 后安装（App 数据会清空）。

## 补丁 APK 已内置插件（2026-12-15 晚）

`dsh-go-1.9.2-arm64-remote-session-source.apk`（versionCode `1797263001`）在 rootfs 里内置了
`dsh-go-tokenworks 0.1.0`，首启即可用，不必「从本地导入」tgz：

- `/opt/dsh/node_modules/dsh-go-tokenworks/`：插件包（`lib`、`vendor`、`locale`、`docs`、`cordis.patch.yml` …）。
- `/opt/dsh/node_modules/@deepseek-ai/dsh/package.json`：把 `dsh-go-tokenworks: 0.1.0` 列入
  installation 的 dependencies（标记为 shipped bundle；插件详情没有卸载入口）。
- `/opt/dsh-go/local-web.mjs`：在 web profile 初始化/启动后，保证 `dsh.profile.bundles` 与
  `dependencies` 都包含 `dsh-go-tokenworks`（旧 profile 也补上）。
- `etc/dsh-app/runtime.json` 与 `runtime/out/arm64-v8a/assets/runtime/manifest.json`：
  `runtimeVersion` 升为 `r16-dsh0.3.0-rc.1-node24.22.3-ubuntu24.04.5-421ad73774cb-tw1`；
  rootfs 的 sha / bytes / entries 已重算。

同签名的旧版补丁 APK 可直接覆盖安装（versionCode 1797263001）；runtimeVersion 提升会触发 runtime
升级，用户数据（登录、设置）保留。真机结果记在 `../docs/VERIFICATION.md`。

## 首启页：科大统一身份认证 → 可选 ustc-iwan（`0002-ustc-onboarding.patch`）

在 `0001-remote-session-source.patch` 之后应用 `0002-ustc-onboarding.patch`（同一 dsh-go v1.9.2 基线，
6 个文件）：首启第 5 步从「连接 DeepSeek」改为 **「连接中国科大 · 词元计划」**：

- `app/lib/ui/onboarding/connect_page.dart`：主按钮不再调用 DeepSeek account signIn，而是等待内嵌
  `dsh-go-tokenworks` 的 `tw-main` native panel 出现后打开它（OIDC 设备码登录）；通过面板的
  `accountLine` 结合 `nativeSurfaceProvider` 监听确认登录成功；成功后显示 **「登录 ustc-iwan 吗？」**
  选择页：`登录 ustc-iwan` 重新打开词元工坊面板（里面点「开始 iWAN 登录」），`暂不，进入 DSH Go` 直接完成引导。
- `app/lib/l10n/app_zh.arb` / `app_en.arb` 及 3 个 gen 文件：USTC 统一身份认证文案、iWAN 选择页文案。

验证（同签名覆盖安装，2026-12-15 晚）：清空 app data 后走完 5 步 → 第 5 步标题「连接中国科大 · 词元计划」→
主按钮打开词元工坊 →「开始登录」出现设备码 → 浏览器「确认设备授权」→「批准」→ 回 App 显示 5 个模型 →
返回后出现「登录 ustc-iwan 吗？」→ 选「登录 ustc-iwan」→ 词元工坊「开始 iWAN 登录」→ 授权页 → 长按
「打开应用」复制链接地址 → 粘贴回调 → iWAN 已连接 → 发消息，V4.1 Flash · 线路 1 4.1 秒回复。

## 配套插件

`dsh-go-tokenworks` 0.1.0 里：

- 连接后调用 `ctx.dshGo.sessionSource('tokenworks', {...})`：`list` 把 `remote.snapshot()` 的
  `workspaces`/`sessions` 映射出去；`open` 调 `remote.openSession` 并转成 user/assistant/tool/notice 条目；
  `prompt` 调 `remote.prompt`。
- snapshot 里现在带上 `workspaces`（来自 companion `workspaces.list`）和每个会话的 `workspaceId`。
- 旧桥没有 `sessionSource` 方法时会被 `typeof === 'function'` 跳过（向后兼容）。


## 真机验证（2026-12-15）

- 在荣耀 YLP-W00（dsh-go 1.9.2 → 自制 1.9.2+1797263000）上安装：普通「对话列表」顶部出现
  「远程会话」区；工作区（larp / vodka / tokenworks / dsh-Go-1.9.0…）带「远程」标签和路径，
  会话行也带「远程」；点开进入 RemoteSessionPage（标题右上「远程」），消息/工具条从
  /dsh-go/v1/session-sources/open 加载成功。
- 必须的配套：插件侧自带 /dsh-go/v1/session-sources 的 webServer 路由（stock 1.9.2 的
  dsh-go-bridge 还没有 sessionSource 方法）。想真正用上该补丁的新桥 API，需把 bridge 补丁打进
  runtime rootfs 的 /opt/dsh-go/dsh-go-bridge（本次真机走的是插件自带 HTTP 路由）。
- 打 APK 时还需要：从官方 1.9.2 APK 恢复 runtime/out 的 runtime bundle（assets/runtime + 4 个 jniLibs）。


## 第二轮：远程对话改用 dsh-go 原生界面（2026-12-15）

以前的 RemoteSessionPage 是自绘的简化列表（「工具 · 标题」、纯文本、自写 TextField），
和「移动版词元工坊」的长相一样。现在：

- 顶栏用原生 `ChatHeader`（标题 pill、状态点、`对话列表` 返回、右侧「远程」标签）；
- 消息行用原生 `UserBubble` / `AssistantMessage` / `ToolRow` / `ToolGroup` / `NoticeRow`；
  助手正文走原生 `MarkdownBody`（标题、强调、列表、表格、代码块都会正常排版）；
- 列表行由 `deriveRows(items: ..., foldTurns: false)` 产生，所以连续 3 个以上工具会像原版一样收成
  「其他工具 N 次」组；
- 底部用原生 `Composer`（同样的玻璃输入条、发送键、多行输入与键盘避让）；
- 数据仍是 session-source 的 `open` 轮询（2s）。没有远程回合统计（「本轮 13 秒 · 1 步」）、
  思考过程（companion-v1 不翻译 thinking）、审批/提问卡片——这些在 companion 协议里没有或尚未映射。

### 真机验证（2026-12-15 下午）

- 点「远程会话 → 一条较长的会话」：原生 `ChatHeader` 显示
  「已连接 · 词元工坊」和右侧「远程」；正文是原生 Markdown 排版的标题/表格/列表；
  连续工具显示为可展开的「其他工具 15 次」，提示行显示「回合结束（aborted）」；底部是原生 Composer。
  已截图确认（`notes/remote-native-final-top.png`）。
- 当前真机加载的插件映射仍是上一版最小字段（`kind,text,time,title`；本地导入覆盖本机未生效），
  所以工具行的动词暂时显示为 `tool · <标题>`，参数里只有 `description`。新字段映射已写进随包 tgz
  （`lib/index.js`、`lib/companion.js`、`lib/session-source-routes.js`）和桥的 routes.js；卸载旧插件再
  导入新 tgz（或让重装真正生效）后，工具行会显示真实的 `toolName` 和 input/output。
- 与 native 版的已知差距：没有 reasoning（协议不含）、没有 turn footnote（用时/步数）、
  approval/question 还没进入 session-source 的 item 映射。
