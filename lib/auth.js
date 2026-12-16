// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// TokenWorks school-account login for dsh-go.
// Flow: RFC 8628 device authorization (no callback URL needed), PKCE-free public
// client, DPoP-bound tokens (RFC 9449), rotating refresh tokens, bootstrap fetch.
// The gateway personal key is kept in memory only; never written to disk.
import { createPublicKey, verify as cryptoVerify, timingSafeEqual } from 'node:crypto'
import { createDpopKey, createDpopProof, dpopHtu } from './dpop.js'
import { parseBootstrap, requireSecureUrl } from './bootstrap.js'

export class AuthError extends Error {
  constructor(code, message) {
    super(message || code)
    this.name = 'AuthError'
    this.code = code
  }
}

export const DEFAULT_ISSUER = 'https://id.ustc.edu.cn/oidc'
export const DEFAULT_BOOTSTRAP_URL = 'https://id.ustc.edu.cn/ai/api/v1/bootstrap'
// TokenWorks desktop client (its signed school config / the same gateway models).
export const DEFAULT_CLIENT_ID = 'tokenworks'
export const DEFAULT_SCOPE = 'openid profile email offline_access'
// The desktop client does not send a resource parameter.
export const DEFAULT_RESOURCE = ''
const REFRESH_WINDOW_MS = 5 * 60 * 1000
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

const EMPTY_SESSION = {
  account: null,
  pending: null,
  bootstrap: null,
  tokenType: null,
  accessExpiresAt: 0,
  lastBootstrapError: null,
}

function b64json(part) {
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) } catch { return null }
}

function safeEqual(a, b) {
  const aa = Buffer.from(String(a)), bb = Buffer.from(String(b))
  return aa.length === bb.length && timingSafeEqual(aa, bb)
}

/** Verify an RS256 ID token with the discovery JWKS and check its claims. */
export function verifyIdToken(idToken, { jwks, issuer, clientId, now }) {
  const parts = typeof idToken === 'string' ? idToken.split('.') : []
  if (parts.length !== 3) throw new AuthError('id_token_invalid', '身份令牌格式无效')
  const header = b64json(parts[0])
  const claims = b64json(parts[1])
  if (!header || !claims) throw new AuthError('id_token_invalid', '身份令牌无法解析')
  if (header.alg !== 'RS256') throw new AuthError('id_token_invalid', '身份令牌签名算法不受支持')
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : []
  const candidates = keys.filter(k => k && (k.kid === header.kid || (!header.kid && k.use === 'sig')))
  if (candidates.length === 0) throw new AuthError('id_token_invalid', '找不到身份令牌的签名公钥')
  let ok = false
  for (const jwk of candidates) {
    try {
      const key = createPublicKey({ key: jwk, format: 'jwk' })
      ok = cryptoVerify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'))
      if (ok) break
    } catch { /* try the next key */ }
  }
  if (!ok) throw new AuthError('id_token_invalid', '身份令牌签名校验失败')
  if (claims.iss !== issuer) throw new AuthError('id_token_invalid', '身份令牌签发者不符')
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!aud.includes(clientId)) throw new AuthError('id_token_invalid', '身份令牌受众不符')
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw new AuthError('id_token_invalid', '身份令牌已过期')
  if (typeof claims.sub !== 'string' || !claims.sub) throw new AuthError('id_token_invalid', '身份令牌缺少 sub')
  return claims
}

export class TokenWorksAuth {
  /**
   * @param {object} options
   * @param {import('./store.js').FileStore} options.store
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor(options) {
    this.store = options.store
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.issuer = (options.issuer ?? DEFAULT_ISSUER).replace(/\/+$/, '')
    this.bootstrapUrl = options.bootstrapUrl ?? DEFAULT_BOOTSTRAP_URL
    this.clientId = options.clientId ?? DEFAULT_CLIENT_ID
    this.scope = options.scope ?? DEFAULT_SCOPE
    this.resource = options.resource ?? DEFAULT_RESOURCE
    this.allowInsecureHttp = options.allowInsecureHttp === true
    this.lifetime = new AbortController()
    requireSecureUrl(this.issuer, this.allowInsecureHttp)
    requireSecureUrl(this.bootstrapUrl, this.allowInsecureHttp)
    this.discoveryCache = null
    this.listeners = new Set()
    this.clockSkewMs = 0
    this.dpopNonce = undefined
    this.accessToken = undefined
    this.accessExpiresAt = 0
    this.tokenType = 'DPoP'
    this.bootstrapConfig = null // holds the in-memory personal model key
    this.refreshFlight = null
    this.pollTimer = null
    this.pollGeneration = 0
    this.state = { ...EMPTY_SESSION, ...(this.store.read('auth') ?? {}) }
    this.secrets = this.store.read('secrets') ?? {}
  }

  #retire() {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.refreshFlight = null
    this.bootstrapFlight = null
    this.pollGeneration++
    clearTimeout(this.pollTimer)
    this.pollTimer = null
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  #emit(type, detail) {
    for (const listener of this.listeners) {
      try { listener({ type, ...detail }) } catch { /* UI listeners must not break the auth flow */ }
    }
  }
  #save() {
    this.store.write('auth', this.state)
    this.store.write('secrets', this.secrets, true)
  }
  #setState(patch, type = 'change') {
    this.state = { ...this.state, ...patch }
    this.#save()
    this.#emit(type)
  }
  #setSecrets(patch) {
    this.secrets = { ...this.secrets, ...patch }
    this.store.write('secrets', this.secrets, true)
  }

  get signedIn() { return !!this.state.account && !!this.secrets.refreshToken }
  get account() { return this.state.account }
  get pending() { return this.state.pending }

  /** A snapshot for UI (never includes tokens or the model key). */
  snapshot() {
    return {
      signedIn: this.signedIn,
      account: this.state.account,
      pending: this.state.pending,
      bootstrap: this.state.bootstrap,
      hasBootstrapKey: !!this.bootstrapConfig?.apiKey,
      lastBootstrapError: this.state.lastBootstrapError ?? null,
      accessExpiresAt: this.state.accessExpiresAt ?? 0,
    }
  }

  async #getDiscovery(force = false) {
    if (this.discoveryCache && !force) return this.discoveryCache
    const url = this.issuer + '/.well-known/openid-configuration'
    let response
    try {
      response = await this.fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
    } catch {
      throw new AuthError('network', '网络不通，请检查网络后再试。')
    }
    if (!response.ok) throw new AuthError('discovery_failed', '登录服务发现文档读取失败 (' + response.status + ')')
    const doc = await response.json().catch(() => null)
    if (!doc || typeof doc.device_authorization_endpoint !== 'string' || typeof doc.token_endpoint !== 'string') {
      throw new AuthError('device_flow_unsupported', '学校登录服务未提供设备码登录接口')
    }
    if (doc.issuer && doc.issuer.replace(/\/+$/, '') !== this.issuer) throw new AuthError('issuer_mismatch', '登录服务签发者不符')
    for (const field of ['device_authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri', 'revocation_endpoint']) {
      if (doc[field]) requireSecureUrl(doc[field], this.allowInsecureHttp)
    }
    this.discoveryCache = doc
    return doc
  }

  #dpopHeaders(url, method, { accessToken, extra } = {}) {
    const jwk = this.secrets.dpopJwk
    if (!jwk) throw new AuthError('no_dpop_key', '登录密钥缺失，请重新开始登录')
    const proof = createDpopProof({
      jwk, htm: method, htu: dpopHtu(url), accessToken,
      nonce: this.dpopNonce, now: this.now() + this.clockSkewMs,
    })
    return { ...(extra ?? {}), DPoP: proof }
  }

  /**
   * Send one request carrying a fresh DPoP proof. Handles the two sanctioned
   * one-shot retries (use_dpop_nonce, clock skew with a Date header) before the
   * request has any side effect.
   */
  async #dpopSend(url, { method = 'GET', headers = {}, body, accessToken } = {}) {
    const { signal } = this.lifetime
    for (let attempt = 0; attempt < 3; attempt++) {
      const requestHeaders = this.#dpopHeaders(url, method, { accessToken, extra: headers })
      let response
      try {
        response = await this.fetchImpl(url, { method, headers: requestHeaders, body, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) })
      } catch (error) {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new AuthError('network', '网络超时，请稍后再试。')
        throw new AuthError('network', '网络不通，请检查网络后再试。')
      }
      if (response.status !== 400 && response.status !== 401) return response
      let payload = null
      try { payload = await response.clone().json() } catch { /* not a DPoP error; let the caller decide */ }
      signal.throwIfAborted()
      const error = payload?.error
      if (error === 'use_dpop_nonce') {
        const nonce = response.headers.get('dpop-nonce')
        if (nonce && attempt < 2) { this.dpopNonce = nonce; continue }
      }
      if (error === 'invalid_dpop_proof' && attempt === 0) {
        const date = Date.parse(response.headers.get('date') ?? '')
        if (Number.isFinite(date) && Math.abs(date - this.now()) > 30000) { this.clockSkewMs += date - this.now(); continue }
      }
      return response
    }
    throw new AuthError('dpop_retry_exhausted', '登录证明被拒绝')
  }

  // ------------------------------------------------------------------ device login

  async beginLogin() {
    if (this.signedIn) throw new AuthError('already_signed_in', '已经登录，请先退出登录')
    this.cancelLogin()
    const { signal } = this.lifetime
    const discovery = await this.#getDiscovery()
    signal.throwIfAborted()
    if (!this.secrets.dpopJwk) this.#setSecrets({ dpopJwk: createDpopKey() })
    this.dpopNonce = undefined
    const body = new URLSearchParams({ client_id: this.clientId, scope: this.scope })
    if (this.resource) body.set('resource', this.resource)
    let response
    try {
      response = await this.fetchImpl(discovery.device_authorization_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      })
    } catch { throw new AuthError('network', '网络不通，请检查网络后再试。') }
    const doc = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (!response.ok || !doc?.device_code || !doc?.user_code) {
      throw new AuthError(doc?.error ?? 'device_authorization_failed', doc?.error_description ?? '无法开始登录 (' + response.status + ')')
    }
    const now = this.now()
    const pending = {
      deviceCode: doc.device_code,
      userCode: doc.user_code,
      verificationUri: doc.verification_uri ?? '',
      verificationUriComplete: doc.verification_uri_complete ?? doc.verification_uri ?? '',
      expiresAt: now + (Number.isFinite(doc.expires_in) ? doc.expires_in : 600) * 1000,
      intervalSeconds: Number.isFinite(doc.interval) && doc.interval >= 1 ? doc.interval : 5,
    }
    this.#setState({ pending, lastBootstrapError: null }, 'login-started')
    this.#startPolling(pending)
    return pending
  }

  cancelLogin() {
    if (this.signedIn) return
    this.#retire()
    if (this.state.pending) this.#setState({ pending: null }, 'login-cancelled')
  }

  #startPolling(pending) {
    const signal = this.lifetime.signal
    const generation = ++this.pollGeneration
    let interval = Math.max(1, pending.intervalSeconds) * 1000
    const tick = async () => {
      this.pollTimer = null
      if (generation !== this.pollGeneration) return
      if (!this.state.pending && this.state.account === null) return // cancelled
      if (this.now() > pending.expiresAt) {
        this.#setState({ pending: null, lastBootstrapError: null }, 'login-expired')
        this.#emit('login-failed', { error: { code: 'expired', message: '验证码已过期，请重新登录。' } })
        return
      }
      let outcome
      try {
        outcome = await this.#pollOnce(pending, signal)
      } catch (error) {
        if (generation !== this.pollGeneration) return
        this.#setState({ pending: null }, 'login-failed')
        this.#emit('login-failed', { error: { code: error?.code ?? 'login_failed', message: error?.message ?? '登录失败' } })
        return
      }
      if (generation !== this.pollGeneration) return
      if (outcome === 'slow_down') interval += 5000
      if (outcome === 'pending' || outcome === 'slow_down') {
        this.pollTimer = setTimeout(tick, interval)
        this.pollTimer.unref?.()
      }
    }
    this.pollTimer = setTimeout(tick, Math.min(interval, 3000))
    this.pollTimer.unref?.()
  }

  async #pollOnce(pending, signal) {
    const discovery = await this.#getDiscovery()
    signal.throwIfAborted()
    const body = new URLSearchParams({ grant_type: DEVICE_GRANT, device_code: pending.deviceCode, client_id: this.clientId }).toString()
    const response = await this.#dpopSend(discovery.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body,
    })
    const doc = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (response.ok) { await this.#acceptTokens(doc, signal); return 'done' }
    switch (doc?.error) {
      case 'authorization_pending': return 'pending'
      case 'slow_down': return 'slow_down'
      case 'access_denied':
        this.#setState({ pending: null }, 'login-failed')
        this.#emit('login-failed', { error: { code: 'access_denied', message: '登录没有完成。' } })
        return 'done'
      case 'expired_token':
        this.#setState({ pending: null }, 'login-failed')
        this.#emit('login-failed', { error: { code: 'expired_token', message: '验证码已过期，请重新登录。' } })
        return 'done'
      default:
        throw new AuthError(doc?.error ?? 'token_failed', doc?.error_description ?? ('登录服务返回 ' + response.status))
    }
  }

  async #acceptTokens(doc, signal) {
    if (!doc || typeof doc.access_token !== 'string' || typeof doc.refresh_token !== 'string') {
      throw new AuthError('token_invalid', '登录服务没有返回有效令牌')
    }
    if (typeof doc.token_type === 'string' && doc.token_type.toLowerCase() !== 'dpop' && doc.token_type.toLowerCase() !== 'bearer') {
      throw new AuthError('token_invalid', '登录服务返回了未知的令牌类型')
    }
    let claims = null
    if (typeof doc.id_token === 'string' && doc.id_token) {
      try {
        const discovery = await this.#getDiscovery()
        const jwksResponse = await this.fetchImpl(discovery.jwks_uri, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
        const jwks = await jwksResponse.json()
        claims = verifyIdToken(doc.id_token, { jwks, issuer: this.issuer, clientId: this.clientId, now: this.now() })
      } catch (error) {
        if (error instanceof AuthError) throw error
        throw new AuthError('id_token_invalid', '身份令牌校验失败')
      }
    }
    signal.throwIfAborted()
    if (!claims) {
      // Some deployments omit an ID token for the device grant; userinfo
      // identifies the same account.
      const info = await this.#userinfo(doc.access_token).catch(() => null)
      if (!info?.sub) throw new AuthError('token_invalid', '登录服务没有返回可识别的身份信息')
      claims = { sub: info.sub, name: info.name ?? '', zjhm: info.zjhm ?? '' }
    }
    signal.throwIfAborted()
    let account = { sub: claims.sub, name: claims.name ?? '', zjhm: claims.zjhm ?? '' }
    let userInfo
    try { userInfo = await this.#userinfo(doc.access_token) } catch { /* verified ID token is sufficient */ }
    signal.throwIfAborted()
    if (userInfo?.sub && userInfo.sub !== account.sub) throw new AuthError('identity_mismatch', '登录身份不一致')
    account = { ...account, ...userInfo }
    this.accessToken = doc.access_token
    this.tokenType = (doc.token_type ?? 'DPoP').toLowerCase() === 'bearer' ? 'Bearer' : 'DPoP'
    this.accessExpiresAt = this.now() + (Number.isFinite(doc.expires_in) ? doc.expires_in : 3600) * 1000
    this.secrets.refreshToken = doc.refresh_token
    this.#setState({ account, pending: null, tokenType: this.tokenType, accessExpiresAt: this.accessExpiresAt, lastBootstrapError: null }, 'signed-in')
    signal.throwIfAborted()
    try { await this.fetchBootstrap() } catch { /* stored in lastBootstrapError; UI shows the reason */ }
  }

  async #userinfo(accessToken) {
    const discovery = await this.#getDiscovery()
    if (!discovery.userinfo_endpoint) return {}
    const response = await this.#dpopSend(discovery.userinfo_endpoint, {
      method: 'GET', headers: { accept: 'application/json' }, accessToken,
    })
    if (!response.ok) return {}
    const doc = await response.json().catch(() => null)
    if (!doc || typeof doc.sub !== 'string') return {}
    return {
      sub: doc.sub,
      ...(typeof doc.name === 'string' ? { name: doc.name } : {}),
      ...(typeof doc.zjhm === 'string' ? { zjhm: doc.zjhm } : {}),
    }
  }

  // ------------------------------------------------------------------ refresh / bootstrap

  async refreshAccessToken(force = false) {
    if (!force && this.accessToken && this.accessExpiresAt - this.now() > REFRESH_WINDOW_MS) return this.accessToken
    if (this.refreshFlight) return this.refreshFlight
    const refreshToken = this.secrets.refreshToken
    if (!refreshToken) throw new AuthError('not_signed_in', '还没有登录词元工坊')
    const flight = this.#doRefresh(refreshToken).finally(() => {
      if (this.refreshFlight === flight) this.refreshFlight = null
    })
    this.refreshFlight = flight
    return this.refreshFlight
  }

  async #doRefresh(refreshToken) {
    const { signal } = this.lifetime
    const discovery = await this.#getDiscovery()
    signal.throwIfAborted()
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: this.clientId }).toString()
    const response = await this.#dpopSend(discovery.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body,
    })
    const doc = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (response.ok && doc?.access_token) {
      if (typeof doc.refresh_token === 'string') this.#setSecrets({ refreshToken: doc.refresh_token })
      this.accessToken = doc.access_token
      this.tokenType = (doc.token_type ?? 'DPoP').toLowerCase() === 'bearer' ? 'Bearer' : 'DPoP'
      this.accessExpiresAt = this.now() + (Number.isFinite(doc.expires_in) ? doc.expires_in : 3600) * 1000
      this.#setState({ tokenType: this.tokenType, accessExpiresAt: this.accessExpiresAt }, 'tokens-refreshed')
      return doc.access_token
    }
    if (doc?.error === 'invalid_grant') {
      this.#clearSession('login_expired')
      throw new AuthError('login_expired', '登录已过期，请重新登录。')
    }
    throw new AuthError(doc?.error ?? 'refresh_failed', doc?.error_description ?? ('刷新登录失败 (' + response.status + ')'))
  }

  /** Send an authenticated request (Authorization: DPoP + DPoP proof). */
  async authorizedFetch(url, init = {}) {
    requireSecureUrl(url, this.allowInsecureHttp)
    const { signal } = this.lifetime
    if (!this.accessToken) await this.refreshAccessToken()
    signal.throwIfAborted()
    if (this.accessExpiresAt - this.now() <= REFRESH_WINDOW_MS) await this.refreshAccessToken(true)
    signal.throwIfAborted()
    const token = this.accessToken
    const send = () => this.authorizedSend(url, init, token)
    let response = await send()
    signal.throwIfAborted()
    if (response.status === 401) {
      await this.refreshAccessToken(true)
      signal.throwIfAborted()
      response = await this.authorizedSend(url, init, this.accessToken)
    }
    return response
  }

  async authorizedSend(url, init, token) {
    const { signal } = this.lifetime
    const method = (init.method ?? 'GET').toUpperCase()
    for (let attempt = 0; attempt < 3; attempt++) {
      const headers = { ...(init.headers ?? {}) }
      if (token && this.tokenType === 'DPoP') {
        const proof = createDpopProof({
          jwk: this.secrets.dpopJwk, htm: method, htu: dpopHtu(url), accessToken: token,
          nonce: this.dpopNonce, now: this.now() + this.clockSkewMs,
        })
        headers.Authorization = 'DPoP ' + token
        headers.DPoP = proof
      } else if (token) {
        headers.Authorization = 'Bearer ' + token
      }
      // authorizedFetch is used for bootstrap and relay ticket calls: same-origin checks
      // are the caller's responsibility (all call sites use the fixed school endpoints).
      const response = await this.fetchImpl(url, { ...init, method, headers, signal: AbortSignal.any([signal, init.signal ?? AbortSignal.timeout(30000)]) })
      if (response.status === 400) {
        let payload = null
        try { payload = await response.clone().json() } catch { /* not JSON */ }
        signal.throwIfAborted()
        if (payload?.error === 'use_dpop_nonce' && response.headers.get('dpop-nonce') && attempt < 2) {
          this.dpopNonce = response.headers.get('dpop-nonce')
          continue
        }
        if (payload?.error === 'invalid_dpop_proof' && attempt === 0) {
          const date = Date.parse(response.headers.get('date') ?? '')
          if (Number.isFinite(date) && Math.abs(date - this.now()) > 30000) { this.clockSkewMs += date - this.now(); continue }
        }
      }
      return response
    }
    throw new AuthError('dpop_retry_exhausted', '登录证明被拒绝')
  }

  needsBootstrapRefresh() {
    if (!this.signedIn) return false
    const bootstrap = this.state.bootstrap
    if (!bootstrap || !this.bootstrapConfig?.apiKey) return true
    return bootstrap.expiresAt && bootstrap.expiresAt * 1000 - this.now() < 120000
  }

  async fetchBootstrap() {
    const { signal } = this.lifetime
    if (!this.accessToken) await this.refreshAccessToken()
    signal.throwIfAborted()
    let response
    try {
      response = await this.authorizedFetch(this.bootstrapUrl, { method: 'GET', headers: { accept: 'application/json' } })
    } catch (error) {
      signal.throwIfAborted()
      this.#setState({ lastBootstrapError: { code: 'network', message: error?.message ?? '网络不通' } })
      throw error
    }
    const doc = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (!response.ok) {
      const error = { code: doc?.error ?? 'bootstrap_' + response.status, message: doc?.message ?? doc?.error_description ?? ('取配置失败 (' + response.status + ')') }
      this.#setState({ lastBootstrapError: error })
      throw new AuthError(error.code, error.message)
    }
    let parsed
    try { parsed = parseBootstrap(doc, this) } catch (error) {
      this.#setState({ lastBootstrapError: { code: error.code ?? 'bootstrap_invalid', message: error.message } })
      throw error
    }
    this.bootstrapConfig = parsed
    const { apiKey: _apiKey, ...safe } = parsed
    this.#setState({
      bootstrap: { ...safe, fetchedAt: this.now(), expiresAt: parsed.expiresAt || 0 },
      lastBootstrapError: null,
    }, 'bootstrap-updated')
    return parsed
  }

  /** Refresh an about-to-expire bootstrap snapshot; at most once a second. */
  async ensureBootstrap() {
    if (!this.signedIn) return null
    if (!this.needsBootstrapRefresh()) return this.bootstrapConfig
    if (this.bootstrapFlight) return this.bootstrapFlight
    const last = this.state.bootstrap?.fetchedAt ?? 0
    if (this.now() - last < 5000) return this.bootstrapConfig
    const { signal } = this.lifetime
    const flight = this.fetchBootstrap().finally(() => {
      if (this.bootstrapFlight === flight) this.bootstrapFlight = null
    })
    this.bootstrapFlight = flight
    try { return await flight } catch { return signal.aborted ? null : this.bootstrapConfig }
  }

  #clearSession(reason) {
    this.#retire()
    this.dpopNonce = undefined
    this.accessToken = undefined
    this.accessExpiresAt = 0
    this.bootstrapConfig = null
    this.state = { ...EMPTY_SESSION }
    this.secrets = {}
    this.#save()
    this.#emit('signed-out', { reason })
  }

  async logout(request = {}) {
    // Invalidate locally before network I/O. Revocation must never revive or
    // erase a later login, even if a nonce challenge arrives late.
    const { refreshToken, dpopJwk } = this.secrets
    let nonce = this.dpopNonce
    this.#clearSession(request.reason ?? 'logout')
    if (!refreshToken || request.localOnly) return { revoked: false, localOnly: true }
    try {
      const url = (await this.#getDiscovery()).revocation_endpoint
      if (url && dpopJwk) {
        const body = new URLSearchParams({ token: refreshToken, client_id: this.clientId, token_type_hint: 'refresh_token' }).toString()
        for (let i = 0; i < 2; i++) {
          const proof = createDpopProof({ jwk: dpopJwk, htm: 'POST', htu: dpopHtu(url), nonce, now: this.now() + this.clockSkewMs })
          const response = await this.fetchImpl(url, {
            method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', DPoP: proof },
            body, signal: AbortSignal.timeout(10000),
          })
          if (response.ok) return { revoked: true }
          nonce = response.headers.get('dpop-nonce')
          if (!nonce || ![400, 401].includes(response.status)) break
        }
      }
    } catch { /* Local sign-out has already completed. */ }
    return { revoked: false }
  }

  /** Rehydrate after a restart: resume login polling, refresh tokens, refetch bootstrap. */
  async resume() {
    const { signal } = this.lifetime
    const pending = this.state.pending
    if (pending && this.now() < pending.expiresAt) this.#startPolling(pending)
    else if (pending) this.#setState({ pending: null })
    if (!this.secrets.refreshToken) return this.snapshot()
    try {
      await this.refreshAccessToken(true)
      signal.throwIfAborted()
      await this.fetchBootstrap()
    } catch (error) {
      if (!signal.aborted && error?.code !== 'login_expired') this.#emit('auth-error', { error: { code: error?.code ?? 'auth_error', message: error?.message ?? '登录状态恢复失败' } })
    }
    return this.snapshot()
  }

  dispose() {
    this.#retire()
    this.listeners.clear()
  }
}