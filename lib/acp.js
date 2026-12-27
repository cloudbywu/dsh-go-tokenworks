// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { remoteImage } from './remote-image.js'
import { desktopModels, effortLabel } from './remote-models.js'
import { agentActivity } from './subagent-tasks.js'
import { digest } from './remote-library.js'
import { assignment, hiveServer } from './hive-work.js'

const cli = fileURLToPath(new URL('./acp-stdio.js', import.meta.url))
const quote = value => {
  if (/["\r\n]/.test(value)) throw new Error('安装路径包含无法用于 Agent 命令的字符')
  return '"' + value + '"'
}

// The custom Agent gets an ordinary command with paths only. The descriptor
// stays inside the plugin's 0700 directory. Each engine starts a new listener
// and key. Authenticate both ends before passing any JSON-RPC traffic.
export class AcpBridge {
  constructor(library, store) {
    this.library = library
    this.store = store
    this.clients = new Set()
    const config = store.read('acp-settings')
    this.scope = config?.scope
    if (config?.enabled) void this.start().catch(() => {})
  }

  get enabled() { return !!this.server?.listening }

  async enable(modelId) {
    const scope = this.library.remote.historyScope()
    if (!scope) throw new Error('请先连接电脑')
    const argv = [process.execPath, cli, resolve(this.store.dir, 'acp-endpoint.json')]
    if (modelId) {
      const workspace = this.library.defaultWorkspace()
      if (!this.library.remote.connection.models?.some(m=>m.id === modelId)) throw new Error('模型已失效，请重选')
      argv.push(digest([scope,workspace.id,modelId]))
    }
    const command = argv.map(quote).join(' ')
    await this.start()
    if (scope !== this.library.remote.historyScope()) throw new Error('连接已变化，请重新启用')
    if (this.scope && this.scope !== scope) for (const socket of this.clients) socket.destroy()
    this.scope = scope
    this.store.write('acp-settings', { enabled: true, scope })
    return command
  }

  start() {
    if (this.ready) return this.ready
    const secret = randomBytes(32).toString('hex')
    const server = createServer(socket => this.accept(socket, secret))
    server.maxConnections = 16
    this.server = server
    this.secret = secret
    this.ready = new Promise((done, fail) => {
      server.on('error', fail)
      server.once('close', () => fail(new Error('原生接入已关闭')))
      server.listen(0, '127.0.0.1', () => {
        if (this.server !== server) return server.close()
        try {
          this.store.write('acp-endpoint', { port: server.address().port, secret }, true)
          server.unref()
          done()
        } catch (e) { fail(e) }
      })
    }).catch(e => { if (this.server === server) this.dispose(); throw e })
    return this.ready
  }

  accept(socket, secret) {
    this.clients.add(socket)
    const sign = text => createHmac('sha256', secret).update(text).digest('hex')
    const challenge = randomBytes(32).toString('hex')
    let nonce, peer, pending = ''
    socket.setEncoding('utf8')
    socket.setTimeout(4000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('close', () => { this.clients.delete(socket); peer?.close() })
    socket.on('data', part => {
      pending += part
      for (;;) {
        const end = pending.indexOf('\n')
        if ((end < 0 ? pending.length : end) > (peer ? 30 * 1024 * 1024 : 128)) return socket.destroy()
        if (end < 0) return
        const line = pending.slice(0, end).trim()
        pending = pending.slice(end + 1)
        if (!peer) {
          if (!/^[a-f0-9]{64}$/.test(line)) return socket.destroy()
          if (!nonce) {
            nonce = line
            socket.write(challenge + ' ' + sign('host:' + nonce + ':' + challenge) + '\n')
          } else {
            if (!timingSafeEqual(Buffer.from(line), Buffer.from(sign('client:' + nonce + ':' + challenge)))) return socket.destroy()
            socket.setTimeout(0)
            peer = new AcpPeer(this.library, message => {
              if (socket.writableLength > 8 * 1024 * 1024) socket.destroy()
              else if (!socket.destroyed) socket.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
            }, () => {
              const scope = this.library.remote.historyScope()
              if (!scope || !this.library.remote.auth.signedIn) return false
              // Upgrade a pre-0.4 installation only on the first connected PC.
              if (!this.scope) {
                this.scope = scope
                this.store.write('acp-settings', {enabled: true, scope})
              }
              return this.scope === scope
            })
          }
          continue
        }
        if (!line) continue
        try { void peer.receive(JSON.parse(line)) } catch { return socket.destroy() }
      }
    })
  }

  disable() {
    this.store.remove('acp-settings')
    this.dispose()
    this.scope = undefined
  }

  dispose() {
    this.server?.close()
    for (const socket of this.clients) socket.destroy()
    if (this.secret && this.store.read('acp-endpoint')?.secret === this.secret) this.store.remove('acp-endpoint')
    this.server = this.ready = this.secret = undefined
  }
}

const workspaceTitle = row => (row.workspace ? '[' + row.workspace + '] ' : '') +
  (row.title || row.preview || '远程会话 ' + row.id.slice(-6))

export class AcpPeer {
  constructor(library, write, granted = () => true) {
    this.library = library
    this.write = write
    this.granted = granted
  }

  close() {
    this.closed = true
    this.reader?.close()
    this.library.releaseDraft(this.row)
    this.approval = undefined
  }

  async receive(message) {
    if (!message || this.closed) return
    if (typeof message.method !== 'string') {
      if (this.approval && message.id === this.approval.id) {
        try { await this.answer(message.result?.outcome) }
        catch { this.text('\n审批未提交，请在「词元远程」核对请求。\n') }
      }
      return
    }
    const { id, method, params = {} } = message
    if (method === '_tokenworks/profile' && !this.initialized && !this.row && !this.profile) {
      this.profile = params?.profile
      return
    }
    if (id == null && method !== 'session/cancel') return
    try {
      const result = await this.run(method, params)
      if (id != null && !this.closed) this.write({ id, result })
    } catch (error) {
      if (id != null && !this.closed) this.write({ id, error: {
        // DSH Go reserves -32000 for authentication. A stale address or a
        // missing workspace must not send the user through a CLI login.
        code: error.code === -32601 ? -32601 : -32603, message: String(error.message || '远程请求失败').slice(0, 300),
      } })
    }
  }

  notify(update) {
    if (!this.closed) this.write({ method: 'session/update', params: { sessionId: this.row.key, update } })
  }

  text(text, user = false) {
    if (text) this.notify({ sessionUpdate: user ? 'user_message_chunk' : 'agent_message_chunk',
      content: { type: 'text', text } })
  }

  authorized(key, connectionId) {
    const row = this.library.current(key, connectionId)
    if (!this.library.acpAllowed(row)) throw new Error('会话不在 ACP 可见范围内，请检查「词元远程 → 工作区」')
    return row
  }

  models(row) {
    const remote = this.library.remote
    const link = remote.sessionConnection(row.connectionId)
    if (!link.models?.length) return {}
    const current = remote.sessionModel(row.id, row.model)
    const catalog = desktopModels(link.models)
    const configOptions = [{
      type:'select', id:'model', category:'model', name:'模型', currentValue:current?.id || '',
      options:catalog.map(({id,name}) => ({value:id,name})),
    }]
    const { levels, initial } = remote.modelReasoning(current?.id)
    if (levels.length) configOptions.push({
      type:'select', id:'effort', category:'thought_level', name:'思考深度',
      currentValue:current?.effort || initial || '',
      options:levels.map(value=>({value,name:effortLabel(value)})),
    })
    return { configOptions, models:{ currentModelId:current?.id || '',
      availableModels:catalog.map(({id,name})=>({modelId:id,name})) } }
  }

  // A remote decision must remain interactive, even when this Agent uses
  // DSH Go 2.1's hub-level bypass. Only offer the two one-shot choices.
  ask(row) {
    const link = this.library.remote.sessionConnection(row.connectionId)
    const entry = Object.values(link.state.approvals).find(a => a.sessionId === row.id)
    if (!entry) { this.approval = undefined; return false }
    const detail = [entry.toolName, entry.title, entry.reason, entry.detail?.text].filter(Boolean).join('\n')
    if (entry.desktopOnly || entry.escalation || entry.detail?.truncated || !detail || detail.length > 1550) return false
    const ref = digest(entry)
    if (this.approval?.ref === ref) return true
    const id = randomUUID()
    this.approval = { id, ref, eventId: entry.id }
    this.write({ id, method: 'session/request_permission', params: {
      sessionId: row.key,
      toolCall: { toolCallId: entry.callId || entry.id, title: 'AskUserQuestion', kind: 'other',
        content: [{ type: 'content', content: { type: 'text', text: '允许电脑执行以下操作吗？\n' + detail } }] },
      options: [{ optionId: 'reject', name: '拒绝', kind: 'reject_once' },
        { optionId: 'allow-once', name: '仅允许这一次', kind: 'allow_once' }],
    } })
    return true
  }

  async answer(outcome) {
    const pending = this.approval
    if (!pending || pending.answered || this.cancelled || !this.reader) return
    pending.answered = true
    if (outcome?.outcome !== 'selected' || !['allow-once', 'reject'].includes(outcome.optionId)) return
    const row = this.authorized(this.row.key, this.row.connectionId)
    const remote = this.library.remote
    const entry = remote.sessionConnection(row.connectionId).state.approvals[pending.eventId]
    if (entry?.sessionId !== row.id || entry.desktopOnly || entry.escalation || entry.detail?.truncated ||
        digest(entry) !== pending.ref) return
    await remote.answerApproval(entry.id, outcome.optionId)
  }

  item(item, seen) {
    const last = seen.get(item.id)
    seen.set(item.id, item)
    if (item.kind === 'tool-call') {
      if (last?.status === item.status && last?.output?.text === item.output?.text && last?.input?.text === item.input?.text) return
      const activity = agentActivity(item)
      const output = [activity?.summary, item.output?.text,
        activity && (item.input?.truncated || item.output?.truncated) && '（电脑端已截短）'].filter(Boolean).join('\n')
      this.notify({ sessionUpdate: last ? 'tool_call_update' : 'tool_call',
        toolCallId: item.callId || item.id, title: activity?.title || item.title || item.toolName || '工具', kind: 'other',
        status: item.status === 'running' ? 'in_progress' : item.status === 'ok' ? 'completed' : 'failed',
        // The stock chat uses rawInput.description for a collapsed generic
        // tool. Preserve the original arguments in the expanded details.
        ...(activity ? { rawInput: { description: activity.title, text: item.input?.text || '' } } :
          item.input ? { rawInput: { text: item.input.text } } : {}),
        ...(output && (!activity || item.status !== 'running') ? {
          content: [{ type: 'content', content: { type: 'text', text: output } }],
        } : {}) })
    } else if (item.kind === 'assistant-message') {
      const previous = last?.text || ''
      if (item.text.startsWith(previous)) this.text(item.text.slice(previous.length))
      else if (!item.streaming) this.text('\n' + item.text)
    } else if (!last && item.kind === 'user-message') this.text(item.text, true)
    else if (!last && item.kind === 'notice') this.text('\n' + item.text + '\n')
  }

  async run(method, params) {
    const library = this.library
    const remote = library.remote
    if (method === 'initialize') this.initialized = true
    if (method === 'initialize') return { protocolVersion: 1, agentInfo: { name: 'TokenWorks' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} },
        promptCapabilities: { image: remote.connection?.hostCapabilities().includes('attachments.image') === true } }, authMethods: [] }
    if (!this.granted()) {
      if (method === 'session/list') return { sessions: [] }
      throw new Error('请在「词元远程」连接目标电脑并启用原生聊天')
    }
    if (method === 'session/list') {
      return { sessions: library.catalog().filter(row => library.acpAllowed(row)).map(row => ({
        sessionId: row.key, title: workspaceTitle(row), cwd: process.cwd(),
        updatedAt: new Date(row.updatedAt || 0).toISOString(),
      })) }
    }
    if (method === 'session/new') {
      if (this.row || this.opening) throw new Error('请重新打开会话')
      this.opening = true
      try {
        const workspace = library.defaultWorkspace(params.cwd)
        const prefs = library.preferences()
        let modelId = prefs.modelId
        if (this.profile) {
          const selected = remote.connection.models?.find(m => digest([workspace.scope, workspace.id, m.id]) === this.profile)
          if (!selected) throw new Error('此 Agent 的工作区或模型已变化，请重新复制独立命令')
          modelId = selected.id
        }
        const row = await library.create(workspace, { modelId, acp: true,
          effort: modelId === prefs.modelId ? prefs.effort : undefined })
        if (this.closed) { library.releaseDraft(row); return }
        this.row = row
        this.hive = hiveServer(params.mcpServers)
        return { sessionId: row.key, ...this.models(row) }
      } finally { this.opening = false }
    }
    if (method === 'session/load') {
      if (this.row || this.opening) throw new Error('请重新打开会话')
      this.opening = true
      try {
        const row = this.authorized(params.sessionId)
        const page = library.cached(row) || await library.read(row)
        this.row = this.authorized(row.key, row.connectionId)
        library.onViewed?.(row)
        if (library.isAcpCreated(row)) this.hive = hiveServer(params.mcpServers)
        const seen = new Map()
        for (const item of page.items) this.item(item, seen)
        return this.models(this.row)
      } finally { this.opening = false }
    }
    if (!this.row || params.sessionId !== this.row.key) throw new Error('请先打开远程会话')
    const row = this.authorized(this.row.key, this.row.connectionId)
    if (method === 'session/set_model' || method === 'session/set_config_option') {
      const setting = method === 'session/set_model' ? 'model' : params.configId
      if (!['model','effort'].includes(setting)) throw new Error('不支持该模型配置')
      const modelId = setting === 'effort' ? remote.sessionModel(row.id, row.model)?.id :
        method === 'session/set_model' ? params.modelId : params.value
      if (setting === 'effort' && !params.value) throw new Error('请选择思考档位')
      await remote.selectSessionModel(row.id, row.connectionId, modelId, setting === 'effort' ? params.value : undefined)
      if (row.sent === false) row.model = remote.sessionModel(row.id)
      return method === 'session/set_model' ? {} : {configOptions: this.models(row).configOptions}
    }
    if (method === 'session/cancel') {
      if (this.reader) {
        this.cancelled = true
        if (this.sent && !this.cancelSent) {
          this.cancelSent = true
          await remote.cancel(row.id)
        }
      }
      return {}
    }
    if (method !== 'session/prompt') throw Object.assign(new Error('未支持该 ACP 操作'), { code: -32601 })
    if (this.reader || row.state !== 'idle') throw new Error('此会话还有未完成的任务，请先在词元远程查看')
    if (!Array.isArray(params.prompt) || !params.prompt.every(p => p.type === 'text' && typeof p.text === 'string' ||
        p.type === 'image' && typeof p.data === 'string')) throw new Error('仅支持文本和图片')
    const images = params.prompt.filter(p => p.type === 'image')
    if (images.length > 1) throw new Error('一次只支持一张图片')
    const image = images.length ? remoteImage(Buffer.from(images[0].data, 'base64'), remote.connection.limits.body) : undefined
    const text = params.prompt.filter(p => p.type === 'text').map(p => p.text).join('\n')
    this.cancelled = this.sent = this.cancelSent = false
    this.reader = library.follow(row)
    try {
      const previous = await this.reader.read()
      if (this.closed || this.cancelled) return { stopReason: 'cancelled' }
      const deliver = await assignment(this.hive, text)
      if (this.closed || this.cancelled) return { stopReason: 'cancelled' }
      this.authorized(row.key, row.connectionId)
      const after = previous.items.at(-1)?.seq ?? -1
      const requestId = await library.send(row, text, image)
      this.sent = true
      const seen = new Map()
      let turn, waiting, settled = 0
      const started = Date.now()
      while (!this.closed && !this.cancelled) {
        const page = await this.reader.read()
        if (this.closed || this.cancelled) break
        const current = this.authorized(row.key, row.connectionId)
        for (const item of page.items) {
          if (item.seq <= after) continue
          if (item.kind === 'user-message') {
            if (item.requestId === requestId || (!item.requestId && item.text === text)) turn = item.turnId
            continue
          }
          if (turn && item.turnId === turn) this.item(item, seen)
        }
        const asking = this.ask(current)
        if (current.state === 'waiting' && !waiting && !asking) this.text('\n请在「词元远程」面板或电脑上处理待办。\n')
        waiting = current.state === 'waiting'
        const done = [...seen.values()].some(i => i.kind === 'assistant-message' && !i.streaming || i.kind === 'notice')
        if (done && current.state === 'idle' && !page.items.some(i => i.streaming || i.status === 'running')) {
          if (!settled) settled = Date.now()
          if (Date.now() - settled >= 650) {
            if (deliver) {
              const answer = [...seen.values()].findLast(i => i.kind === 'assistant-message' && !i.streaming)?.text
              await deliver(answer, () => !this.cancelled && !this.closed &&
                !!this.authorized(row.key, row.connectionId))
            }
            return { stopReason: this.cancelled ? 'cancelled' : 'end_turn' }
          }
        } else settled = 0
        if ((Date.now() - started > 45000 && current.state === 'idle' && !done) || Date.now() - started > 3600000) {
          throw new Error('已发送，未确认结束。请先在词元远程检查进度，避免重复发送。')
        }
        await delay(this.reader.live() ? 250 : 1100)
      }
      if (this.cancelled && !this.closed && !this.cancelSent) {
        library.current(row.key, row.connectionId)
        await remote.cancel(row.id)
      }
      return { stopReason: 'cancelled' }
    } finally {
      this.approval = undefined
      this.reader.close()
      this.reader = null
    }
  }
}
