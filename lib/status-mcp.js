// SPDX-License-Identifier: AGPL-3.0-only
// The status feed holds counts only. No ACP key or relay access is needed.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const tool = { name:'remote_status', description:'Read the TokenWorks connection status and task counts only.',
  inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true} }
function status() {
  try {
    const value = JSON.parse(readFileSync(process.argv[2], 'utf8'))
    if (!Number.isSafeInteger(value.pid) || value.pid < 1) throw new Error()
    process.kill(value.pid, 0)
    const result = {connected:value.connected === true}
    for (const key of ['running','waiting','pending','unread']) {
      if (!Number.isSafeInteger(value[key]) || value[key]<0) throw new Error()
      result[key] = value[key]
    }
    return {content:[{type:'text',text:JSON.stringify(result)}]}
  } catch { return {isError:true,content:[{type:'text',text:'TokenWorks status sharing is unavailable.'}]} }
}

createInterface({input:process.stdin}).on('line',line=>{
  let request
  try { request=JSON.parse(line) } catch { return }
  if (request?.id == null) return
  const reply={jsonrpc:'2.0',id:request.id}
  switch (request.method) {
    case 'initialize':
      reply.result={protocolVersion:request.params?.protocolVersion || '2025-06-18',
        capabilities:{tools:{}},serverInfo:{name:'tokenworks_status',version:'0.5.1'}}
      break
    case 'ping': reply.result={}; break
    case 'tools/list': reply.result={tools:[tool]}; break
    case 'tools/call':
      if (request.params?.name === tool.name) reply.result=status()
      else reply.error={code:-32602,message:'Unknown tool'}
      break
    default: reply.error={code:-32601,message:'Method not found'}
  }
  process.stdout.write(JSON.stringify(reply)+'\n')
})
