// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// TokenWorks companion client: relay ticket → WebSocket → Noise channel →
// trust/enroll or auth → companion-v1 RPC. This is the phone side of
// tokenworks-remote (the desktop bridge plugin) and speaks channel 2.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { requireSecureUrl } from './bootstrap.js'
import { reasoning } from './remote-models.js'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import * as cp from '../vendor/companion-protocol/index.js'

const require = createRequire(import.meta.url)
const pluginVersion = require('../package.json').version
const core = require('../vendor/channel-core/tokenworks_channel_core.js')

export const CHANNEL_VERSION = 2
export const CAPABILITIES = ['workspaces.list', 'sessions.list', 'sessions.search', 'sessions.follow', 'sessions.create', 'sessions.prompt',
  'sessions.cancel', 'approvals', 'questions', 'models.select', 'attachments.image']

export class RemoteError extends Error {
  constructor(code, message) { super(message ?? code); this.name = 'RemoteError'; this.code = code }
}

export function createIdentity() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'jwk' })
}
export function uncompressedPublicKey(jwk) {
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
}
export function deviceIdFor(jwk) {
  return createHash('sha256').update(uncompressedPublicKey(jwk)).digest('base64url')
}
function signP256(jwk, data) {
  const key = createPrivateKey({ key: jwk, format: 'jwk' })
  return cryptoSign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function relayWsUrl(relayUrl, suffix) {
  const url = new URL(relayUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = url.pathname.replace(/\/?$/, '/') + suffix
  return url.toString()
}
function relayHttpUrl(relayUrl, suffix) {
  const url = new URL(relayUrl)
  url.pathname = url.pathname.replace(/\/?$/, '/') + suffix
  return url.toString()
}

export function pairingMessage(reason, count = 0) {
  if (reason === 'device-limit' || (reason === 'busy' && count >= 5)) {
    return '电脑的信任设备已达上限。请在桌面端「设置 → 远程控制」移除不再使用的设备后重试。'
  }
  if (reason === 'busy') return '电脑正在处理其他配对，或信任设备已满（最多 5 台）。请检查电脑端「远程控制」。'
  if (reason === 'enroll-blocked') return '电脑暂时暂停了配对，请稍后在电脑端确认后重试。'
  if (reason === 'unknown-device' || reason === 'revoked') return '电脑已不再信任此设备，请重新请求信任。'
  if (reason === 'offline') return '电脑不在线，请先启动词元工坊并开启远程控制。'
}

// TokenWorks relay §8.1 removes only the registration owned by this device
// for this host. Receipt of the matching acknowledgement precedes local cleanup.
function unregisterDevice(WebSocketImpl, relayUrl, hostId, identity, current) {
  const deviceId = deviceIdFor(identity)
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(relayWsUrl(relayUrl, 'v1/device/unregister'))
    let sent = false, ended = false
    const finish = error => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      try { socket.close() } catch { /* already closed */ }
      if (error) reject(error)
      else resolve()
    }
    const fail = () => finish(new RemoteError('unregister-failed', '未收到注销确认，已保留本机配对，可稍后重试'))
    const timer = setTimeout(fail, 15000)
    socket.addEventListener('error', fail)
    socket.addEventListener('close', fail)
    socket.addEventListener('message', event => {
      if (ended) return
      try {
        const msg = JSON.parse(event.data)
        if (sent) {
          if (msg.t !== 'unregistered' || msg.hostId !== hostId || msg.deviceId !== deviceId) return fail()
          return finish()
        }
        if (msg.t !== 'challenge' || !current() || typeof msg.nonce !== 'string') return fail()
        const nonce = Buffer.from(msg.nonce, 'base64url')
        if (nonce.length !== 32 || nonce.toString('base64url') !== msg.nonce) return fail()
        const sig = signP256(identity, Buffer.concat([
          Buffer.from('tokenworks-relay/1 device-unregister\0'), Buffer.from(relayUrl),
          Buffer.from([0]), Buffer.from(hostId, 'ascii'), Buffer.from([0]), nonce,
        ]))
        sent = true
        socket.send(JSON.stringify({t:'unregister', protocol:'tokenworks-relay/1', hostId, deviceId, sig}))
      } catch { fail() }
    })
  })
}

function b64json(part) {
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) } catch { return null }
}

/** Verify an ES256 computer credential JWT against the credential JWKS. */
export async function verifyCredential(jwt, { jwks, issuer, relayUrl, account, hostId, now }) {
  const parts = typeof jwt === 'string' ? jwt.split('.') : []
  if (parts.length !== 3) throw new RemoteError('bad-credential', '电脑凭据格式无效')
  const header = b64json(parts[0]); const claims = b64json(parts[1])
  if (!header || !claims || header.alg !== 'ES256') throw new RemoteError('bad-credential', '电脑凭据算法不受支持')
  if (header.typ !== 'tw-host+jwt') throw new RemoteError('bad-credential', '电脑凭据类型不符')
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : []
  const candidates = keys.filter((k) => k && (k.kid === header.kid || (!header.kid && k.kty === 'EC')))
  let ok = false
  for (const jwk of candidates) {
    try {
      const key = createPublicKey({ key: jwk, format: 'jwk' })
      ok = cryptoVerify('sha256', Buffer.from(parts[0] + '.' + parts[1]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'))
      if (ok) break
    } catch { /* next key */ }
  }
  if (!ok) throw new RemoteError('bad-credential', '电脑凭据签名校验失败')
  if (claims.iss !== issuer) throw new RemoteError('bad-credential', '电脑凭据签发者不符')
  if (claims.aud !== relayUrl) throw new RemoteError('bad-credential', '电脑凭据受众不符')
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw new RemoteError('bad-credential', '电脑凭据已过期')
  if (account && claims.sub !== account) throw new RemoteError('bad-credential', '电脑凭据账号不符')
  if (claims.hostId !== hostId) throw new RemoteError('bad-credential', '电脑凭据 hostId 不符')
  if (typeof claims.channelKey !== 'string' || claims.channelKey.length !== 43) throw new RemoteError('bad-credential', '电脑凭据缺少通道公钥')
  return claims
}

/** One live encrypted connection to a desktop. */
export class CompanionConnection {
  /**
   * @param {object} options
   * @param {string} options.hostId
   * @param {string} options.channelKey base64url X25519 public key from the host credential
   * @param {string} options.relayUrl exact relay base URL
   * @param {object} options.identity P-256 private JWK for this host
   * @param {string} options.ticket device ticket for this connection
   * @param {'auth'|'enroll'} options.mode
   * @param {Function} options.WebSocketImpl
   */
  constructor(options) {
    this.connectionId = randomUUID()
    this.hostId = options.hostId
    this.channelKey = options.channelKey
    this.relayUrl = options.relayUrl
    this.identity = options.identity
    this.ticket = options.ticket
    this.mode = options.mode
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket
    this.deviceName = options.deviceName ?? 'dsh-go 设备'
    this.appVersion = options.appVersion ?? pluginVersion
    this.onState = options.onState ?? (() => {})
    this.onPairing = options.onPairing ?? (() => {})
    this.socket = undefined
    this.state = cp.createClientState({ requireHello: true })
    this.pending = new Map()
    this.reads = new Map()
    this.metadataTimers = new Set()
    this.metadataErrors = new Set()
    this.requestTimeoutMs = options.requestTimeoutMs ?? 14000
    this.nextId = 0
    this.channelFrames = []
    this.waiters = new Set()
    this.closed = false
    this.closeCode = undefined
    this.pairingCode = undefined
    this.limits = { header: 64 * 1024, body: 0 }
    this.handshakeHash = undefined
    this.transport = undefined
    this.decoder = undefined
    this.inbox = []
    this.reconcileTimer = undefined
  }

  #wake() { for (const waiter of this.waiters) waiter() }
  #notifyState() { try { this.onState(this) } catch { /* UI must not break the connection */ } }

  #scheduleSessionReconcile(delay = 80) {
    this.sessionsDirty = true
    if (this.reconcileTimer || this.listRequest) return
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = undefined
      void this.reconcileSessions().catch(() => {})
    }, delay)
    this.reconcileTimer.unref?.()
  }

  /** Only the desktop's top-level list can admit a new row to the drawer. */
  async reconcileSessions() {
    if (!this.ready || this.closed) return
    if (this.listRequest) return this.listRequest
    this.sessionsDirty = false
    this.listRequest = this.request('sessions.list', { limit: 200 }, undefined, 6000)
    try {
      const response = await this.listRequest
      if (!response.ok) throw new RemoteError(response.error?.code ?? 'list-failed', '无法更新远程会话')
      this.syncError = null
      this.sessionsReady = true
      const allowed = new Set(response.result.items.map((item) => item.id))
      for (const id of Object.keys(this.state.sessions)) {
        if (!allowed.has(id)) delete this.state.sessions[id]
      }
      this.#notifyState()
      return response
    } catch (error) {
      this.syncError = '远程会话同步失败，正在重试'
      this.sessionsDirty = true
      this.#notifyState()
      throw error
    } finally {
      this.listRequest = undefined
      if (this.sessionsDirty && !this.closed) this.#scheduleSessionReconcile(this.syncError ? 3000 : 80)
    }
  }

  waitFor(predicate, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      // A timer left behind after a wake can consume the next handshake
      // frame, and would register the same waiter again on every message.
      const finish = (done, value) => {
        clearTimeout(timer)
        this.waiters.delete(attempt)
        done(value)
      }
      const attempt = () => {
        if (this.closed) return finish(reject, new RemoteError('connection-closed', '连接已关闭'))
        try {
          const value = predicate()
          if (value != null && value !== false) finish(resolve, value)
        } catch (error) { finish(reject, error) }
      }
      const timer = setTimeout(() => finish(reject, new RemoteError('timeout', '等待超时')), timeoutMs)
      timer.unref?.()
      this.waiters.add(attempt)
      attempt()
    })
  }

  async #openSocket() {
    const url = relayWsUrl(this.relayUrl, 'v1/device')
    const socket = new this.WebSocketImpl(url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.addEventListener('message', (event) => { this.inbox.push(event.data); this.#wake() })
    socket.addEventListener('close', (event) => this.#markClosed(event.code))
    socket.addEventListener('error', () => { this.#wake() })
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new RemoteError('socket-error', '无法连接中继')), { once: true })
    })
  }

  #nextMessage() { return this.waitFor(() => this.inbox.shift()) }

  async #nextText() {
    for (;;) {
      const message = await this.#nextMessage()
      if (typeof message === 'string') return JSON.parse(message)
    }
  }

  async #nextBinary() {
    for (;;) {
      const message = await this.#nextMessage()
      if (typeof message !== 'string') return new Uint8Array(message)
    }
  }

  #sendRaw(object, body = new Uint8Array()) {
    const header = textEncoder.encode(JSON.stringify(object))
    for (const chunk of core.encodeFrame(header, body, this.limits.header, this.limits.body)) this.socket.send(this.transport.encrypt(chunk))
  }

  /** Relay handshake, Noise handshake, enroll/auth; resolves once "ready" arrives. */
  async open() {
    await this.#openSocket()
    const relayUrl = this.relayUrl
    const deviceId = deviceIdFor(this.identity)
    const publicKey = uncompressedPublicKey(this.identity)
    this.socket.send(JSON.stringify({ t: 'auth', ticket: this.ticket }))
    const challenge = await this.#nextText()
    if (challenge.t !== 'challenge' || typeof challenge.nonce !== 'string') throw new RemoteError('relay-error', '中继握手响应异常: ' + challenge.t)
    const nonce = Buffer.from(challenge.nonce, 'base64url')
    const input = Buffer.concat([Buffer.from('tokenworks-relay/1 device-connect'), Buffer.from([0]), Buffer.from(relayUrl), Buffer.from([0]), Buffer.from(this.hostId, 'ascii'), Buffer.from([0]), nonce])
    const sig = signP256(this.identity, input)
    const connect = { t: 'connect', protocol: 'tokenworks-relay/1', hostId: this.hostId, deviceId, channel: CHANNEL_VERSION, sig,
      client: { name: 'dsh-go-tokenworks', platform: 'android', version: this.appVersion },
      ...(this.mode === 'enroll' ? { enroll: true, key: publicKey.toString('base64url') } : {}) }
    this.socket.send(JSON.stringify(connect))
    const reply = await this.#nextText()
    if (reply.t !== 'open') {
      this.close()
      throw new RemoteError(reply.reason ? 'relay-' + reply.reason : (reply.t ?? 'relay-rejected'), pairingMessage(reply.reason) || '中继拒绝了连接: ' + (reply.reason ?? reply.t))
    }
    const handshake = new core.DeviceHandshake(this.hostId, Buffer.from(this.channelKey, 'base64url'))
    this.socket.send(handshake.writeMessage1())
    const message2 = await this.#nextBinary()
    handshake.readMessage2(message2)
    this.handshakeHash = Buffer.from(handshake.handshakeHash())
    this.transport = handshake.intoTransport()
    this.decoder = new core.FrameDecoder(64 * 1024, 0)
    this.#pump()
    const authInput = Buffer.concat([Buffer.from('tokenworks-channel/2 device-auth'), Buffer.from([0]), this.handshakeHash])
    const authSig = signP256(this.identity, authInput)
    if (this.mode === 'enroll') {
      this.#sendRaw({ t: 'enroll', key: publicKey.toString('base64url'), sig: authSig, ticket: this.ticket, name: this.deviceName, platform: 'android', appVersion: this.appVersion })
    } else {
      this.#sendRaw({ t: 'auth', deviceId, sig: authSig })
    }
    const frame = await this.waitFor(() => this.channelFrames.shift(), 20000)
    if (frame.t === 'enroll-pending') {
      const nonceB = typeof frame.nonce === 'string' ? Buffer.from(frame.nonce, 'base64url') : undefined
      if (!nonceB || nonceB.length !== 32 || nonceB.toString('base64url') !== frame.nonce) throw new RemoteError('protocol-error', 'enroll-pending 缺少有效 nonce')
      this.pairingCode = core.pairingCode(this.handshakeHash, publicKey, nonceB)
      this.onPairing(this.pairingCode)
      this.#notifyState()
      const ready = await this.waitFor(() => this.channelFrames.shift(), 130000)
      if (ready.t === 'enroll-pending') throw new RemoteError('protocol-error', '重复的 enroll-pending')
      return this.#acceptReady(ready)
    }
    return this.#acceptReady(frame)
  }

  #acceptReady(frame) {
    if (frame.t === 'ready') { this.ready = true; this.#notifyState(); return frame }
    if (frame.t === 'rejected') throw new RemoteError('rejected-' + (frame.reason ?? 'unknown'), pairingMessage(frame.reason) || '电脑拒绝了连接: ' + (frame.reason ?? 'unknown'))
    if (frame.t === 'revoked') throw new RemoteError('revoked', '这台电脑已移除本机')
    throw new RemoteError('protocol-error', '意外的通道帧: ' + (frame.t ?? '?'))
  }

  async #pump() {
    try {
      for (;;) {
        if (this.closed) return
        let data
        try { data = await this.#nextBinary() } catch (error) {
          // #nextBinary waits with a 20s read timeout. An idle link is normal
          // (a connected desktop may send nothing for minutes); only a real
          // socket error is fatal. Treat the timeout as "no data yet".
          if (error?.code === 'timeout') continue
          throw error
        }
        const chunk = this.transport.decrypt(new Uint8Array(data))
        const frame = this.decoder.push(chunk)
        if (!frame) continue
        const json = JSON.parse(textDecoder.decode(frame.header))
        const body = frame.body
        if (json.t === 'revoked' && this.ready) {
          this.revoked = true
          this.close()
          return
        }
        if (json.t === 'res' && !this.pending.has(json.id)) continue
        if (['enroll-pending', 'ready', 'rejected', 'revoked'].includes(json.t)) {
          this.channelFrames.push(json); this.#wake(); continue
        }
        const entry = json.t === 'res' ? this.pending.get(json.id) : undefined
        let decoded
        try {
          decoded = cp.decodePlaintextFrame(frame.header, body, { direction: 'h2c', maxHeaderBytes: this.limits.header,
            ...(json.t === 'res' && entry ? cp.responseOptions(entry.method, { direction: 'h2c', maxAttachmentBytes: 20 * 1024 * 1024 }) : {}) })
        } catch (error) { this.#fail(error); return }
        // watch also publishes unopenable subagents. Never expose an unknown
        // id, even briefly, while waiting for an authoritative list.
        if (decoded.frame.event === 'session.upsert') {
          this.#scheduleSessionReconcile()
          continue
        }
        try { cp.applyClientFrame(this.state, decoded.frame) } catch (error) { this.#fail(error); return }
        if (json.t === 'res') {
          const waiter = this.pending.get(json.id)
          if (waiter) { this.pending.delete(json.id); waiter.resolve({ ...decoded.frame, body: decoded.body }) }
        }
        this.#notifyState()
        this.#wake()
      }
    } catch (error) {
      if (!this.closed) this.#fail(error)
    }
  }

  #fail(error) {
    this.fatalError = String(error?.stack ?? error)
    this.#markClosed(4400, error)
    try { this.socket?.close(4400) } catch { /* ignore */ }
  }

  /** Send a companion request; resolves with the full response frame. */
  request(method, params = {}, body, timeoutMs = this.requestTimeoutMs) {
    if (this.closed) return Promise.reject(new RemoteError('connection-closed', '连接已关闭'))
    if (!cp.canUse(this.state, method)) return Promise.reject(new RemoteError('not-supported', '电脑不支持 ' + method))
    const id = ++this.nextId
    const frame = { t: 'req', id, method, params }
    return new Promise((resolve, reject) => {
      const encoded = cp.encodePlaintextFrame(frame, body ?? new Uint8Array(), { direction: 'c2h', maxAttachmentBytes: 20 * 1024 * 1024 })
      cp.noteSentRequest(this.state, frame)
      const finish = (done, value) => {
        clearTimeout(timer)
        this.pending.delete(id)
        this.state.pendingRequests.delete(id)
        this.state.sentRequests.delete(id)
        done(value)
      }
      const timer = setTimeout(() => {
        finish(reject, new RemoteError('timeout', '电脑响应超时'))
        // A lost subscription acknowledgement leaves an unknown server-side
        // owner. Retire that link instead of starting an orphaned second feed.
        if (method.endsWith('.watch') || ['sessions.open', 'unsubscribe', 'hello'].includes(method)) this.close()
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { method, resolve: v => finish(resolve, v), reject: e => finish(reject, e) })
      try { this.#sendRaw(JSON.parse(textDecoder.decode(encoded.header)), encoded.body) }
      catch (error) { finish(reject, error) }
    })
  }

  hello() {
    return this.request('hello', {
      supportedMajors: [1], minor: 0,
      client: { platform: 'android', appVersion: this.appVersion, deviceName: this.deviceName },
      capabilities: CAPABILITIES, locale: 'zh-CN',
    })
  }

  hostCapabilities() { return this.state.handshake?.capabilities ?? [] }

  #markClosed(code, error = new RemoteError('connection-closed', '连接已关闭 (' + code + ')')) {
    if (this.closed) return
    this.closed = true
    this.ready = false
    this.closeCode = code
    clearTimeout(this.reconcileTimer)
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
    this.reads.clear()
    for (const timer of this.metadataTimers) clearTimeout(timer)
    this.metadataTimers.clear()
    this.state.items = Object.create(null)
    this.state.deltas = {}
    this.#wake()
    this.#notifyState()
  }

  close(code = 1000) {
    this.#markClosed(code)
    try { this.socket?.close(code) } catch { /* ignore */ }
  }
}

/**
 * Manage hosts, tickets, trust and one live companion connection.
 */
export class TokenWorksRemote {
  constructor(options) {
    this.auth = options.auth
    this.store = options.store
    this.fetchImpl = options.fetchImpl ?? fetch
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket
    this.now = options.now ?? Date.now
    this.appVersion = options.appVersion ?? pluginVersion
    this.deviceName = options.deviceName ?? 'dsh-go'
    this.state = options.store.read('remote') ?? {}
    if (!Array.isArray(this.state.hosts)) this.state.hosts = []
    this.secrets = options.store.read('remote-secrets') ?? {}
    if (!this.secrets.identities || typeof this.secrets.identities !== 'object') this.secrets.identities = {}
    this.listeners = new Set()
    this.connection = null
    this.pairing = null
    this.activeHostId = null
    this.lastError = null
    this.jwksCache = new Map()
    this.sessionId = null
    this.selectedHostId = null
    this.workspaces = []
    this.openGeneration = 0
    this.hostGeneration = 0
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  #emit() { for (const l of this.listeners) { try { l() } catch { /* ignore */ } } }
  #save() { this.store.write('remote', this.state); this.store.write('remote-secrets', this.secrets, true) }

  #remoteConfig() {
    const remote = this.auth.state.bootstrap?.remote
    if (!remote?.relayUrl || !remote?.credentialJwksUrl || !remote?.credentialIssuer) {
      throw new RemoteError('relay-unconfigured', '还没有取得词元远程配置（bootstrap 里没有 remote）')
    }
    // Also validate restored configuration from older builds.
    requireSecureUrl(remote.relayUrl, this.auth.allowInsecureHttp)
    requireSecureUrl(remote.credentialJwksUrl, this.auth.allowInsecureHttp)
    return remote
  }

  host(hostId) { return this.state.hosts.find((h) => h.hostId === hostId) }

  async unpair(hostId) {
    const identity = this.secrets.identities[hostId]
    const generation = this.openGeneration
    const current = () => this.auth.signedIn && this.selectedHostId === hostId &&
      this.openGeneration === generation && this.host(hostId)?.trusted &&
      this.secrets.identities[hostId] === identity && (!this.connection || this.connection.closed)
    if (!identity || this.removing || !current()) throw new RemoteError('stale', '配对状态已变化，请重新选择电脑')
    const {relayUrl} = this.#remoteConfig()
    this.removing = true
    try {
      await unregisterDevice(this.WebSocketImpl, relayUrl, hostId, identity, current)
      if (this.secrets.identities[hostId] !== identity) return
      this.hostGeneration++
      const host = this.host(hostId)
      if (host) {
        host.trusted = false
        host.devices = (host.devices || []).filter(d => d.deviceId !== deviceIdFor(identity))
      }
      delete this.secrets.identities[hostId]
      this.lastError = null
      this.#save()
      this.#emit()
    } finally { this.removing = false }
  }

  async #ticket(params = {}) {
    const url = this.auth.bootstrapUrl.replace(/\/bootstrap$/, '/relay/tickets')
    let response
    try {
      response = await this.auth.authorizedFetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ role: 'device', ...params }),
      })
    } catch (error) { throw new RemoteError('network', error?.message ?? '无法连接中继票据接口') }
    const doc = await response.json().catch(() => null)
    if (!response.ok || typeof doc?.ticket !== 'string') {
      throw new RemoteError(doc?.error ?? 'ticket-' + response.status, doc?.message ?? doc?.error ?? ('换取中继票据失败 (' + response.status + ')'))
    }
    return doc
  }

  async #getJwks(url) {
    const cached = this.jwksCache.get(url)
    if (cached && this.now() - cached.at < 10 * 60 * 1000) return cached.jwks
    const response = await this.fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new RemoteError('jwks', '电脑凭据公钥读取失败 (' + response.status + ')')
    const jwks = await response.json()
    this.jwksCache.set(url, { at: this.now(), jwks })
    return jwks
  }

  /** GET v1/hosts, verify every credential, merge into state. */
  async refreshHosts() {
    const generation = ++this.hostGeneration
    const current = () => generation === this.hostGeneration && this.auth.signedIn
    try {
      const remote = this.#remoteConfig()
      const { ticket, account: ticketAccount } = await this.#ticket({})
      const account = ticketAccount ?? this.state.account
      const response = await this.fetchImpl(relayHttpUrl(remote.relayUrl, 'v1/hosts'), { signal: AbortSignal.timeout(15000), headers: { authorization: 'Bearer ' + ticket, accept: 'application/json' } })
      if (!response.ok) throw new RemoteError('hosts-' + response.status, '获取电脑列表失败 (' + response.status + ')')
      const doc = await response.json()
      const jwks = await this.#getJwks(remote.credentialJwksUrl)
      const previous = new Map(this.state.hosts.map((h) => [h.hostId, h]))
      const next = []
      let credentialError = null
      for (const item of doc.hosts ?? []) {
        try {
          const claims = await verifyCredential(item.credential, { jwks, issuer: remote.credentialIssuer, relayUrl: remote.relayUrl,
            account, hostId: item.hostId, now: this.now() })
          const identity = this.secrets.identities[item.hostId]
          const maybeTrusted = !!identity && Array.isArray(item.devices) && item.devices.some((d) => d.deviceId === deviceIdFor(identity))
          const old = previous.get(item.hostId)
          next.push({ hostId: item.hostId, name: claims.name ?? '电脑', online: item.online === true, lastSeenAt: item.lastSeenAt ?? null,
            credential: item.credential, channelKey: claims.channelKey, devices: item.devices ?? [], trusted: Array.isArray(item.devices) ? maybeTrusted : !!identity && old?.trusted === true })
        } catch (error) {
          credentialError = { code: error?.code ?? 'bad-credential', message: error?.message ?? String(error) }
        }
      }
      if (!current()) return []
      this.state.account = account
      this.state.hosts = next
      this.lastError = credentialError
      this.#save(); this.#emit()
      return next
    } catch (error) {
      if (!current()) return []
      this.lastError = { code: error?.code ?? 'remote-error', message: error?.message ?? String(error) }
      this.#emit()
      throw error
    }
  }

  /** Start trusting this phone for a host. Resolves once the computer shows the pairing code. */
  async beginEnroll(hostId) {
    if (this.removing) throw new RemoteError('busy', '正在取消配对')
    const host = this.host(hostId)
    if (!host) throw new RemoteError('not-found', '没有这台电脑')
    if (!this.secrets.identities[hostId]) this.secrets.identities[hostId] = createIdentity()
    const identity = this.secrets.identities[hostId]
    this.#save()
    this.selectedHostId = hostId
    let resolvePairing, rejectPairing
    const pairingPromise = new Promise((resolve, reject) => { resolvePairing = resolve; rejectPairing = reject })
    const run = this.#open(host, 'enroll', identity, (code) => { this.pairing = { hostId, code }; this.#emit(); resolvePairing(code) })
    run.then(() => { if (!this.pairing) resolvePairing(undefined) }, (error) => { rejectPairing(error) })
    const code = await pairingPromise
    return { code }
  }

  selectHost(hostId) { this.selectedHostId = hostId ?? null; this.#emit() }

  async connect(hostId) {
    if (this.removing) throw new RemoteError('busy', '正在取消配对')
    const host = this.host(hostId)
    if (!host) throw new RemoteError('not-found', '没有这台电脑')
    const identity = this.secrets.identities[hostId]
    if (!identity) throw new RemoteError('not-trusted', '这台电脑还没有信任本机，请先请求信任')
    const attempt = this.openGeneration + 1
    const selected = this.selectedHostId
    try {
      return await this.#open(host, 'auth', identity)
    } catch (error) {
      const link = this.connection
      // A lost subscription acknowledgement retires the channel. Only a
      // trusted, authenticated link interrupted before its first list can
      // retry once. Disconnect, sign-out and host changes own newer attempts.
      const current = this.host(hostId)
      if (this.openGeneration !== attempt || !this.auth.signedIn || !current?.trusted ||
          this.selectedHostId !== selected ||
          link?.hostId !== hostId || !link.closed || link.revoked || link.fatalError ||
          link.state.handshake.status !== 'ready' || link.sessionsReady ||
          error?.code !== 'connection-closed') throw error
      return this.#open(current, 'auth', identity)
    }
  }

  channelKeyOf(host) {
    if (host.channelKey) return host.channelKey
    try { return JSON.parse(Buffer.from(host.credential.split('.')[1], 'base64url').toString()).channelKey } catch { return undefined }
  }

  #forgetTrust(hostId) {
    const host = this.host(hostId)
    if (host) host.trusted = false
    this.#save()
  }

  async #open(host, mode, identity, onPairing) {
    const generation = ++this.openGeneration
    const remote = this.#remoteConfig()
    const deviceId = deviceIdFor(identity)
    let ticket
    try { ({ ticket } = await this.#ticket({ hostId: host.hostId, deviceId })) }
    catch (error) {
      if (generation === this.openGeneration && ['unknown-device','revoked'].includes(error.code)) this.#forgetTrust(host.hostId)
      throw error
    }
    if (generation !== this.openGeneration) throw new RemoteError('connection-closed', '已取消连接')
    const connection = new CompanionConnection({
      hostId: host.hostId, channelKey: this.channelKeyOf(host),
      relayUrl: remote.relayUrl, identity, ticket, mode, WebSocketImpl: this.WebSocketImpl,
      deviceName: this.deviceName, appVersion: this.appVersion,
      onState: (link) => {
        if (this.connection !== link) return
        if (link.revoked) this.#forgetTrust(host.hostId)
        if (link.closed) this.pairing = null
        this.#emit()
      },
      onPairing: onPairing ?? (() => {}),
    })
    try { this.connection?.close(1000) } catch { /* replace the previous connection */ }
    this.connection = connection
    this.workspaces = []
    this.sessionId = null
    this.activeHostId = null
    this.#emit()
    try { await connection.open() } catch (error) {
      connection.close()
      if (generation !== this.openGeneration) throw error
      this.pairing = null
      if (['relay-unknown-device', 'revoked', 'rejected-unknown-device'].includes(error?.code)) this.#forgetTrust(host.hostId)
      if (error?.code === 'rejected-busy' && host.devices?.length >= 5) error.message = pairingMessage('busy', host.devices.length)
      this.lastError = { code: error?.code ?? 'remote-error', message: error?.message ?? String(error) }
      this.#emit(); throw error
    }
    if (generation !== this.openGeneration || connection.closed) throw new RemoteError('connection-closed', '连接已关闭')
    this.pairing = null
    const currentHost = this.host(host.hostId)
    if (currentHost && !currentHost.trusted) { currentHost.trusted = true; this.#save() }
    const hello = await connection.hello()
    if (!hello.ok) { connection.close(); throw new RemoteError(hello.error?.code ?? 'hello-failed', hello.error?.message ?? 'hello 失败') }
    await this.#sync(connection)
    if (connection.closed || generation !== this.openGeneration) throw new RemoteError('connection-closed', '连接已关闭')
    this.activeHostId = host.hostId
    this.pairing = null
    this.lastError = null
    this.#emit()
    return connection
  }

  async #sync(connection) {
    const limits = connection.state.handshake?.limits
    if (limits) {
      // hello raises the frame limits from 64 KiB to the negotiated max. Apply
      // BOTH the decoder and the decodePlaintextFrame header budget, otherwise
      // a large sessions.open snapshot fails with "header too large" (4400).
      connection.limits = {
        header: Math.min(limits.maxFrameBytes ?? 1048576, 1048576),
        body: Math.min(limits.maxAttachmentBytes ?? 0, 20 * 1024 * 1024),
      }
      connection.decoder = new core.FrameDecoder(connection.limits.header, connection.limits.body)
    }
    const caps = connection.hostCapabilities()
    // Never let one slow optional request block the whole post-hello sync
    // (the connection is alive; the panel must show connected regardless).
    const within = (p, ms = 6000) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('sync timeout')), ms)
      p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
    })
    // Workspace discovery and model enumeration can be slow on cold start.
    // They must never hold up the conversation list or outlive their link.
    const loadMetadata = async (method, commit, backoff = 3000) => {
      if (connection.closed || this.connection !== connection) return
      try {
        const result = await connection.request(method, {}, undefined, 45000)
        if (connection.closed || this.connection !== connection) return
        if (!result.ok) throw new RemoteError(result.error?.code ?? 'list-failed')
        commit(result.result.items)
        connection.metadataErrors.delete(method)
        this.#emit()
      } catch {
        if (connection.closed || this.connection !== connection) return
        connection.metadataErrors.add(method)
        const timer = setTimeout(() => {
          connection.metadataTimers.delete(timer)
          void loadMetadata(method, commit, Math.min(60000, backoff * 2))
        }, backoff)
        timer.unref?.()
        connection.metadataTimers.add(timer)
        this.#emit()
      }
    }
    if (caps.includes('workspaces.list')) {
      void loadMetadata('workspaces.list', items => {
        this.workspaces = items.map(w => ({ id: w.id, title: w.title ?? '', path: w.path ?? '' }))
        connection.workspacesReady = true
      })
    }
    if (caps.includes('models.select')) {
      void loadMetadata('models.list', items => { connection.models = items })
    }
    try { if (caps.includes('sessions.list')) await within(connection.request('sessions.watch', {})) } catch { /* ignore */ }
    try { if (caps.includes('sessions.list')) await within(connection.reconcileSessions()) } catch { /* ignore */ }
    try { if (caps.includes('approvals')) await within(connection.request('approvals.watch', {})) } catch { /* ignore */ }
    try { if (caps.includes('questions')) await within(connection.request('questions.watch', {})) } catch { /* ignore */ }
  }

  disconnect() {
    this.openGeneration++
    try { this.connection?.close(1000) } catch { /* ignore */ }
    this.connection = null
    this.workspaces = []
    this.activeHostId = null
    this.sessionId = null
    this.pairing = null
    this.#emit()
  }

  clearSession() { this.sessionId = null; this.#emit() }

  setError(error) { this.lastError = error ? { code: error.code ?? 'remote-error', message: error.message ?? String(error) } : null; this.#emit() }

  /** Logout: forget all computer trust and identities, as the protocol requires. */
  resetForSignOut() {
    this.hostGeneration++
    this.selectedHostId = null
    this.lastError = null
    this.jwksCache.clear()
    this.disconnect()
    this.state.hosts = []
    this.state.account = null
    this.secrets.identities = {}
    this.#save()
    this.#emit()
  }

  async createSession(workspaceId, connectionId, requestId = randomUUID()) {
    const link = this.sessionConnection(connectionId)
    if (!connectionId || !link.hostCapabilities().includes('sessions.create')) {
      throw new RemoteError('not-supported', '电脑端不支持新建会话')
    }
    if (!this.workspaces.some(w => w.id === workspaceId)) throw new RemoteError('not-found', '请重新选择远程工作区')
    // Let the desktop apply its approval preset before any model or prompt.
    const response = await link.request('sessions.create', { requestId, workspaceId })
    this.sessionConnection(connectionId)
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'create-failed', response.error?.message || '无法新建远程会话')
    return response.result.sessionId
  }

  async prompt(sessionId, text, requestId = randomUUID(), image) {
    const link = this.sessionConnection()
    const max = link.state.handshake.limits?.maxPromptChars ?? 100000
    if (Array.from(text).length > max) throw new RemoteError('too-large', '消息超过电脑允许的长度，请缩短后重试')
    const parts = text.trim() ? [{ type: 'text', text }] : []
    if (image) {
      if (!link.hostCapabilities().includes('attachments.image')) throw new RemoteError('not-supported', '电脑不支持图片')
      const body = Buffer.from(image.data, 'base64')
      const size = body.length
      if (!size || size > link.limits.body) throw new RemoteError('too-large', '图片超过电脑允许的大小')
      // Retrying a prompt must also replay the same upload id, otherwise
      // the desktop ledger sees a different prompt fingerprint.
      const key = createHash('sha256').update('image:' + requestId).digest('hex')
      const uploadId = [key.slice(0, 8),key.slice(8, 12),'4' + key.slice(13, 16),'8' + key.slice(17, 20),key.slice(20, 32)].join('-')
      const meta = { name: image.name, mediaType: image.mediaType, width: image.width, height: image.height, size }
      const upload = await link.request('attachments.put', { requestId: uploadId, ...meta }, body)
      if (!upload.ok) throw new RemoteError(upload.error?.code ?? 'upload-failed', '图片上传失败')
      this.sessionConnection(link.connectionId)
      parts.push({ type: 'image', attachmentId: upload.result.attachmentId, ...meta })
    }
    const response = await link.request('sessions.prompt', { requestId, sessionId, mode: 'queue', parts })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'prompt-failed', response.error?.message ?? '发送失败')
    return response.result
  }

  modelReasoning(modelId) {
    const model = this.connection?.models?.find(m => m.id === modelId)
    return reasoning(model, this.auth.state.bootstrap)
  }

  sessionModel(sessionId, fallback) {
    const link = this.connection
    const actual = link?.state.sessions[sessionId]?.model
    const picked = link?.selectedModels?.get(sessionId)
    if (picked) {
      if (!actual || actual.id === picked.id || actual.id === picked.previous) return picked
      link.selectedModels.delete(sessionId)
    }
    return actual || fallback
  }

  async selectSessionModel(sessionId, connectionId, modelId, effort) {
    const link = this.sessionConnection(connectionId)
    const model = link.models?.find(m => m.id === modelId)
    if (!connectionId || !model) throw new RemoteError('not-found', '模型不可用')
    if (effort !== undefined && !this.modelReasoning(modelId).levels.includes(effort)) {
      throw new RemoteError('not-supported', '该模型未提供这个思考档位')
    }
    const previous = link.state.sessions[sessionId]?.model?.id
    const result = await link.request('sessions.setModel', { sessionId, modelId, ...(effort ? {effort} : {}) })
    this.sessionConnection(connectionId)
    if (!result.ok) throw new RemoteError(result.error?.code ?? 'model-failed', '切换模型失败')
    // A desktop may report the last-used model until the next prompt.
    link.selectedModels ??= new Map()
    link.selectedModels.set(sessionId, { ...model, previous, effort })
  }

  isFollowing(sessionId) {
    return this.sessionId === sessionId && !!this.connection && Object.values(this.connection.state.subscriptions)
      .some((sub) => sub.method === 'sessions.open' && sub.sessionId === sessionId)
  }

  sessionConnection(connectionId) {
    const link = this.connection
    if (!link?.ready || link.closed || (connectionId && connectionId !== link.connectionId)) {
      throw new RemoteError('not-connected', '远程连接已变化，请重新打开会话')
    }
    return link
  }

  historyScope() {
    const account = this.auth.state.account?.sub ?? this.state.account
    const host = this.connection?.hostId
    if (!account || !host) return undefined
    return createHash('sha256').update(JSON.stringify([this.auth.issuer, account, host])).digest('hex')
  }

  // A page read leaves the current conversation and its live subscription
  // alone. Never use the global selection as the result of a parallel read.
  async readSession(sessionId, options = {}) {
    const link = this.sessionConnection(options.connectionId)
    const live = !options.prefetch && !options.beforeSeq
    if (live) link.owner = { sessionId, lease: options.lease }
    // page closes a desktop view without subscribers. Never start a follow
    // until a page for this session has returned, including older pages.
    const task = (link.reads.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      this.sessionConnection(link.connectionId)
      if (live && (link.owner?.sessionId !== sessionId || link.owner.lease !== options.lease)) {
        throw new RemoteError('superseded', '已切换会话')
      }
      return this.#readSession(link, sessionId, options)
    })
    link.reads.set(sessionId, task)
    try { return await task } finally {
      if (link.reads.get(sessionId) === task) link.reads.delete(sessionId)
    }
  }

  async #readSession(link, sessionId, { prefetch, beforeSeq, lease }) {
    let items, hasMore
    if (beforeSeq || (prefetch && !this.isFollowing(sessionId))) {
      const page = await link.request('sessions.page', { sessionId, beforeSeq: beforeSeq || Number.MAX_SAFE_INTEGER, limit: 30 })
      if (!page.ok) throw new RemoteError(page.error?.code ?? 'page-failed', '无法同步会话')
      items = page.result.items
      hasMore = page.result.hasMore
    } else {
      if (!this.isFollowing(sessionId)) await this.openSession(sessionId, 30, lease)
      items = link.state.items[sessionId] ?? []
      hasMore = link.hasMore
    }
    this.sessionConnection(link.connectionId)
    return { summary: link.state.sessions[sessionId], items: items.map(publicItem), hasMore }
  }

  async #unsubscribe(connection, id, sessionId) {
    const result = await connection.request('unsubscribe', { sub: Number(id) })
    if (!result.ok) { connection.close(); return }
    if (!Object.values(connection.state.subscriptions).some((s) => s.sessionId === sessionId)) {
      delete connection.state.items[sessionId]
    }
  }

  async releaseSession(sessionId, connectionId, lease) {
    const link = this.sessionConnection(connectionId)
    if (link.owner?.sessionId !== sessionId || link.owner.lease !== lease) return
    link.owner = null
    if (this.sessionId === sessionId) this.sessionId = null
    for (const [id, sub] of Object.entries(link.state.subscriptions)) {
      if (sub.method === 'sessions.open' && sub.sessionId === sessionId) await this.#unsubscribe(link, id, sessionId)
    }
  }

  async openSession(sessionId, limit = 30, lease) {
    const connection = this.connection
    if (!connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const owner = connection.owner
    const response = await connection.request('sessions.open', { sessionId, limit })
    this.sessionConnection(connection.connectionId)
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'open-failed', response.error?.message ?? '打开会话失败')
    if (owner !== connection.owner && (connection.owner?.sessionId !== sessionId || connection.owner.lease !== lease)) {
      await this.#unsubscribe(connection, response.result.sub, sessionId)
      throw new RemoteError('superseded', '已切换会话')
    }
    for (const [id, sub] of Object.entries(connection.state.subscriptions)) {
      if (sub.method === 'sessions.open' && Number(id) !== response.result.sub) {
        void this.#unsubscribe(connection, id, sub.sessionId).catch(() => {})
      }
    }
    this.sessionId = sessionId
    connection.hasMore = response.result.hasMore
    this.#emit()
    return response.result
  }

  async answerApproval(id, decision) {
    if (!this.connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const response = await this.connection.request('approvals.answer', { id, decision })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'answer-failed', response.error?.message ?? '处理审批失败')
    return response.result
  }

  async answerQuestion(id, answers) {
    if (!this.connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const response = await this.connection.request('questions.answer', { id, answers })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'answer-failed', response.error?.message ?? '回答提问失败')
    return response.result
  }

  async cancel(sessionId) {
    if (!this.connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const response = await this.connection.request('sessions.cancel', { sessionId })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'cancel-failed', response.error?.message ?? '停止失败')
    return response.result
  }

  /** JSON-serialisable snapshot for the native panel and tools. */
  snapshot({ includeItems = true } = {}) {
    const host = this.host(this.connection?.hostId ?? this.activeHostId ?? '')
    const state = this.connection?.state
    const sessions = state ? Object.values(state.sessions).map((s) => ({ id: s.id, title: s.title ?? '', workspaceId: s.workspaceId ?? '', state: s.state ?? 'idle', updatedAt: s.updatedAt ?? 0, preview: s.preview ?? '', pending: s.pending ?? null }))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 50) : []
    const approvals = state ? Object.values(state.approvals ?? {}).map((a) => ({ id: a.id, sessionId: a.sessionId, title: a.title, category: a.category, toolName: a.toolName, reason: a.reason ?? '', desktopOnly: a.desktopOnly === true, escalation: a.escalation === true })) : []
    const questions = state ? Object.values(state.questions ?? {}).map((q) => ({ id: q.id, sessionId: q.sessionId, items: q.questions })) : []
    return {
      signedIn: this.auth.signedIn,
      hosts: this.state.hosts.map((h) => ({ hostId: h.hostId, name: h.name, online: h.online, trusted: h.trusted === true })),
      workspaces: this.workspaces ?? [],
      activeHostId: this.activeHostId,
      hostName: host?.name ?? '',
      syncing: state?.handshake?.status === 'ready' && !this.connection.sessionsReady,
      connected: !!this.connection?.ready && !this.connection.closed && state?.handshake?.status === 'ready',
      connectionError: this.connection?.fatalError ?? null,
      pairing: this.pairing ? { hostId: this.pairing.hostId, code: this.pairing.code } : null,
      error: this.lastError,
      sessions, approvals, questions,
      capabilities: state?.handshake?.capabilities ?? [],
      selectedHostId: this.selectedHostId,
      sessionId: this.sessionId,
      items: includeItems && state && this.sessionId ? (state.items[this.sessionId] ?? []).map(publicItem) : [],
    }
  }

  dispose() { this.hostGeneration++; this.disconnect(); this.listeners.clear() }
}

export function publicItem(item) {
  const base = { id: item.id, seq: item.seq, kind: item.kind, turnId: item.turnId, time: item.time }
  if (item.kind === 'assistant-message') return { ...base, text: item.text ?? '', streaming: item.streaming === true }
  if (item.kind === 'user-message') return { ...base, requestId: item.requestId, text: (item.parts ?? []).map((p) => p.type === 'text' ? p.text : '[图片] ' + (p.name ?? '')).join('\n') }
  if (item.kind === 'tool-call') return { ...base, callId: item.callId, toolName: item.toolName, title: item.title, status: item.status, ...(item.input ? { input: item.input } : {}), ...(item.output ? { output: item.output } : {}) }
  if (item.kind === 'approval') return { ...base, approvalId: item.approvalId, state: item.state, by: item.by }
  if (item.kind === 'question') return { ...base, questionId: item.questionId, state: item.state }
  if (item.kind === 'notice') return { ...base, level: item.level, text: item.text }
  if (item.kind === 'unknown') return { ...base, label: item.label ?? '' }
  return { ...base, text: '' }
}
