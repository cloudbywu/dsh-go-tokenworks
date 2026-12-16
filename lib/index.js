// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// dsh-go-tokenworks plugin entry.
// Wires: TokenWorks device-code login → bootstrap gateway config → a DSH LLM
// adapter (provider "tokenworks") → dsh-go native panel/strip → companion
// remote control of a TokenWorks desktop.
import path from 'node:path'
import { FileStore } from './store.js'
import { TokenWorksAuth, AuthError } from './auth.js'
import { TokenWorksGatewayAdapter, PROVIDER_ID } from './adapter.js'
import { mainPhase, mainData, mainView, stripData } from './view.js'
import { remoteData, remoteView } from './view.js'
import { TokenWorksRemote } from './companion.js'
import { IwanBridge } from './iwan.js'
import { registerSessionSourceRoutes } from './session-source-routes.js'

export const name = 'dsh-go-tokenworks'
export const inject = []

const errorText = (error) => error instanceof AuthError ? error.message : (error?.message ? String(error.message) : '出了点问题，请稍后再试。')
const shortToast = (error) => {
  const text = error?.message ? String(error.message) : '操作失败'
  return Array.from(text).slice(0, 38).join('')
}

/**
 * @param {any} ctx cordis plugin context
 * @param {{dataDir?: string, issuer?: string, bootstrapUrl?: string, clientId?: string, fetchImpl?: typeof fetch}} [config]
 */
export function apply(ctx, config = {}) {
  const options = config ?? {}
  const store = new FileStore({ dir: options.dataDir })
  const auth = new TokenWorksAuth({
    store,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.issuer ? { issuer: options.issuer } : {}),
    ...(options.bootstrapUrl ? { bootstrapUrl: options.bootstrapUrl } : {}),
    ...(options.clientId ? { clientId: options.clientId } : {}),
    ...(options.allowInsecureHttp === true ? { allowInsecureHttp: true } : {}),
  })
  const adapter = new TokenWorksGatewayAdapter({ auth, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
  // Remote tickets are issued only to the TokenWorks *mobile* client. It gets its own
  // OIDC session and its own mobile bootstrap (relay config), separate from the
  // desktop-client session that supplies the desktop model list above.
  const remoteAuth = new TokenWorksAuth({
    store: new FileStore({ dir: path.join(store.dir, 'remote-auth') }),
    clientId: options.remoteClientId ?? 'tokenworks-mobile',
    resource: 'claude-bootstrap-resource',
    allowInsecureHttp: options.allowInsecureHttp === true,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.issuer ? { issuer: options.issuer } : {}),
    ...(options.bootstrapUrl ? { bootstrapUrl: options.bootstrapUrl } : {}),
  })
  const remote = new TokenWorksRemote({ auth: remoteAuth, store, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
  const iwan = new IwanBridge({ log: (m) => ctx.logger?.info?.('[ustc-iwan] ' + m), warn: (m) => ctx.logger?.warn?.('[ustc-iwan] ' + m) })
  if (options.iwan !== false) iwan.start()
  let uiError = ''
  let llmDiag = 'llm: waiting for service'
  const snapshot = () => ({ ...auth.snapshot(), uiError, iwan: iwan.snapshot(), llmDiag })

  // Sign-in and resume both fetch bootstrap. Discover hosts even when this
  // login has no cached host list. Only an already trusted PC can auto-connect.
  let remoteAutoRunning = false
  let remoteAutoBlocked = false
  async function autoConnectRemote() {
    if (remoteAutoRunning || remoteAutoBlocked || !remoteAuth.signedIn) return
    if (!remoteAuth.state.bootstrap?.remote?.relayUrl || (remote.connection && !remote.connection.closed)) return
    remoteAutoRunning = true
    const generation = remote.openGeneration
    try {
      const hosts = await remote.refreshHosts()
      if (remoteAutoBlocked || !remoteAuth.signedIn || remote.openGeneration !== generation) return
      const online = hosts.filter((host) => host.trusted && host.online)
      const chosen = online.find((host) => host.hostId === remote.selectedHostId) ?? online[0]
      if (!chosen) return
      remote.selectHost(chosen.hostId)
      await remote.connect(chosen.hostId)
    } catch (error) {
      if (!remoteAutoBlocked && remoteAuth.signedIn) remote.setError(error)
    } finally {
      remoteAutoRunning = false
    }
  }

  let remoteLogout
  auth.subscribe((event) => {
    if (event.type === 'login-started') uiError = ''
    if (event.type === 'login-failed') uiError = event.error?.message ?? ''
    if (event.type === 'signed-out') {
      remoteLogout = remoteAuth.logout().catch(() => ({ revoked: false }))
    }
  })
  remoteAuth.subscribe((event) => {
    if (event.type === 'signed-out') {
      remoteAutoBlocked = true
      remote.resetForSignOut()
    }
    if (event.type === 'signed-in') remoteAutoBlocked = false
    if (event.type === 'bootstrap-updated') void autoConnectRemote()
  })

  // --- DSH LLM route: "tokenworks". Registration is synchronous and safe with no session.
  ctx.inject(['llm'], (llmCtx) => {
    let registration
    try { registration = llmCtx.llm.registerAdapter([PROVIDER_ID], adapter); llmDiag = 'llm: registered' } catch (error) { llmDiag = 'llm register error: ' + (error?.message ?? error) }
    const announce = () => {
      // dsh-go reloads its model catalog on llm/adapters-updated (not on
      // llm/models-updated), so replace the same route to publish that event.
      try { registration?.replace([PROVIDER_ID]) } catch { /* ignore */ }
      try { llmCtx.emit('llm/models-updated', PROVIDER_ID) } catch { /* older host without events */ }
    }
    const drop = auth.subscribe((event) => {
      if (event.type === 'bootstrap-updated' || event.type === 'signed-in' || event.type === 'signed-out') announce()
    })
    llmCtx.effect(() => () => drop(), 'dsh-go-tokenworks: model catalog listener')
  })

  const sessionSourceDef = {
    id: 'tokenworks',
    title: '词元工坊',
    list: () => {
      // This is a local snapshot. A pending desktop RPC must never block
      // reporting a disconnect to the drawer or conversation page.
      const snap = remote.snapshot()
      if (!snap.connected) return { connected: false, workspaces: [], sessions: [] }
      return {
        workspaces: snap.workspaces ?? [],
        sessions: snap.sessions.map((s) => ({ id: s.id, workspaceId: s.workspaceId ?? '', title: s.title, state: s.state, updatedAt: s.updatedAt, preview: s.preview })),
        connected: true,
        connectionId: remote.connection.connectionId,
        historyScope: remote.historyScope(),
        canPrefetch: true,
        ...(remote.connection.syncError || remote.connection.metadataErrors.size ? { syncError: 'retrying' } : {}),
        ...(remote.connection.sessionsReady !== true ? { syncing: true } : {}),
        ...(remote.connection.workspacesReady !== true ? { loadingWorkspaces: true } : {}),
        ...(remote.connection.models?.length ? { models: remote.connection.models } : {}),
        ...(snap.capabilities.includes('attachments.image') ? { imageBytes: remote.connection.limits.body } : {}),
        maxPromptChars: remote.connection.state.handshake.limits?.maxPromptChars ?? 100000,
      }
    },
    open: async (sessionId, options) => {
      const { summary: row, items: messages, hasMore } = await remote.readSession(sessionId, options)
      // Rich enough for the app to render these through the same DSH chat
      // widgets as a local session (UserBubble / AssistantMessage / ToolRow).
      const items = []
      for (const it of messages) {
        const base = { id: it.id, seq: it.seq, time: it.time, turnId: it.turnId }
        if (it.kind === 'user-message') { items.push({ ...base, kind: 'user', text: it.text ?? '' }); continue }
        if (it.kind === 'assistant-message') { items.push({ ...base, kind: 'assistant', text: it.text ?? '', ...(it.streaming === true ? { streaming: true } : {}) }); continue }
        if (it.kind === 'tool-call') { items.push({ ...base, kind: 'tool', text: it.title || it.toolName || '', title: it.title || it.toolName || '', toolName: it.toolName || '', callId: it.callId || '', status: it.status || 'ok', ...(it.input ? { input: it.input } : {}), ...(it.output ? { output: it.output } : {}) }); continue }
        if (it.kind === 'notice') items.push({ ...base, kind: 'notice', text: it.text ?? '', ...(it.level ? { level: it.level } : {}) })
      }
      const state = remote.sessionConnection(options?.connectionId).state
      const current = entry => entry.sessionId === sessionId
      const approvals = Object.values(state.approvals).filter(current)
      const questions = Object.values(state.questions).filter(current)
      return { title: row?.title ?? '', workspaceId: row?.workspaceId ?? '', state: row?.state ?? '', items, hasMore,
        approvals: approvals.map(a => ({ id: a.id, callId: a.callId, toolName: a.toolName,
          reason: [a.title, a.reason, a.detail?.text].filter(Boolean).join('\n'),
          desktopOnly: a.desktopOnly === true || a.detail?.truncated === true || a.escalation === true })),
        questions: questions.map(q => ({ id: q.id, questions: q.questions })),
      }
    },
    prompt: async (sessionId, text, connectionId, requestId, image) => {
      remote.sessionConnection(connectionId)
      await remote.prompt(sessionId, text, requestId, image)
    },
    release: (sessionId, connectionId, lease) => remote.releaseSession(sessionId, connectionId, lease),
    respond: async (sessionId, connectionId, reply) => {
      const state = remote.sessionConnection(connectionId).state
      if (reply.kind === 'model') return remote.selectSessionModel(sessionId, connectionId, reply.modelId)
      if (!['approval', 'question'].includes(reply.kind)) throw new Error('未知的远程操作')
      const pending = reply.kind === 'approval' ? state.approvals[reply.eventId] : state.questions[reply.eventId]
      if (!connectionId || pending?.sessionId !== sessionId) throw new Error('该请求已失效')
      if (reply.kind === 'approval') {
        if (pending.desktopOnly || pending.escalation || pending.detail?.truncated ||
            !['allow-once', 'reject'].includes(reply.decision)) throw new Error('请在电脑上处理此审批')
        await remote.answerApproval(pending.id, reply.decision)
      } else {
        const answers = pending.questions.map(q => {
          const a = reply.answers?.find(entry => entry.id === q.id)
          if (!a || !Array.isArray(a.selected) || (a.custom && !q.allowCustom)) throw new Error('请检查答案')
          const selected = a.selected.map(label => {
            const values = q.options.filter(o => o.label === label)
            if (values.length !== 1) throw new Error('选项不明确，请在电脑上回答')
            return values[0].id
          })
          return { questionId: q.id, selected, ...(a.custom ? { custom: a.custom } : {}) }
        })
        await remote.answerQuestion(pending.id, answers)
      }
    },
    cancel: async (sessionId, connectionId) => {
      remote.sessionConnection(connectionId)
      await remote.cancel(sessionId)
    },
  }

  // --- dsh-go native surfaces (only present with the dsh-go bridge).
  ctx.inject(['dshGo'], (goCtx) => {
    const dshGo = goCtx.dshGo
    if (typeof dshGo.sessionSource === 'function') {
      dshGo.sessionSource('tokenworks', sessionSourceDef)
    } else {
      registerSessionSourceRoutes(goCtx, sessionSourceDef)
    }

    let lastPhase = mainPhase(snapshot())

    dshGo.on('tw-open', () => ({ open: 'panel:tw-main' }))

    dshGo.panel('tw-main', {
      view: (_scope, caps) => mainView(mainPhase(snapshot()), caps?.locale),
      data: (_scope, emit, caps) => {
        const push = () => emit(mainData(snapshot()))
        push()
        const dropAuth = auth.subscribe(() => {
          push()
          const phase = mainPhase(snapshot())
          if (phase !== lastPhase) {
            lastPhase = phase
            try { dshGo.refresh('tw-main', {}) } catch { /* older bridge */ }
          }
        })
        const dropIwan = iwan.subscribe(push)
        return () => { dropAuth(); dropIwan() }
      },
      actions: {
        startLogin: () => ({
          pending: { label: '正在获取验证码', timeoutMs: 30_000 },
          result: async () => {
            try { await auth.beginLogin(); return { toast: '请在浏览器中确认登录' } }
            catch (error) { uiError = errorText(error); throw error }
          },
        }),
        openLoginPage: () => {
          const pending = auth.pending
          const url = pending?.verificationUriComplete || pending?.verificationUri
          if (!url || !url.startsWith('https://')) return { toast: '暂无登录链接，请先开始登录' }
          return { link: url }
        },
        copyCode: () => {
          const code = auth.pending?.userCode
          if (!code) return { toast: '暂无验证码' }
          return { copy: code, toast: '已复制验证码' }
        },
        cancelLogin: () => { auth.cancelLogin(); uiError = ''; return { toast: '已取消登录' } },
        'iwan-start': () => ({
          pending: { label: '正在获取 iWAN 登录链接', timeoutMs: 45_000 },
          result: async () => {
            try { await iwan.beginAuth(); return { toast: '已生成 iWAN 登录链接' } }
            catch (error) { return { toast: shortToast(error) } }
          },
        }),
        'iwan-open-link': () => {
          const url = iwan.authUrl
          if (!url || !url.startsWith('https://')) return { toast: '请先点「开始 iWAN 登录」' }
          return { link: url }
        },
        'iwan-submit-callback': (_scope, event) => {
          const url = event?.value?.values?.['data.iwanForm.callbackUrl'] ?? ''
          if (typeof url !== 'string' || !url.trim()) return { toast: '请粘贴 iWAN 登录后的回调链接' }
          return {
            pending: { label: '正在提交 iWAN 登录', timeoutMs: 30_000 },
            result: async () => {
              const result = iwan.submitRedirect(url.trim())
              if (result?.error) return { toast: shortToast({ message: result.error }) }
              pokeIwanUntilSettled()
              return { toast: '已提交 iWAN 回调，等待隧道连接', patch: { iwanForm: { callbackUrl: '' } } }
            },
          }
        },
        refreshBootstrap: () => ({
          pending: { label: '正在获取模型配置', timeoutMs: 30_000 },
          result: async () => {
            try { await auth.fetchBootstrap(); return { toast: '模型配置已更新' } }
            catch (error) { uiError = ''; return { toast: shortToast(error) } }
          },
        }),
        logout: () => ({
          pending: { label: '正在退出登录', timeoutMs: 30_000 },
          result: async () => {
            const main = auth.logout()
            const results = await Promise.all([main, remoteLogout])
            const failed = results.some((r) => r && !r.revoked && !r.localOnly)
            return { toast: failed ? '本机已退出，服务端撤销尚未确认' : '已退出登录' }
          },
        }),
      },
    })

    dshGo.panel('tw-remote', {
      view: (_scope, caps) => remoteView(caps?.locale),
      data: (_scope, emit, caps) => {
        const push = () => emit(remoteData({ ...remote.snapshot(), authPending: remoteAuth.pending }, caps?.locale))
        push()
        const dropAuth = remoteAuth.subscribe(push)
        const dropRemote = remote.subscribe(push)
        return () => { dropAuth(); dropRemote() }
      },
      actions: {
        'remote-login': () => ({
          pending: { label: '正在获取远程登录验证码', timeoutMs: 30_000 },
          result: async () => {
            try { await remoteAuth.beginLogin(); return { toast: '请在浏览器中确认远程登录' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'remote-login-open': () => {
          const p = remoteAuth.pending
          const url = p?.verificationUriComplete || p?.verificationUri
          if (!url || !url.startsWith('https://')) return { toast: '请先点「登录远程身份」' }
          return { link: url }
        },
        'remote-login-copy': () => {
          const code = remoteAuth.pending?.userCode
          if (!code) return { toast: '暂无验证码' }
          return { copy: code, toast: '已复制验证码' }
        },
        'remote-login-cancel': () => { remoteAuth.cancelLogin(); return { toast: '已取消远程登录' } },
        'refresh-hosts': () => ({
          pending: { label: '正在获取电脑列表', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.refreshHosts(); return { toast: '电脑列表已刷新' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'select-host': (_scope, event) => { remote.selectHost(event?.value?.hostId ?? null); return undefined },
        'back-hosts': () => { remote.selectHost(null); return undefined },
        'begin-enroll': () => ({
          pending: { label: '等待电脑显示核对码', timeoutMs: 60_000 },
          result: async () => {
            try { await remote.beginEnroll(remote.selectedHostId); return { toast: '请在电脑上确认核对码' } }
            catch (error) { remote.setError(error); throw error }
          },
        }),
        'cancel-remote': () => { remote.disconnect(); return { toast: '已取消' } },
        'connect-host': () => ({
          pending: { label: '正在连接电脑', timeoutMs: 60_000 },
          result: async () => {
            try { await remote.connect(remote.selectedHostId); remoteAutoBlocked = false; return { toast: '已连接电脑' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'disconnect-remote': () => { remoteAutoBlocked = true; remote.disconnect(); return { toast: '已断开' } },
        'open-session': (_scope, event) => ({
          pending: { label: '正在打开会话', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.openSession(event?.value?.sessionId); return { toast: '已打开会话' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'clear-session': () => { remote.clearSession(); return undefined },
        'refresh-sessions': () => ({
          pending: { label: '正在刷新会话', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.connection.reconcileSessions(); return { toast: '会话已刷新' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'cancel-session': () => ({
          pending: { label: '正在停止这一轮', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.cancel(remote.sessionId); return { toast: '已请求停止' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'approval-allow': (_scope, event) => ({
          pending: { label: '正在提交审批', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.answerApproval(event?.value?.id, 'allow-once'); return { toast: '已允许这一次' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
        'send-prompt': (_scope, event) => {
          const text = event?.value?.values?.['data.form.prompt'] ?? ''
          if (typeof text !== 'string' || text.trim() === '') return { toast: '请先输入要发送的消息' }
          if (!remote.connection || !remote.sessionId) return { toast: '请先连接电脑并打开一个会话' }
          return {
            pending: { label: '正在发送消息', timeoutMs: 30_000 },
            result: async () => {
              try { await remote.prompt(remote.sessionId, text); return { toast: '已发送到电脑', patch: { form: { prompt: '' } } } }
              catch (error) { remote.setError(error); return { toast: shortToast(error) } }
            },
          }
        },
        'approval-reject': (_scope, event) => ({
          pending: { label: '正在提交审批', timeoutMs: 30_000 },
          result: async () => {
            try { await remote.answerApproval(event?.value?.id, 'reject'); return { toast: '已拒绝' } }
            catch (error) { remote.setError(error); return { toast: shortToast(error) } }
          },
        }),
      },
    })

    dshGo.strip('tw-status', (_scope, emit, caps) => {
      const push = () => emit(stripData(snapshot(), caps?.locale))
      push()
      return auth.subscribe(push)
    })
  })

  let iwanPoll = null
  const pokeIwanUntilSettled = () => {
    if (iwanPoll) clearTimeout(iwanPoll)
    let tries = 0
    const loop = () => {
      iwan.poke()
      const state = iwan.snapshot().authState
      if ((state === 'starting' || state === 'awaiting' || state === 'submitting') && tries < 120) {
        tries++
        iwanPoll = setTimeout(loop, 1000)
        iwanPoll.unref?.()
      }
    }
    loop()
  }

  ctx.effect(() => () => { remoteAutoBlocked = true; if (iwanPoll) clearTimeout(iwanPoll); remote.dispose(); auth.dispose(); remoteAuth.dispose(); return iwan.dispose() }, 'dsh-go-tokenworks: lifecycle')

  // Rehydrate after an engine restart: refresh tokens and refetch bootstrap.
  void auth.resume().catch(() => {})
  void remoteAuth.resume().then(autoConnectRemote).catch(() => {})
}
