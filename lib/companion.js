// TokenWorks companion client: relay ticket → WebSocket → Noise channel →
// trust/enroll or auth → companion-v1 RPC. This is the phone side of
// tokenworks-remote (the desktop bridge plugin) and speaks channel 2.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import * as cp from '../vendor/companion-protocol/index.js'

const require = createRequire(import.meta.url)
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
    this.hostId = options.hostId
    this.channelKey = options.channelKey
    this.relayUrl = options.relayUrl
    this.identity = options.identity
    this.ticket = options.ticket
    this.mode = options.mode
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket
    this.deviceName = options.deviceName ?? 'dsh-go 设备'
    this.appVersion = options.appVersion ?? '0.1.0'
    this.onState = options.onState ?? (() => {})
    this.onPairing = options.onPairing ?? (() => {})
    this.socket = undefined
    this.state = cp.createClientState({ requireHello: true })
    this.pending = new Map()
    this.nextId = 0
    this.channelFrames = []
    this.waiters = []
    this.closed = false
    this.closeCode = undefined
    this.pairingCode = undefined
    this.limits = { header: 64 * 1024, body: 0 }
    this.handshakeHash = undefined
    this.transport = undefined
    this.decoder = undefined
    this.inbox = []
  }

  #wake() { for (const waiter of this.waiters.splice(0)) waiter() }
  #notifyState() { try { this.onState(this) } catch { /* UI must not break the connection */ } }

  waitFor(predicate, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    return new Promise((resolve, reject) => {
      const attempt = () => {
        let value
        try { value = predicate() } catch (error) { reject(error); return }
        if (value !== undefined && value !== null && value !== false) { resolve(value); return }
        if (this.closed) { reject(new RemoteError('connection-closed', '连接已关闭')); return }
        if (Date.now() >= deadline) { reject(new RemoteError('timeout', '等待超时')); return }
        this.waiters.push(attempt)
        setTimeout(attempt, 200).unref?.()
      }
      attempt()
    })
  }

  async #openSocket() {
    const url = relayWsUrl(this.relayUrl, 'v1/device')
    const socket = new this.WebSocketImpl(url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.addEventListener('message', (event) => { this.inbox.push(event.data); this.#wake() })
    socket.addEventListener('close', (event) => {
      this.closed = true
      this.closeCode = event.code
      const error = new RemoteError('connection-closed', '连接已关闭 (' + event.code + ')')
      for (const { reject } of this.pending.values()) reject(error)
      this.pending.clear()
      this.#wake()
    })
    socket.addEventListener('error', () => { this.#wake() })
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new RemoteError('socket-error', '无法连接中继')), { once: true })
    })
  }

  async #nextMessage(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (this.inbox.length) return this.inbox.shift()
      if (this.closed) throw new RemoteError('connection-closed', '连接已关闭 (' + this.closeCode + ')')
      if (Date.now() > deadline) throw new RemoteError('timeout', '等待中继响应超时')
      await new Promise((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 200).unref?.() })
    }
  }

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
      this.closed = true
      try { this.socket.close(1000) } catch { /* ignore */ }
      throw new RemoteError(reply.reason ? 'relay-' + reply.reason : (reply.t ?? 'relay-rejected'), '中继拒绝了连接: ' + (reply.reason ?? reply.t) + (reply.lastSeenAt ? ' (lastSeen ' + reply.lastSeenAt + ')' : ''))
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
    if (frame.t === 'rejected') throw new RemoteError('rejected-' + (frame.reason ?? 'unknown'), '电脑拒绝了连接: ' + (frame.reason ?? 'unknown'))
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
        if (['enroll-pending', 'ready', 'rejected', 'revoked'].includes(json.t)) {
          this.channelFrames.push(json); this.#wake(); continue
        }
        const entry = json.t === 'res' ? this.pending.get(json.id) : undefined
        let decoded
        try {
          decoded = cp.decodePlaintextFrame(frame.header, body, { direction: 'h2c', maxHeaderBytes: this.limits.header,
            ...(json.t === 'res' && entry ? cp.responseOptions(entry.method, { direction: 'h2c', maxAttachmentBytes: 20 * 1024 * 1024 }) : {}) })
        } catch (error) { this.#fail(error); return }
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
    for (const { reject } of this.pending.values()) reject(error instanceof Error ? error : new Error(String(error)))
    this.pending.clear()
    try { this.socket?.close(4400) } catch { /* ignore */ }
    this.closed = true
    this.#wake()
  }

  /** Send a companion request; resolves with the full response frame. */
  request(method, params = {}, body) {
    if (!cp.canUse(this.state, method)) return Promise.reject(new RemoteError('not-supported', '电脑不支持 ' + method))
    const id = ++this.nextId
    const frame = { t: 'req', id, method, params }
    cp.noteSentRequest(this.state, frame)
    let encoded
    try { encoded = cp.encodePlaintextFrame(frame, body ?? new Uint8Array(), { direction: 'c2h', maxAttachmentBytes: 20 * 1024 * 1024 }) } catch (error) { return Promise.reject(error) }
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }))
    this.#sendRaw(JSON.parse(textDecoder.decode(encoded.header)), encoded.body)
    return promise
  }

  hello() {
    return this.request('hello', {
      supportedMajors: [1], minor: 0,
      client: { platform: 'android', appVersion: this.appVersion, deviceName: this.deviceName },
      capabilities: CAPABILITIES, locale: 'zh-CN',
    })
  }

  hostCapabilities() { return this.state.handshake?.capabilities ?? [] }

  close(code = 1000) {
    this.closed = true
    try { this.socket?.close(code) } catch { /* ignore */ }
    this.#wake()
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
    this.appVersion = options.appVersion ?? '0.1.0'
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
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  #emit() { for (const l of this.listeners) { try { l() } catch { /* ignore */ } } }
  #save() { this.store.write('remote', this.state); this.store.write('remote-secrets', this.secrets, true) }

  #remoteConfig() {
    const remote = this.auth.state.bootstrap?.remote
    if (!remote?.relayUrl || !remote?.credentialJwksUrl || !remote?.credentialIssuer) {
      throw new RemoteError('relay-unconfigured', '还没有取得词元远程配置（bootstrap 里没有 remote）')
    }
    return remote
  }

  host(hostId) { return this.state.hosts.find((h) => h.hostId === hostId) }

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
    try {
      const remote = this.#remoteConfig()
      const { ticket, account: ticketAccount } = await this.#ticket({})
      if (ticketAccount) this.state.account = ticketAccount
      const response = await this.fetchImpl(relayHttpUrl(remote.relayUrl, 'v1/hosts'), { headers: { authorization: 'Bearer ' + ticket, accept: 'application/json' } })
      if (!response.ok) throw new RemoteError('hosts-' + response.status, '获取电脑列表失败 (' + response.status + ')')
      const doc = await response.json()
      const jwks = await this.#getJwks(remote.credentialJwksUrl)
      const previous = new Map(this.state.hosts.map((h) => [h.hostId, h]))
      const next = []
      let credentialError = null
      for (const item of doc.hosts ?? []) {
        try {
          const claims = await verifyCredential(item.credential, { jwks, issuer: remote.credentialIssuer, relayUrl: remote.relayUrl,
            account: this.state.account, hostId: item.hostId, now: this.now() })
          const identity = this.secrets.identities[item.hostId]
          const maybeTrusted = !!identity && Array.isArray(item.devices) && item.devices.some((d) => d.deviceId === deviceIdFor(identity))
          const old = previous.get(item.hostId)
          next.push({ hostId: item.hostId, name: claims.name ?? '电脑', online: item.online === true, lastSeenAt: item.lastSeenAt ?? null,
            credential: item.credential, channelKey: claims.channelKey, devices: item.devices ?? [], trusted: old?.trusted === true || maybeTrusted })
        } catch (error) {
          credentialError = { code: error?.code ?? 'bad-credential', message: error?.message ?? String(error) }
        }
      }
      this.state.hosts = next
      this.lastError = credentialError
      this.#save(); this.#emit()
      return next
    } catch (error) {
      this.lastError = { code: error?.code ?? 'remote-error', message: error?.message ?? String(error) }
      this.#emit()
      throw error
    }
  }

  /** Start trusting this phone for a host. Resolves once the computer shows the pairing code. */
  async beginEnroll(hostId) {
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
    const host = this.host(hostId)
    if (!host) throw new RemoteError('not-found', '没有这台电脑')
    const identity = this.secrets.identities[hostId]
    if (!identity) throw new RemoteError('not-trusted', '这台电脑还没有信任本机，请先请求信任')
    const connection = await this.#open(host, 'auth', identity)
    return connection
  }

  channelKeyOf(host) {
    if (host.channelKey) return host.channelKey
    try { return JSON.parse(Buffer.from(host.credential.split('.')[1], 'base64url').toString()).channelKey } catch { return undefined }
  }

  async #open(host, mode, identity, onPairing) {
    const remote = this.#remoteConfig()
    const deviceId = deviceIdFor(identity)
    const { ticket } = await this.#ticket({ hostId: host.hostId, deviceId })
    const connection = new CompanionConnection({
      hostId: host.hostId, channelKey: this.channelKeyOf(host),
      relayUrl: remote.relayUrl, identity, ticket, mode, WebSocketImpl: this.WebSocketImpl,
      deviceName: this.deviceName, appVersion: this.appVersion,
      onState: () => { this.#emit() },
      onPairing: onPairing ?? (() => {}),
    })
    try { this.connection?.close(1000) } catch { /* replace the previous connection */ }
    this.connection = connection
    this.#emit()
    let ready
    try { ready = await connection.open() } catch (error) {
      this.lastError = { code: error?.code ?? 'remote-error', message: error?.message ?? String(error) }
      this.#emit(); throw error
    }
    if (mode === 'enroll' || !host.trusted) { host.trusted = true; this.#save() }
    const hello = await connection.hello()
    if (!hello.ok) { connection.close(); throw new RemoteError(hello.error?.code ?? 'hello-failed', hello.error?.message ?? 'hello 失败') }
    await this.#sync(connection)
    this.connection = connection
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
    try {
      if (caps.includes('workspaces.list')) {
        const wl = await within(connection.request('workspaces.list', {}))
        if (wl.ok && Array.isArray(wl.result?.items)) this.workspaces = wl.result.items.map((w) => ({ id: w.id, title: w.title ?? '', path: w.path ?? '' }))
      }
    } catch { /* ignore */ }
    try { if (caps.includes('sessions.list')) await within(connection.request('sessions.list', { limit: 50 })) } catch { /* ignore */ }
    try { if (caps.includes('approvals')) await within(connection.request('approvals.watch', {})) } catch { /* ignore */ }
    try { if (caps.includes('questions')) await within(connection.request('questions.watch', {})) } catch { /* ignore */ }
    try { if (caps.includes('sessions.list')) await within(connection.request('sessions.watch', {})) } catch { /* ignore */ }
  }

  disconnect() {
    try { this.connection?.close(1000) } catch { /* ignore */ }
    this.connection = null
    this.activeHostId = null
    this.sessionId = null
    this.pairing = null
    this.#emit()
  }

  clearSession() { this.sessionId = null; this.#emit() }

  setError(error) { this.lastError = error ? { code: error.code ?? 'remote-error', message: error.message ?? String(error) } : null; this.#emit() }

  /** Logout: forget all computer trust and identities, as the protocol requires. */
  resetForSignOut() {
    this.disconnect()
    this.state.hosts = []
    this.state.account = null
    this.secrets.identities = {}
    this.#save()
    this.#emit()
  }

  async prompt(sessionId, text) {
    if (!this.connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const response = await this.connection.request('sessions.prompt', { requestId: randomUUID(), sessionId, mode: 'queue', parts: [{ type: 'text', text }] })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'prompt-failed', response.error?.message ?? '发送失败')
    return response.result
  }

  async openSession(sessionId, limit = 30) {
    if (!this.connection) throw new RemoteError('not-connected', '还没有连接电脑')
    const response = await this.connection.request('sessions.open', { sessionId, limit })
    if (!response.ok) throw new RemoteError(response.error?.code ?? 'open-failed', response.error?.message ?? '打开会话失败')
    this.sessionId = sessionId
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
  snapshot() {
    const host = this.host(this.activeHostId ?? '')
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
      connected: !!this.connection?.ready && this.connection?.state?.handshake?.status === 'ready',
      connectionError: this.connection?.fatalError ?? null,
      pairing: this.pairing ? { hostId: this.pairing.hostId, code: this.pairing.code } : null,
      error: this.lastError,
      sessions, approvals, questions,
      capabilities: state?.handshake?.capabilities ?? [],
      selectedHostId: this.selectedHostId,
      sessionId: this.sessionId,
      items: state && this.sessionId ? (state.items[this.sessionId] ?? []).map(publicItem) : [],
    }
  }

  dispose() { this.disconnect(); this.listeners.clear() }
}

export function publicItem(item) {
  const base = { id: item.id, seq: item.seq, kind: item.kind, turnId: item.turnId, time: item.time }
  if (item.kind === 'assistant-message') return { ...base, text: item.text ?? '', streaming: item.streaming === true }
  if (item.kind === 'user-message') return { ...base, text: (item.parts ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\n') }
  if (item.kind === 'tool-call') return { ...base, callId: item.callId, toolName: item.toolName, title: item.title, status: item.status, ...(item.input ? { input: item.input } : {}), ...(item.output ? { output: item.output } : {}) }
  if (item.kind === 'approval') return { ...base, approvalId: item.approvalId, state: item.state, by: item.by }
  if (item.kind === 'question') return { ...base, questionId: item.questionId, state: item.state }
  if (item.kind === 'notice') return { ...base, level: item.level, text: item.text }
  if (item.kind === 'unknown') return { ...base, label: item.label ?? '' }
  return { ...base, text: '' }
}