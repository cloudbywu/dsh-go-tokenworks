// SPDX-License-Identifier: AGPL-3.0-only
import { desktopModel } from './remote-models.js'

// A parent gets tool calls and their rendered results. Child sessions, inbox
// messages and PTC dispatch events are not part of the companion transcript.
const launch = new Set(['subagent', 'spawn_agent'])
const actions = new Map([
  ['list_agents', '查询状态'], ['wait_agent', '等待任务'],
  ['send_message', '发送消息'], ['interrupt_agent', '请求中断'],
])
const states = new Map([
  ['running', '运行中'], ['idle', '空闲'], ['inactive', '未运行'], ['ready', '就绪'],
  ['completed', '已完成'], ['done', '已完成'], ['failed', '失败'], ['killed', '已终止'],
  ['cancelled', '已取消'], ['stopped', '已停止'], ['pending', '等待中'],
])
const str = value => typeof value === 'string' ? value.trim() : ''
const oneLine = value => str(value).replace(/\s+/g, ' ').slice(0, 160)
function json(text) {
  try { return JSON.parse(text) } catch { return undefined }
}

// Read literal properties only. Never execute desktop code, evaluate template
// expressions or assume a loop ran once per textual call site.
function literal(token) {
  if (!token || !['"', "'", '\x60'].includes(token[0]) || token.at(-1) !== token[0]) return ''
  if (token[0] === '"') return str(json(token))
  if (token[0] === '\x60' && token.includes('\x24{')) return ''
  return token.slice(1, -1).replace(/\\(['"\\\x60])/g, '$1').replace(/\\n/g, '\n')
}

function callsIn(code) {
  if (typeof code !== 'string' || !code.includes('tools')) return []
  const tokens = code.match(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|\x60(?:\\[\s\S]|[^\x60\\])*(?:\x60|$)|[\w$]+|[^\s]/g)?.filter(t => !t.startsWith('//') && !t.startsWith('/*')) || []
  const calls = []
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'tools' || tokens[i + 1] !== '.' || tokens[i + 3] !== '(') continue
    const name = tokens[i + 2]
    if (!launch.has(name) && !actions.has(name)) continue
    const args = Object.create(null)
    calls.push({ name, args })
    if (tokens[i + 4] !== '{') continue
    let depth = 1
    for (let j = i + 5; j < tokens.length && depth; j++) {
      const t = tokens[j]
      if (['{', '(', '['].includes(t)) depth++
      else if (['}', ')', ']'].includes(t)) depth--
      else if (depth === 1 && tokens[j + 1] === ':' && [',', '}'].includes(tokens[j + 3])) {
        const key = literal(t) || t
        if (['name', 'description', 'prompt', 'model', 'provider', 'agent', 'agent_id', 'subagent_id'].includes(key)) {
          args[key] = literal(tokens[j + 2])
        }
      }
    }
  }
  return calls
}

function resultRows(output) {
  const values = []
  function add(value) {
    if (Array.isArray(value)) { for (const row of value) if (row && !Array.isArray(row)) add(row); return }
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value.agents)) add(value.agents)
    if ((str(value.name) && (value.kind === 'activation' || states.has(value.status))) ||
        str(value.subagentId) || (str(value.n) && states.has(value.s))) {
      values.push({ name: str(value.name) || str(value.subagentId) || str(value.n),
        description: str(value.description) || str(value.d), status: states.get(value.status || value.s),
        activation: value.kind === 'activation' || value.kind === 'continuable',
        result: str(value.report) || str(value.summary) || str(value.output) })
    }
  }
  const parsed = json(output)
  if (parsed) add(parsed)
  else for (const line of output.split('\n')) {
    const found = line.match(/^(\S+) \[(running|idle|ready)\](?: parent=\S+ depth=\d+)? — (.+)$/)
    if (found) values.push({ name: found[1], status: states.get(found[2]), description: found[3] })
    else if (/^\s*[\[{]/.test(line)) add(json(line))
  }
  // run_code often prints several activation objects with names or arrows
  // before them. Read only complete, flat activation objects in mixed output.
  if (!parsed && output.includes('activation')) {
    for (const [part] of output.matchAll(/\{[^{}]{1,640}\}/g)) {
      const row = json(part)
      if (row?.kind === 'activation' && str(row.name) && !values.some(v => v.name === row.name)) add(row)
    }
  }
  return values
}

function task(args, name, fallback) {
  const model = str(args.model)
  return {
    name: oneLine(name), description: oneLine(args.description) || oneLine(fallback),
    prompt: str(args.prompt) || str(args.task),
    model: model && args.provider ? desktopModel({ id: args.provider + '/' + model, label: model }).name : model,
  }
}

function toolState(item) {
  if (item.status === 'running') return '调用中'
  if (item.status === 'denied') return '已拒绝'
  if (item.status === 'error') return '调用失败'
  return ''
}

export function agentActivity(item) {
  if (item.kind !== 'tool-call') return
  const tool = item.toolName
  if (tool !== 'run_code' && !launch.has(tool) && !actions.has(tool)) return
  const input = item.input?.text || ''
  const output = item.output?.text || ''
  if (tool === 'run_code' && !/subagent|spawn_agent|wait_agent|list_agents|send_message|interrupt_agent/.test(input)
      && !(item.input?.truncated && output.includes('activation'))) return
  const args = json(input) || {}
  let code = args.code
  // A clipped run_code input can end halfway through the JSON string. Only use
  // the complete escapes before the cutoff, with no attempt to run the fragment.
  if (!code && tool === 'run_code' && item.input?.truncated) {
    const prefix = input.match(/^\s*\{\s*"code"\s*:\s*"((?:\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])|[^"\\])*)/)
    if (prefix) code = json('"' + prefix[1] + '"')
  }
  const calls = tool === 'run_code' ? callsIn(code) : [{ name: tool, args }]
  if (!calls.length && !(item.input?.truncated && output.includes('activation'))) return
  const rows = resultRows(output)
  if (!calls.length) {
    if (!rows.some(r => r.activation)) return
    calls.push({ name: 'subagent', args: {} })
  }
  const launches = calls.filter(c => launch.has(c.name))
  const tasks = []
  const fallback = str(args.description) || (item.title !== tool ? item.title : '')
  const state = toolState(item)
  const started = output.match(/^started (?:background subagent task|subagent) (\S+)\s*$/)
  const timedOut = /"timedOut"\s*:\s*true\b/.test(output)
  const truncated = item.input?.truncated || item.output?.truncated
  const label = launches.length ? '委派任务' : actions.get(calls[0].name)
  for (const call of launches) {
    const name = str(call.args.name)
    const row = name ? rows.find(r => r.name === name) : undefined
    if (!name && rows.length) continue // The actual activation(s) are authoritative.
    const background = started || row?.activation || tool === 'spawn_agent'
    const direct = tool !== 'run_code' && !background
    const status = row?.activation ? '已启动' : state || row?.status || (background ? '已启动' : direct && output ? '已返回' : '调用结束')
    tasks.push({ ...task(call.args, name || started?.[1], fallback), status, truncated,
      result: row?.result || (direct || state === '调用失败' ? output : '') })
  }
  for (const row of rows) {
    if (tasks.some(t => t.name === row.name)) continue
    const matched = launches.find(c => str(c.args.name) === row.name)
    const info = matched?.args || (launches.length === 1 && !launches[0].args.name ? launches[0].args : {})
    tasks.push({ ...task(info, row.name, row.description || fallback), result: row.result, truncated,
      status: row.status || (row.activation ? '已启动' : state || '已回传') })
  }
  if (!tasks.length) {
    const a = calls[0].args
    const name = str(a.agent) || str(a.agent_id) || str(a.subagent_id)
    const status = state || (timedOut ? '等待超时' : label === '请求中断' ? '已请求中断' :
      label === '发送消息' ? '消息已提交' : '已返回')
    tasks.push({ ...task(a, name, fallback || label), status, result: output, truncated })
  }
  const summary = tasks.map(t => [t.name, t.status, t.description, t.model].filter(Boolean).join(' · ')).join('\n')
  const heading = tasks.length > 1 ? label + ' · ' + tasks.length + ' 项' :
    (tasks[0].name || tasks[0].description || label)
  return { title: '子 Agent · ' + heading, summary, tasks }
}

// Combine only explicit observations for a named child on this parent page.
// A wait timeout or successful launch is not evidence that the child is done.
export function agentCards(items) {
  const cards = new Map()
  for (const item of items) {
    const activity = agentActivity(item)
    if (!activity) continue
    for (const t of activity.tasks) {
      const key = t.name || t
      const previous = cards.get(key)
      const keep = previous && !['调用中', '已启动'].includes(t.status)
      cards.set(key, keep ? {
        ...t, description: previous.description || t.description,
        model: t.model || previous.model, prompt: t.prompt || previous.prompt,
        result: t.result || previous.result, truncated: t.truncated || previous.truncated,
      } : t)
    }
  }
  return [...cards.values()].reverse().sort((a, b) => Number(!!b.name) - Number(!!a.name))
}
