// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parse the ai-bootstrap document into the small model catalog this plugin uses.
// The personal model key lives only in memory; callers must not persist it.

export class BootstrapError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BootstrapError'
    this.code = 'bootstrap_invalid'
  }
}

const EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function fail(message) { throw new BootstrapError(message) }

function normaliseEfforts(value) {
  if (value === undefined || value === null || value === false) return null
  if (typeof value !== 'object' || Array.isArray(value)) fail('reasoningEfforts 必须是对象')
  const entries = Object.entries(value)
  if (entries.length === 0) return null
  for (const [level, wire] of entries) {
    if (!EFFORT_ORDER.includes(level)) fail('未知的 reasoningEfforts 档位: ' + level)
    if (wire === null) { if (level !== 'off') fail('只有 off 档位可以为 null'); continue }
    if (typeof wire !== 'string' || wire.length === 0 || wire.length > 32) fail('reasoningEfforts.' + level + ' 无效')
  }
  // Return in canonical UI order.
  const ordered = {}
  for (const level of EFFORT_ORDER) if (Object.hasOwn(value, level)) ordered[level] = value[level]
  return ordered
}

function integer(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** One bootstrap inference model, normalised into the fields used by the adapter. */
export function normaliseModel(raw) {
  if (typeof raw === 'string') raw = { name: raw }
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || raw.name.trim() === '') return null
  const id = raw.name.trim()
  const caps = raw.capabilities ?? {}
  const efforts = normaliseEfforts(raw.reasoningEfforts)
  const defaultEffort = typeof raw.defaultReasoningEffort === 'string' && efforts && Object.hasOwn(efforts, raw.defaultReasoningEffort)
    ? raw.defaultReasoningEffort : undefined
  return {
    id,
    label: typeof raw.labelOverride === 'string' && raw.labelOverride.trim() ? raw.labelOverride.trim() : id,
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    details: typeof raw.details === 'string' ? raw.details : '',
    badge: typeof raw.badge === 'string' ? raw.badge : undefined,
    api: typeof raw.api === 'string' ? raw.api : 'openai-completions',
    vision: caps.vision === true,
    tools: caps.tools !== false,
    reasoning: caps.reasoning === true && !!efforts,
    efforts,
    defaultEffort,
    contextWindow: integer(raw.contextWindow) ?? (raw.supports1m === true ? 1_000_000 : undefined),
    maxOutputTokens: integer(raw.maxOutputTokens),
    isFamilyDefault: raw.isFamilyDefault === true,
    type: typeof raw.type === 'string' ? raw.type : undefined,
  }
}

/**
 * @param {unknown} raw parsed JSON from GET <bootstrapUrl>
 */
export function requireSecureUrl(value, allowInsecureHttp = false) {
  const url = new URL(value)
  const testOnly = allowInsecureHttp && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || (url.protocol !== 'https:' && !testOnly)) {
    fail('登录和模型服务必须使用 HTTPS')
  }
}

export function parseBootstrap(raw, { allowInsecureHttp = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('bootstrap 文档不是对象')
  const gatewayBaseUrl = typeof raw.inferenceGatewayBaseUrl === 'string' ? raw.inferenceGatewayBaseUrl.trim() : ''
  if (!gatewayBaseUrl) fail('bootstrap 缺少 inferenceGatewayBaseUrl')
  let parsed
  try { parsed = new URL(gatewayBaseUrl) } catch { fail('inferenceGatewayBaseUrl 不是合法 URL') }
  requireSecureUrl(gatewayBaseUrl, allowInsecureHttp)
  if (parsed.username || parsed.password || parsed.search || parsed.hash) fail('inferenceGatewayBaseUrl 不能带凭据、查询或片段')
  const apiKey = typeof raw.inferenceGatewayApiKey === 'string' ? raw.inferenceGatewayApiKey : ''
  if (!apiKey) fail('bootstrap 没有下发个人模型 Key')
  const rawModels = Array.isArray(raw.inferenceModels) ? raw.inferenceModels : []
  const models = []
  const seen = new Set()
  for (const item of rawModels) {
    const model = normaliseModel(item)
    if (!model || seen.has(model.id)) continue
    if (model.type === 'image') continue
    if (model.api !== 'openai-completions') continue // the dsh-go adapter speaks chat completions
    seen.add(model.id)
    models.push(model)
  }
  if (models.length === 0) fail('bootstrap 没有可用的对话模型')
  const defaultModel = models.find((model) => model.isFamilyDefault)?.id ?? models[0].id
  const remoteRaw = raw.remote && typeof raw.remote === 'object' ? raw.remote : null
  const remote = remoteRaw && typeof remoteRaw.relay_url === 'string'
    ? {
        relayUrl: remoteRaw.relay_url,
        credentialIssuer: typeof remoteRaw.credential_issuer === 'string' ? remoteRaw.credential_issuer : '',
        credentialJwksUrl: typeof remoteRaw.credential_jwks_url === 'string' ? remoteRaw.credential_jwks_url : '',
      }
    : null
  if (remote) {
    requireSecureUrl(remote.relayUrl, allowInsecureHttp)
    if (remote.credentialJwksUrl) requireSecureUrl(remote.credentialJwksUrl, allowInsecureHttp)
  }
  return {
    gatewayBaseUrl: gatewayBaseUrl.replace(/\/+$/, ''),
    apiKey,
    models,
    defaultModel,
    expiresAt: typeof raw.expiresAt === 'number' ? raw.expiresAt : 0,
    imageModels: Array.isArray(raw.imageModels) ? raw.imageModels : [],
    banner: raw.banner ?? null,
    remote,
  }
}

/** The OpenAI-compatible chat completions endpoint for a bootstrap gateway URL. */
export function chatCompletionsUrl(gatewayBaseUrl) {
  const base = gatewayBaseUrl.replace(/\/+$/, '')
  return base.endsWith('/v1') ? base + '/chat/completions' : base + '/v1/chat/completions'
}