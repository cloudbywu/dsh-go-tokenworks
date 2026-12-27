// SPDX-License-Identifier: AGPL-3.0-only
import { digest } from './remote-library.js'
import { agentCards } from './subagent-tasks.js'
import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const defaults = { auto: true, alerts: true, attention: true, finished: true, failed: true,
  connection: true, night: false, minSeconds: 0 }
export const labels = {
  attention: '有请求待处理', finished: '任务已结束', failed: '任务未成功', stopped: '任务已停止',
  offline: '电脑已断开', online: '电脑已恢复连接',
}
export function loadPreferences(store) {
  const saved = store.read('activity-preferences')
  return Object.fromEntries(Object.entries(defaults).map(([k, value]) =>
    [k, typeof saved?.[k] === typeof value ? saved[k] : value]))
}

export function webhookUrl(raw) {
  const invalid = () => { throw new Error('请使用无账号信息的 HTTPS Webhook 地址') }
  let url
  try { url = new URL(raw) } catch { invalid() }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !url.hostname.includes('.') || isIP(url.hostname) || url.hostname.startsWith('[') ||
      /\.(?:localhost|local|internal)\.?$/i.test(url.hostname)) invalid()
  return url.href
}

const localHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' })

// ACP and the desktop express a session ID in different ways. Never attach a
// notification to a DSH/Claude/Codex conversation with a coincidental title.
export function scopeKey(scope) {
  const backend = scope?.backend
  if (!backend?.startsWith('acp:custom-')) return
  const id = scope.sessionId || ''
  const key = id.startsWith('ext:' + backend + ':') ? id.slice(backend.length + 5) :
    id.startsWith(backend + '/') ? id.slice(backend.length + 1) : id
  if (/^[a-f0-9]{64}$/.test(key)) return key
}

export class RemoteActivity {
  constructor(library, prefs, {recovery, fetchImpl = fetch, now = Date.now} = {}) {
    this.library = library
    this.remote = library.remote
    this.store = library.store
    this.prefs = prefs
    this.recovery = recovery
    this.fetch = fetchImpl
    this.now = now
    this.listeners = new Set()
    this.rows = []
    this.alerts = []
    this.requests = new Set()
    this.cache = new Map()
    this.active = new Map()
    this.ending = new Map()
    this.sharing = this.store.read('activity-sharing') || {}
    this.store.remove('mcp-status')
    this.drop = this.remote.subscribe(() => this.observe())
    library.onPage = (row, page, changed) => {
      if (changed && this.cache.delete(row.key)) this.publish()
      this.page(row, page)
    }
    library.onSubmitted = (row, requestId) => this.started(row, requestId)
    library.onViewed = row => this.mark(row.key)
    this.observe()
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }

  publish() {
    if (this.disposed) return
    if (this.sharingState().mcp && this.connected) {
      const stats = this.counts()
      const hash = digest(stats)
      if (this.statsHash !== hash) {
        try {
          this.store.write('mcp-status', { pid: process.pid, ...stats })
          this.statsHash = hash
        } catch { this.storageError = true }
      }
    } else if (this.statsHash) {
      this.statsHash = undefined
      this.store.remove('mcp-status')
    }
    for (const fn of this.listeners) fn()
  }

  set(name, value) {
    if (!Object.hasOwn(defaults, name) || typeof defaults[name] !== typeof value ||
        (name === 'minSeconds' && ![0,30,120].includes(value))) throw new Error('无效的提醒设置')
    this.store.write('activity-preferences', { ...this.prefs, [name]:value })
    this.prefs[name] = value
    if (name === 'auto' && value) void this.recovery?.connect()
    this.publish()
  }

  sharingState() { return this.sharing[this.scope] || {} }

  share(connectionId, patch) {
    if (!this.connected || !this.scope || this.scope !== this.remote.historyScope() ||
        connectionId !== this.connectionId) throw new Error('远程连接已变化，请重新设置')
    this.remote.sessionConnection(connectionId)
    const updated = { ...this.sharing, [this.scope]: { ...this.sharingState(), ...patch } }
    this.store.write('activity-sharing', updated, true)
    this.sharing = updated
    this.webhookState = ''
    this.webhookAbort?.abort()
    this.publish()
  }

  persist() {
    if (!this.scope) return
    try { this.store.write('alerts-' + this.scope, this.alerts) } catch { this.storageError = true }
  }

  mark(key) {
    let change = false
    for (const item of this.alerts) {
      if ((!key || item.key === key) && !item.read) { item.read = true; change = true }
    }
    if (change) { this.persist(); this.publish() }
  }

  record(kind, key, event, duration = 0) {
    if (!this.scope || !this.prefs.alerts) return
    const category = ['offline','online'].includes(kind) ? 'connection' : kind === 'stopped' ? 'finished' : kind
    if (!this.prefs[category] || (kind === 'finished' && duration < this.prefs.minSeconds * 1000)) return
    const id = digest([kind, key, event])
    if (this.alerts.some(entry => entry.id === id)) return
    const when = this.now()
    this.alerts.unshift({ id, kind, key, when, read:false })
    // Only the activity inbox is bounded. This never changes history pages.
    this.alerts.length = Math.min(100, this.alerts.length)
    this.persist()
    const hour = Number(localHour.format(when))
    const quiet = this.prefs.night && (hour >= 22 || hour < 8)
    if (!quiet && this.sharingState().url) void this.deliver(kind)
    this.publish()
  }

  async deliver(kind) {
    const scope = this.scope
    const url = this.sharingState().url
    if (!this.webhookAbort || this.webhookAbort.signal.aborted) this.webhookAbort = new AbortController()
    const signal = AbortSignal.any([this.webhookAbort.signal, AbortSignal.timeout(8000)])
    try {
      const res = await this.fetch(url, {
        method:'POST', redirect:'error', signal, headers:{'content-type':'application/json'},
        body: JSON.stringify({event:kind, message:labels[kind]}),
      })
      await res.body?.cancel()
      if (this.scope === scope && this.sharingState().url === url) this.webhookState = res.ok ? '上次发送成功' : '上次发送失败'
    } catch {
      if (this.scope === scope && this.sharingState().url === url) this.webhookState = '上次发送失败'
    }
    if (!this.disposed) this.publish()
  }

  started(row, requestId) {
    if (row.connectionId !== this.connectionId) return
    const old = this.active.get(row.key)
    this.ending.delete(row.key)
    this.active.set(row.key, { since:old?.since ?? this.now(), requestId:requestId ?? old?.requestId })
  }

  observe() {
    if (this.disposed) return
    const snap = this.remote.snapshot({includeItems:false})
    const link = this.remote.connection
    const scope = snap.signedIn && this.remote.historyScope()
    if (!snap.signedIn || link?.revoked) {
      this.scope = undefined
      this.alerts = []
      this.lost = undefined
      this.webhookAbort?.abort()
    }
    if (!scope || !snap.connected) {
      const interrupted = this.connected && this.scope && link?.closed && !link.revoked && !this.recovery?.blocked
      this.connected = false
      this.rows = []
      this.requests.clear()
      this.active.clear()
      this.ending.clear()
      this.cache.clear()
      this.snapshotId = null
      if (interrupted) {
        this.lost = this.scope
        this.record('offline', '', this.connectionId)
      }
      this.connectionId = undefined
      this.publish()
      return
    }
    const initial = link.connectionId !== this.connectionId
    if (this.scope !== scope) {
      this.scope = scope
      this.webhookState = ''
      this.webhookAbort?.abort()
      this.alerts = this.store.read('alerts-' + scope) || []
      this.active.clear()
      this.ending.clear()
      this.requests.clear()
      this.cache.clear()
      this.snapshotId = null
    }
    this.connected = true
    this.connectionId = link.connectionId
    if (snap.syncing) { this.publish(); return }
    if (this.lost) {
      if (this.lost === scope) this.record('online', '', this.connectionId)
      this.lost = undefined
    }
    // sessions.page responses and message deltas also emit state. Avoid
    // refreshing every bound panel when nothing in the overview changed.
    const snapshotId = digest([this.connectionId,snap.sessions,snap.workspaces,
      snap.approvals.map(r=>r.id),snap.questions.map(r=>r.id),this.library.preferences()])
    if (this.snapshotId === snapshotId) return
    this.snapshotId = snapshotId
    const previous = new Map(this.rows.map(r=>[r.key, r]))
    const rows = this.rows = this.library.catalog()
    const byId = new Map(rows.map(r=>[r.id,r]))
    for (const key of this.active.keys()) {
      if (previous.has(key) && !rows.some(r=>r.key===key) && !this.library.drafts.has(key)) {
        this.active.delete(key)
        this.ending.delete(key)
      }
    }
    const pending = new Set()
    for (const request of [...snap.approvals, ...snap.questions]) {
      const row = byId.get(request.sessionId)
      if (!row) continue
      const ref = digest([row.key, request.id])
      pending.add(ref)
      if (!this.requests.has(ref)) this.record('attention',row.key,ref)
    }
    this.requests = pending
    for (const row of rows) {
      const before = previous.get(row.key)
      if (row.state !== 'idle') {
        this.started(row)
      } else if (this.active.has(row.key) && !initial &&
          (!before || before.state !== 'idle' || before.updatedAt !== row.updatedAt || before.preview !== row.preview)) {
        this.finish(row)
      }
    }
    this.publish()
  }

  async finish(row, reason) {
    const key = row.key
    const run = this.active.get(key)
    if (!run || this.ending.has(key)) return
    this.ending.set(key,run)
    // Desktop summaries can become idle before the last message is readable.
    // The library's onPage callback classifies the tail and clears ending.
    // Retry only reads, never the prompt, and retire on a new turn or link.
    const current = () => !this.disposed && this.ending.get(key) === run &&
      this.active.get(key) === run && row.connectionId === this.connectionId
    for (const ms of [0, 300, 900, 2500]) {
      if (ms) await delay(ms, undefined, {ref:false})
      if (!current()) return
      try { await this.library.read(row) } catch { /* a transient page error may recover */ }
      if (!current()) return
    }
    this.ending.delete(key)
    if (reason) this.complete(row, run, reason)
  }

  complete(row, run, kind, tail) {
    if (row.connectionId !== this.connectionId || run !== this.active.get(row.key)) return
    this.active.delete(row.key)
    this.ending.delete(row.key)
    this.record(kind, row.key, run.requestId || tail?.id || run.since, this.now() - run.since)
  }

  page(row, page, reason) {
    if (this.disposed || this.connectionId !== row.connectionId) return
    const run = this.active.get(row.key)
    if (!run) return
    const tail = page.items.at(-1)
    if (!tail || tail.streaming || tail.status === 'running') return
    const message = page.items.findLast(i=>i.kind==='user-message')
    if (run.requestId && message?.requestId && message.requestId!==run.requestId) return
    if (!this.ending.has(row.key) && !(run.requestId && run.requestId === message?.requestId && row.state === 'idle')) return
    if (tail.kind === 'notice') {
      this.complete(row, run, tail.level === 'error' ? 'failed' : /停止|取消|abort|cancel/i.test(tail.text) ? 'stopped' : reason || 'finished', tail)
    } else if (tail.kind === 'assistant-message') this.complete(row, run, reason || 'finished', tail)
  }

  event(name, payload) {
    if (name === 'app.foreground') { this.recovery?.foreground(); return }
    const key = scopeKey(payload?.scope)
    const row = this.rows.find(r=>r.key === key)
    if (!row || !this.library.acpAllowed(row)) return
    if (name === 'session.opened') this.mark(key)
    if (name === 'agent.toolDone' && this.active.has(key) && !this.library.remote.isFollowing(row.id)) {
      this.library.jobs.set(row.key, row)
      this.library.pump()
    }
    if (name === 'turn.completed') {
      const reason = payload.reason === 'completed' ? 'finished' : payload.reason === 'stopped' ? 'stopped' : 'failed'
      if (reason !== 'finished' && this.active.has(key)) this.complete(row,this.active.get(key),reason)
      else this.finish(row, reason)
    }
  }

  counts() {
    return { connected: !!this.connected, running: this.rows.filter(r=>r.state === 'running').length,
      waiting: this.rows.filter(r=>r.state === 'waiting').length, pending: this.requests.size,
      unread: this.alerts.filter(r=>!r.read).length }
  }

  strip() {
    const n = this.counts()
    if (!this.prefs.alerts) return
    if (n.pending && this.prefs.attention) return { text:'词元远程 · 待处理 ' + n.pending, tone:'warn', icon:'bell' }
    if (n.unread) return { text:'词元 · ' + labels[this.alerts.find(a=>!a.read).kind] + ' · ' + n.unread, tone:'info', icon:'bell' }
  }

  children(scope) {
    const key = scopeKey(scope)
    const row = this.rows.find(r=>r.key === key)
    if (!row || !this.library.acpAllowed(row)) return []
    if (!this.cache.has(key)) {
      if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value)
      this.cache.set(key, agentCards(this.library.cached(row)?.items || []).map(({name,description,status})=>({name,description,status})))
    }
    return this.cache.get(key)
  }

  dispose() {
    this.disposed = true
    this.drop()
    this.webhookAbort?.abort()
    this.listeners.clear()
    if (this.statsHash) this.store.remove('mcp-status')
  }
}
