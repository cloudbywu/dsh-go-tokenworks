// Full companion round trip against the real relay + the real tokenworks-remote
// desktop bridge (fake DSH), using the harness from the TokenWorks repo.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

process.env.TOKENWORKS_MOBILE = process.env.TOKENWORKS_MOBILE || 'D:/files/tokenworks-mobile'
const harnessModule = await import('file:///D:/files/tokenworks/edition/plugins/tokenworks-remote/test/helpers/harness.mjs')
const startHarness = harnessModule.startHarness
const waitFor = harnessModule.waitFor
import { FileStore } from '../lib/store.js'
import { TokenWorksRemote, deviceIdFor } from '../lib/companion.js'

function devAuth(harness) {
  const bootstrapUrl = harness.issuerBase + 'bootstrap'
  const auth = {
    bootstrapUrl,
    signedIn: true,
    state: { bootstrap: null },
    async authorizedFetch(url, init = {}) {
      return fetch(url, { ...init, headers: { ...(init.headers ?? {}), authorization: 'Bearer local-debug-oidc-access' } })
    },
  }
  return auth
}

test('companion client: hosts → enroll → ready → hello → prompt → approval', { timeout: 120000 }, async (t) => {
  const harness = await startHarness({ stepMs: 40 })
  t.after(() => harness.close())
  const auth = devAuth(harness)
  const bootstrap = await (await auth.authorizedFetch(auth.bootstrapUrl)).json()
  auth.state.bootstrap = { remote: {
    relayUrl: bootstrap.remote.relay_url,
    credentialIssuer: bootstrap.remote.credential_issuer,
    credentialJwksUrl: bootstrap.remote.credential_jwks_url,
  } }

  const store = new FileStore({ dir: mkdtempSync(path.join(tmpdir(), 'tw-companion-e2e-')) })
  const remote = new TokenWorksRemote({ auth, store, deviceName: 'dsh-go 测试机' })
  t.after(() => remote.dispose())

  const hosts = await remote.refreshHosts()
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].online, true)
  assert.equal(hosts[0].trusted, false)
  const hostId = hosts[0].hostId

  // Enroll: our client should show a pairing code once the desktop raises its dialog.
  const enrollPromise = remote.beginEnroll(hostId)
  await waitFor(() => harness.remote.enrollmentRequest(), 15000)
  const { code } = await enrollPromise
  assert.match(code, /^\d{6}$/)
  assert.equal(remote.snapshot().pairing.code, code)

  const identity = remote.secrets.identities[hostId]
  await harness.remote.decideEnrollment(deviceIdFor(identity), true)
  await waitFor(() => remote.snapshot().connected, 30000)

  const snap1 = remote.snapshot()
  assert.equal(snap1.connected, true)
  assert.equal(snap1.hostName.length > 0, true)
  assert.ok(snap1.capabilities.includes('sessions.prompt'))

  // Create a session with an approval step.
  const workspaces = await remote.connection.request('workspaces.list', {})
  assert.ok(workspaces.ok, JSON.stringify(workspaces.error))
  const workspaceId = workspaces.result.items[0]?.id
  assert.ok(workspaceId)
  const created = await remote.connection.request('sessions.create', { requestId: randomUUID(), workspaceId, parts: [{ type: 'text', text: 'STEPS:0 APPROVAL' }] })
  assert.ok(created.ok, JSON.stringify(created.error))
  const sessionId = created.result.sessionId
  await waitFor(() => (remote.snapshot().approvals ?? []).length > 0, 20000)
  const approval = remote.snapshot().approvals[0]
  assert.equal(approval.category, 'command')

  await remote.openSession(sessionId)
  assert.ok(remote.snapshot().items.some((item) => item.kind === 'user-message'))

  const answered = await remote.answerApproval(approval.id, 'reject')
  assert.equal(answered.outcome, 'rejected')
  await waitFor(() => remote.snapshot().approvals.length === 0, 20000)

  // Reconnect with the saved identity (auth path, no enrollment dialog).
  remote.disconnect()
  await remote.connect(hostId)
  assert.equal(remote.snapshot().connected, true)

  await remote.prompt(sessionId, 'hello from dsh-go')
  await waitFor(() => remote.snapshot().sessions.some((s) => s.id === sessionId), 10000)
})

test('companion client rejects a tampered host credential from the relay', async (t) => {
  const harness = await startHarness({ stepMs: 40 })
  t.after(() => harness.close())
  const auth = devAuth(harness)
  const bootstrap = await (await auth.authorizedFetch(auth.bootstrapUrl)).json()
  auth.state.bootstrap = { remote: { relayUrl: bootstrap.remote.relay_url, credentialIssuer: bootstrap.remote.credential_issuer, credentialJwksUrl: bootstrap.remote.credential_jwks_url } }
  const store = new FileStore({ dir: mkdtempSync(path.join(tmpdir(), 'tw-companion-e2e-')) })
  const remote = new TokenWorksRemote({ auth, store })
  t.after(() => remote.dispose())
  const hosts = await remote.refreshHosts()
  assert.equal(hosts.length, 1)
  // Tamper with the stored credential signature: the next refresh must drop the host.
  const fakeFetch = async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).endsWith('v1/hosts')) {
      const doc = await response.json()
      doc.hosts[0].credential = doc.hosts[0].credential.slice(0, -4) + 'AAAA'
      return new Response(JSON.stringify(doc), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return response
  }
  remote.fetchImpl = fakeFetch
  const next = await remote.refreshHosts()
  assert.equal(next.length, 0)
  assert.ok(remote.lastError)
})
