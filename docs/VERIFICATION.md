# 验证记录

2026-12-15 (Asia/Shanghai)。本文件不包含账号姓名、学号、设备序列号或主机名。

## 自带插件 APK（2026-12-15 晚）

- 构建（最新）：Flutter 3.47.7，`--build-number 1797263003`、`--dart-define=DSH_APP_VERSION=1.9.2+1797263003`。
- 同签名覆盖安装旧补丁 APK 成功。设置 → 诊断 → 运行环境 的「内置版本 / 已安装版本」均为
  `r16-dsh0.3.0-rc.1-node24.22.3-ubuntu24.04.5-421ad73774cb-tw1`。
- 设置 → 插件 → 已安装 显示「词元工坊 0.1.0」，详情「原生界面 正常」；作为 shipped bundle 不提供卸载。
  未手动导入 tgz 就出现「词元工坊 · 已登录」胶囊和「来自词元工坊」状态条。
- 空 DSH_HOME 模拟首启：运行 rootfs 的 `/opt/dsh-go/local-web.mjs --profile web` 后，profile 的
  `dsh.profile.bundles` 和 `dependencies` 自动含 `dsh-go-tokenworks`；`loadProfileDirectory`
  返回该层且 `skippedBundles=[]`。

## 首启 USTC 身份认证 + ustc-iwan 选择 → 真实模型成功回复（2026-12-15 晚）

- 有效 APK：versionCode `1797263003`（sha256 `473b66f5…`，0002 补丁）。
- 清空 app data 重新走首启 5 步：第 5 步显示 **「连接中国科大 · 词元计划」**；主按钮「用科大统一身份认证登录」→
  打开内置词元工坊 tw-main 面板 →「开始登录」→ 显示 OIDC 设备码 →「打开登录页」→ 浏览器「确认设备授权」→
  「批准」→ 回 App：词元工坊显示 5 个模型（默认 V4.1 Flash · 线路 1）。
- 从面板返回后出现新页面 **「登录 ustc-iwan 吗？」**：`登录 ustc-iwan` / `暂不，进入 DSH Go` 两个按钮。
  点「登录 ustc-iwan」→ 词元工坊 →「开始 iWAN 登录」→ 浏览器 iWAN 授权 → 「使用以下账号继续」→
  「请点击下方按钮打开应用」→ 长按复制链接地址 → 回面板粘贴 →「提交 iWAN 回调链接」→
  「iWAN 登录状态：done」/「校园网代理：… iWAN 已连接」。返回后 onboarding 结束，进入主页。
- 模型调用（iWAN 已连接）：V4.1 Flash · 线路 1，思考深度中。
  - 1797263002：发送 "Say hi in one short sentence." → **4.1 秒，1 步，16.8K tokens；回复
    "Hi! How can I help you today?"，本轮已完成**。
  - 1797263003（走完新的 iWAN-choice 流程后）：第一次发送后等 49 秒仍未出首字，被手动停止；确认
    iWAN 仍为 done 后重发 "Say hi again." → **8.8 秒，1 步，16.8K tokens；回复 "Hi!"，本轮已完成**。
    词元计划的首字等待时间可能较长，应多等一会，不要过早停止。
  - 反例：同一账号在 iWAN 未连接时发送该消息会「请求失败，正在重试（1/5）」；配置 iWAN 成功后重试成功。

## 自动测试

`node --test test/*.test.mjs` — 14 项全过。

- `test/auth.test.mjs`（3 项）— 合成学校 OIDC/bootstrap 服务：设备码登录 → DPoP 校验 →
  bootstrap → 模型目录；DPoP nonce 重试；刷新令牌轮换；撤销退出；`invalid_grant` 清会话；
  bootstrap 失败保留账号并记录错误。
- `test/adapter.test.mjs`（5 项）— 合成网关 SSE：reasoning / text / tool-call / usage / finish、
  `reasoning_effort` 映射、工具定义、429→RATE_LIMIT、历史消息转换、未登录→MISSING_CREDENTIAL。
- `test/remote-unit.test.mjs`（4 项）— ES256 电脑凭据验签（篡改 / 账号 / hostId / 过期拒绝）、
  每电脑 P-256 身份与 deviceId、远程面板阶段数据、主面板阶段与状态条。
- `test/companion-e2e.test.mjs`（2 项）— 本地中继 + tokenworks-remote 桌面桥接 harness：
  hosts → enroll（电脑确认）→ 6 位核对码 → ready → hello → sessions.create → 审批拒绝 →
  断开重连 → 发消息；篡改凭据被拒绝。（需要本地 TokenWorks 源码。）

## 插件检查

`node <dsh-go>/sdk/plugin-kit/bin/check.mjs . --load`：
原生界面 胶囊 1 · 状态条 1 · 面板 2；8 个视图（zh/en × features/plugin）都能显示；
仅剩默认 accent 对比度的提示（非错误）。宿主半侧 4 项可用。

## 真机（Android 17，arm64，dsh-go 1.9.2，DSH 0.3.0-rc.1，Node 24.22.3）

- 通过「设置 → 插件 → 已安装 → 从本地导入」安装 `dsh-go-tokenworks-0.1.0.tgz`，
  插件详情显示「原生界面 正常」。
- 胶囊「词元工坊」、状态条「词元工坊 · 未登录 / 已登录」；「全部功能」中有
  「词元工坊」「词元远程」两个面板。
- OIDC 设备码流程：面板显示验证码和登录链接 → 系统浏览器 → 学校统一身份认证 → 批准 →
  回 App 自动登录并拿到模型。登录后面板显示姓名与学号（此处省略）。
- iWAN：开始登录 → 授权页长按「打开应用」复制回调链接 → 回面板提交 → 显示「iWAN 已连接」。
- 模型：在聊天页右上角模型按钮选「中国科大 · 大模型公共服务平台」→ V4.1 Flash · 线路 1 →
  思考深度中 → 发送「Say hi in one short sentence.」→ 13 秒回复「Hi!」。
  新对话沿用该模型。设置 → 模型 页的「4 个渠道 · 0 个可用」只统计内建/订阅/pi-ai 渠道，
  不含插件 provider（其模型在聊天模型选择器里）。
- 远程：连接同一账号的真实 TokenWorks 桌面（6 位核对码确认信任）后，普通「对话列表」
  顶部出现「远程会话」区：工作区（多个仓库）带「远程」+ 路径，会话行也带「远程」。
- 点击一个长会话 → RemoteSessionPage：原生 ChatHeader（「已连接 · 词元工坊」、右侧「远程」）、
  用户气泡、原生 Markdown（标题、列表、表格和强调）、连续工具自动折叠
  「其他工具 15 次」、提示「回合结束（aborted）」和原生 Composer。
- 修复：companion 的 `#pump` 曾把 `#nextBinary` 的 20 秒空闲读超时当致命错误 → close 4400。
  现在超时后继续等下一帧；此后连接保持稳定。
- 修复：`#sync` 每请求 6 秒超时；hello 后按协商的上限重建 FrameDecoder（65 KiB 头部预算 4400）。
- 测试中遇到：本地导入同版本插件时「从本地导入」覆盖没有生效（`package.json` 仍指向旧
  import 目录），所以设备上加载的仍是旧的最小 item 字段；新字段透传代码在仓库 tgz 与
  patch 中，但需卸载旧插件再导入（或有效重载）后再验。

## 未验证 / 已知边界

- 在改完远程对话的 Composer 后，没再从该输入框发一条消息（之前的 prompt 路径在 4400 修复前
  失败过；修复后尚未复测）。
- 远程会话的工具行动词因旧字段仍显示 `tool · <标题>`、参数只有 description。
- companion 协议不翻译思考过程；没有回合统计；审批/提问还未映射到 session-source。
- 远程会话只取最近 30 条，无历史分页。
