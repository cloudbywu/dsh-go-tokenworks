// SPDX-License-Identifier: AGPL-3.0-only

// Discovery, an app resume and a relay close can race. Only one attempt may
// own the selected host. A voluntary disconnect lasts for this engine run.
export class RemoteRecovery {
  constructor(remote, auth, preferences) {
    this.remote = remote
    this.auth = auth
    this.preferences = preferences
    this.epoch = 0
    this.delay = 3000
    this.drop = remote.subscribe(() => this.changed())
  }

  changed() {
    const link = this.remote.connection
    if (link?.ready && !link.closed && link.sessionsReady) {
      this.active = link
      this.delay = 3000
      clearTimeout(this.timer)
      this.timer = null
    } else if (this.active && this.active.closed) {
      const previous = this.active
      this.active = undefined
      if (previous === link && !previous.revoked && !previous.fatalError) this.retry(previous.hostId)
    }
  }

  get enabled() {
    return !this.disposed && !this.blocked && this.preferences.auto && this.auth.signedIn &&
      !!this.auth.state.bootstrap?.remote?.relayUrl
  }

  reset(blocked) {
    this.epoch++
    this.blocked = blocked
    clearTimeout(this.timer)
    this.timer = null
    this.active = undefined
    this.delay = 3000
  }

  retry(id) {
    if (this.timer || !this.enabled || !id || this.remote.selectedHostId !== id) return
    const generation = this.remote.openGeneration
    this.timer = setTimeout(() => {
      this.timer = null
      if (generation === this.remote.openGeneration && this.remote.selectedHostId === id) void this.connect(id)
    }, this.delay)
    this.timer.unref?.()
    this.delay = Math.min(this.delay * 2, 60000)
  }

  async connect(only) {
    const remote = this.remote
    const link = remote.connection
    if (!this.enabled || this.busy || remote.pairing || (link && !link.closed)) return
    if (link?.revoked || link?.fatalError) return
    const epoch = this.epoch
    const selected = remote.selectedHostId
    const generation = remote.openGeneration
    const target = only || link?.hostId || selected
    this.busy = true
    try {
      const hosts = await remote.refreshHosts()
      if (this.epoch !== epoch || !this.enabled || remote.openGeneration !== generation ||
          remote.selectedHostId !== selected) return
      const chosen = hosts.find(h => h.trusted && h.online && (!target || target === h.hostId))
      if (!chosen) {
        if (hosts.some(h => h.trusted && h.hostId === target)) this.retry(target)
        return
      }
      remote.selectHost(chosen.hostId)
      await remote.connect(chosen.hostId)
      this.changed()
    } catch (e) {
      if (this.epoch === epoch && this.enabled && !remote.connection?.revoked &&
          (!remote.connection || remote.connection.closed)) {
        remote.setError(e)
        this.retry(remote.selectedHostId)
      }
    } finally { this.busy = false }
  }

  foreground() {
    if (this.disposed || this.blocked || !this.auth.signedIn) return
    const link = this.remote.connection
    if (link?.ready && !link.closed) {
      if (this.last === link && Date.now() - this.lastAt < 2000) return
      this.last = link
      this.lastAt = Date.now()
      void link.reconcileSessions().catch(() => {})
    } else void this.connect()
  }

  dispose() {
    this.disposed = true
    this.drop()
    this.reset(true)
  }
}
