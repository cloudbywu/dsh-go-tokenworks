import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { registerSessionSourceRoutes } from '../lib/session-source-routes.js'
import { apply } from '../lib/index.js'
import { createFakeSchool } from './helpers/fake-school.mjs'
import { CompanionConnection, TokenWorksRemote, verifyCredential, deviceIdFor, createIdentity, uncompressedPublicKey, RemoteError } from '../lib/companion.js'
import { remoteData, remoteView, mainView, mainData, mainPhase, stripData } from '../lib/view.js'

const b64u = (b) => Buffer.from(b).toString('base64url')

function credential({ wrongSig = false } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pub = publicKey.export({ format: 'jwk' })
  const kid = 'cred-key-1'
  const header = b64u(JSON.stringify({ alg: 'ES256', typ: 'tw-host+jwt', kid }))
  const claims = { iss: 'https://issuer.example', aud: 'https://relay.example/', sub: 'ustc:acct', hostId: 'host-1', channelKey: b64u(Buffer.alloc(32, 7)), name: '我的电脑', exp: Math.floor(Date.now() / 1000) + 3600, iat: 1 }
  const payload = b64u(JSON.stringify(claims))
  let sig = cryptoSign('sha256', Buffer.from(header + '.' + payload), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  if (wrongSig) { sig = Buffer.from(sig); sig[3] ^= 0xff }
  return { jwt: header + '.' + payload + '.' + b64u(sig), jwks: { keys: [{ ...pub, kid }] }, claims }
}

test('host credential verification accepts a valid ES256 JWT and rejects tampering', async () => {
  const { jwt, jwks, claims } = credential()
  const check = await verifyCredential(jwt, { jwks, issuer: claims.iss, relayUrl: claims.aud, account: claims.sub, hostId: claims.hostId, now: Date.now() })
  assert.equal(check.name, '我的电脑')
  const bad = credential({ wrongSig: true })
  await assert.rejects(() => verifyCredential(bad.jwt, { jwks: bad.jwks, issuer: bad.claims.iss, relayUrl: bad.claims.aud, account: bad.claims.sub, hostId: bad.claims.hostId, now: Date.now() }), RemoteError)
  await assert.rejects(() => verifyCredential(jwt, { jwks, issuer: claims.iss, relayUrl: claims.aud, account: 'other', hostId: claims.hostId, now: Date.now() }), /账号不符/)
  await assert.rejects(() => verifyCredential(jwt, { jwks, issuer: claims.iss, relayUrl: claims.aud, account: claims.sub, hostId: 'host-2', now: Date.now() }), /hostId/)
  await assert.rejects(() => verifyCredential(jwt, { jwks, issuer: claims.iss, relayUrl: claims.aud, account: claims.sub, hostId: claims.hostId, now: Date.now() + 7_200_000 }), /过期/)
})

test('per-host device identity is a P-256 key with a stable 43 character deviceId', () => {
  const jwk = createIdentity()
  assert.equal(uncompressedPublicKey(jwk).length, 65)
  const id = deviceIdFor(jwk)
  assert.equal(id.length, 43)
  assert.equal(id, createHash('sha256').update(uncompressedPublicKey(jwk)).digest('base64url'))
  assert.notEqual(deviceIdFor(createIdentity()), id)
})

test('remote panel data follows host list → host → pairing → connected phases', () => {
  const base = { signedIn: true, hosts: [{ hostId: 'h1', name: '实验室电脑', online: true, trusted: false }], selectedHostId: null, connected: false, pairing: null, error: null, sessions: [], approvals: [], questions: [], items: [], sessionId: null, capabilities: [] }
  let d = remoteData(base, 'zh-CN')
  assert.equal(d.rows[0].title, '实验室电脑')
  assert.equal(d.rows[0].action.id, 'select-host')
  d = remoteData({ ...base, selectedHostId: 'h1' }, 'zh-CN')
  assert.equal(d.actions[0].action, 'begin-enroll')
  d = remoteData({ ...base, selectedHostId: 'h1', pairing: { hostId: 'h1', code: '123456' } }, 'zh-CN')
  assert.equal(d.kv[0].value, '123456')
  d = remoteData({ ...base, connected: true, hostName: '实验室电脑', sessions: [{ id: 's1', title: '论文', state: 'idle', preview: '你好', updatedAt: 1 }], selectedHostId: 'h1' }, 'zh-CN')
  // Sessions are shown in the app's drawer (remote session source), not the panel.
  assert.equal(d.rows.length, 0)
  assert.ok(d.actions.some((a) => a.action === 'disconnect-remote'))
  assert.match(d.detail, /远程会话/)
  d = remoteData({ ...base, connected: true, hostName: '实验室电脑', sessions: [], approvals: [{ id: 'a1', title: '运行命令', toolName: 'shell', reason: '会删除文件', desktopOnly: false }], sessionId: 's1', items: [{ kind: 'assistant-message', text: '完成了' }] }, 'zh-CN')
  assert.equal(d.rows.length, 0)
  assert.equal(d.actions.some((a) => a.action === 'cancel-session'), false)
  assert.equal(remoteView('zh-CN').children.some((c) => c.type === 'form'), false)
  assert.equal(remoteData({ ...base, signedIn: false }, 'zh-CN').headline, '远程电脑')
  assert.doesNotThrow(() => JSON.stringify(remoteView('zh-CN')))
})

test('main panel phases and strip data', () => {
  assert.equal(mainPhase({ signedIn: false }), 'signed-out')
  assert.equal(mainPhase({ signedIn: true, pending: { userCode: 'ABCD' } }), 'pending')
  assert.equal(mainPhase({ signedIn: true, hasBootstrapKey: false }), 'bootstrap-error')
  assert.equal(mainPhase({ signedIn: true, hasBootstrapKey: true }), 'ready')
  const data = mainData({ signedIn: true, hasBootstrapKey: true, account: { name: '测试同学', zjhm: 'SA1' }, bootstrap: { models: [{ id: 'm', label: '模型', isFamilyDefault: true }], defaultModel: 'm' } })
  assert.equal(data.models.length, 1)
  assert.equal(stripData({ signedIn: true, account: { name: '测试同学' } }, 'zh-CN').text, '词元工坊 · 已登录 · 测试同学')
  assert.equal(Array.from(stripData({ signedIn: true, account: { name: '超长名字'.repeat(20) } }, 'zh-CN').text).length <= 24, true)
  for (const phase of ['signed-out', 'pending', 'bootstrap-error', 'ready']) assert.doesNotThrow(() => JSON.stringify(mainView(phase, 'zh-CN')))
})

test('a completed handshake no longer reads from the next frame queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const conn = new CompanionConnection({})
  const frames = []
  const waiting = conn.waitFor(() => frames.shift())
  frames.push('ready')
  for (const wake of conn.waiters) wake()
  assert.equal(await waiting, 'ready')
  frames.push('next')
  t.mock.timers.tick(1000)
  assert.deepEqual(frames, ['next'])
  assert.equal(conn.waiters.size, 0)
})

test('fresh remote login discovers trusted online hosts and both list routes report disconnect', async (t) => {
  const school = await createFakeSchool()
  t.after(() => school.close())
  const panels = {}
  const connected = []
  let source, handler, remote
  const ctx = {
    inject([name], fn) { if (this[name]) fn(this) },
    effect(fn) { const dispose = fn(); if (dispose) t.after(dispose) },
    webServer: { register(route) { handler = route.handler } },
    dshGo: {
      sessionSource(_id, def) { source = def },
      panel(id, def) { panels[id] = def },
      strip() {}, on() {},
    },
  }
  const list = async () => {
    let body
    await handler({ method: 'GET', url: '/dsh-go/v1/session-sources/list?pkg=dsh-go-tokenworks&id=tokenworks' }, {
      writeHead(code) { assert.equal(code, 200) },
      end(data) { body = JSON.parse(data) },
    })
    return body
  }
  t.mock.method(TokenWorksRemote.prototype, 'refreshHosts', async function () {
    remote = this
    this.state.hosts = [
      { hostId: 'offline', online: false, trusted: true },
      { hostId: 'untrusted', online: true, trusted: false },
      { hostId: 'desktop', online: true, trusted: true },
    ]
    return this.state.hosts
  })
  t.mock.method(TokenWorksRemote.prototype, 'connect', async function (id) {
    connected.push(id)
    this.connection = new CompanionConnection({ hostId: id })
    this.connection.ready = true
    this.connection.state.handshake.status = 'ready'
  })
  apply(ctx, {
    dataDir: mkdtempSync(path.join(tmpdir(), 'tw-source-')), iwan: false,
    allowInsecureHttp: true, issuer: school.issuer, bootstrapUrl: school.bootstrapUrl, remoteClientId: 'tokenworks',
  })
  assert.equal(handler, undefined, 'new bridge must own its route family')
  registerSessionSourceRoutes(ctx, source)
  assert.equal((await list()).connected, false)
  const actions = panels['tw-remote'].actions
  await actions['remote-login']().result()
  school.approve()
  for (let n = 0; n < 160 && !connected.length; n++) await delay(50)
  assert.deepEqual(connected, ['desktop'])
  assert.equal((await source.list()).connected, true)
  const historyScope = remote.historyScope()
  assert.match(historyScope, /^[a-f0-9]{64}$/)
  assert.deepEqual(await list(), {
    v: 1, connected: true, workspaces: [], sessions: [],
    connectionId: remote.connection.connectionId, canPrefetch: true, historyScope, maxPromptChars: 100000, syncing: true, loadingWorkspaces: true,
  })
  const link = remote.connection
  const calls = []
  link.request = async (method, params) => {
    calls.push([method, params])
    return { ok: true, result: { items: [{ kind: 'notice', id: 'n', seq: 2, text: 'saved' }], hasMore: true } }
  }
  let page
  await handler({ method: 'GET', url: '/dsh-go/v1/session-sources/open?pkg=dsh-go-tokenworks&id=tokenworks&session=chat&prefetch=1&beforeSeq=10&connectionId=' + link.connectionId }, {
    writeHead(code) { assert.equal(code, 200) },
    end(data) { page = JSON.parse(data) },
  })
  assert.deepEqual(calls, [['sessions.page', { sessionId: 'chat', beforeSeq: 10, limit: 30 }]])
  assert.equal(page.hasMore, true)
  assert.equal(page.items[0].text, 'saved')
  await source.cancel('chat', link.connectionId)
  assert.deepEqual(calls.at(-1), ['sessions.cancel', { sessionId: 'chat' }])
  actions['disconnect-remote']()
  await remote.auth.fetchBootstrap()
  assert.deepEqual(connected, ['desktop'])
  assert.deepEqual(await source.list(), { connected: false, workspaces: [], sessions: [] })
  assert.deepEqual(await list(), { v: 1, connected: false, workspaces: [], sessions: [] })
  await remote.connect('desktop')
  assert.equal(remote.historyScope(), historyScope)
  await assert.rejects(source.prompt('chat', 'draft', link.connectionId), { code: 'not-connected' })
  await remote.connect('other')
  assert.notEqual(remote.historyScope(), historyScope)
})
