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

DSH Go 2.0 的引擎选项控制其下方的引擎历史。词元远程独立于所选引擎，按账号和电脑使用原有 SQLite 数据库。启动和恢复前台时立即刷新，抽屉或会话可见时每 3 秒检查来源，空闲后每 15 秒一次。应用在后台暂停请求。打开的会话在前台每 2 秒读取实时订阅的最新状态。

前置：桌面版 TokenWorks → 设置 → 远程控制 → 允许手机 App 远程控制，并登录同一学校账号。

1. 「词元远程」→「刷新电脑列表」→ 选电脑 →「请求信任」→ 电脑弹窗核对 6 位核对码 →「信任」。
2. 连上后打开普通「对话列表」：顶部「远程会话」区按工作区分组。工作区行带「远程」+ 路径，
   每个会话行也带「远程」。
3. 点开一个远程会话：使用 dsh-go 原生聊天界面（ChatHeader、UserBubble、AssistantMessage
   的 MarkdownBody、ToolRow/ToolGroup、NoticeRow、Composer）。连续 3 次以上工具自动收成
   「其他工具 N 次」。
4. 点击会话页右上角「远程」可进入「词元远程」面板。断开后，抽屉和会话页都会显示「未连接」。点击「点此连接远程端」可再次打开面板。电脑上移除本机后需要重新请求信任。

远程登录成功或引擎恢复登录后，插件会刷新电脑列表并尝试连接已信任且在线的电脑。首次配对仍需人工确认。桌面端的 `sessions.watch` 可能推送子代理摘要，插件收到更新后用 `sessions.list` 核实顶层会话。抽屉读取本地快照，无需等待桌面响应。

会话内容来自插件暴露的 session-source 路由：

- `GET /dsh-go/v1/session-sources` — 来源列表
- `GET /dsh-go/v1/session-sources/list?pkg=&id=` — `connected`、工作区和会话。仅 `false` 表示断开，旧版本可省略该字段。
- `GET /dsh-go/v1/session-sources/open?pkg=&id=&session=` — 实时会话。传 `prefetch=1` 只取快照，`beforeSeq` 向前翻页，`hasMore` 标记还有历史。
- `POST /dsh-go/v1/session-sources/prompt` — `{pkg,id,session,connectionId,requestId,text,image?}`。图片走独立附件帧，重试沿用上传和提示词编号。
- `POST /dsh-go/v1/session-sources/respond` — 处理来源中的审批、提问和桌面模型选择。只接受当前连接与会话的有效请求。
- `POST /dsh-go/v1/session-sources/release` — 仅当会话和页面租约都匹配时取消订阅并释放引擎消息副本。
- `POST /dsh-go/v1/session-sources/cancel` — 停止远程回合。新客户端会在上述单会话请求中传入本次连接的 `connectionId`，连接变化后旧请求失效。

手机启动后由 HomeShell 监听会话来源。支持预取的电脑端按更新时间同步，每次最多并行读两个会话。原版 ChatScreen 和 ChatList 使用作用域内的 RemoteChatController，发送、停止和历史读取均走远程来源，保留原有本机会话选择。

在原版 2.0.0 桥上，这组 HTTP 路由由插件自己的 webServer 注册提供；打过 dsh-go-patch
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

远程消息、工具参数和结果保存在 App 私有目录 `remote-sessions.sqlite`，未另做数据库加密。分区键包含插件、来源、远程账号与电脑标识的摘要以及会话 ID。历史不自动过期，退出登录也会保留。没有分区键的旧来源不落盘。

## 限制

- 启动同步当前导出的最近 50 个会话，每个会话先取最近 30 条，向上滚动时继续按页读取。
- 单次允许、拒绝和问答通过原版卡片提交。桌面限定、提权或详情被截断的审批需要在电脑处理。
- 当前支持桌面模型切换和单张 PNG、JPEG、WebP 图片。协议未提供完整思考过程、通用附件、分支复制或本机回合统计。
- 手动断开后，当前引擎不会因刷新配置而立即重连。若已信任的连接在首次会话列表返回前中断，且用户未切换电脑、断开或退出，会尝试恢复一次。其他掉线可在面板中重连。
- iWAN 没有挂载网页设置卡片（只有 Host 运行时和面板里的原生登录）。
- 无 Android Keystore（PRoot 内以 0600 文件保存私钥）。
