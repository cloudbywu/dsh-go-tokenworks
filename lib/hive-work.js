// SPDX-License-Identifier: AGPL-3.0-only
// DSH Go 2.1 lends each ACP process a local peers MCP server. The remote
// desktop cannot call that server itself. Only return the current seat's
// assigned result. Never interpret an assistant's output as commands or
// pass server paths, environment or credentials to the desktop.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

// The MCP client may start the 2.1.0 host's own helper, never an arbitrary
// executable, JS file or environment sent in an ACP initialization packet.
const helpers = new Map([
  ['peers-mcp.js', 'cfed65e225fbcc0514d1f9db3afeabb71861b0b770ce94a96d1ec5fb671df5f5'],
  ['peer-tools.js', '586533f6d7dfc8775b62efde51364b72131399c555d74632d411a8feec46e59d'],
])

export function hiveServer(servers) {
  const peer = Array.isArray(servers) && servers.find(s => s?.name === 'peers')
  if (!peer || peer.command !== process.execPath || !Array.isArray(peer.args) || peer.args.length !== 2) return
  const [script, file] = peer.args
  if (typeof script !== 'string' || typeof file !== 'string' || !isAbsolute(script) || !isAbsolute(file)
      || basename(script) !== 'peers-mcp.js' || basename(dirname(script)) !== 'agents'
      || basename(dirname(file)) !== 'peers' || !/^[a-f0-9]{16}\.json$/.test(basename(file))) return
  try {
    for (const [name, hash] of helpers) {
      const source = readFileSync(join(dirname(script), name), 'utf8').replace(/\r\n/g, '\n')
      if (createHash('sha256').update(source).digest('hex') !== hash) return
    }
  } catch { return }
  return [script, file]
}

function work(server, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, server, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const lines = createInterface({ input: child.stdout })
    const fail = () => finish(new Error('蜂巢看板暂不可用'))
    const timeout = setTimeout(fail, 8000)
    let settled = false
    function finish(error, value) {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      lines.close()
      child.stdin.end()
      child.kill()
      if (error) reject(error)
      else resolve(value)
    }
    function send(message) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
    }
    child.once('error', fail)
    child.stdin.on('error', fail)
    child.once('close', fail)
    lines.on('line', line => {
      let msg
      try { msg = JSON.parse(line) } catch { return fail() }
      if (msg.error || msg.result?.isError) return fail()
      if (msg.id === 1) {
        send({method:'notifications/initialized'})
        send({id:2, method:'tools/call', params:{name:'work', arguments:args}})
      }
      if (msg.id === 2) finish(null, msg.result?.content?.[0]?.text || '')
    })
    send({id:1, method:'initialize', params:{protocolVersion:'2025-06-18', capabilities:{},
      clientInfo:{name:'dsh-go-tokenworks', version:'0.4.0'}}})
  })
}

// Task instructions alone are not authority. Ask the authenticated local host
// whether this seat actually has the task before and after the desktop turn.
export async function assignment(server, text) {
  if (!server) return
  const first = text.split('\n', 1)[0]
  const room = first.match(/\b(room\/[a-z0-9]{5}(?:@[a-z0-9_-]+)?)\b/i)?.[1]
  if (!room) return
  const offered = first.match(/^room\/\S+ has work nobody is doing: (t[a-z0-9]{5}) "/)?.[1]
  if (!offered && !/^(?:The person asks everybody in room\/|The person gives you t\w+ |Nobody took t\w+ |You still have t\w+ )/.test(first)) return
  const board = () => work(server, {room})
  const held = view => view.match(/^- (t[a-z0-9]{5}) ".*": yours\b/m)?.[1]
  let view = await board()
  if (!view.startsWith(room + ' ')) return
  if (offered && !held(view)) {
    if (!view.split('\n').some(line => line.startsWith('- ' + offered + ' "') && line.includes('": free'))) return
    view = await work(server, {room, take:offered})
  }
  const task = held(view)
  if (!task || (offered && task !== offered)) return
  return async (answer, current) => {
    if (!answer?.trim() || !current()) return
    const latest = await board()
    if (held(latest) !== task || !current()) return
    await work(server, {room, done:answer})
  }
}
