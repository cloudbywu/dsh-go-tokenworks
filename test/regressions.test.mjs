import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { createFakeSchool } from './helpers/fake-school.mjs'
import { TokenWorksAuth } from '../lib/auth.js'
import { chunksFromSse } from '../lib/adapter.js'
import { mainData } from '../lib/view.js'
import { requireSecureUrl } from '../lib/bootstrap.js'
import { CompanionConnection } from '../lib/companion.js'
import { registerSessionSourceRoutes } from '../lib/session-source-routes.js'

test('cancellation invalidates outstanding OIDC results, late bootstrap and failed revocation', { timeout: 15000 }, async t => {
  const school = await createFakeSchool()
  t.after(() => school.close())
  let path, gate, received
  function hold(suffix) {
    path = suffix
    gate = Promise.withResolvers()
    received = Promise.withResolvers()
  }
  const auth = new TokenWorksAuth({
    issuer: school.issuer, bootstrapUrl: school.bootstrapUrl, allowInsecureHttp: true,
    store: { read() {}, write() {} },
    async fetchImpl(url, opts) {
      if (url.endsWith('/revoke')) return new Response(null, { status: 503 })
      const response = await fetch(url, opts)
      if (path && url.endsWith(path) && response.ok) {
        const detached = new Response(await response.text(), { status: 200 })
        received.resolve()
        await gate.promise
        return detached
      }
      return response
    },
  })
  t.after(() => auth.dispose())
  hold('/oidc/token')
  await auth.beginLogin()
  school.approve()
  await received.promise
  auth.cancelLogin()
  path = null
  gate.resolve()
  await delay(60)
  assert.equal(auth.signedIn, false)
  assert.equal(auth.pending, null)
  await auth.beginLogin()
  school.approve()
  while (!auth.bootstrapConfig) await delay(20)
  hold('/bootstrap')
  const old = auth.fetchBootstrap()
  await received.promise
  const result = await auth.logout()
  assert.equal(result.revoked, false)
  gate.resolve()
  await assert.rejects(old)
  assert.equal(auth.signedIn, false)
  assert.equal(auth.bootstrapConfig, null)
  assert.equal(auth.state.bootstrap, null)
})

test('HTTP opt-in is limited to local fixtures', () => {
  assert.doesNotThrow(() => requireSecureUrl('https://example.invalid/gateway'))
  assert.throws(() => requireSecureUrl('http://example.invalid/gateway', true))
  assert.throws(() => requireSecureUrl('http://localhost/gateway'))
  assert.doesNotThrow(() => requireSecureUrl('http://127.0.0.1:8080', true))
})

test('SSE termination is unique and tools retain their real id even when fragmented', async () => {
  const stream = text => Array.fromAsync(chunksFromSse(new Response(text)))
  const partial = await stream('data: {"choices":[{"delta":{"content":"partial"}}],"usage":{"total_tokens":1}}\n\n')
  assert.equal(partial.at(-1).reason.failure.code, 'STREAM_CLOSED')
  const failed = await stream('data: {"error":{"message":"fixture"}}\n')
  assert.deepEqual(failed.filter(c => c.type === 'finish').map(c => c.reason.kind), ['error'])
  const step = (calls, end) => 'data: ' + JSON.stringify({ choices: [{delta:{tool_calls:calls},finish_reason:end}] }) + '\n\n'
  const out = await stream(step([{index:0,function:{name:'read_',arguments:'{'}},{index:1,id:'other',function:{name:'list'}}]) +
    step([{index:0,id:'real',function:{name:'file',arguments:'}'}}], 'tool_calls') + 'data: [DONE]\n\n')
  const tools = out.filter(c => c.type === 'block-end').map(c => c.block)
  assert.deepEqual(tools.map(c => [c.id,c.name,c.arguments]), [['real','read_file','{}'],['other','list','{}']])
  assert.equal(out.at(-1).reason.kind, 'tool-calls')
})

test('legacy HTTP rejects other sources and long text is either complete or rejected', async () => {
  let handler
  const ctx = {inject(_,run){run(this)}, effect(run){run()}, webServer:{register(r){handler=r.handler}}}
  const received = []
  registerSessionSourceRoutes(ctx, {
    id:'tokenworks', prompt:async (...args)=>received.push(args),
    open:async () => ({items:[{kind:'assistant', text:'文'.repeat(8200)}]}),
  })
  async function run(path, body) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: body ? 'POST':'GET', url:'/dsh-go/v1/session-sources/'+path,
    })
    let code, data
    await handler(req, {writeHead(c){code=c},end(b){data=JSON.parse(b)}})
    return {code, data}
  }
  const addr = {pkg:'dsh-go-tokenworks',id:'tokenworks',session:'s'}
  assert.equal((await run('prompt',{...addr,pkg:'other',text:'msg'})).code,404)
  assert.equal((await run('open?pkg=other&id=test&session=s')).code,404)
  const text = '  '+'长😀'.repeat(6000)+'\n  '
  assert.equal((await run('prompt',{...addr,text})).code,200)
  assert.equal(received[0][1],text)
  assert.equal((await run('prompt',{...addr,text:'x'.repeat(100001)})).code,413)
  assert.equal(received.length,1)
  const head=await run('open?'+new URLSearchParams(addr))
  assert.equal(head.data.items[0].text.length,8200)
})

test('a missing list reply releases the RPC maps and schedules a fresh read', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const link = new CompanionConnection({})
  link.ready = true
  link.state.handshake = { status:'ready', capabilities:['sessions.list'] }
  link.transport = {encrypt: data => data}
  link.socket = {send(){},close(){}}
  const first = link.reconcileSessions()
  t.mock.timers.tick(6000)
  await assert.rejects(first, {code:'timeout'})
  assert.equal(link.pending.size,0)
  assert.equal(link.state.pendingRequests.size,0)
  assert.equal(link.state.sentRequests.size,0)
  assert.equal(link.listRequest,undefined)
  assert.ok(link.syncError)
  t.mock.timers.tick(3000)
  assert.equal(link.nextId,2)
  link.close()
})

test('onboarding uses current account, bootstrap and iWAN readiness separately', () => {
  const snapshot = { signedIn:true, account:{name:'fixture'}, bootstrap:{models:[{id:'m'}]} }
  assert.equal(mainData(snapshot).modelsReady,false)
  assert.equal(mainData({...snapshot,hasBootstrapKey:true}).modelsReady,true)
  assert.equal(mainData({...snapshot,signedIn:false}).signedIn,false)
  for(const authState of ['failed','submitting','cancelled']) {
    assert.equal(mainData({...snapshot,iwan:{managed:true,authState}}).iwanConnected,false)
  }
  assert.equal(mainData({...snapshot,iwan:{managed:true,authState:'done'}}).iwanConnected,true)
})
