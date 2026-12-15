# 词元工坊 for dsh-go — 细节

## 入口

- 输入框上方胶囊「词元工坊」→ 主面板（登录、iWAN）。
- 输入框上方状态条「词元工坊 · …」→ 登录状态，点开主面板。
- 「全部功能」→「词元工坊」/「词元远程」两个页面。
- 聊天页右上角模型按钮 → 「中国科大 · 大模型公共服务平台」→ 模型（provider id `tokenworks`）。
- 普通「对话列表」顶部 →「远程会话」区（需要 dsh-go-patch 的远程会话来源）。

## 登录

1. 主面板点「开始登录」，显示设备码和登录链接。
2. 「打开登录页」→ 学校统一身份认证（OIDC 设备码，浏览器中完成）。
3. 回到 App 后自动变成已登录并拉取模型配置。

## 模型

登录后，ai-bootstrap 返回的模型由插件注册成 DSH LLM provider `tokenworks`
（显示名「中国科大 · 大模型公共服务平台」）。它出现在**聊天页的模型选择器**里；
**设置 → 模型** 的「4 个渠道」不统计插件 provider，那里显示 0 个可用是正常现象。

- 提示词与工具调用走 chat-completions SSE，支持 reasoning_effort 和用量统计。
- 只声明 text 输入；`api` 为 `openai-responses` 的模型会被跳过。

## 远程电脑

前置：桌面版 TokenWorks → 设置 → 远程控制 → 允许手机 App 远程控制，并登录同一学校账号。

1. 「词元远程」→「刷新电脑列表」→ 选电脑 →「请求信任」→ 电脑弹窗核对 6 位核对码 →「信任」。
2. 连上后打开普通「对话列表」：顶部「远程会话」区按工作区分组。工作区行带「远程」+ 路径，
   每个会话行也带「远程」。
3. 点开一个远程会话：使用 dsh-go 原生聊天界面（ChatHeader、UserBubble、AssistantMessage
   的 MarkdownBody、ToolRow/ToolGroup、NoticeRow、Composer）。连续 3 次以上工具自动收成
   「其他工具 N 次」。
4. 「词元远程」面板里可以断开连接。电脑上移除本机后需要重新请求信任。

会话内容来自插件暴露的 session-source 路由：

- `GET /dsh-go/v1/session-sources` — 来源列表
- `GET /dsh-go/v1/session-sources/list?pkg=&id=` — 工作区 + 会话
- `GET /dsh-go/v1/session-sources/open?pkg=&id=&session=` — 最近 30 条 items
- `POST /dsh-go/v1/session-sources/prompt` — `{pkg,id,session,text}`

在 stock 1.9.2 的旧桥上，这四条 HTTP 路由由插件自己的 webServer 注册提供；打过 dsh-go-patch
的新桥则有 `ctx.dshGo.sessionSource()` 注册表，并由桥内置同一套路由。

## iWAN

内置 @cloudbywu/dsh-ustc-iwan 0.1.8 的 Host 运行时，默认启用分流代理
（127.0.0.1:18118 → iWAN SOCKS 127.0.0.1:21080），其余流量直连。
配置在 `<DSH_HOME>/storages/ustc-iwan-settings.json`。

登录：主面板「开始 iWAN 登录」→「打开 iWAN 登录页」→ 授权页点底部 USTC 图标 → 统一身份认证 →
页面提示时**长按**「打开应用」→ 复制链接 → 回面板粘贴「iWAN 登录后的回调链接」→ 提交。
如果另外启用了独立的 @cloudbywu/dsh-ustc-iwan 插件，把本插件 config.iwan 设为 false。

## 隐私与存储

状态在 `<DSH_HOME>/dsh-go/tokenworks-plugin/`。个人模型 Key 和访问令牌只在内存，不写入磁盘；
刷新令牌与私钥写在 0600 文件里。退出登录会撤销令牌并清除远程信任。

## 限制

- 远程会话只取最近 30 条，无历史分页。
- companion 协议不翻译思考过程；session-source 未映射审批/提问卡片与回合统计。
- 工具行的富字段（toolName/status/input/output）需要新插件映射，真机重载后未复验，缺字段时
  退回 `tool · <标题>` + description。
- 远程控制是手动连接，没有自动重连与推送。
- iWAN 没有挂载网页设置卡片（只有 Host 运行时和面板里的原生登录）。
- 无 Android Keystore（PRoot 内以 0600 文件保存私钥）。
