// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto'
import { draftField, remoteData, remoteView } from './view.js'
import { digest } from './remote-library.js'
import { remoteImage } from './remote-image.js'
import { desktopModel, desktopModels, effortLabel } from './remote-models.js'
import { agentActivity, agentCards } from './subagent-tasks.js'
import { workspaceMenu } from './workspace-menu.js'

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
    const activity = agentActivity(item)
    const body = [activity?.summary, item.text, item.input?.text, item.output?.text,
      (item.input?.truncated || item.output?.truncated) && '（电脑端已截短）'].filter(Boolean).join('\n')
    const header = '**' + (activity ? '子 Agent' : who) + '**\n'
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

function chatContext(c, items, detail) {
  const nodes = [{ type: 'text', text: detail, tone: 'muted' }]
  const cards = agentCards(items)
  if (!cards.length) return nodes
  const n = c.card = Math.min(c.card ?? 0, cards.length - 1)
  const task = cards[n]
  const args = { token: c.token }
  const fields = []
  for (const [label, value] of [['任务说明', task.prompt], ['回传结果', task.result]]) {
    if (!value) continue
    const excerpt = clip(value, 900)
    fields.push({ type: 'collapsible', label, children: [
      { type: 'text', text: excerpt + (excerpt.length < value.length ? '…（下方可翻页查看）' : '') },
    ] })
  }
  nodes.push({ type: 'stack', style: { card: 'surface', padding: 'M', gap: 'S' }, children: [
    { type: 'row', children: [
      { type: 'text', text: '子 Agent' + (cards.length > 1 ? '  ' + (n + 1) + '/' + cards.length : ''), style: { weight: 'bold' } },
      { type: 'badge', text: task.status, tone: ['调用失败', '失败', '已拒绝'].includes(task.status) ? 'bad' : 'info' },
    ] },
    { type: 'text', text: [task.name, task.description].filter(Boolean).join(' · ') || '已委派的任务' },
    ...(task.model ? [{ type: 'text', text: clip(task.model), tone: 'muted' }] : []),
    ...fields,
    ...(task.truncated ? [{ type: 'text', text: '电脑端已截短此记录', tone: 'muted' }] : []),
    ...(cards.length > 1 ? [actions([
      ...(n > 0 ? [button('上一项', 'prev-agent', args)] : []),
      ...(n + 1 < cards.length ? [button('下一项', 'next-agent', args)] : []),
    ])] : []),
  ] })
  return nodes
}

function chatView(chat, files) {
  const args = { token: chat.token }
  return { v: 2, type: 'stack', title: '词元远程', children: [
    actions([button('返回会话列表', 'clear-session', args, 'back'), button('模型', 'models', args, 'model')]),
    { type: 'text', text: bind('headline') },
    { type: 'stack', children: bind('context') },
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
  let chat, timer, picking, page = 0, modelPage = null, unpair
  const feeds = new Set()
  const shape = data => [!!data.rows?.length, !!data.kv?.length, !!data.errorText, !!data.hint,
    !!data.shortcuts?.length, data.folderForm?.args.token].join('/')
  let layout, redraw
  const push = (force = false) => {
    let next
    for (const send of feeds) next = send()
    if (force || (!chat && next && next !== layout)) {
      layout = next
      // The stock bridge queues full data for its next 4 Hz slot but sends
      // stale immediately. Reading the view before that flush can overwrite
      // fresh button tokens with the previous page's rows on the phone.
      clearTimeout(redraw)
      redraw = setTimeout(() => {
        if (feeds.size) dshGo.refresh?.('tw-remote')
      }, 1000 / 4 + 1)
      redraw.unref?.()
    }
  }
  const refresh = () => push(true)
  const enable = modelId => wait('启用原生聊天', async () => {
    if (!remote.snapshot({ includeItems: false }).connected) throw new Error('请先连接电脑')
    const command = await acp.enable(modelId)
    push()
    return { copy: command, toast: '命令已复制，请添加自定义 Agent' }
  })
  const workspace = workspaceMenu({ library, refresh: push, openChat, enable })
  function close() {
    clearTimeout(timer)
    unpair = undefined
    workspace.close()
    const previous = chat
    chat = undefined
    modelPage = null
    previous?.reader.close()
    library.releaseDraft(previous?.row)
  }
  function openChat(row) {
    close()
    library.onViewed?.(row)
    const latest = library.cached(row)
    const token = 'm' + randomBytes(10).toString('hex')
    chat = { row, token, draft: draftField(token), latest, cached: !!latest,
      offset: 0, previous: [], reader: library.follow(row) }
    refresh()
    void update(chat)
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
    const selected = snap.hosts.find(h => h.hostId === snap.selectedHostId)
    const canUnpair = snap.signedIn && selected?.trusted && !snap.connected && !snap.pairing &&
      (!remote.connection || remote.connection.closed)
    if (!canUnpair || (unpair && (unpair.hostId !== snap.selectedHostId ||
        unpair.generation !== remote.openGeneration || Date.now() >= unpair.expires))) unpair = undefined
    if (!snap.connected || !snap.signedIn) {
      workspace.close()
      if (unpair) {
        const args = {token:unpair.token}
        return { headline:'确认取消本机配对？', detail:clip(selected.name), kv:[], rows:[], errorText:'',
          hint:'仅删除这台设备在所选电脑上的信任登记，不清除聊天历史。重新连接时需要再次核对信任码。',
          navigation:[], actions:[button('保留配对','unpair-cancel',args),button('确认取消配对','unpair-confirm',args)] }
      }
      if (canUnpair) data.actions.push(button('取消本机配对','unpair-review',{hostId:selected.hostId},'remove'))
      if (acp.enabled) data.navigation = [button('关闭原生接入', 'disable-acp')]
      return data
    }
    if (workspace.current()) return workspace.render()
    const rows = library.catalog()
    const link = remote.connection
    const en = locale?.startsWith('en')
    if (!chat) {
      const count = Math.max(1, Math.ceil(rows.length / PER_PAGE))
      page = Math.min(page, count - 1)
      data.detail = snap.syncing ? '正在同步会话…' : !rows.length ? '暂无远程会话。' :
        (en ? 'Remote sessions' : '远程会话') + ' · ' + (page + 1) + ' / ' + count
      if (library.nativeSource) data.detail += ' · 也可从对话列表进入'
      if (library.storageError) data.errorText = '本地历史写入失败，请检查可用空间。'
      if (link.syncError) data.errorText = '正在重试远程同步…'
      if (link.hostCapabilities().includes('sessions.create')) {
        data.shortcuts = [button('新建会话', 'new-session', null, 'add'), button('工作区', 'workspace-settings', null, 'folder')]
        const saved = remote.workspaces.find(w => w.id === library.preferences().workspaceId)
        if (saved) data.kv.push({ label: '默认工作区', value: clip(saved.title || saved.path, 60) })
      }
      data.shortcuts = [...(data.shortcuts || []), button('任务与提醒', 'view-activity', null, 'bell')]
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
      data.hint = acp.enabled && acp.scope && acp.scope !== remote.historyScope() ?
        '原生聊天尚未授权给这台电脑。请点「复制原生聊天命令」重新启用。' :
        acp.enabled ? '在「工作区」设置原生聊天和蜂巢的默认工作区与可见范围。蜂巢可读取已打开的会话。' :
        '点会话即可聊天。可选的原生聊天需要添加一次自定义 Agent。'
      return data
    }
    const c = chat
    const row = library.current(c.row.key, c.row.connectionId)
    const args = { token: c.token }
    const model = remote.sessionModel(row.id, row.model)
    const modelName = model && [desktopModel(model).name, effortLabel(model.effort)].filter(Boolean).join(' · ')
    if (modelPage !== null) {
      const models = desktopModels(link.models || [])
      const currentId = model?.id
      const {levels,initial} = remote.modelReasoning(currentId)
      if (modelPage === 'effort') return {
        headline:'思考深度', detail:clip(modelName), errorText:'', kv:[], hint:'', navigation:[],
        rows:levels.map(level => ({
          title:effortLabel(level), ...(level === (model.effort || initial) ? {trailing:'当前',tone:'good'} : {}),
          action:{id:'select-effort',args:{...args,ref:digest([currentId,level])}},
        })),
        actions:[button('返回模型','models',args),button('返回会话','back-chat',args,'back')],
      }
      return { headline: '切换电脑模型', detail: clip(row.title), errorText: '', kv: [], hint: '',
        rows: models.slice(modelPage * PER_PAGE, (modelPage + 1) * PER_PAGE).map(model => ({
          title: clip(model.name), subtitle: clip(model.description || model.id),
          ...(model.id === currentId ? { trailing: '当前', icon: 'check', tone: 'good' } : {}),
          action: { id: 'select-model', args: { ...args, ref: digest(model.id) } },
        })),
        navigation: [
          ...(modelPage > 0 ? [button('上一页', 'prev-model', args)] : []),
          ...(models.length > (modelPage + 1) * PER_PAGE ? [button('下一页', 'next-model', args)] : []),
        ], actions: [
          ...(levels.length ? [button('思考深度', 'efforts', args)] : []),
          button('返回会话', 'back-chat', args, 'back')] }
    }
    const current = c.older || c.latest
    const items = current?.items || []
    const pages = transcript(items)
    c.offset = Math.min(c.offset, Math.max(0, pages.length - 1))
    const index = pages.length - 1 - c.offset
    c.canBack = index > 0
    return {
      headline: clip(row.title || row.preview || '远程会话'),
      context: chatContext(c, items, [
        clip(row.workspace || snap.hostName, 52), modelName && clip(modelName, 92),
        c.older || c.offset ? '历史消息' : c.cached ? '本地记录' :
          row.state === 'running' ? '运行中' : row.state === 'waiting' ? '待处理' : '已连接',
      ].filter(Boolean).join(' · ')),
      errorText: c.error || '', form: c.draft.data,
      body: pages[index] || (row.sent === false ? '已在电脑上新建会话。发送第一条消息后显示在会话列表里。' :
        current ? '暂无消息' : c.error ? '' : '正在读取消息…'),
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
    visit: openChat,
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
        if (!feeds.size) { clearTimeout(redraw); close() }
      }
    },
    start() {
      const dropAuth = auth.subscribe(changed)
      const dropRemote = remote.subscribe(changed)
      return () => { dropAuth(); dropRemote(); feeds.clear(); clearTimeout(redraw); close() }
    },
    actions: {
      ...workspace.actions,
      'unpair-review': (_,event) => {
        const hostId = event?.value?.hostId
        if (!hostId || hostId !== remote.selectedHostId || !remote.host(hostId)?.trusted ||
            !auth.signedIn || remote.pairing || (remote.connection && !remote.connection.closed)) return {toast:'配对状态已变化'}
        unpair = {hostId, token:randomBytes(16).toString('hex'), generation:remote.openGeneration, expires:Date.now()+60000}
        push()
      },
      'unpair-cancel': () => { unpair = undefined; push() },
      'unpair-confirm': (_,event) => {
        const request = unpair
        if (!request || event?.value?.token !== request.token) return {toast:'请重新确认'}
        unpair = undefined
        return wait('正在取消配对', async () => {
          try {
            if (Date.now() >= request.expires || remote.openGeneration !== request.generation) throw new Error('确认已失效，请重试')
            await remote.unpair(request.hostId)
            return {toast:'已取消此设备的配对'}
          } finally { push() }
        })
      },
      'view-activity': () => ({open:'panel:tw-activity'}),
      'view-options': () => ({open:'panel:tw-options'}),
      'next-list': () => { page++; push() },
      'prev-list': () => { page = Math.max(0, page - 1); push() },
      'enable-acp': () => library.preferences().access ? enable() : workspace.start('enable'),
      'disable-acp': () => { acp.disable(); push(); return { toast: '已关闭原生接入' } },
      'open-session': (_scope, event) => {
        try {
          const { key, connectionId } = event.value
          if (!connectionId) throw new Error('请刷新会话')
          openChat(library.current(key, connectionId))
        } catch (e) { return toast(e) }
      },
      'clear-session': withChat(() => { close(); refresh() }),
      'prev-agent': withChat(c => { c.card = Math.max(0, c.card - 1); push() }),
      'next-agent': withChat(c => { c.card++; push() }),
      'models': withChat(() => {
        if (!remote.connection.models?.length) return { toast: '电脑暂无可选模型' }
        modelPage = 0; refresh()
      }),
      'prev-model': withChat(() => { modelPage = Math.max(0, modelPage - 1); push() }),
      'next-model': withChat(() => { modelPage++; push() }),
      'back-chat': withChat(() => { modelPage = null; refresh() }),
      'efforts': withChat(() => { modelPage = 'effort'; refresh() }),
      'select-effort': deferred('切换思考深度', async (c, v) => {
        const row = library.current(c.row.key, c.row.connectionId)
        const modelId = remote.sessionModel(row.id, row.model)?.id
        const effort = remote.modelReasoning(modelId).levels.find(level => digest([modelId,level]) === v.ref)
        if (!effort || modelPage !== 'effort') throw new Error('模型或思考档位已变化')
        await source.respond(row.id, row.connectionId, {kind:'model',modelId,effort})
        if (valid(c)) { modelPage = null; refresh() }
        return {toast:'思考深度 · ' + effortLabel(effort)}
      }),
      'select-model': deferred('切换模型', async (c, v) => {
        const model = remote.connection.models?.find(m => digest(m.id) === v.ref)
        if (!model) throw new Error('模型已变化')
        await source.respond(c.row.id, c.row.connectionId, { kind: 'model', modelId: model.id })
        if (c.row.sent === false) c.row.model = model
        if (valid(c)) { modelPage = null; refresh() }
        return { toast: clip('已切换至 ' + desktopModel(model).name, 40) }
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
        const form = c.draft.clear()
        push()
        return { toast: '已发送到电脑', patch: { form } }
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
