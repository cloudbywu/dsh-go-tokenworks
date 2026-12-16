// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { remoteImage } from './remote-image.js'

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
    if (store.read('acp-settings')?.enabled) void this.start().catch(() => {})
  }

  get enabled() { return !!this.server?.listening }

  async enable() {
    const command = [process.execPath, cli, resolve(this.store.dir, 'acp-endpoint.json')].map(quote).join(' ')
    await this.start()
    this.store.write('acp-settings', { enabled: true })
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
  constructor(library, write) {
    this.library = library
    this.write = write
  }

  close() {
    this.closed = true
    this.reader?.close()
  }

  async receive(message) {
    if (!message || typeof message.method !== 'string') return
    const { id, method, params = {} } = message
    if (id == null && method !== 'session/cancel') return
    try {
      const result = await this.run(method, params)
      if (id != null && !this.closed) this.write({ id, result })
    } catch (error) {
      if (id != null && !this.closed) this.write({ id, error: {
        code: error.code === -32601 ? -32601 : -32000, message: String(error.message || '远程请求失败').slice(0, 300),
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

  item(item, seen) {
    const last = seen.get(item.id)
    seen.set(item.id, item)
    if (item.kind === 'tool-call') {
      if (last?.status === item.status && last?.output?.text === item.output?.text) return
      this.notify({ sessionUpdate: last ? 'tool_call_update' : 'tool_call',
        toolCallId: item.callId || item.id, title: item.title || item.toolName || '工具', kind: 'other',
        status: item.status === 'running' ? 'in_progress' : item.status === 'ok' ? 'completed' : 'failed',
        ...(item.input ? { rawInput: { text: item.input.text } } : {}),
        ...(item.output ? { content: [{ type: 'content', content: { type: 'text', text: item.output.text } }] } : {}) })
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
    if (method === 'initialize') return { protocolVersion: 1, agentInfo: { name: 'TokenWorks' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} },
        promptCapabilities: { image: remote.connection?.hostCapabilities().includes('attachments.image') === true } }, authMethods: [] }
    if (method === 'session/list') {
      return { sessions: library.catalog().map(row => ({
        sessionId: row.key, title: workspaceTitle(row), cwd: process.cwd(),
        updatedAt: new Date(row.updatedAt || 0).toISOString(),
      })) }
    }
    if (method === 'session/new') throw new Error('请在电脑上新建会话，再从词元远程的会话列表打开。')
    if (method === 'session/load') {
      if (this.row) throw new Error('请重新打开会话')
      const row = library.current(params.sessionId)
      const page = library.cached(row) || await library.read(row)
      this.row = library.current(row.key, row.connectionId)
      const seen = new Map()
      for (const item of page.items) this.item(item, seen)
      const models = remote.connection.models
      const model = remote.connection.state.sessions[row.id]?.model
      return models?.length && model ? { models: { currentModelId: model.id,
        availableModels: models.map(m => ({ modelId: m.id, name: m.label || m.id })) } } : {}
    }
    if (!this.row || params.sessionId !== this.row.key) throw new Error('请先打开远程会话')
    const row = library.current(this.row.key, this.row.connectionId)
    if (method === 'session/set_model') {
      await remote.selectSessionModel(row.id, row.connectionId, params.modelId)
      return {}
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
      const after = previous.items.at(-1)?.seq ?? -1
      const requestId = await library.send(row, text, image)
      this.sent = true
      const seen = new Map()
      let turn, waiting, settled = 0
      const started = Date.now()
      while (!this.closed && !this.cancelled) {
        const page = await this.reader.read()
        const current = library.current(row.key, row.connectionId)
        for (const item of page.items) {
          if (item.seq <= after) continue
          if (item.kind === 'user-message') {
            if (item.requestId === requestId || (!item.requestId && item.text === text)) turn = item.turnId
            continue
          }
          if (turn && item.turnId === turn) this.item(item, seen)
        }
        if (current.state === 'waiting' && !waiting) this.text('\n请在「词元远程」面板或电脑上处理待办。\n')
        waiting = current.state === 'waiting'
        const done = [...seen.values()].some(i => i.kind === 'assistant-message' && !i.streaming || i.kind === 'notice')
        if (done && current.state === 'idle' && !page.items.some(i => i.streaming || i.status === 'running')) {
          if (!settled) settled = Date.now()
          if (Date.now() - settled >= 650) return { stopReason: 'end_turn' }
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
      this.reader.close()
      this.reader = null
    }
  }
}
