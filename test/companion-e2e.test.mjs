// Full companion round trip against the real relay + the real tokenworks-remote
// desktop bridge (fake DSH), using the harness from the TokenWorks repo.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { remoteData } from '../lib/view.js'

const root = process.env.TOKENWORKS_ROOT || path.resolve('..', 'tokenworks')
process.env.TOKENWORKS_MOBILE ||= path.resolve(root, '..', 'tokenworks-mobile')
const harnessModule = await import(pathToFileURL(path.join(root, 'edition/plugins/tokenworks-remote/test/helpers/harness.mjs')))
const startHarness = harnessModule.startHarness
const waitFor = harnessModule.waitFor
import { FileStore } from '../lib/store.js'
import { TokenWorksRemote, deviceIdFor } from '../lib/companion.js'
import { RemoteLibrary } from '../lib/remote-library.js'
import { RemoteRecovery } from '../lib/remote-recovery.js'
import { RemoteActivity, loadPreferences } from '../lib/remote-activity.js'
import { AcpBridge, AcpPeer } from '../lib/acp.js'

function devAuth(harness) {
  const bootstrapUrl = harness.issuerBase + 'bootstrap'
  const auth = {
    bootstrapUrl,
    allowInsecureHttp: true,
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
  assert.equal(remote.isFollowing(sessionId), true)
  const firstLink = remote.connection.connectionId
  harness.dsh.session('prefetched').title = '后台读取'
  const before = Object.keys(remote.connection.state.subscriptions)
  await remote.readSession('prefetched', { prefetch: true, connectionId: firstLink })
  assert.deepEqual(Object.keys(remote.connection.state.subscriptions), before)
  assert.equal(remote.sessionId, sessionId)

  const answered = await remote.answerApproval(approval.id, 'reject')
  assert.equal(answered.outcome, 'rejected')
  await waitFor(() => remote.snapshot().approvals.length === 0, 20000)

  // Reconnect with the saved identity (auth path, no enrollment dialog).
  remote.disconnect()
  const labels = Promise.withResolvers()
  const execute = harness.companion.execute.bind(harness.companion)
  harness.companion.execute = async (method, ...args) => {
    if (method === 'workspaces.list') await labels.promise
    return execute(method, ...args)
  }
  await remote.connect(hostId)
  assert.equal(remote.snapshot().connected, true)
  assert.ok(remote.snapshot().sessions.some((s) => s.id === sessionId))
  await assert.rejects(remote.readSession(sessionId, { connectionId: firstLink }), { code: 'not-connected' })
  const snapshot = await remote.readSession(sessionId, { prefetch: true })
  assert.ok(snapshot.items.some((item) => item.kind === 'user-message' && item.text.includes('APPROVAL')))
  assert.equal(remote.sessionId, null)
  assert.deepEqual(remote.snapshot().workspaces, [])
  labels.resolve()
  await waitFor(() => remote.snapshot().workspaces.some((w) => w.id === workspaceId), 3000)

  await remote.prompt(sessionId, 'hello from dsh-go')
  await waitFor(() => remote.snapshot().sessions.some((s) => s.id === sessionId), 10000)

  // The desktop publishes summaries for child sessions even though its
  // sessions.list intentionally excludes them. Exercise the real watch path.
  const list = harness.dsh.list.bind(harness.dsh)
  harness.dsh.list = async () => (await list()).map((s) =>
    s.sessionId === 'child' ? { ...s, parentSessionId: sessionId, origin: 'subagent' } : s)
  harness.dsh.session('child')
  let childVisible = false
  const drop = remote.subscribe(() => {
    if (remote.snapshot().sessions.some((s) => s.id === 'child')) childVisible = true
  })
  harness.companion.sessionEvent('updated', 'child')
  harness.dsh.session('normal').title = '新会话'
  harness.companion.sessionEvent('updated', 'normal')
  await waitFor(() => remote.snapshot().sessions.some((s) => s.id === 'normal'), 10000)
  drop()
  assert.equal(childVisible, false)
  assert.ok(remote.snapshot().sessions.some((s) => s.id === sessionId))
  remote.connection.socket.close()
  await waitFor(() => !remote.snapshot().connected, 3000)
  await assert.rejects(remote.connection.request('sessions.list'), { code: 'connection-closed' })
  remote.disconnect()
  await assert.rejects(remote.unpair('another-host'), {code:'stale'})
  const originalSocket = remote.WebSocketImpl
  remote.WebSocketImpl = class extends EventTarget {
    constructor() { super(); queueMicrotask(()=>this.dispatchEvent(new Event('close'))) }
    close() {}
  }
  await assert.rejects(remote.unpair(hostId), {code:'unregister-failed'})
  assert.equal(remote.secrets.identities[hostId], identity)
  assert.equal(remote.host(hostId).trusted, true)
  remote.WebSocketImpl = originalSocket
  await remote.unpair(hostId)
  assert.equal(remote.secrets.identities[hostId], undefined)
  const [updated] = await remote.refreshHosts()
  assert.equal(updated.trusted,false)
  assert.ok(!updated.devices.some(d=>d.deviceId===deviceIdFor(identity)))
})

test('ACP through the companion relay replays a cached turn and completes a new turn exactly once', {timeout: 25000}, async t => {
  const harness = await startHarness({stepMs: 90})
  t.after(() => harness.close())
  const auth = devAuth(harness)
  const {remote: config} = await (await auth.authorizedFetch(auth.bootstrapUrl)).json()
  auth.state.account = {sub: 'acp-remote'}
  auth.state.bootstrap = {remote: {relayUrl: config.relay_url, credentialIssuer: config.credential_issuer,
    credentialJwksUrl: config.credential_jwks_url}}
  const store = new FileStore({dir: mkdtempSync(path.join(tmpdir(), 'tw-acp-'))})
  const remote = new TokenWorksRemote({auth, store})
  const library = new RemoteLibrary(remote, store)
  const messages = []
  const peer = new AcpPeer(library, msg => messages.push(msg))
  t.after(() => { peer.close(); library.dispose(); remote.dispose() })
  const [{hostId}] = await remote.refreshHosts()
  const pending = remote.beginEnroll(hostId)
  await waitFor(() => harness.remote.enrollmentRequest(), 5000)
  await pending
  await harness.remote.decideEnrollment(deviceIdFor(remote.secrets.identities[hostId]), true)
  await waitFor(() => !!remote.activeHostId, 5000)
  const workspaceId = (await remote.connection.request('workspaces.list', {})).result.items[0].id
  const {result: {sessionId}} = await remote.connection.request('sessions.create', {
    requestId: randomUUID(), workspaceId, parts: [{type:'text', text:'first turn STEPS:0'}],
  })
  await waitFor(() => !harness.dsh.session(sessionId).running, 5000)
  await remote.connection.reconcileSessions()
  const row = library.catalog().find(r => r.id === sessionId)
  await waitFor(() => library.cached(row)?.items.some(i => i.text === '完成了。'), 5000)
  const prefs = loadPreferences(store)
  const recovery = new RemoteRecovery(remote, auth, prefs)
  remote.selectHost(hostId)
  const activity = new RemoteActivity(library,prefs,{recovery})
  const webhooks = []
  activity.fetch = async (_url, options) => { webhooks.push(JSON.parse(options.body).event); return new Response(null,{status:204}) }
  activity.share(row.connectionId, {url:'https://example.invalid/test'})
  t.after(() => { recovery.dispose();activity.dispose() })
  assert.deepEqual(activity.alerts, [],'baseline history must not alert')
  await peer.run('session/load', { sessionId: row.key })
  assert.match(JSON.stringify(messages), /first turn/)
  messages.length = 0
  const result = await peer.run('session/prompt', {sessionId:row.key, prompt:[{type:'text', text:'second turn STEPS:1'}]})
  assert.equal(result.stopReason, 'end_turn')
  const updates = messages.map(m => m.params.update)
  assert.ok(updates.some(u => u.sessionUpdate === 'tool_call'))
  assert.equal(updates.filter(u => u.sessionUpdate === 'agent_message_chunk').map(u => u.content.text).join(''), '完成了。')
  assert.equal(harness.dsh.prompts.length, 2)
  await waitFor(() => webhooks.includes('finished'), 3000)
  recovery.delay=60
  remote.connection.socket.close()
  await waitFor(() => remote.connection?.connectionId !== row.connectionId && remote.activeHostId === hostId, 6000)
  await remote.connection.reconcileSessions()
  await delay(250)
  assert.deepEqual(webhooks,['finished','offline','online'])
  assert.equal(harness.dsh.prompts.length,2,'reconnection must not replay prompts')
  recovery.reset(true)
  remote.disconnect()
  recovery.foreground()
  assert.equal(recovery.timer,null)
  assert.equal(remote.connection,null)
  await assert.rejects(peer.run('session/prompt', {sessionId:row.key, prompt:[{type:'text',text:'late'}]}))
})

const stockRoot = process.env.DSH_STOCK_ROOT || path.resolve('..','dsh-Go')
const agents = path.join(stockRoot, 'runtime/agent-host/lib/agents')
test('2.1 Hive through the real companion relay: blank sessions, team requests and a mandatory interactive decision',
  {timeout:45000, skip:!existsSync(path.join(agents,'rooms.js'))}, async t => {
  const {AgentHub} = await import(pathToFileURL(path.join(agents,'hub.js')))
  const harness = await startHarness({stepMs:45})
  const auth = devAuth(harness)
  const {remote:config} = await (await auth.authorizedFetch(auth.bootstrapUrl)).json()
  auth.state.account = {sub:'hive-test'}
  auth.state.bootstrap = {remote:{relayUrl:config.relay_url, credentialIssuer:config.credential_issuer,
    credentialJwksUrl:config.credential_jwks_url}}
  const dir = mkdtempSync(path.join(tmpdir(),'tw-hive-e2e-'))
  const store = new FileStore({dir})
  const remote = new TokenWorksRemote({auth,store})
  const library = new RemoteLibrary(remote,store)
  const bridge = new AcpBridge(library,store)
  const hub = new AgentHub({dataRoot:path.join(dir,'hub'),peers:[],maxLive:5})
  t.after(async () => { await hub.dispose(); bridge.dispose(); library.dispose(); remote.dispose(); await harness.close() })
  const modern = existsSync(path.join(agents,'room-view.js'))
  const chosen = new Map()
  harness.dsh.modelCatalog = async () => ({groups:[
    {id:'ustc-llm',name:'USTC',models:[{id:'flash',name:'DeepSeek-Flash'}]},
    {id:'qoder',name:'Qoder',models:[{id:'flash',name:'DeepSeek-Flash'}]},
  ]})
  harness.dsh.selectModel = async (sid,provider,name) => { chosen.set(sid,provider+'/'+name) }
  const list = harness.dsh.list.bind(harness.dsh)
  harness.dsh.list = async () => (await list()).map(row=>({...row,blank:!row.projections.values.title}))
  const [{hostId}] = await remote.refreshHosts()
  const pending = remote.beginEnroll(hostId)
  await waitFor(()=>harness.remote.enrollmentRequest(),5000)
  await pending
  await harness.remote.decideEnrollment(deviceIdFor(remote.secrets.identities[hostId]),true)
  await waitFor(()=>!!remote.activeHostId && remote.workspaces.length,5000)
  library.configure(remote.connection.connectionId,{workspaceId:remote.workspaces[0].id,access:'created'})
  const [command,...args] = [...(await bridge.enable()).matchAll(/"([^"]+)"/g)].map(m=>m[1])
  const {id} = await hub.addCustomAgent({label:'TokenWorks',command,args})
  const {id:other} = await hub.addCustomAgent({label:'TokenWorks 2',command,args})
  await hub.list({only:[id,other]})
  const key = await hub.start({backendId:id,target:{kind:'create',cwd:dir}})
  assert.deepEqual(await hub.sessions(id),[])
  await hub.setMode(key,'bypassPermissions')
  await hub.submit(key, {text:'STEPS:0 APPROVAL', clientMessageId:randomUUID()})
  const ask = () => hub.peers.describe(key)?.asks?.[0]
  await waitFor(()=>!!ask(),5000)
  assert.equal(remote.snapshot().approvals.length,1)
  assert.equal(ask().kind,'permission')
  assert.ok(ask().text.includes('bash'))
  assert.deepEqual(ask().options.map(o=>o.kind).sort(),['allow-once','reject'])
  await hub.answerAsk(key,ask().id,{option:'reject'})
  await waitFor(()=>!remote.snapshot().approvals.length && hub.peers.free(key),5000)
  assert.equal(harness.dsh.prompts.length,1)
  assert.equal((await hub.sessions(id)).length,1)
  for (const each of [false,true]) {
    const seats = each && modern ? {members:[
      {agent:id,name:'one',model:'qoder/flash'},
      {agent:id,name:'two',model:'ustc-llm/flash'},
    ]} : {agents:each ? [id,other] : [id]}
    const rid=await hub.rooms.open({title:'tw-test',...seats,cwd:dir,each,text:'STEPS:0'})
    const records=()=>[...hub.node.feed('t/'+rid).entries.values()].map(([,r])=>r)
    await waitFor(()=>records().some(r=>r.trouble || (each ? r.finished : r.say && !r.start)),9000)
    assert.ok(!records().some(r=>r.trouble), JSON.stringify(records().filter(r=>r.trouble)))
    if (each) {
      const done = records().filter(r=>r.change?.state === 'done')
      assert.deepEqual(done.map(r=>r.change.result), ['完成了。','完成了。'])
      assert.equal(new Set(done.map(r=>r.by)).size, 2)
      if (modern) {
        assert.deepEqual(done.map(r=>r.change.report?.summary), ['完成了。','完成了。'])
        assert.deepEqual([...chosen.values()].sort(), ['qoder/flash','ustc-llm/flash'])
      } else assert.ok(done.every(r=>!r.change.report))
    }
    assert.ok(records().some(r=>r.say?.includes('完成了。')))
    await hub.rooms.stop({room:rid})
  }
  assert.equal(harness.dsh.prompts.length,5,'one approval test, one shared answer, two independent answers and a summary')
  assert.equal(new Set(harness.dsh.prompts.map(p=>p.sessionId)).size,4)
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

test('prefetch/follow ownership, retry identity, lost trust and late host reads', { timeout: 30000 }, async (t) => {
  const harness = await startHarness({ stepMs: 30 })
  t.after(() => harness.close())
  const auth = devAuth(harness)
  const { remote: config } = await (await auth.authorizedFetch(auth.bootstrapUrl)).json()
  auth.state.bootstrap = { remote: {
    relayUrl: config.relay_url, credentialIssuer: config.credential_issuer, credentialJwksUrl: config.credential_jwks_url,
  } }
  const remote = new TokenWorksRemote({ auth, store: { read() {}, write() {} } })
  t.after(() => remote.dispose())
  const [{hostId}] = await remote.refreshHosts()
  const enroll = async allow => {
    const pending = remote.beginEnroll(hostId)
    await waitFor(() => harness.remote.enrollmentRequest(), 5000)
    await pending
    await harness.remote.decideEnrollment(deviceIdFor(remote.secrets.identities[hostId]), allow)
    await waitFor(() => allow ? !!remote.activeHostId : remote.connection.closed, 5000)
  }
  await enroll(false)
  assert.equal(remote.snapshot().pairing, null)
  assert.equal(remoteData(remote.snapshot(), 'zh-CN').actions[0].action, 'begin-enroll')
  await enroll(true)
  // The relay can drop an already authenticated channel during initial sync.
  // A deliberate disconnect while waiting must not start another connection.
  remote.disconnect()
  const execute = harness.companion.execute.bind(harness.companion)
  let interrupted = 0
  let mode = 'drop'
  harness.companion.execute = async (method, ...args) => {
    if (method === 'sessions.list' && mode) {
      interrupted++
      assert.equal(remote.snapshot().syncing, true)
      assert.equal(remoteData(remote.snapshot(), 'zh-CN').kv[0].value, '同步中…')
      if (mode === 'drop') remote.connection.close()
      else remote.disconnect()
      mode = null
    }
    return execute(method, ...args)
  }
  await remote.connect(hostId)
  assert.equal(interrupted, 1)
  assert.equal(remote.snapshot().syncing, false)
  remote.disconnect()
  mode = 'manual'
  await assert.rejects(remote.connect(hostId), { code: 'connection-closed' })
  assert.equal(remote.connection, null)
  harness.companion.execute = execute
  await remote.connect(hostId)
  await waitFor(() => remote.connection.models?.length > 0, 5000)
  const link = remote.connection
  const id = await harness.dsh.create()
  const read = harness.dsh.readLog.bind(harness.dsh)
  const start = Promise.withResolvers(), gate = Promise.withResolvers()
  harness.dsh.readLog = async (s, opts) => {
    if (s === id) { start.resolve(); await gate.promise }
    return read(s, opts)
  }
  const cold = remote.readSession(id, { prefetch: true })
  await start.promise
  const live = remote.readSession(id, { lease: 'route' })
  await delay(40)
  gate.resolve()
  await Promise.all([cold, live])
  assert.equal(harness.dsh.session(id).followers.size, 1)
  await remote.selectSessionModel(id, link.connectionId, link.models[0].id)
  const image = { name: 'tiny.png', mediaType: 'image/png', width: 1, height: 1,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
  const operation = randomUUID()
  await remote.prompt(id, 'STEPS:0 receipt', operation, image)
  await remote.prompt(id, 'STEPS:0 receipt', operation, image)
  await waitFor(() => remote.snapshot().items.some(it => it.kind === 'assistant-message'), 5000)
  assert.equal(harness.dsh.prompts.length, 1)
  await remote.releaseSession(id, link.connectionId, 'old-route')
  assert.ok(remote.isFollowing(id))
  await remote.releaseSession(id, link.connectionId, 'route')
  assert.equal(harness.dsh.session(id).followers.size, 0)
  assert.equal(link.state.items[id], undefined)
  await harness.remote.removeDevice(deviceIdFor(remote.secrets.identities[hostId]))
  await waitFor(() => !remote.snapshot().connected, 5000)
  const [host] = await remote.refreshHosts()
  assert.equal(host.trusted, false)
  assert.equal(remoteData(remote.snapshot(), 'zh-CN').actions[0].action, 'begin-enroll')
  const fetcher = remote.fetchImpl
  const received = Promise.withResolvers(), release = Promise.withResolvers()
  remote.fetchImpl = async (url, init) => {
    const result = await fetcher(url, init)
    if (String(url).endsWith('v1/hosts')) { received.resolve(); await release.promise }
    return result
  }
  const refresh = remote.refreshHosts()
  await received.promise
  auth.signedIn = false
  remote.resetForSignOut()
  release.resolve()
  await refresh
  assert.deepEqual(remote.state.hosts, [])
})
