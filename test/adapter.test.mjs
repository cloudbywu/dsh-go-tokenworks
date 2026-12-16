import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFakeSchool } from './helpers/fake-school.mjs'
import { FileStore } from '../lib/store.js'
import { TokenWorksAuth } from '../lib/auth.js'
import { TokenWorksGatewayAdapter } from '../lib/adapter.js'

async function loggedIn(t) {
  const school = await createFakeSchool()
  t.after(() => school.close())
  const auth = new TokenWorksAuth({ store: new FileStore({ dir: mkdtempSync(path.join(os.tmpdir(), 'tw-adapter-')) }), allowInsecureHttp: true, issuer: school.issuer, bootstrapUrl: school.bootstrapUrl })
  t.after(() => auth.dispose())
  await auth.beginLogin()
  school.approve()
  const deadline = Date.now() + 8000
  while (!auth.signedIn || !auth.snapshot().hasBootstrapKey) {
    if (Date.now() > deadline) throw new Error('login timeout')
    await new Promise((r) => setTimeout(r, 25))
  }
  return { school, auth, adapter: new TokenWorksGatewayAdapter({ auth }) }
}

async function collect(iter) { const out = []; for await (const chunk of iter) out.push(chunk); return out }

const userMessage = (text = '你好') => ({ role: 'user', content: [{ type: 'text', text }] })

test('streams reasoning and text as DSH chunks, with usage and finish', async (t) => {
  const { school, auth, adapter } = await loggedIn(t)
  const chunks = await collect(adapter.stream({ provider: 'tokenworks', model: 'test-chat', messages: [userMessage()], reasoningEffort: 'high', sessionId: 'sess-1' }))
  const types = chunks.map((c) => c.type)
  assert.ok(types.includes('reasoning-delta'))
  assert.ok(types.includes('text-delta'))
  assert.equal(types.at(-1), 'finish')
  assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })
  assert.equal(types.indexOf('usage') < types.indexOf('finish'), true)
  const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
  assert.equal(text, '你好，世界！')
  const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('')
  assert.equal(reasoning, '先想一下。')
  const usage = chunks.find((c) => c.type === 'usage').usage
  assert.equal(usage.inputTokens, 100)
  assert.equal(usage.outputTokens, 20)
  assert.equal(usage.totalTokens, 120)
  const textEnd = chunks.find((c) => c.type === 'block-end' && c.block.type === 'text')
  assert.equal(textEnd.block.text, '你好，世界！')

  assert.equal(school.state.lastChatBody.reasoning_effort, 'high')
  assert.equal(school.state.lastChatBody.stream, true)
  assert.equal(school.state.lastChatBody.stream_options.include_usage, true)
  assert.equal(school.state.lastChatHeaders['x-tokenworks-session-id'], 'sess-1')
  assert.equal(school.state.lastChatHeaders.authorization, 'Bearer personal-key-123')
})

test('tool call deltas assemble into one tool-call block and tools are sent', async (t) => {
  const { school, adapter } = await loggedIn(t)
  school.setGatewayMode('tool')
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
  const chunks = await collect(adapter.stream({ provider: 'tokenworks', model: 'test-chat', messages: [userMessage()], tools }))
  const ends = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')
  assert.equal(ends.length, 1)
  assert.deepEqual(ends[0].block, { type: 'tool-call', id: 'call_abc', name: 'read_file', arguments: '{"path":"a.txt"}' })
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  assert.equal(school.state.lastChatBody.tools[0].function.name, 'read_file')
  assert.equal(school.state.lastChatBody.tool_choice, 'auto')
})

test('429 becomes a RATE_LIMIT error finish', async (t) => {
  const { school, adapter } = await loggedIn(t)
  school.setGatewayMode('error')
  const chunks = await collect(adapter.stream({ provider: 'tokenworks', model: 'test-chat', messages: [userMessage()] }))
  assert.equal(chunks.at(-1).type, 'finish')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT')
  assert.equal(chunks.at(-1).reason.failure.status, 429)
})

test('translates DSH history to chat completions messages', async (t) => {
  const { school, adapter } = await loggedIn(t)
  const messages = [
    { role: 'system', content: [{ type: 'text', text: '你是助手' }] },
    { role: 'user', content: [{ type: 'text', text: '读文件' }] },
    { role: 'assistant', content: [
      { type: 'reasoning', text: '需要调用工具' },
      { type: 'text', text: '好的' },
      { type: 'tool-call', id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
    ] },
    { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'file body' }] },
  ]
  await collect(adapter.stream({ provider: 'tokenworks', model: 'test-chat', messages, reasoningEffort: 'off' }))
  const sent = school.state.lastChatBody.messages
  assert.equal(sent[0].role, 'system')
  assert.equal(sent[1].content, '读文件')
  assert.equal(sent[2].tool_calls[0].id, 'call_1')
  assert.equal(sent[2].reasoning_content, '需要调用工具')
  assert.equal(sent[3].role, 'tool')
  assert.equal(sent[3].tool_call_id, 'call_1')
  assert.equal(Object.hasOwn(school.state.lastChatBody, 'reasoning_effort'), false)
})

test('missing login produces a MISSING_CREDENTIAL finish without network', async (t) => {
  const auth = new TokenWorksAuth({ store: new FileStore({ dir: mkdtempSync(path.join(os.tmpdir(), 'tw-adapter-')) }) })
  const adapter = new TokenWorksGatewayAdapter({ auth })
  const chunks = await collect(adapter.stream({ provider: 'tokenworks', model: 'test-chat', messages: [userMessage()] }))
  assert.equal(chunks.at(-1).reason.failure.code, 'MISSING_CREDENTIAL')
  auth.dispose()
})
