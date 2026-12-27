// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Pure view builders for the dsh-go native panel and composer status strip.
// Views are v1 component trees; dynamic values come from the data model via $ bindings.

export function words(locale) {
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  return en ? EN : ZH
}

const ZH = {
  title: '词元工坊',
  intro: '登录词元工坊（TokenWorks），即可使用学校大模型公共服务平台的模型。点下面按钮获取设备验证码。',
  login: '开始登录',
  pending: '请在浏览器中确认登录',
  pendingHint: '打开登录页并输入验证码（或直接确认），登录完成后自动继续。',
  openPage: '打开登录页',
  copyCode: '复制验证码',
  cancel: '取消登录',
  codeLabel: '验证码',
  linkHint: '打不开？复制下面的链接到浏览器：',
  account: '已登录',
  zjhm: '学工号',
  name: '姓名',
  models: '可用模型',
  refresh: '刷新配置',
  refreshShort: '重试获取配置',
  logout: '退出登录',
  retry: '重试',
  bootstrapError: '登录成功，但获取学校模型配置失败。请检查校园网或 iWAN 代理后重试。',
  loginError: '登录没有完成。',
  footnote: '登录由学校统一身份认证提供服务，本插件不接触你的密码。',
  stripSignedIn: '词元工坊 · 已登录',
  stripPending: '词元工坊 · 待确认',
  stripSignedOut: '词元工坊 · 未登录',
  defaultModel: '默认',
  iwanStart: '开始 iWAN 登录', iwanOpen: '打开 iWAN 登录页', iwanSubmit: '提交 iWAN 回调链接', iwanCallback: 'iWAN 登录后的回调链接',
}

const EN = {
  title: 'TokenWorks',
  intro: 'Sign in to TokenWorks to use the university model gateway. Tap the button below to get a device code.',
  login: 'Sign in',
  pending: 'Confirm in your browser',
  pendingHint: 'Open the sign-in page and enter the code (or just approve). This continues automatically.',
  openPage: 'Open sign-in page',
  copyCode: 'Copy code',
  cancel: 'Cancel',
  codeLabel: 'Code',
  linkHint: 'If the page does not open, copy this link to a browser:',
  account: 'Signed in',
  zjhm: 'Staff/student ID',
  name: 'Name',
  models: 'Models',
  refresh: 'Refresh config',
  refreshShort: 'Retry config',
  logout: 'Sign out',
  retry: 'Retry',
  bootstrapError: 'Signed in, but fetching the school model configuration failed. Check the campus network or iWAN proxy and retry.',
  loginError: 'Sign-in did not complete.',
  footnote: 'Sign-in is provided by the university identity service. This plugin never sees your password.',
  stripSignedIn: 'TokenWorks · signed in',
  stripPending: 'TokenWorks · pending',
  stripSignedOut: 'TokenWorks · signed out',
  defaultModel: 'default',
  iwanStart: 'Start iWAN sign-in', iwanOpen: 'Open iWAN sign-in page', iwanSubmit: 'Submit iWAN callback', iwanCallback: 'iWAN callback URL',
}

export function mainPhase(snapshot) {
  if (snapshot?.pending) return 'pending'
  if (!snapshot?.signedIn) return 'signed-out'
  if (!snapshot?.hasBootstrapKey) return 'bootstrap-error'
  return 'ready'
}

function truncate(text, max = 24) {
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text
}

// DSH Go acknowledges a submitted draft only if its remote value changes.
// Both an absent binding and '' render blank. Alternate the two after success
// without echoing text or changing the binding (which would lose newer edits).
export function draftField(name) {
  let present = true
  return {
    get data() { return present ? { [name]: '' } : {} },
    clear() {
      present = !present
      return { [name]: present ? '' : null }
    },
  }
}

/** Data for the tw-main panel; contains no tokens or model keys. */
export function mainData(snapshot, iwanForm = { callbackUrl: '' }) {
  const s = snapshot ?? {}
  const models = (s.bootstrap?.models ?? []).map((m) => ({
    title: m.label || m.id,
    subtitle: m.description || m.id,
    trailing: m.isFamilyDefault ? '默认' : '',
    icon: 'robot',
  })).slice(0, 30)
  const defaultModel = s.bootstrap?.defaultModel ?? ''
  const defaultLabel = (s.bootstrap?.models ?? []).find((m) => m.id === defaultModel)?.label ?? defaultModel
  const bootstrapError = s.lastBootstrapError?.message ?? ''
  const errorText = s.uiError || bootstrapError
  const pending = s.pending ?? null
  return {
    errorText,
    signedIn: s.signedIn === true,
    modelsReady: s.hasBootstrapKey === true && models.length > 0,
    iwanConnected: s.iwan?.managed === true && !['starting', 'awaiting', 'submitting', 'failed', 'cancelled'].includes(s.iwan?.authState),
    iwanState: s.iwan?.authState ?? 'idle',
    accountLine: s.account ? (s.account.name || s.account.sub) : '',
    kv: s.account ? [
      { label: '姓名', value: s.account.name || '—' },
      { label: '学工号', value: s.account.zjhm || '未获取到学号' },
    ] : [],
    codeText: pending ? (pending.userCode ?? '') : '',
    linkText: pending ? (pending.verificationUriComplete || pending.verificationUri || '') : '',
    modelsLine: models.length ? '共 ' + models.length + ' 个模型，默认：' + (defaultLabel || '—') : '',
    models,
    gateway: s.bootstrap?.gatewayBaseUrl ?? '',
    iwanLine: s.iwan?.line ?? '',
    iwanAuthUrl: s.iwan?.authUrl ?? '',
    iwanAuthLine: s.iwan?.authState ? 'iWAN 登录状态：' + s.iwan.authState : '',
    iwanForm,
    fetchedAt: s.bootstrap?.fetchedAt ?? 0,
  }
}

export function mainView(phase, locale) {
  const w = words(locale)
  if (phase === 'pending') {
    return {
      v: 2,
      type: 'stack',
      title: w.title,
      children: [
        { type: 'text', text: w.pending },
        { type: 'callout', text: w.pendingHint, tone: 'info' },
        { type: 'text', text: { $: 'data.codeText' } },
        { type: 'actions', items: [
          { label: w.openPage, action: 'openLoginPage', icon: 'external' },
          { label: w.copyCode, action: 'copyCode', icon: 'copy' },
        ] },
        { type: 'text', text: w.linkHint, tone: 'muted' },
        { type: 'text', text: { $: 'data.linkText' }, tone: 'muted' },
        { type: 'actions', items: [{ label: w.cancel, action: 'cancelLogin', icon: 'clear' }] },
      ],
    }
  }
  if (phase === 'signed-out') {
    return {
      v: 2,
      type: 'stack',
      title: w.title,
      children: [
        { type: 'text', text: w.intro },
        { type: 'text', text: { $: 'data.errorText' }, tone: 'bad' },
        { type: 'actions', items: [{ label: w.login, action: 'startLogin', icon: 'account' }] },
        { type: 'text', text: w.footnote, tone: 'muted' },
      ],
    }
  }
  if (phase === 'bootstrap-error') {
    return {
      v: 2,
      type: 'stack',
      title: w.title,
      children: [
        { type: 'text', text: { $: 'data.accountLine' } },
        { type: 'callout', text: w.bootstrapError, tone: 'warn' },
        { type: 'text', text: { $: 'data.errorText' }, tone: 'bad' },
        { type: 'actions', items: [
          { label: w.refreshShort, action: 'refreshBootstrap', icon: 'refresh' },
          { label: w.logout, action: 'logout', icon: 'power' },
        ] },
      ],
    }
  }
  return {
    v: 2,
    type: 'stack',
    title: w.title,
    children: [
      { type: 'text', text: { $: 'data.accountLine' } },
      { type: 'keyValue', items: { $: 'data.kv' } },
      { type: 'text', text: { $: 'data.modelsLine' }, tone: 'muted' },
      { type: 'text', text: { $: 'data.iwanLine' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.models' } },
      { type: 'text', text: { $: 'data.iwanAuthLine' }, tone: 'muted' },
      { type: 'text', text: { $: 'data.iwanAuthUrl' }, tone: 'muted' },
      { type: 'actions', items: [
        { label: w.iwanStart, action: 'iwan-start', icon: 'globe' },
        { label: w.iwanOpen, action: 'iwan-open-link', icon: 'external' },
      ] },
      { type: 'form', submit: 'iwan-submit-callback', submitLabel: w.iwanSubmit, children: [
        { type: 'textField', label: w.iwanCallback, bind: 'data.iwanForm.callbackUrl', multiline: true, maxLength: 2000, placeholder: 'com.panabit.mobile://oauth2redirect?code=...' },
      ] },
      { type: 'actions', items: [
        { label: w.refresh, action: 'refreshBootstrap', icon: 'refresh' },
        { label: w.logout, action: 'logout', icon: 'power' },
      ] },
    ],
  }
}

/** Composer strip: at most 24 characters. */
export function stripData(snapshot, locale) {
  const w = words(locale)
  const s = snapshot ?? {}
  if (s.pending) return { text: w.stripPending, icon: 'school', tone: 'warn' }
  if (s.signedIn) {
    const name = s.account?.name ? ' · ' + s.account.name : ''
    return { text: truncate(w.stripSignedIn + name, 24), icon: 'school', tone: 'good' }
  }
  return { text: w.stripSignedOut, icon: 'school' }
}

// ---------------------------------------------------------------------------
// TokenWorks remote (companion) panel

const RZH = {
  needLogin: '未连接。登录与电脑相同的远程账号，首次连接时请在电脑上确认信任。',
  remoteLogin: '登录远程身份', remoteLoginOpen: '打开远程登录页', remoteLoginCopy: '复制验证码', remoteLoginCancel: '取消',
  listHeadline: '远程电脑',
  listDetail: '点一台电脑查看连接状态。首次连接需要在电脑上核对一次。',
  refresh: '刷新电脑列表',
  online: '在线', offline: '不在线', trusted: '已信任', untrusted: '未信任',
  enroll: '请求信任', connect: '连接', back: '返回列表',
  hostDetail: '首次连接：点「请求信任」，在电脑的弹窗里核对 6 位核对码并点「信任」。',
  pairingHeadline: '等待电脑确认',
  pairingDetail: '在词元工坊桌面端的弹窗里核对下面的 6 位核对码，然后点「信任」。',
  pairingCode: '核对码',
  cancel: '取消',
  connected: '已连接',
  sessions: '会话',
  syncing: '同步中…',
  noSessions: '还没有会话。',
  disconnect: '断开连接',
  clearSession: '返回会话列表',
  cancelTurn: '停止这一轮',
  approvalAllow: '允许一次',
  approvalReject: '拒绝',
  pendingApprovals: '待处理审批',
  sessionItems: '会话内容',
}

const REN = {
  needLogin: 'Disconnected. Sign in with the same account as your desktop and confirm trust there on first use.',
  remoteLogin: 'Sign in remote identity', remoteLoginOpen: 'Open remote sign-in page', remoteLoginCopy: 'Copy code', remoteLoginCancel: 'Cancel',
  listHeadline: 'Remote computers',
  listDetail: 'Tap a computer to see its connection. The first connection needs a confirmation on the computer.',
  refresh: 'Refresh computers',
  online: 'Online', offline: 'Offline', trusted: 'Trusted', untrusted: 'Not trusted',
  enroll: 'Request trust', connect: 'Connect', back: 'Back',
  hostDetail: 'First time: tap Request trust, match the 6-digit code in the desktop dialog, then trust.',
  pairingHeadline: 'Waiting for the computer',
  pairingDetail: 'Match the 6-digit code in the TokenWorks desktop dialog, then press Trust there.',
  pairingCode: 'Code',
  cancel: 'Cancel',
  connected: 'Connected',
  sessions: 'Sessions',
  syncing: 'Syncing…',
  noSessions: 'No sessions yet.',
  disconnect: 'Disconnect',
  clearSession: 'Back to sessions',
  cancelTurn: 'Stop this turn',
  approvalAllow: 'Allow once',
  approvalReject: 'Reject',
  pendingApprovals: 'Pending approvals',
  sessionItems: 'Session content',
}

export function remoteWords(locale) {
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  return en ? REN : RZH
}

function stateLabel(state) {
  return state === 'running' ? '运行中' : state === 'waiting' ? '待处理' : '空闲'
}

/** Data for the tw-remote panel (bound rows and actions, no secrets). */
export function remoteData(snap, locale) {
  const w = remoteWords(locale)
  const data = { headline: '', detail: '', errorText: '', kv: [], rows: [], actions: [], navigation: [], hint: '' }
  if (!snap?.signedIn) {
    data.headline = w.listHeadline
    data.detail = w.needLogin
    if (snap?.authPending) {
      data.kv = [{ label: w.pairingCode, value: snap.authPending.userCode }]
      data.actions = [
        { label: w.remoteLoginOpen, action: 'remote-login-open', icon: 'external' },
        { label: w.remoteLoginCopy, action: 'remote-login-copy', icon: 'copy' },
        { label: w.remoteLoginCancel, action: 'remote-login-cancel', icon: 'clear' },
      ]
    } else {
      data.actions = [{ label: w.remoteLogin, action: 'remote-login', icon: 'account' }]
    }
    return data
  }
  if (snap.error) data.errorText = snap.error.message ?? String(snap.error)
  if (snap.connectionError) data.errorText = String(snap.connectionError).slice(0, 2000)
  if (snap.pairing) {
    data.headline = w.pairingHeadline
    data.detail = w.pairingDetail
    data.kv = [{ label: w.pairingCode, value: snap.pairing.code }]
    data.actions = [{ label: w.cancel, action: 'cancel-remote', icon: 'clear' }]
    return data
  }
  if (snap.connected) {
    data.headline = snap.hostName + ' · ' + w.connected
    data.detail = w === REN ? 'Remote sessions' : '远程会话'
    data.kv = [
      { label: w.sessions, value: snap.syncing ? w.syncing : String(snap.sessions.length) },
      { label: w.pendingApprovals, value: String(snap.approvals?.length ?? 0) },
    ]
    data.actions = [{ label: w.disconnect, action: 'disconnect-remote', icon: 'power' }]
    return data
  }
  const host = (snap.hosts ?? []).find((h) => h.hostId === snap.selectedHostId)
  if (host) {
    data.headline = host.name + (w === REN ? ' · Disconnected' : ' · 未连接')
    data.detail = w.hostDetail
    data.kv = [
      { label: w.online, value: host.online ? '是' : '否' },
      { label: w.trusted, value: host.trusted ? w.trusted : w.untrusted },
    ]
    data.actions = host.trusted
      ? [{ label: w === REN ? 'Connect' : '点此连接远程端', action: 'connect-host', icon: 'play' }, { label: w.back, action: 'back-hosts', icon: 'back' }]
      : [{ label: w.enroll, action: 'begin-enroll', icon: 'account' }, { label: w.back, action: 'back-hosts', icon: 'back' }]
    return data
  }
  data.headline = w.listHeadline + (w === REN ? ' · Disconnected' : ' · 未连接')
  data.detail = w.listDetail
  data.rows = (snap.hosts ?? []).map((h) => ({
    title: h.name, subtitle: h.online ? w.online : w.offline, trailing: h.trusted ? w.trusted : w.untrusted, icon: 'computer',
    action: { id: 'select-host', args: { hostId: h.hostId } },
  }))
  data.actions = [{ label: w.refresh, action: 'refresh-hosts', icon: 'refresh' }]
  return data
}

export function remoteView(locale, data) {
  const w = remoteWords(locale)
  return {
    v: 2,
    type: 'stack',
    title: w.listHeadline,
    children: [
      { type: 'text', text: { $: 'data.headline' } },
      { type: 'text', text: { $: 'data.detail' }, tone: 'muted' },
      ...(data?.shortcuts?.length ? [{ type: 'actions', items: { $: 'data.shortcuts' } }] : []),
      ...(data?.folderForm ? [{ type:'form', submit:data.folderForm, submitLabel:'绑定此目录', children:[
        {type:'textField', bind:'data.form.folder', label:'DSH Go 主机目录（绝对路径）', maxLength:512, required:true},
      ] }] : []),
      ...(!data || data.errorText ? [{ type: 'callout', text: { $: 'data.errorText' } }] : []),
      ...(!data || data.kv.length ? [{ type: 'keyValue', items: { $: 'data.kv' } }] : []),
      ...(!data || data.rows.length ? [{ type: 'list', items: { $: 'data.rows' } }] : []),
      { type: 'actions', items: { $: 'data.navigation' } },
      ...(!data || data.hint ? [{ type: 'text', text: { $: 'data.hint' }, tone: 'muted' }] : []),
      { type: 'actions', items: { $: 'data.actions' } },
    ],
  }
}
