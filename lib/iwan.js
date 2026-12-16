// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Optional bundled @cloudbywu/dsh-ustc-iwan runtime: a local split proxy that
// sends USTC model traffic through the campus iWAN SOCKS tunnel and leaves
// other traffic alone. We mount only its Host runtime (no web settings UI).
// Its settings live at <DSH_HOME>/storages/ustc-iwan-settings.json.
import { createRuntime } from '../vendor/dsh-ustc-iwan/lib/runtime.js'

export class IwanBridge {
  constructor(options = {}) {
    this.log = options.log ?? (() => {})
    this.warn = options.warn ?? (() => {})
    this.rt = null
    this.startError = null
    this.listeners = new Set()
    this.authUrl = null
    this.authId = null
    this.lastArmed = 0
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  poke() { this.#emit() }
  #emit() { for (const l of this.listeners) { try { l() } catch { /* ignore */ } } }

  /** Make sure the pure-Node iWAN backend is selected, then start its OIDC login. */
  async beginAuth() {
    if (!this.rt) throw new Error('iWAN 运行时未启动')
    let settings = this.rt.status().settings
    if (settings.iwanBackend !== 'node') {
      await this.rt.applySettings({ iwanBackend: 'node' })
      for (let i = 0; i < 30; i++) {
        const status = this.rt.status()
        if (!status.iwan?.backendSwitch) break
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
    const auth = await this.rt.beginAuth()
    this.authId = auth.id
    this.authUrl = auth.authorizeUrl ?? null
    this.#emit()
    return auth
  }

  submitRedirect(url) {
    if (!this.authId) return { error: '没有进行中的 iWAN 登录' }
    const result = this.rt.completeAuth(this.authId, url)
    if (!result?.error) { this.authUrl = null }
    this.#emit()
    return result
  }

  cancelAuth() {
    if (this.authId) { try { this.rt.abandonAuth(this.authId) } catch { /* ignore */ } }
    this.authId = null; this.authUrl = null
    this.#emit()
  }

  start() {
    if (this.rt) return
    try {
      this.rt = createRuntime({
        log: (message) => this.log(String(message)),
        warn: (message) => this.warn(String(message)),
      })
      this.rt.refreshDerived()
      void this.rt.init().catch((error) => { this.startError = String(error?.message ?? error); this.warn('iWAN 初始化失败: ' + this.startError) })
    } catch (error) {
      this.startError = String(error?.message ?? error)
      this.warn('iWAN 初始化失败: ' + this.startError)
    }
  }

  snapshot() {
    if (!this.rt) return { available: false, line: '' }
    try {
      const status = this.rt.status()
      const enabled = status.settings?.enabled !== false
      const listening = status.proxy?.listening === true
      const managed = status.iwan?.managed === true
      const line = !enabled
        ? '校园网代理：已关闭（ustc-iwan 设置）'
        : listening
          ? '校园网代理：分流代理已启动，iWAN ' + (managed ? '已连接' : '未连接（可在 ustc-iwan 设置里认证）')
          : '校园网代理：未启动'
      const auth = status.auth ?? {}
      const authState = auth.state && auth.state !== 'idle' ? auth.state : undefined
      return { available: true, enabled, listening, managed, port: status.proxy?.port ?? null, line,
        authState, authUrl: this.authUrl, backend: status.settings?.iwanBackend,
        socksAlive: status.iwan?.socksAlive === true, authError: auth.error ?? null }
    } catch (error) {
      return { available: false, line: '', error: String(error?.message ?? error) }
    }
  }

  dispose() {
    try { return this.rt?.dispose?.() } catch (error) { this.warn('iWAN 卸载失败: ' + (error?.message ?? error)) }
  }
}