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
import { agentActivity, agentCards } from '../lib/subagent-tasks.js'
import { desktopModels } from '../lib/remote-models.js'
import { hiveServer } from '../lib/hive-work.js'

const sameName = [
  { id: 'qoder/deepseek-flash', label: 'DeepSeek-Flash' },
  { id: 'ustc-llm/deepseek/flash', label: 'DeepSeek-Flash' },
]
const agentBatch = {
  id: 'ptc1', seq: 3, turnId: 't1', kind: 'tool-call', toolName: 'run_code', status: 'ok',
  callId: 'ptc1', title: '并行核对', input: { text: JSON.stringify({
    code: 'await Promise.all([tools.subagent({name:"first", description:"测试接口", provider:"qoder", model:"flash", prompt:"检查结果"}), tools.subagent({name:"second", description:"查看日志"})])',
  }) },
  output: { text: 'A: {"kind":"activation","name":"first"}\nB: {"kind":"activation","name":"second"}' },
}

test('desktop labels distinguish providers without parsing the model name as a route', () => {
  const rows = desktopModels([...sameName,
    { id: 'codex-chatgpt/gpt', label: 'GPT' }, { id: 'custom/a/b', label: 'DeepSeek-Flash' },
    { id: 'bare', label: '单模型' }])
  assert.deepEqual(rows.map(m => m.name), [
    'Qoder · DeepSeek-Flash', '词元工坊 · DeepSeek-Flash', 'Codex · GPT', 'custom · DeepSeek-Flash', '单模型',
  ])
  assert.equal(rows[1].id, 'ustc-llm/deepseek/flash')
  const same = desktopModels([{id: 'qoder/a', label: 'Flash'}, {id: 'qoder/b', label: 'Flash'}])
  assert.notEqual(same[0].name, same[1].name)
})

test('subagent summaries preserve task details and only update status from observed parent events', () => {
  const call = { ...agentBatch, toolName: 'subagent', status: 'running', output: undefined,
    input: { text: '{"name":"first","prompt":"检查日志","description":"日志分析"}' } }
  assert.equal(agentCards([call])[0].status, '调用中')
  const returned = { ...call, status: 'ok', output: {text: '测试结果', truncated: true} }
  const [card] = agentCards([returned])
  assert.equal(card.result, '测试结果')
  assert.equal(card.status, '已返回')
  assert.ok(card.truncated)
  assert.equal(agentCards([{ ...returned, output: {text:'started subagent a'} }])[0].status, '已启动')
  assert.equal(agentCards([{ ...returned, status: 'error' }])[0].status, '调用失败')
  const list = { ...agentBatch, id: 'query', toolName: 'list_agents', input: { text: '{}' },
    output: { text: '{"agents":[{"name":"first","status":"inactive","summary":"已核对"}]}' } }
  const cards = agentCards([agentBatch, list])
  assert.equal(cards.length, 2)
  const first = cards.find(t => t.name === 'first')
  assert.equal(first.model, 'Qoder · flash')
  assert.equal(first.status, '未运行')
  assert.equal(first.prompt, '检查结果')
  assert.equal(first.result, '已核对')
  assert.equal(cards.find(t => t.name === 'second').status, '已启动')
  const wait = { ...list, toolName: 'wait_agent', output: {text:'{"timedOut":true}'} }
  assert.equal(agentCards([wait])[0].status, '等待超时')
})

test('run_code handles a batch, truncated input and dynamic names without evaluating or inventing calls', () => {
  const tool = code => ({...agentBatch, input: { text: JSON.stringify({code}) }, output: undefined})
  assert.equal(agentActivity(tool('// tools.subagent({})\nconst x = "tools.subagent({})"')), undefined)
  assert.equal(agentActivity(tool('await tools.read({})')), undefined)
  const loop = tool('for (const n of names) await tools.subagent({name:n, prompt: makePrompt(n)})')
  assert.deepEqual(agentCards([{...loop, output:agentBatch.output}]).map(t => t.name).sort(), ['first', 'second'])
  const clipped = {...agentBatch, input:{text:'{"code":"const values = [',truncated:true}}
  assert.equal(agentCards([clipped]).length, 2)
  assert.ok(agentCards([clipped]).every(t => t.truncated))
  const missing = {...clipped,output:{text:'unrelated'}}
  assert.equal(agentActivity(missing), undefined)
  assert.match(transcript([agentBatch]).join(''), /子 Agent/)
})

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
  link.state.handshake.capabilities = ['sessions.create', 'sessions.follow', 'models.select', 'attachments.image']
  link.models = sameName
  link.created = new Map()
  for (let i = 0; i < count; i++) {
    link.state.sessions['s' + i] = { id: 's' + i, title: '测试' + i, state: 'idle', workspaceId: 'w', updatedAt: 1000 - i, model: sameName[0] }
  }
  const items = [{ id: '1', seq: 1, kind: 'user-message', parts: [{ type: 'text', text: '历史提问' }] },
    { id: '2', seq: 2, kind: 'assistant-message', text: '历史回复' }, agentBatch]
  link.request = async (method, params) => {
    if (method === 'sessions.create') {
      const sessionId = 'created' + link.created.size
      link.created.set(sessionId, { workspaceId:params.workspaceId, items:[] })
      return { ok:true, result:{ sessionId } }
    }
    if (method === 'sessions.list') return { ok:true, result:{ items:Object.values(link.state.sessions) } }
    const draft = link.created.get(params.sessionId)
    if (method === 'sessions.page') return { ok: true, result: { items: draft?.items || items, hasMore: false } }
    if (method === 'sessions.open') {
      link.state.subscriptions[1] = { method, sessionId: params.sessionId }
      link.state.items[params.sessionId] = draft?.items || [...items]
      return { ok: true, result: { sub: 1, items, hasMore: false } }
    }
    if (method === 'unsubscribe') delete link.state.subscriptions[1]
    if (method === 'sessions.setModel') link.selected = params.modelId
    if (method === 'sessions.prompt') {
      if (draft) link.state.sessions[params.sessionId] = {id: params.sessionId, workspaceId:draft.workspaceId,
        title:'创建成功', model:sameName[1], updatedAt:3000, state:'idle'}
      const history = draft?.items || link.state.items[params.sessionId]
      history.push(
        { id: '4', seq: 4, turnId: 't2', kind: 'user-message', parts: params.parts, requestId: params.requestId },
        { id: '5', seq: 5, turnId: 't2', kind: 'assistant-message', text: '原生回复' })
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
  assert.equal(feed.stale, 0, 'a layout refresh must wait for the bridge data flush')
  await until(() => feed.stale > 0)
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
  assert.match(JSON.stringify(feed.data.context), /子 Agent/)
  assert.match(JSON.stringify(feed.data.context), /查看日志/)
  await invoke('next-agent', form.submit.args)
  assert.match(JSON.stringify(feed.data.context), /测试接口/)
  await view()
  const picker = await invoke('pick-image', form.submit.args)
  assert.equal(picker.effects[0].type, 'pickImage')
  await invoke('picked-image', { status: 'cancelled', files: [] })
  const value = { ...form.submit.args, values: { [form.children[0].bind]: '面板消息' } }
  const reply = await invoke('send-prompt', value)
  assert.ok(reply.effects.some(e => e.type === 'patch'))
  assert.equal(link.state.items.s0[3].parts[0].text, '面板消息')
  await invoke('models', form.submit.args)
  await view()
  assert.equal(feed.data.rows[0].title, 'Qoder · DeepSeek-Flash')
  assert.equal(feed.data.rows[0].trailing, '当前')
  assert.equal(feed.data.rows[1].title, '词元工坊 · DeepSeek-Flash')
  await invoke('select-model', feed.data.rows[1].action.args)
  assert.equal(link.selected, sameName[1].id)
  link.state.approvals = { a: { id: 'a', sessionId: 's0', toolName: 'test', reason: '操作', escalation: true } }
  remote.setError(null)
  assert.equal(feed.data.decisions.length, 0)
  await invoke('clear-session', form.submit.args)
  const press = action => invoke(action.id, action.args)
  await invoke('workspace-settings')
  await view()
  assert.equal(feed.data.headline, '选择电脑工作区')
  const oldPick = feed.data.rows[0].action
  await press(oldPick)
  assert.match((await press(oldPick)).effects[0].text, /已变化/)
  await view()
  await press(feed.data.rows[1].action)
  await press(feed.data.rows[2].action)
  await press(feed.data.actions[0].action)
  assert.equal(feed.data.kv.at(-1).value, '工作区')
  await invoke('new-session')
  await view()
  assert.equal(feed.data.rows[1].title, '词元工坊 · DeepSeek-Flash')
  await press(feed.data.actions[0].action)
  assert.equal(link.created.size, 1)
  assert.equal(link.selected, sameName[1].id)
  assert.match(feed.data.body, /第一条消息/)
  const fresh = (await view()).children.find(c => c.type === 'form')
  await invoke('send-prompt', { ...fresh.submit.args, values: { [fresh.children[0].bind]: '全新会话' } })
  assert.equal(link.created.get('created0').items[0].parts[0].text, '全新会话')
  await invoke('clear-session', fresh.submit.args)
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
  assert.equal(again.cached(again.catalog()[0]).items[1].text, '历史回复')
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
  assert.match(JSON.stringify(current.events), /子 Agent/)
  assert.match(JSON.stringify(current.events), /测试接口/)
  const delegated = current.events.find(event => event.type === 'tool.call' && event.callId === 'ptc1')
  assert.match(JSON.parse(delegated.argsJson).description, /^子 Agent · 委派任务 · 2 项$/)
  const caps = await hub.capabilities(key)
  assert.deepEqual(caps.models.options.map(m => m.label), ['Qoder · DeepSeek-Flash', '词元工坊 · DeepSeek-Flash'])
  await hub.setModel(key, sameName[1].id)
  assert.equal(remote.connection.selected, sameName[1].id)
  await hub.submit(key, { clientMessageId: 'p1', text: '继续对话' })
  await until(() => JSON.stringify(events).includes('原生回复') && events.some(e => e.type === 'turn.end'))
  current.detach()
  bridge.disable()
  assert.equal(store.read('acp-endpoint'), null)
})

test('new sessions require the chosen desktop and workspace and keep existing histories outside a private ACP scope', async t => {
  const store = new FileStore({dir: dir(t)})
  const remote = new TokenWorksRemote({auth:{state:{},signedIn:true}, store})
  const link = fixture(remote)
  const library = new RemoteLibrary(remote, store)
  const messages = []
  const peer = new AcpPeer(library, msg => messages.push(msg))
  t.after(() => { peer.close(); library.dispose(); remote.dispose() })
  const old = library.catalog()[0]
  await peer.receive({method:'session/new',params:{cwd:'/phone'},id:1})
  assert.equal(messages[0].error.code, -32603)
  assert.match(messages[0].error.message, /默认工作区/)
  assert.equal(link.created.size, 0)
  library.configure(link.connectionId, { workspaceId:'w', access:'created', modelId:sameName[1].id })
  const previous = library.defaultWorkspace()
  assert.deepEqual((await peer.run('session/list', {})).sessions, [])
  await assert.rejects(peer.run('session/load',{sessionId:old.key}), /可见范围/)
  const fresh = await peer.run('session/new',{cwd:'/phone',mcpServers:[{name:'peers'}]})
  assert.equal(fresh.models.currentModelId,sameName[1].id)
  assert.equal(link.created.get('created0').workspaceId, 'w')
  assert.equal(link.created.get('created0').items.length, 0)
  const turn = await peer.run('session/prompt',{sessionId:fresh.sessionId,prompt:[{type:'text',text:'first'}]})
  assert.equal(turn.stopReason,'end_turn')
  assert.deepEqual((await peer.run('session/list', {})).sessions.map(s=>s.sessionId), [fresh.sessionId])
  const again = new RemoteLibrary(remote, store)
  assert.equal(again.defaultWorkspace().id, 'w')
  assert.ok(again.acpAllowed(again.current(fresh.sessionId)))
  again.dispose()
  remote.workspaces = []
  assert.throws(() => library.defaultWorkspace(), /工作区/)
  remote.disconnect()
  const next = fixture(remote)
  await assert.rejects(library.create(previous), /连接已变化/)
  remote.auth.state.account.sub = 'someone-else'
  assert.throws(() => library.defaultWorkspace(), /默认工作区/)
  assert.equal(next.created.size,0)
})

test('ACP ignores arbitrary MCP launches, privileged approvals and stale or repeated responses', async t => {
  assert.equal(hiveServer([{name:'peers',command:'another-executable',args:['anything']}]),undefined)
  assert.equal(hiveServer([{name:'peers',command:process.execPath,args:[process.argv[1],'any.json']}]),undefined)
  const store = new FileStore({dir:dir(t)})
  const remote = new TokenWorksRemote({auth:{state:{},signedIn:true}, store})
  const link = fixture(remote)
  const library = new RemoteLibrary(remote,store)
  const messages = [], answers = []
  const peer = new AcpPeer(library,msg=>messages.push(msg))
  t.after(() => { peer.close();library.dispose();remote.dispose() })
  await peer.run('session/load',{sessionId:library.catalog()[0].key})
  peer.reader = { close(){} }
  remote.answerApproval = async (...args) => answers.push(args)
  const approval = {id:'one', sessionId:'s0', toolName:'read', detail:{text:'read test.txt'}}
  for (const flags of [{desktopOnly:true},{escalation:true},{detail:{text:'partial',truncated:true}},{sessionId:'s1'}]) {
    link.state.approvals.one = {...approval,...flags}
    assert.equal(peer.ask(peer.row),false)
  }
  link.state.approvals.one = approval
  assert.ok(peer.ask(peer.row))
  const reply = {id:messages.at(-1).id, result:{outcome:{outcome:'selected',optionId:'allow-once'}}}
  link.state.approvals.one = {...approval, title:'different operation'}
  await peer.receive(reply)
  assert.deepEqual(answers,[])
  assert.ok(peer.ask(peer.row))
  const fresh = {...reply,id:messages.at(-1).id}
  await peer.receive(fresh)
  await peer.receive(fresh)
  assert.deepEqual(answers,[['one','allow-once']])
})

test('DSH Go creates a fresh isolated session for ACP and answers a peer by address on Hive', {skip,timeout:20000}, async t => {
  const {AgentHub} = await stock('runtime/agent-host/lib/agents/hub.js')
  const {AcpBridge} = await import('../lib/acp.js')
  const store = new FileStore({dir:dir(t)})
  const remote = new TokenWorksRemote({ auth: { state: {}, signedIn: true }, store })
  const link = fixture(remote)
  const library = new RemoteLibrary(remote,store)
  const bridge = new AcpBridge(library,store)
  const hub = new AgentHub({dataRoot:dir(t),peers:[],maxLive:4})
  t.after(async () => { await hub.dispose(); bridge.dispose(); library.dispose(); remote.dispose() })
  const [command,...args] = [...(await bridge.enable()).matchAll(/"([^"]+)"/g)].map(m=>m[1])
  const {id} = await hub.addCustomAgent({label:'TokenWorks',command,args})
  await hub.list({only:[id]})
  const fresh = () => hub.start({backendId:id,target:{kind:'create',cwd:process.cwd()}})
  await assert.rejects(fresh(), /默认工作区/)
  library.configure(link.connectionId, {workspaceId:'w',modelId:sameName[1].id,access:'created'})
  const a = await fresh()
  assert.equal((await hub.capabilities(a)).models.current, sameName[1].id)
  if (!hub.peers) {
    await hub.submit(a,{text:'test', clientMessageId:'p1'})
    await until(() => link.created.get('created0').items.length > 0)
    return
  }
  const b = await hub.peers.open(id,process.cwd())
  assert.notEqual(a,b)
  assert.equal(link.created.size,2)
  await hub.peers.call(a,'send',{to:b,message:'hello-peer'})
  assert.match(await hub.peers.call(a,'wait',{seconds:5}), /原生回复/)
  assert.match(link.created.get('created1').items[0].parts[0].text, /hello-peer/)
  assert.equal(link.created.get('created0').items.length,0)
})
