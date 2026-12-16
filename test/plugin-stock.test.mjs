import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { apply } from '../lib/index.js'
import { TokenWorksRemote, CompanionConnection } from '../lib/companion.js'
import { FileStore } from '../lib/store.js'
import { RemoteLibrary } from '../lib/remote-library.js'
import { transcript } from '../lib/remote-panel.js'
import { remoteImage } from '../lib/remote-image.js'
import { AcpPeer } from '../lib/acp.js'

const root = process.env.DSH_STOCK_ROOT || path.resolve('..', 'dsh-Go-2.0.0', 'dsh-Go-2.0.0')
const stock = relative => import(pathToFileURL(path.join(root, relative)))
const skip = !process.env.DSH_STOCK_ROOT && !existsSync(path.join(root, 'sdk/plugin-kit/lib/testing.js')) && 'Set DSH_STOCK_ROOT'
async function until(test, ms = 5000) {
  const start = Date.now()
  while (!test()) {
    if (Date.now() - start > ms) throw new Error('timeout: ' + test)
    await delay(30)
  }
}
function dir(t) {
  const name = mkdtempSync(path.join(tmpdir(), 'tw stock test '))
  t.after(() => rmSync(name, { recursive: true, force: true }))
  return name
}
function fixture(remote, count = 1) {
  const link = new CompanionConnection({ hostId: 'pc' })
  remote.auth.state.account = { sub: 'a' }
  remote.auth.secrets = { refreshToken: 'fixture' }
  remote.connection = link
  remote.activeHostId = remote.selectedHostId = 'pc'
  remote.state.hosts = [{ name: '电脑', hostId: 'pc', trusted: true, online: true }]
  remote.workspaces = [{ title: '工作区', id: 'w' }]
  link.ready = link.sessionsReady = true
  link.state.handshake.status = 'ready'
  link.models = [{ id: 'm1', label: '模型1' }]
  for (let i = 0; i < count; i++) {
    link.state.sessions['s' + i] = { id: 's' + i, title: '测试' + i, state: 'idle', workspaceId: 'w', updatedAt: 1000 - i }
  }
  const items = [{ id: '1', seq: 1, kind: 'user-message', parts: [{ type: 'text', text: '历史提问' }] },
    { id: '2', seq: 2, kind: 'assistant-message', text: '历史回复' }]
  link.request = async (method, params) => {
    if (method === 'sessions.page') return { ok: true, result: { items, hasMore: false } }
    if (method === 'sessions.open') {
      link.state.subscriptions[1] = { method, sessionId: params.sessionId }
      link.state.items[params.sessionId] = [...items]
      return { ok: true, result: { sub: 1, items, hasMore: false } }
    }
    if (method === 'unsubscribe') delete link.state.subscriptions[1]
    if (method === 'sessions.prompt') {
      link.state.items[params.sessionId].push(
        { id: '3', seq: 3, turnId: 't2', kind: 'user-message', parts: params.parts, requestId: params.requestId },
        { id: '4', seq: 4, turnId: 't2', kind: 'assistant-message', text: '原生回复' })
    }
    return { ok: true, result: {} }
  }
  remote.setError(null)
  return link
}

test('stock SDK loads just the TGZ entry, opens a cached conversation and fences stale actions', { skip }, async t => {
  const { createTestHost } = await stock('sdk/plugin-kit/lib/testing.js')
  const { checkView } = await stock('sdk/plugin-kit/lib/view-check.js')
  let remote, webRoutes = 0
  const original = TokenWorksRemote.prototype.subscribe
  t.mock.method(TokenWorksRemote.prototype, 'subscribe', function (fn) {
    remote = this
    return original.call(this, fn)
  })
  const dataDir = dir(t)
  const host = createTestHost({ caps: {features: ['files']}, services: { webServer: { register() { webRoutes++ } } } })
  assert.equal(host.dshGo.sessionSource, undefined)
  apply(host.ctx, { dataDir, iwan: false })
  t.after(() => host.dispose())
  assert.equal(webRoutes, 0)
  assert.equal((await host.invoke('tw-open-remote')).effects[0].page, 'panel:tw-remote')
  const feed = host.subscribe('tw-remote')
  const invoke = async (action, value) => {
    const reply = await host.invoke('tw-remote', { action, value, userGesture: true })
    return reply.settled || reply
  }
  const view = async () => {
    const { view } = await host.view('tw-remote')
    const check = checkView(view, { data: feed.data })
    assert.equal(check.placeholders, 0, JSON.stringify(check.issues))
    assert.equal(check.truncated, 0, JSON.stringify(check.issues))
    return view
  }
  assert.equal((await view()).children.some(c => c.type === 'keyValue' || c.type === 'list'), false)
  const link = fixture(remote, 50)
  assert.ok(feed.stale > 0)
  link.state.handshake.capabilities = ['attachments.image']
  await view()
  assert.equal(feed.data.rows.length, 12)
  assert.ok(feed.data.rows[0].subtitle.includes('工作区'))
  await invoke('next-list')
  assert.equal(feed.data.rows[0].title, '测试12')
  await invoke('prev-list')
  const { args } = feed.data.rows[0].action
  await until(() => existsSync(path.join(dataDir, 'history', args.key, 'latest.json')))
  await invoke('open-session', args)
  assert.match(feed.data.body, /历史回复/)
  const form = (await view()).children.find(c => c.type === 'form')
  const picker = await invoke('pick-image', form.submit.args)
  assert.equal(picker.effects[0].type, 'pickImage')
  await invoke('picked-image', { status: 'cancelled', files: [] })
  const value = { ...form.submit.args, values: { [form.children[0].bind]: '面板消息' } }
  const reply = await invoke('send-prompt', value)
  assert.ok(reply.effects.some(e => e.type === 'patch'))
  assert.equal(link.state.items.s0[2].parts[0].text, '面板消息')
  await invoke('models', form.submit.args)
  await view()
  assert.equal(feed.data.rows[0].title, '模型1')
  await invoke('back-chat', form.submit.args)
  link.state.approvals = { a: { id: 'a', sessionId: 's0', toolName: 'test', reason: '操作', escalation: true } }
  remote.setError(null)
  assert.equal(feed.data.decisions.length, 0)
  await invoke('clear-session', form.submit.args)
  await invoke('open-session', feed.data.rows[1].action.args)
  assert.match((await invoke('send-prompt', value)).effects[0].text, /会话已变化/)
  await invoke('disconnect-remote')
  await view()
  assert.match(feed.data.headline, /未连接/)
  assert.ok(feed.data.actions.some(a => a.label === '点此连接远程端'))
  assert.equal(feed.data.body, undefined)
  assert.deepEqual(feed.errors, [])
  assert.deepEqual(host.violations, [])
})

test('plugin validates the selected image type, dimensions and desktop limit before upload', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const image = remoteImage(png, 512)
  assert.equal(image.width, 1)
  assert.equal(image.height, 1)
  assert.equal(image.mediaType, 'image/png')
  assert.throws(() => remoteImage(png, 5))
  assert.throws(() => remoteImage(Buffer.from('unsupported'), 512))
})

test('ACP cancels one in-flight turn, releases its follow and rejects a stale session after reconnect', async t => {
  const store = new FileStore({dir: dir(t)})
  const remote = new TokenWorksRemote({auth: {state: {}, signedIn: true}, store})
  const link = fixture(remote)
  const library = new RemoteLibrary(remote, store)
  const peer = new AcpPeer(library, () => {})
  t.after(() => { peer.close(); library.dispose(); remote.dispose() })
  const args = {sessionId: library.catalog()[0].key}
  await peer.run('session/load', args)
  const calls = []
  const handle = link.request
  link.request = async (method, params) => { calls.push(method); return handle(method, params) }
  const active = peer.run('session/prompt', {...args, prompt: [{type:'text', text:'stop'}]})
  await until(() => calls.includes('sessions.prompt'))
  await peer.run('session/cancel', args)
  await peer.run('session/cancel', args)
  assert.equal((await active).stopReason, 'cancelled')
  assert.equal(calls.filter(m => m === 'sessions.cancel').length, 1)
  assert.ok(calls.includes('unsubscribe'))
  remote.disconnect()
  fixture(remote)
  await assert.rejects(peer.run('session/prompt', {...args, prompt: [{type:'text', text:'late'}]}), /连接已变化/)
})

test('startup snapshots are bounded, persistent, isolated, and long answers are paged without loss', async t => {
  const store = new FileStore({ dir: dir(t) })
  const remote = new TokenWorksRemote({ auth: { state: {}, signedIn: true }, store })
  const link = fixture(remote, 15)
  const request = link.request
  let inflight = 0, peak = 0
  link.request = async (...args) => {
    peak = Math.max(peak, ++inflight)
    await delay(5)
    inflight--
    return request(...args)
  }
  const library = new RemoteLibrary(remote, store)
  t.after(() => { library.dispose(); remote.dispose() })
  const rows = library.catalog()
  await until(() => library.cached(rows[14]))
  assert.equal(peak, 2)
  assert.equal(remote.sessionId, null)
  const first = rows[0]
  const again = new RemoteLibrary(remote, store)
  assert.equal(again.cached(again.catalog()[0]).items.at(-1).text, '历史回复')
  again.dispose()
  remote.auth.state.account.sub = 'b'
  assert.notEqual(first.key, library.catalog()[0].key)
  assert.equal(library.cached(library.catalog()[0]), null)
  await assert.rejects(library.send(first, '禁止发错电脑'), /连接已变化/)
  const text = '😀测试'.repeat(2300)
  const pages = transcript([{ kind: 'assistant-message', text }])
  assert.ok(pages.every(s => Array.from(s).length <= 2000))
  assert.equal(pages.map(s => s.replace('**助手**\n', '')).join(''), text)
})

test('unmodified AgentHub discovers the copied command, replays history and receives the reply', { skip, timeout: 20000 }, async t => {
  const { AgentHub } = await stock('runtime/agent-host/lib/agents/hub.js')
  const { AcpBridge } = await import('../lib/acp.js')
  const store = new FileStore({ dir: dir(t) })
  const remote = new TokenWorksRemote({ auth: { state: {}, signedIn: true }, store })
  fixture(remote)
  const library = new RemoteLibrary(remote, store)
  const bridge = new AcpBridge(library, store)
  const hub = new AgentHub({ dataRoot: dir(t) })
  t.after(async () => { await hub.dispose(); bridge.dispose(); library.dispose(); remote.dispose() })
  assert.equal(bridge.enabled, false)
  const command = await bridge.enable()
  assert.ok(!command.includes(store.read('acp-endpoint').secret))
  const [executable, ...args] = [...command.matchAll(/"([^"]+)"/g)].map(m => m[1])
  const { id } = await hub.addCustomAgent({ label: '词元远程', command: executable, args })
  assert.ok((await hub.list({ only: [id] })).some(b => b.id === id && b.installed))
  const sessions = await hub.sessions(id)
  assert.equal(sessions.length, 1)
  assert.match(sessions[0].title, /工作区.*测试0/)
  const key = await hub.start({ backendId: id, target: { kind: 'resume', sessionId: sessions[0].id, cwd: sessions[0].cwd } })
  const events = []
  const current = hub.attach(key, msg => events.push(...msg.events))
  assert.match(JSON.stringify(current.events), /历史提问/)
  assert.match(JSON.stringify(current.events), /历史回复/)
  await hub.submit(key, { clientMessageId: 'p1', text: '继续对话' })
  await until(() => JSON.stringify(events).includes('原生回复') && events.some(e => e.type === 'turn.end'))
  current.detach()
  bridge.disable()
  assert.equal(store.read('acp-endpoint'), null)
})
