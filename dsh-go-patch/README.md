# dsh-go 远程会话来源补丁

> 锁定 dsh-go **v2.0.0** 源码提交 `1d00824abdc13aaec5f3e96c2fbe6e873042e27c`（tag `v2.0.0`，2026-12-15 UTC），
> 远程会话补丁 `0001-remote-session-source.patch` 包含 22 个文件，涉及原生会话、持久化、SDK 和回归测试。v0.2.0 正式版的构建号为 `1797263017`，运行环境后缀为 `-tw13`。

## 授权范围

上游为 [ccch1mneyyy](https://github.com/ccch1mneyyy) 开发的 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go)。
本仓库新增的远程会话与登录引导代码适用 [AGPL-3.0-only](../LICENSE)。
上游 SDK 及其随包副本沿用 MIT，原有文件的版权和许可声明应一并保留，见[第三方声明](../docs/THIRD-PARTY.md)。
项目维护者确认，v0.2.0 社区版的发布已获原作者授权。其他项目再发布修改版时，请按[上游素材条款](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/ASSETS.md)更换名称和受限素材，或另行取得授权。
要复现已发布的 tw11，请使用[该版本的补丁与锁文件](https://github.com/cloudbywu/dsh-go-tokenworks/tree/v0.1.0%2Btw11/dsh-go-patch)。

## 当前构建

从干净的锁定基线依次应用 0001 和 0002。两份补丁配套使用，0002 包含词元引导、远程会话的中英文源文案及按源文件生成的本地化产物。生成后重复执行 `python tool/l10n_merge.py` 不应改变任何文案。SDK 使用 `node scripts/gen-types.mjs` 和 `node scripts/sync-skill.mjs` 同步类型与内置工具。

## 远程连接状态

登录远程身份或引擎恢复登录时，插件会刷新电脑列表并尝试连接已信任且在线的电脑。断开后，抽屉和会话页显示「未连接」及「点此连接远程端」。会话页会隐藏输入框，重连后重新加载会话。点击右上角「远程」可直接管理连接。

当桌面推送会话摘要时，插件以桌面的顶层会话列表为准，避免把子代理当成独立会话。已连接但没有会话时，抽屉显示「暂无远程会话」。

## 2.0.0 本地验收

- 在官方 2.0.0 的干净基线上按顺序应用两份补丁，33 个文件和构建目录逐一核对通过。语言分片可以重新生成相同的中英文资源。
- 覆盖安装路径为 1.9.2 tw11 → 2.0.0 tw12 → 2.0.0 tw13。荣耀平板保留了原有账号和配对，启动后自动显示 50 个会话。已验证横屏切换会话、模型菜单、断开提示和重新连接。最终安装包与交付 APK 的 SHA-256 一致。
- 发现过一次初始同步期间掉线。tw13 加入一次有条件的重试，受控中继测试区分了掉线和主动断开。没有向真实会话发送测试内容。
- DSH、Codex、Claude 和 ACP 下的会话入口由 Flutter 组件测试覆盖。未在平板上安装外部 Agent 或登录其账号。平板上的多引擎实际对话未验证。
- 本地定向测试通过 188 项 Flutter、31 项 Dart 客户端、31 项原生桥、134 项 SDK、24 项插件及 5 项打包测试。主测试集有 6 项 SSH 主机测试因 Git Bash 路径跳过，另在临时副本中配置本机路径后，两个 SSH 测试文件 8 项通过。SDK 有 13 项跳过。未运行远端 CI、iOS 或鸿蒙真机检查。

## 它做什么

让 dsh-go 的**普通会话抽屉**里出现「远程会话」区块：

- 插件通过引擎桥的 `ctx.dshGo.sessionSource(id, { title, list, open, prompt, cancel, respond, release })` 注册一个**远程会话来源**；
- App 拉取该来源导出的**工作区**和**会话**，在对话列表里按工作区分组显示，工作区行和每个会话行都带「远程」标签；
- 点击远程会话进入**使用 dsh-go 原生对话界面**的页面：`ChatHeader`、`UserBubble`、`AssistantMessage`（`MarkdownBody` 渲染标题/列表/表格）、`ToolRow` / `ToolGroup`、`NoticeRow`、`Composer` 全部复用原版组件；仅数据源换成 session-source，而不是另写一套「移动版词元工坊」的简化气泡。标题栏仍带「远程」标签。底部输入框直接发消息（走 plugin 的 prompt → 词元工坊 companion 通道）。
- 不再需要在插件自己的面板里浏览远程会话：面板只保留电脑连接/登录/iWAN 等管理操作。

## 协议（bridge v1.3 扩展，向后兼容）

引擎桥（Host 半侧，`runtime/bridge/dsh-go-bridge`）新增：

```
ctx.dshGo.sessionSource(id, {
  title: string,
  list:  async () => ({ connected: boolean, canPrefetch?, historyScope?, connectionId?, workspaces: [{id,title,path?}], sessions: [{id,workspaceId,title,state,updatedAt,preview?}] }),
  open:  async (sessionId, { prefetch, beforeSeq?, connectionId? }) => ({ title, workspaceId?, state?, hasMore?, items: [{
    kind: 'user'|'assistant'|'tool'|'notice', text, time?, title?, id?, seq?, turnId?,
    streaming?, toolName?, callId?, status?: 'running'|'ok'|'error'|'denied',
    input?: {text, truncated?}, output?: {text, truncated?}, level?: 'info'|'warning'|'error' }] }),
  prompt: async (sessionId, text, connectionId?, requestId?, image?) => void,
  release: async (sessionId, connectionId, lease) => void,
  respond: async (sessionId, connectionId, reply) => void,
  cancel: async (sessionId, connectionId?) => void,
})
```

HTTP 路由（`createNativeRoutes`）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-go/v1/session-sources` | 已注册的来源：`{v, sources:[{pkg,id,title}]}` |
| GET | `/dsh-go/v1/session-sources/list?pkg=&id=` | `connected` + 工作区 + 会话，仅显式 `false` 表示断开，兼容旧来源 |
| GET | `/dsh-go/v1/session-sources/open?pkg=&id=&session=` | 最新消息，可用 `prefetch=1` 只读预取或 `beforeSeq` 获取历史页 |
| POST | `/dsh-go/v1/session-sources/prompt` | `{pkg,id,session,connectionId,requestId,text,image?}` → 发送 |
| POST | `/dsh-go/v1/session-sources/release` | 释放当前页面的实时订阅 |
| POST | `/dsh-go/v1/session-sources/respond` | 单次审批、回答问题或切换模型 |
| POST | `/dsh-go/v1/session-sources/cancel` | `{pkg,id,session,connectionId?}` → 停止当前回合 |

`items` 的 `id/seq/time/turnId/streaming/toolName/callId/status/input/output/level` 是可选扩展（桥和插件路由都做同样的白名单/截断；input/output 最多 8000 字，带 `truncated`）。有这些字段时 App 把远程工具条目按原生 `ToolChatItem` 建模（工具名、状态、参数/结果、工具组），assistant 的 `streaming` 也能让原生流式状态生效；缺字段时退回用 `title` 的最小显示。

所有跨边界的文本/数量都在桥里截断（会话 200、工作区 80、条目 300 条、普通正文 1,048,576 码点、工具参数和输出 8,000 码点），未知 kind 会按 notice 显示。

dsh_client 增加对应方法：`readDshGoSessionSources`、`readDshGoSessionSourceList`、
`openDshGoRemoteSession`、`promptDshGoRemoteSession`、`cancelDshGoRemoteSession`。

## 改动文件

- `runtime/bridge/dsh-go-bridge/lib/native/core.js` — `sessionSource` 注册表（ctx.effect 生命周期）＋ service 方法。
- `runtime/bridge/dsh-go-bridge/lib/native/routes.js` — `session-sources` 路由族。
- `packages/dsh_client/lib/src/dsh_go_api.dart` — 会话来源客户端方法。
- `app/lib/ui/shell/home_shell.dart` 启动 `state/remote_sessions.dart`，按更新时间同步列表中的近期会话，最多同时读取两个快照。
- `app/lib/state/remote_history.dart` 将消息和页索引写到应用私有目录的 SQLite 数据库。分区键包含来源、远程账号和电脑标识的摘要以及会话 ID，旧记录长期保留。
- `app/lib/ui/shell/remote_sessions_section.dart` 提供抽屉入口，在当前路由中用 `state/remote_chat.dart` 的控制器接管数据读写。原版 `ui/chat/chat_screen.dart` 和 `chat_list.dart` 负责页面、布局、消息和交互。
- `app/lib/ui/shell/sessions_drawer.dart` — 在 `DrawerConversationList` 上方插入该区块（最高 300 逻辑像素且不超过可用高度的 45%，区块内可滚动）。

## 应用与编译

使用 Flutter 3.47.7、Python 3.11+、Node.js 24、Android SDK 和能运行该 Gradle 版本的 JDK。以下示例从插件仓库执行，假定官方 [2.0.0 ARM64 APK](https://github.com/ccch1mneyyy/dsh-Go/releases/download/v2.0.0/dsh-go-2.0.0-arm64.apk) 已保存到上一级目录。脚本核对 APK 的 SHA-256，仅使用其运行包和对应原生库。

```sh
git clone https://github.com/ccch1mneyyy/dsh-Go.git ../dsh-go-2
git -C ../dsh-go-2 checkout 1d00824abdc13aaec5f3e96c2fbe6e873042e27c
git -C ../dsh-go-2 apply "$PWD/dsh-go-patch/0001-remote-session-source.patch"
git -C ../dsh-go-2 apply "$PWD/dsh-go-patch/0002-ustc-onboarding.patch"
npm pack --offline
python scripts/prepare-android-runtime.py ../dsh-go-2 ../dsh-go-2.0.0-arm64.apk dsh-go-tokenworks-0.2.0.tgz tw13
cd ../dsh-go-2/app
flutter pub get
flutter build apk --no-pub --release --flavor arm64 --target-platform android-arm64 --build-name 2.0.0 --build-number 1797263017 --dart-define=DSH_APP_VERSION=2.0.0+1797263017
```

- 首次生成时 `runtime/out/arm64-v8a` 应不存在。脚本验证官方 APK 和 tar 摘要，保留升级基础标识与原生库，安装 TGZ，更新 DSH 的依赖和两份运行环境清单。启动代码 `runtime/boot/local-web.mjs` 同步已有 web profile 和首次启动的插件配置。
- 已经内置同版本插件且文件结构不变时，可用 `python scripts/update-bundled-runtime.py ../dsh-go-2 tw14` 刷新源码并递增后缀。切换上游版本或插件版本时，请用新的构建目录和首次生成脚本。
- 同签名覆盖安装还要求 Android 版本号高于已安装版本。示例版本号适用于 tw11 升级，后续请继续递增。Windows 上如遇 Kotlin 增量缓存的跨盘问题，可在本地 Gradle 属性中设置 `kotlin.incremental=false`。
- v0.2.0 的 APK、独立插件包和校验文件见[正式发布页](https://github.com/cloudbywu/dsh-go-tokenworks/releases/tag/v0.2.0)。该版本沿用 tw11 的调试签名。
