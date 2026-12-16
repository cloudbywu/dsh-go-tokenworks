// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// HTTP routes for the remote session source. The patched dsh-go bridge has
// ctx.dshGo.sessionSource and serves /dsh-go/v1/session-sources itself; the
// stock 1.9.2 bridge does not, so this plugin also serves the same JSON
// contract from the engine's webServer. The App's client uses whichever is
// available (it only ever calls the HTTP endpoints).

export function registerSessionSourceRoutes(ctx, source) {
  ctx.inject(['webServer'], (webCtx) => {
    const sendJson = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const readBody = (req, max = 16 * 1024 * 1024) => new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      let over = false
      req.on('data', (chunk) => { size += chunk.length; if (size > max) over = true; else chunks.push(chunk) })
      req.on('end', () => {
        if (over) return reject(Object.assign(new Error('消息过长'), { code: 'too-large' }))
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(new Error('bad json')) }
      })
      req.on('error', reject)
    })
    const text = (value, n) => typeof value === 'string' ? Array.from(value).slice(0, n).join('') : ''
    const pkg = 'dsh-go-tokenworks'

    const handler = async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const rest = url.pathname.slice('/dsh-go/v1/session-sources'.length)
        if (rest === '' || rest === '/') {
          if (req.method !== 'GET') return sendJson(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'GET required' } })
          return sendJson(res, 200, { v: 1, sources: [{ pkg, id: source.id, title: source.title }] })
        }
        if (req.method === 'GET' && (url.searchParams.get('pkg') !== pkg || url.searchParams.get('id') !== source.id)) {
          return sendJson(res, 404, { v: 1, error: { code: 'not-found', message: 'no such session source' } })
        }
        if (rest === '/list') {
          if (req.method !== 'GET') return sendJson(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'GET required' } })
          const data = (await source.list()) ?? {}
          const workspaces = (Array.isArray(data.workspaces) ? data.workspaces : []).slice(0, 80).map((w) => ({ id: text(w?.id, 300), title: text(w?.title, 120), ...(typeof w?.path === 'string' ? { path: text(w.path, 300) } : {}) })).filter((w) => w.id)
          const sessions = (Array.isArray(data.sessions) ? data.sessions : []).slice(0, 200).map((s) => ({ id: text(s?.id, 300), workspaceId: text(s?.workspaceId, 300), title: text(s?.title, 200), state: ['idle', 'running', 'waiting'].includes(s?.state) ? s.state : 'idle', updatedAt: Number.isFinite(s?.updatedAt) ? Math.trunc(s.updatedAt) : 0, ...(typeof s?.preview === 'string' ? { preview: text(s.preview, 200) } : {}) })).filter((s) => s.id)
          return sendJson(res, 200, { v: 1, connected: data.connected !== false, workspaces, sessions,
            ...(data.models ? { models: data.models } : {}),
            ...(data.imageBytes ? { imageBytes: data.imageBytes } : {}),
            ...(data.syncing === true ? { syncing: true } : {}),
            ...(data.loadingWorkspaces === true ? { loadingWorkspaces: true } : {}),
            ...(data.syncError ? { syncError: text(data.syncError, 200) } : {}),
            ...(data.maxPromptChars ? { maxPromptChars: data.maxPromptChars } : {}),
            ...(data.canPrefetch === true ? { canPrefetch: true } : {}),
            ...(data.historyScope ? { historyScope: text(data.historyScope, 100) } : {}),
            ...(data.connectionId ? { connectionId: text(data.connectionId, 100) } : {}) })
        }
        if (rest === '/open') {
          if (req.method !== 'GET') return sendJson(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'GET required' } })
          const sessionId = url.searchParams.get('session') ?? ''
          if (!sessionId) return sendJson(res, 400, { v: 1, error: { code: 'bad-request', message: 'session required' } })
          const data = (await source.open(sessionId, {
            prefetch: url.searchParams.get('prefetch') === '1', connectionId: url.searchParams.get('connectionId'),
            lease: url.searchParams.get('lease') ?? undefined,
            beforeSeq: Number(url.searchParams.get('beforeSeq')) || undefined,
          })) ?? {}
          const kinds = new Set(['user', 'assistant', 'tool', 'notice'])
          const block = (v) => {
            if (!v || typeof v !== 'object' || typeof v.text !== 'string') return undefined
            const clipped = text(v.text, 8000)
            return { text: clipped, ...(v.truncated === true || clipped.length < v.text.length ? { truncated: true } : {}) }
          }
          const items = (Array.isArray(data.items) ? data.items : []).slice(-300).map((it) => {
            const input = block(it?.input)
            const output = block(it?.output)
            return {
              kind: kinds.has(it?.kind) ? it.kind : 'notice',
              text: text(it?.text, 1048576),
              ...(it?.truncated || (typeof it?.text === 'string' && Array.from(it.text).length > 1048576) ? { truncated: true } : {}),
              ...(Number.isFinite(it?.time) ? { time: Math.trunc(it.time) } : {}),
              ...(typeof it?.title === 'string' ? { title: text(it.title, 200) } : {}),
              ...(typeof it?.id === 'string' ? { id: text(it.id, 200) } : {}),
              ...(Number.isFinite(it?.seq) ? { seq: Math.trunc(it.seq) } : {}),
              ...(typeof it?.turnId === 'string' ? { turnId: text(it.turnId, 100) } : {}),
              ...(it?.streaming === true ? { streaming: true } : {}),
              ...(typeof it?.toolName === 'string' ? { toolName: text(it.toolName, 200) } : {}),
              ...(typeof it?.callId === 'string' ? { callId: text(it.callId, 300) } : {}),
              ...(['running', 'ok', 'error', 'denied'].includes(it?.status) ? { status: it.status } : {}),
              ...(['info', 'warning', 'error'].includes(it?.level) ? { level: it.level } : {}),
              ...(input ? { input } : {}),
              ...(output ? { output } : {}),
            }
          }).filter((it) => it.text !== '' || it.title !== undefined)
          return sendJson(res, 200, { v: 1, sessionId, title: text(data.title, 200), ...(typeof data.workspaceId === 'string' ? { workspaceId: data.workspaceId } : {}), ...(typeof data.state === 'string' ? { state: data.state } : {}), items, hasMore: data.hasMore === true || data.items?.length > 300,
            approvals: data.approvals ?? [], questions: data.questions ?? [] })
        }
        if (['/prompt', '/cancel', '/release', '/respond'].includes(rest)) {
          if (req.method !== 'POST') return sendJson(res, 405, { v: 1, error: { code: 'method-not-allowed', message: 'POST required' } })
          const body = await readBody(req)
          if (body?.pkg !== pkg || body?.id !== source.id) return sendJson(res, 404, { v: 1, error: { code: 'not-found', message: 'no such session source' } })
          const sessionId = typeof body?.session === 'string' ? body.session : ''
          if (!sessionId) return sendJson(res, 400, { v: 1, error: { code: 'bad-request', message: 'session required' } })
          if (rest !== '/prompt') {
            const action = rest.slice(1)
            if (typeof source[action] !== 'function') return sendJson(res, 409, { v: 1, error: {code:'not-supported', message:'unsupported action'} })
            await source[action](sessionId, body.connectionId, action === 'release' ? body.lease : body.reply)
            return sendJson(res, 200, { v: 1, ok: true })
          }
          const promptText = typeof body.text === 'string' ? body.text : ''
          if (Array.from(promptText).length > 100000) return sendJson(res, 413, { v: 1, error: { code: 'too-large', message: '消息过长' } })
          if (!promptText.trim() && !body.image) return sendJson(res, 400, { v: 1, error: { code: 'bad-request', message: 'session and text required' } })
          await source.prompt(sessionId, promptText, body.connectionId, body.requestId, body.image)
          return sendJson(res, 200, { v: 1, ok: true })
        }
        return sendJson(res, 404, { v: 1, error: { code: 'route-not-found', message: 'unknown route' } })
      } catch (error) {
        const code = ['too-large', 'not-connected', 'forbidden', 'timeout', 'not-found'].includes(error?.code) ? error.code : 'plugin-error'
        try { sendJson(res, code === 'too-large' ? 413 : 500, { v: 1, error: { code, message: '远程请求未完成' } }) } catch { /* response already sent */ }
      }
    }

    webCtx.effect(() => webCtx.webServer.register({ kind: 'prefix', path: '/dsh-go/v1/session-sources', handler }), 'dsh-go-tokenworks: session-source http routes')
  })
}
