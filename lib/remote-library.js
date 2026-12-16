// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { FileStore } from './store.js'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const stamp = row => [row.updatedAt, row.state, row.preview].join(':')

// Only the authoritative desktop list admits a session. A permanent address is
// scoped to the signed-in identity and PC. Writes also need the live link id.
export class RemoteLibrary {
  constructor(remote, store, { nativeSource = false } = {}) {
    this.remote = remote
    this.root = path.join(store.dir, 'history')
    this.nativeSource = nativeSource
    this.reads = new Map()
    this.saved = new Map()
    this.sending = new Map()
    this.retry = new Map()
    this.jobs = new Map()
    this.seen = new Map()
    this.active = 0
    this.drop = remote.subscribe(() => this.schedule())
    this.schedule()
  }

  catalog() {
    const s = this.remote.snapshot({ includeItems: false })
    if (!s.signedIn || !s.connected || s.syncing) return []
    const scope = this.remote.historyScope()
    if (!scope) return []
    const connectionId = this.remote.connection.connectionId
    const workspaces = new Map(s.workspaces.map(w => [w.id, w.title || w.path]))
    return s.sessions.map(row => ({
      ...row, workspace: workspaces.get(row.workspaceId) || '',
      key: digest([scope, row.id]), connectionId,
    }))
  }

  current(key, connectionId) {
    const row = this.catalog().find(s => s.key === key)
    if (!row || (connectionId && row.connectionId !== connectionId)) {
      throw new Error('远程会话或连接已变化，请重新打开会话')
    }
    return row
  }

  // Pages keep their own files, including earlier heads once the newest
  // sequence advances. No user-controlled identifier is ever used as a path.
  storage(row) {
    if (!/^[a-f0-9]{64}$/.test(row.key)) throw new Error('无效会话')
    return new FileStore({ dir: path.join(this.root, row.key) })
  }

  cached(row, before) {
    if (before != null && !Number.isSafeInteger(before)) return null
    const files = this.storage(row)
    const name = before ? 'before-' + before : files.read('latest')?.page
    if (!/^(before|end)-[0-9]+$/.test(name)) return null
    const page = files.read(name)
    return Array.isArray(page?.items) ? page : null
  }

  save(row, page, before) {
    const files = this.storage(row)
    const items = page.items.slice(-30)
    const name = before ? 'before-' + before : 'end-' + (items.at(-1)?.seq ?? 0)
    if (!/^(before|end)-[0-9]+$/.test(name)) return
    try {
      const hash = digest([name, items, !!page.hasMore, stamp(row)])
      if (!before && this.saved.get(row.key) === hash) return
      files.write(name, { items, hasMore: !!page.hasMore || page.items.length > items.length })
      if (!before) files.write('latest', { page: name, stamp: stamp(row) })
      if (!before) this.saved.set(row.key, hash)
      this.storageError = false
    } catch { this.storageError = true } // Keep live chat usable on a full disk.
  }

  async read(ref, { before, lease } = {}) {
    const row = this.current(ref.key, ref.connectionId)
    const key = [row.connectionId, row.key, before || '', lease || ''].join('/')
    if (this.reads.has(key)) return this.reads.get(key)
    const task = this.remote.readSession(row.id, {
      connectionId: row.connectionId, beforeSeq: before, prefetch: !lease, lease,
    }).then(page => {
      this.current(row.key, row.connectionId)
      this.save(row, page, before)
      return page
    }).finally(() => this.reads.delete(key))
    this.reads.set(key, task)
    return task
  }

  // Borrow a follow only when the app does not own it. Other readers use
  // sessions.page so an ACP process cannot displace an open panel or drawer.
  follow(row) {
    const lease = !this.nativeSource && !this.remote.connection?.owner ? randomUUID() : undefined
    const read = () => {
      const owner = this.remote.connection?.owner
      return this.read(row, { lease: !owner || owner.lease === lease ? lease : undefined })
    }
    const close = () => {
      if (lease) void this.remote.releaseSession(row.id, row.connectionId, lease).catch(() => {})
    }
    return { read, close, live: () => !!lease && this.remote.connection?.owner?.lease === lease }
  }

  async send(ref, text, image) {
    const row = this.current(ref.key, ref.connectionId)
    if (typeof text !== 'string' || (!image && !text.trim())) throw new Error('请输入消息')
    if (this.sending.has(row.key)) throw new Error('消息正在发送')
    const fingerprint = digest([row.key, text, image])
    const id = this.retry.get(row.key)?.fingerprint === fingerprint ? this.retry.get(row.key).id : randomUUID()
    this.retry.set(row.key, { fingerprint, id })
    this.sending.set(row.key, id)
    try {
      await this.remote.prompt(row.id, text, id, image)
      this.retry.delete(row.key)
      return id
    } finally { this.sending.delete(row.key) }
  }

  schedule() {
    if (this.disposed || this.timer || this.nativeSource) return
    this.timer = setTimeout(() => {
      this.timer = null
      const rows = this.catalog()
      const link = rows[0]?.connectionId
      if (link !== this.link) {
        this.jobs.clear()
        this.seen.clear()
        this.saved.clear()
        this.link = link
      }
      for (const row of rows) {
        const mark = stamp(row)
        if (this.seen.get(row.key) === mark) continue
        this.seen.set(row.key, mark)
        const meta = this.storage(row).read('latest')
        if (row.state !== 'idle' || !row.updatedAt || meta?.stamp !== mark) this.jobs.set(row.key, row)
      }
      this.pump()
    }, 120)
    this.timer.unref?.()
  }

  pump() {
    while (!this.disposed && this.active < 2 && this.jobs.size) {
      const row = this.jobs.values().next().value
      this.jobs.delete(row.key)
      this.active++
      void this.read(row).catch(() => {
        // A later change or explicit open can retry a failed snapshot.
      }).finally(() => { this.active--; this.pump() })
    }
  }

  dispose() {
    this.disposed = true
    this.drop()
    clearTimeout(this.timer)
    this.jobs.clear()
  }
}
