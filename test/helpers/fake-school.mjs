// Local synthetic school service for tests: OIDC discovery, device flow, JWKS,
// userinfo, revocation, ai-bootstrap and an OpenAI-compatible SSE gateway.
import http from 'node:http'
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify, createPublicKey } from 'node:crypto'

const b64u = (value) => Buffer.from(value).toString('base64url')

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function verifyDpop(proof, method, url, accessToken, nonceStore) {
  const parts = String(proof ?? '').split('.')
  if (parts.length !== 3) throw new Error('dpop: bad shape')
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString())
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
  if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256' || !header.jwk) throw new Error('dpop: bad header')
  const key = createPublicKey({ key: header.jwk, format: 'jwk' })
  const ok = cryptoVerify('sha256', Buffer.from(parts[0] + '.' + parts[1]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'))
  if (!ok) throw new Error('dpop: bad signature')
  if (payload.htm !== method) throw new Error('dpop: htm')
  if (payload.htu !== url) throw new Error('dpop: htu ' + payload.htu + ' != ' + url)
  if (Math.abs(payload.iat - Math.floor(Date.now() / 1000)) > 120) throw new Error('dpop: iat')
  if (typeof payload.jti !== 'string' || payload.jti.length < 8) throw new Error('dpop: jti')
  if (nonceStore && nonceStore.jtis.has(payload.jti)) throw new Error('dpop: replayed jti')
  if (nonceStore) nonceStore.jtis.add(payload.jti)
  if (accessToken !== undefined) {
    const expected = createHash('sha256').update(accessToken).digest('base64url')
    if (payload.ath !== expected) throw new Error('dpop: ath')
  }
  return header.jwk
}

export async function createFakeSchool(options = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', use: 'sig', alg: 'RS256' }
  const state = {
    approved: false,
    deviceCode: null,
    accessToken: 'at-1',
    refreshToken: 'rt-1',
    tokenCounter: 0,
    revocations: [],
    requests: [],
    nonce: null,
    nextNonce: false,
  }
  const seenDpopJti = new Set()
  let server
  let base = ''

  const signIdToken = (sub = 'user-1', name = '测试同学', zjhm = 'SA000001') => {
    const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-key' }))
    const now = Math.floor(Date.now() / 1000)
    const payload = b64u(JSON.stringify({ iss: base + '/oidc', aud: 'tokenworks', sub, name, zjhm, exp: now + 3600, iat: now }))
    return header + '.' + payload + '.' + cryptoSign('RSA-SHA256', Buffer.from(header + '.' + payload), privateKey).toString('base64url')
  }

  let gatewayMode = 'text' // 'text' | 'tool' | 'error'

  const handler = async (req, res) => {
    const url = new URL(req.url, base)
    const path = url.pathname
    state.requests.push({ method: req.method, path, search: url.search })
    try {
      if (path === '/oidc/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer: base + '/oidc',
          authorization_endpoint: base + '/oidc/authorize',
          token_endpoint: base + '/oidc/token',
          device_authorization_endpoint: base + '/oidc/device_authorization',
          userinfo_endpoint: base + '/oidc/userinfo',
          jwks_uri: base + '/oidc/jwks',
          revocation_endpoint: base + '/oidc/revoke',
        })
      }
      if (path === '/oidc/jwks') return json(res, 200, { keys: [jwk] })
      if (path === '/oidc/device_authorization' && req.method === 'POST') {
        state.deviceCode = 'device-' + randomBytes(8).toString('hex')
        state.approved = false
        state.denied = false
        return json(res, 200, {
          device_code: state.deviceCode,
          user_code: 'ABCD-EFGH',
          verification_uri: base + '/verify',
          verification_uri_complete: base + '/verify?user_code=ABCD-EFGH',
          expires_in: 600,
          interval: 1,
        })
      }
      if (path === '/oidc/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req))
        try { verifyDpop(req.headers.dpop, req.method, base + path, undefined, { jtis: seenDpopJti }) }
        catch (error) { return json(res, 400, { error: 'invalid_dpop_proof', error_description: error.message }) }
        const grant = form.get('grant_type')
        if (grant === 'urn:ietf:params:oauth:grant-type:device_code') {
          if (!state.approved) return json(res, 400, { error: 'authorization_pending' })
          state.tokenCounter++
          return json(res, 200, {
            access_token: state.accessToken, token_type: 'DPoP', expires_in: 3600,
            refresh_token: state.refreshToken, scope: 'openid profile email offline_access',
            id_token: signIdToken(),
          })
        }
        if (grant === 'refresh_token') {
          if (form.get('refresh_token') !== state.refreshToken) return json(res, 400, { error: 'invalid_grant' })
          state.refreshToken = 'rt-' + randomBytes(8).toString('hex')
          state.accessToken = 'at-' + randomBytes(8).toString('hex')
          return json(res, 200, { access_token: state.accessToken, token_type: 'DPoP', expires_in: 3600, refresh_token: state.refreshToken })
        }
        return json(res, 400, { error: 'unsupported_grant_type' })
      }
      if (path === '/oidc/userinfo') {
        const token = String(req.headers.authorization ?? '').replace(/^DPoP /, '')
        try { verifyDpop(req.headers.dpop, req.method, base + path, token, { jtis: seenDpopJti }) }
        catch (error) { return json(res, 401, { error: 'invalid_dpop_proof', error_description: error.message }) }
        if (token !== state.accessToken) return json(res, 401, { error: 'invalid_token' })
        return json(res, 200, { sub: 'user-1', name: '测试同学', zjhm: 'SA000001' })
      }
      if (path === '/oidc/revoke' && req.method === 'POST') {
        state.revocations.push(await readBody(req))
        return json(res, 200, {})
      }
      if (path === '/ai/api/v1/bootstrap') {
        const token = String(req.headers.authorization ?? '').replace(/^DPoP /, '')
        try { verifyDpop(req.headers.dpop, req.method, base + path, token, { jtis: seenDpopJti }) }
        catch (error) { return json(res, 401, { error: 'invalid_dpop_proof', error_description: error.message }) }
        if (token !== state.accessToken) return json(res, 401, { error: 'invalid_token' })
        if (state.nextNonce) {
          state.nextNonce = false
          res.setHeader('DPoP-Nonce', 'server-nonce-1')
          return json(res, 400, { error: 'use_dpop_nonce' })
        }
        if (state.failBootstrap) return json(res, 503, { error: 'downstream_unavailable', message: 'downstream unavailable' })
        return json(res, 200, {
          inferenceGatewayBaseUrl: base + '/gateway',
          inferenceGatewayApiKey: 'personal-key-123',
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          inferenceModels: [
            { name: 'test-chat', labelOverride: '测试模型', description: 'A synthetic model', capabilities: { tools: true, reasoning: true, vision: false }, reasoningEfforts: { off: null, high: 'high' }, defaultReasoningEffort: 'high', contextWindow: 131072, maxOutputTokens: 8192, isFamilyDefault: true },
            { name: 'second-model', capabilities: { tools: true, reasoning: false, vision: false }, contextWindow: 65536 },
            { name: 'image-only', type: 'image' },
          ],
          imageModels: [],
          remote: {
            relay_url: base + '/relay/',
            credential_issuer: 'https://issuer.example.test',
            credential_jwks_url: 'https://issuer.example.test/jwks',
          },
        })
      }
      if (path === '/gateway/v1/chat/completions' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req))
        state.lastChatHeaders = req.headers
        if (req.headers.authorization !== 'Bearer personal-key-123') return json(res, 401, { error: { message: 'bad key' } })
        if (gatewayMode === 'error') return json(res, 429, { error: { message: 'slow down' } })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n')
        const chat = (delta, finish = null) => send({ choices: [{ index: 0, delta, finish_reason: finish }] })
        send({ choices: [{ index: 0, delta: { reasoning_content: '先想一下。' }, finish_reason: null }] })
        if (gatewayMode === 'tool') {
          chat({ role: 'assistant', content: '我来执行。' })
          chat({ tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }] })
          chat({ tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] })
          chat({}, 'tool_calls')
          send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 10 } } })
        } else {
          chat({ content: '你好，' })
          chat({ content: '世界！' })
          chat({}, 'stop')
          send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
        }
        res.write('data: [DONE]\n\n')
        res.end()
        state.lastChatBody = body
        return
      }
      json(res, 404, { error: 'not_found', path })
    } catch (error) {
      json(res, 500, { error: String(error?.stack ?? error) })
    }
  }

  server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port

  return {
    base, state,
    get issuer() { return base + '/oidc' },
    get bootstrapUrl() { return base + '/ai/api/v1/bootstrap' },
    approve() { state.approved = true },
    deny() { state.denied = true; state.approved = false },
    setGatewayMode(mode) { gatewayMode = mode },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}