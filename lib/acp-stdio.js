// SPDX-License-Identifier: AGPL-3.0-only
// The custom Agent runs in its own process. Only the plugin holds the remote
// credentials, performs desktop RPCs and writes the shared history.
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'

function start() {
  const profile = process.argv[3]
  if (profile !== undefined && !/^[a-f0-9]{64}$/.test(profile)) throw new Error()
  const { port, secret } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !secret) throw new Error()
  const socket = connect({ host: '127.0.0.1', port })
  const nonce = randomBytes(32).toString('hex')
  const sign = text => createHmac('sha256', secret).update(text).digest('hex')
  socket.setTimeout(4000, () => socket.destroy())
  socket.on('connect', () => socket.write(nonce + '\n'))
  socket.on('error', () => socket.destroy())
  socket.on('close', () => process.exit(0))
  let pending = ''
  function verify(chunk) {
    pending += chunk.toString('ascii')
    if (pending.length > 130) return socket.destroy()
    if (!pending.endsWith('\n')) return
    const [challenge, proof] = pending.trim().split(' ')
    if (proof !== sign('host:' + nonce + ':' + challenge)) return socket.destroy()
    socket.removeListener('data', verify)
    socket.setTimeout(0)
    socket.write(sign('client:' + nonce + ':' + challenge) + '\n')
    if (profile) socket.write(JSON.stringify({method:'_tokenworks/profile', params:{profile}}) + '\n')
    socket.pipe(process.stdout)
    process.stdin.pipe(socket)
  }
  socket.on('data', verify)
}
try { start() } catch {
  process.stderr.write('请先在「词元远程」里连接电脑并启用原生聊天。\n')
  process.exitCode = 1
}
