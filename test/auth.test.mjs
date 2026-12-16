import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFakeSchool } from './helpers/fake-school.mjs'
import { FileStore } from '../lib/store.js'
import { TokenWorksAuth } from '../lib/auth.js'
import { TokenWorksGatewayAdapter } from '../lib/adapter.js'

function tempStore() {
  return new FileStore({ dir: mkdtempSync(path.join(os.tmpdir(), 'tw-auth-')) })
}

async function waitFor(predicate, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting')
}

test('device-code login, DPoP, bootstrap, model catalog, refresh, logout', async (t) => {
  const school = await createFakeSchool()
  t.after(() => school.close())
  const store = tempStore()
  const auth = new TokenWorksAuth({ store, allowInsecureHttp: true, issuer: school.issuer, bootstrapUrl: school.bootstrapUrl })
  t.after(() => auth.dispose())

  const pending = await auth.beginLogin()
  assert.equal(pending.userCode, 'ABCD-EFGH')
  assert.match(pending.verificationUriComplete, /\/verify\?user_code=/)
  assert.equal(auth.signedIn, false)
  assert.equal(auth.snapshot().pending.userCode, 'ABCD-EFGH')

  school.approve()
  await waitFor(() => auth.signedIn)
  await waitFor(() => auth.snapshot().hasBootstrapKey)

  const snap = auth.snapshot()
  assert.equal(snap.account.name, '测试同学')
  assert.equal(snap.account.zjhm, 'SA000001')
  assert.equal(snap.bootstrap.models.length, 2)
  assert.equal(snap.bootstrap.defaultModel, 'test-chat')

  // The personal model key must not reach the stored state or secrets.
  const stateText = readFileSync(path.join(store.dir, 'auth.json'), 'utf8')
  const secretsText = readFileSync(path.join(store.dir, 'secrets.json'), 'utf8')
  assert.equal(stateText.includes('personal-key-123'), false)
  assert.equal(secretsText.includes('personal-key-123'), false)
  assert.ok(JSON.parse(secretsText).refreshToken)

  const adapter = new TokenWorksGatewayAdapter({ auth })
  const models = await adapter.listModels('tokenworks')
  assert.deepEqual(models.map((m) => m.id), ['test-chat', 'second-model'])
  assert.equal(models[0].name, '测试模型')
  const resolved = await adapter.resolveModel('tokenworks', 'test-chat')
  assert.equal(resolved.context.contextWindow, 131072)
  assert.equal(resolved.defaultMaxTokens, 8192)
  assert.deepEqual(resolved.reasoning.efforts.map((e) => e.id), ['off', 'high'])
  assert.equal(resolved.reasoning.defaultEffort, 'high')

  // DPoP nonce challenge is answered once with the server-provided nonce.
  school.state.nextNonce = true
  await auth.fetchBootstrap()
  assert.equal(auth.snapshot().hasBootstrapKey, true)

  const oldRefresh = JSON.parse(readFileSync(path.join(store.dir, 'secrets.json'), 'utf8')).refreshToken
  await auth.refreshAccessToken(true)
  const newRefresh = JSON.parse(readFileSync(path.join(store.dir, 'secrets.json'), 'utf8')).refreshToken
  assert.notEqual(oldRefresh, newRefresh)

  await auth.logout()
  assert.equal(auth.signedIn, false)
  assert.equal(auth.snapshot().bootstrap, null)
  assert.ok(school.state.revocations.length > 0)
  const after = readFileSync(path.join(store.dir, 'secrets.json'), 'utf8')
  assert.equal(after.includes('refreshToken'), false)
})

test('invalid_grant clears the local session as expired', async (t) => {
  const school = await createFakeSchool()
  t.after(() => school.close())
  const store = tempStore()
  const auth = new TokenWorksAuth({ store, allowInsecureHttp: true, issuer: school.issuer, bootstrapUrl: school.bootstrapUrl })
  t.after(() => auth.dispose())
  await auth.beginLogin()
  school.approve()
  await waitFor(() => auth.signedIn)
  // Another client rotated the refresh token: ours is now invalid.
  school.state.refreshToken = 'rt-someone-else'
  await assert.rejects(() => auth.refreshAccessToken(true), /登录已过期/)
  assert.equal(auth.signedIn, false)
})

test('bootstrap failure after login keeps the account but records the error', async (t) => {
  const school = await createFakeSchool()
  t.after(() => school.close())
  school.state.failBootstrap = true
  const store = tempStore()
  const auth = new TokenWorksAuth({ store, allowInsecureHttp: true, issuer: school.issuer, bootstrapUrl: school.bootstrapUrl })
  t.after(() => auth.dispose())
  await auth.beginLogin()
  school.approve()
  await waitFor(() => auth.signedIn)
  await waitFor(() => auth.snapshot().lastBootstrapError)
  assert.equal(auth.snapshot().hasBootstrapKey, false)
  assert.ok(auth.snapshot().lastBootstrapError.message)
  school.state.failBootstrap = false
  await auth.fetchBootstrap()
  assert.equal(auth.snapshot().hasBootstrapKey, true)
})
