// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto'
import { remoteData, remoteView } from './view.js'
import { digest } from './remote-library.js'
import { remoteImage } from './remote-image.js'

const clip = (text, max = 120) => Array.from(String(text || '').slice(0, max * 2)).slice(0, max).join('')
const toast = e => ({ toast: clip(e?.message || '操作失败', 38) })
const button = (label, id, args, icon) => ({ label, action: args ? { id, args } : id, ...(icon ? { icon } : {}) })
const actions = items => ({ type: 'actions', items })
const bind = key => ({ $: 'data.' + key })
const wait = (label, run) => ({
  pending: { label, timeoutMs: 45000 },
  result: async () => { try { return await run() } catch (e) { return toast(e) } },
})
const PER_PAGE = 12

// 2,000 Unicode scalars per text component. Preserve long answers by paging,
// including tool output, rather than using the list's two-line preview.
export function transcript(items) {
  const pages = []
  let page = ''
  for (const item of items) {
    const who = { 'user-message': '你', 'assistant-message': '助手', 'tool-call': '工具 · ' + item.status, notice: '提示' }[item.kind]
    if (!who) continue
    const body = [item.text, item.input?.text, item.output?.text,
      (item.input?.truncated || item.output?.truncated) && '（电脑端已截短）'].filter(Boolean).join('\n')
    const header = '**' + who + '**\n'
    const chars = Array.from(body)
    for (let i = 0; i < chars.length || i === 0; i += 1700) {
      const part = header + chars.slice(i, i + 1700).join('')
      if (page && page.length + part.length > 1850) { pages.push(page); page = '' }
      page += (page ? '\n\n' : '') + part
    }
  }
  if (page) pages.push(page)
  return pages
}

function chatView(chat, files) {
  const args = { token: chat.token }
  return { v: 2, type: 'stack', title: '词元远程', children: [
    actions([button('返回会话列表', 'clear-session', args, 'back'), button('模型', 'models', args, 'model')]),
    { type: 'text', text: bind('headline') },
    { type: 'text', text: bind('detail'), tone: 'muted' },
    { type: 'text', text: bind('errorText'), tone: 'bad' },
    { type: 'text', text: bind('body') },
    actions(bind('navigation')),
    { type: 'text', text: bind('pending') },
    actions(bind('decisions')),
    ...(files ? [
      { type: 'text', text: bind('attachment'), tone: 'muted' },
      actions(bind('images')),
    ] : []),
    { type: 'form', submit: { id: 'send-prompt', args }, submitLabel: '发送到电脑', children: [
      { type: 'textField', label: '消息', bind: 'data.form.' + chat.token, multiline: true,
        maxLines: 6, maxLength: 2000, placeholder: '输入消息' },
    ] },
    actions(bind('actions')),
  ] }
}

function decisionData(state, chat) {
  const entry = Object.values(state.approvals).find(a => a.sessionId === chat.row.id)
  const args = { token: chat.token }
  if (entry) {
    const text = [entry.toolName, entry.title, entry.reason, entry.detail?.text].filter(Boolean).join('\n')
    if (entry.desktopOnly || entry.escalation || entry.detail?.truncated || !text || text.length > 1550) {
      return { pending: '此审批需要在电脑上处理。', decisions: [] }
    }
    const ref = digest(entry)
    return { pending: '等待审批\n' + text, decisions: [
      button('允许一次', 'decide', { ...args, ref, decision: 'allow-once' }),
      button('拒绝', 'decide', { ...args, ref, decision: 'reject' }),
    ] }
  }
  const q = Object.values(state.questions).find(a => a.sessionId === chat.row.id)
  if (!q) return { pending: '', decisions: [] }
  const item = q.questions[0]
  const text = item && [item.question, item.detail].filter(Boolean).join('\n')
  if (!text || text.length > 1400 || q.questions.length !== 1 || item.multiSelect ||
      !item.options.length || item.options.length > 4 || item.options.some(o => o.label.length > 12 || o.description)) {
    return { pending: '请在电脑上回答待处理的问题。', decisions: [] }
  }
  return { pending: text, decisions: item.options.map((o, index) =>
    button(o.label, 'answer', { ...args, ref: digest(q), index })) }
}

export function createRemotePanel({ library, source, auth, acp, dshGo }) {
  const remote = library.remote
  let chat, timer, picking, page = 0, modelPage = null
  const feeds = new Set()
  const shape = data => [!!data.rows?.length, !!data.kv?.length, !!data.errorText, !!data.hint].join('/')
  let layout
  const push = (force = false) => {
    let next
    for (const send of feeds) next = send()
    if (force || (!chat && next && next !== layout)) {
      layout = next
      try { dshGo.refresh('tw-remote') } catch { /* Older hosts can reopen the panel. */ }
    }
  }
  const refresh = () => push(true)
  function close() {
    clearTimeout(timer)
    const previous = chat
    chat = undefined
    modelPage = null
    previous?.reader.close()
  }
  function valid(c) {
    try { return chat === c && !!library.current(c.row.key, c.row.connectionId) } catch { return false }
  }
  function changed() {
    if (chat && !valid(chat)) { close(); refresh(); return }
    push()
  }
  // Reuse the live subscription while visible. If it belongs to another
  // reader, request a page instead. Only the last 30 items are kept here.
  async function update(c) {
    if (!valid(c) || !feeds.size || c.loading) return
    c.loading = true
    try {
      const latest = await c.reader.read()
      if (!valid(c)) return
      c.latest = { items: latest.items.slice(-30), hasMore: latest.hasMore || latest.items.length > 30 }
      c.cached = false
      c.error = ''
    } catch (e) {
      c.error = clip(e.message)
    } finally {
      c.loading = false
      if (valid(c) && feeds.size) {
        push()
        timer = setTimeout(() => void update(c), c.reader.live() ? 900 : 2500)
        timer.unref?.()
      }
    }
  }
  const withChat = fn => (_scope, event) => {
    const value = event?.value
    if (!chat || chat.token !== value?.token || !valid(chat)) return { toast: '会话已变化，请重新打开' }
    try { return fn(chat, value) } catch (e) { return toast(e) }
  }
  const deferred = (label, fn) => withChat((c, v) => wait(label, () => {
    if (!valid(c)) throw new Error('会话已变化，请重新打开')
    return fn(c, v)
  }))

  function render(locale) {
    const snap = remote.snapshot({ includeItems: false })
    const data = remoteData({ ...snap, authPending: auth.pending }, locale)
    if (!snap.connected || !snap.signedIn) {
      if (acp.enabled) data.navigation = [button('关闭原生接入', 'disable-acp')]
      return data
    }
    const rows = library.catalog()
    const link = remote.connection
    const en = locale?.startsWith('en')
    if (!chat) {
      const count = Math.max(1, Math.ceil(rows.length / PER_PAGE))
      page = Math.min(page, count - 1)
      data.detail = snap.syncing ? '正在同步会话…' : !rows.length ? '暂无远程会话，请先在电脑上创建会话。' :
        (en ? 'Remote sessions' : '远程会话') + ' · ' + (page + 1) + ' / ' + count
      if (library.nativeSource) data.detail += ' · 也可从对话列表进入'
      if (library.storageError) data.errorText = '本地历史写入失败，请检查可用空间。'
      if (link.syncError) data.errorText = '正在重试远程同步…'
      data.rows = rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map(s => ({
        title: clip(s.title || s.preview || '会话 ' + s.id.slice(-6), 92),
        subtitle: clip(s.workspace || s.preview || snap.hostName, 96),
        trailing: s.state === 'running' ? '运行中' : s.state === 'waiting' ? '待处理' : '远程',
        icon: 'chat', action: { id: 'open-session', args: { key: s.key, connectionId: s.connectionId } },
      }))
      data.navigation = [
        ...(page > 0 ? [button('上一页', 'prev-list')] : []),
        ...(page + 1 < count ? [button('下一页', 'next-list')] : []),
      ]
      data.actions = [button(en ? 'Refresh' : '刷新会话', 'refresh-sessions', null, 'refresh'),
        button(en ? 'Copy ACP' : '复制原生聊天命令', 'enable-acp', null, 'copy'),
        ...(acp.enabled ? [button('关闭原生接入', 'disable-acp')] : []),
        ...data.actions]
      data.hint = acp.enabled ? '将命令粘贴到「自定义 Agent」→「添加 Agent」，选择该引擎即可用原生聊天页。' :
        '点会话即可聊天。可选的原生聊天需要添加一次自定义 Agent。'
      return data
    }
    const c = chat
    const row = library.current(c.row.key, c.row.connectionId)
    const args = { token: c.token }
    if (modelPage !== null) {
      const models = link.models || []
      return { headline: '切换电脑模型', detail: clip(row.title), errorText: '', kv: [], hint: '',
        rows: models.slice(modelPage * PER_PAGE, (modelPage + 1) * PER_PAGE).map(model => ({
          title: clip(model.label || model.id), subtitle: clip(model.id),
          action: { id: 'select-model', args: { ...args, ref: digest(model.id) } },
        })),
        navigation: [
          ...(modelPage > 0 ? [button('上一页', 'prev-model', args)] : []),
          ...(models.length > (modelPage + 1) * PER_PAGE ? [button('下一页', 'next-model', args)] : []),
        ], actions: [button('返回会话', 'back-chat', args, 'back')] }
    }
    const current = c.older || c.latest
    const pages = transcript(current?.items || [])
    c.offset = Math.min(c.offset, Math.max(0, pages.length - 1))
    const index = pages.length - 1 - c.offset
    c.canBack = index > 0
    return {
      headline: clip(row.title || row.preview || '远程会话'),
      detail: clip((row.workspace || snap.hostName) + ' · ' +
        (c.older || c.offset ? '历史消息' : c.cached ? '本地记录' :
          row.state === 'running' ? '运行中' : row.state === 'waiting' ? '待处理' : '已连接')),
      errorText: c.error || '', form: { [c.token]: '' },
      body: pages[index] || (current ? '暂无消息' : c.error ? '' : '正在读取消息…'),
      navigation: [
        ...(index > 0 || current?.hasMore ? [button('更早消息', 'older', args)] : []),
        ...(c.offset || c.older ? [button('更新消息', 'newer', args), button('回到最新', 'latest', args)] : []),
      ],
      ...decisionData(link.state, c),
      attachment: c.image ? '待发送图片 · ' + c.image.width + ' × ' + c.image.height : '',
      images: c.image ? [button('移除图片', 'remove-image', args)] : [button('选择图片', 'pick-image', args, 'image')],
      actions: row.state === 'idle' ? [] : [button('停止这一轮', 'cancel-session', args, 'stop')],
    }
  }

  return {
    view: (_scope, caps) => {
      if (chat && modelPage === null) return chatView(chat,
        caps?.features?.includes('files') && remote.connection?.hostCapabilities().includes('attachments.image'))
      const data = render(caps?.locale)
      layout = shape(data)
      return remoteView(caps?.locale, data)
    },
    data: (_scope, emit, caps) => {
      const send = () => {
        const data = render(caps?.locale)
        emit(data)
        return shape(data)
      }
      feeds.add(send)
      send()
      if (chat && feeds.size === 1) void update(chat)
      return () => {
        feeds.delete(send)
        if (!feeds.size) close()
      }
    },
    start() {
      const dropAuth = auth.subscribe(changed)
      const dropRemote = remote.subscribe(changed)
      return () => { dropAuth(); dropRemote(); feeds.clear(); close() }
    },
    actions: {
      'next-list': () => { page++; push() },
      'prev-list': () => { page = Math.max(0, page - 1); push() },
      'enable-acp': () => wait('启用原生聊天', async () => {
        if (!remote.snapshot({ includeItems: false }).connected) throw new Error('请先连接电脑')
        const command = await acp.enable()
        push()
        return { copy: command, toast: '命令已复制，请添加自定义 Agent' }
      }),
      'disable-acp': () => { acp.disable(); push(); return { toast: '已关闭原生接入' } },
      'open-session': (_scope, event) => {
        try {
          const { key, connectionId } = event.value
          if (!connectionId) throw new Error('请刷新会话')
          const row = library.current(key, connectionId)
          close()
          const latest = library.cached(row)
          chat = { row, token: 'm' + randomBytes(10).toString('hex'), latest, cached: !!latest,
            offset: 0, previous: [], reader: library.follow(row) }
          refresh()
          void update(chat)
        } catch (e) { return toast(e) }
      },
      'clear-session': withChat(() => { close(); refresh() }),
      'models': withChat(() => {
        if (!remote.connection.models?.length) return { toast: '电脑暂无可选模型' }
        modelPage = 0; refresh()
      }),
      'prev-model': withChat(() => { modelPage = Math.max(0, modelPage - 1); push() }),
      'next-model': withChat(() => { modelPage++; push() }),
      'back-chat': withChat(() => { modelPage = null; refresh() }),
      'select-model': deferred('切换模型', async (c, v) => {
        const model = remote.connection.models?.find(m => digest(m.id) === v.ref)
        if (!model) throw new Error('模型已变化')
        await source.respond(c.row.id, c.row.connectionId, { kind: 'model', modelId: model.id })
        if (valid(c)) { modelPage = null; refresh() }
        return { toast: '模型已切换' }
      }),
      'older': deferred('读取历史消息', async c => {
        if (c.canBack) { c.offset++; push(); return }
        const before = (c.older || c.latest)?.items[0]?.seq
        if (!before) return
        const older = library.cached(c.row, before) || await library.read(c.row, { before })
        if (!valid(c) || !older.items.length) return { toast: '没有更早的消息了' }
        c.previous.push(c.before)
        c.before = before; c.older = older; c.offset = 0; push()
      }),
      'newer': withChat(c => {
        if (c.offset) c.offset--
        else if (c.older) {
          c.before = c.previous.pop()
          c.older = c.before ? library.cached(c.row, c.before) : undefined
          c.offset = Infinity
        }
        push()
      }),
      'latest': withChat(c => { c.before = c.older = undefined; c.previous = []; c.offset = 0; push() }),
      'pick-image': withChat(c => {
        if (picking && Date.now() - picking.time < 120000) return { toast: '已有图片选择窗口' }
        picking = { token: c.token, time: Date.now() }
        return { type: 'pickImage', action: 'picked-image', maxFiles: 1 }
      }),
      'picked-image': (_scope, event) => {
        const selected = picking
        picking = undefined
        if (!chat || !valid(chat) || selected?.token !== chat.token) return { toast: '会话已变化，请重新选择' }
        if (event.value?.status !== 'selected') return
        try {
          const bytes = dshGo.readPickedFile(event.value.files[0].handle)
          chat.image = remoteImage(bytes, remote.connection.limits.body)
          push()
          return { toast: '图片已选，点击发送后才会上传到电脑' }
        } catch (e) { return toast(e) }
      },
      'remove-image': withChat(c => { c.image = undefined; push() }),
      'send-prompt': deferred('正在发送消息', async (c, v) => {
        const text = v.values?.['data.form.' + c.token] ?? ''
        const image = c.image
        await library.send(c.row, text, image)
        if (!valid(c)) return
        if (c.image === image) c.image = undefined
        c.before = c.older = undefined; c.previous = []; c.offset = 0
        push()
        return { toast: '已发送到电脑', patch: { form: { [c.token]: '' } } }
      }),
      'cancel-session': deferred('正在停止', async c => {
        await source.cancel(c.row.id, c.row.connectionId)
        return { toast: '已请求停止' }
      }),
      'decide': deferred('提交审批', async (c, v) => {
        const state = remote.connection.state
        const approval = Object.values(state.approvals).find(a => digest(a) === v.ref)
        if (!approval || !decisionData(state, c).decisions.some(d => d.action.args.ref === v.ref && d.action.args.decision === v.decision)) throw new Error('请在电脑上处理此审批')
        await source.respond(c.row.id, c.row.connectionId, { kind: 'approval', eventId: approval.id, decision: v.decision })
        return { toast: '已提交审批' }
      }),
      'answer': deferred('提交回答', async (c, v) => {
        const state = remote.connection.state
        const question = Object.values(state.questions).find(q => digest(q) === v.ref)
        if (!question || !decisionData(state, c).decisions.some(d => d.action.args.ref === v.ref && d.action.args.index === v.index)) throw new Error('请在电脑上回答')
        const q = question.questions[0]
        await source.respond(c.row.id, c.row.connectionId, { kind: 'question', eventId: question.id,
          answers: [{ id: q.id, selected: [q.options[v.index].label] }] })
        return { toast: '已提交回答' }
      }),
    },
  }
}
