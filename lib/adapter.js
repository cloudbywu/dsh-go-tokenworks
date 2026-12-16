// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// DSH LlmAdapter for the TokenWorks university model gateway (OpenAI chat-completions SSE).
// Duck-typed on purpose: the dsh-go engine ships its own @deepseek-ai/dsh-llm copy,
// so this plugin only relies on the documented adapter method shapes.
import { chatCompletionsUrl, requireSecureUrl } from './bootstrap.js'

export const PROVIDER_ID = 'tokenworks'
export const PROVIDER_NAME = '中国科大 · 大模型公共服务平台'

const EFFORT_NAMES = { off: '不思考', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' }

/** Remove the plugin's private model fields before exposing a model to DSH. */
function publicModel(provider, model) {
  return {
    provider,
    id: model.id,
    name: model.badge ? model.label + ' · ' + model.badge : model.label,
    description: model.description || undefined,
    inputModalities: ['text'],
  }
}

function toOpenAiMessages(messages) {
  const out = []
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const content = Array.isArray(message.content) ? message.content : []
    const texts = []
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
    }
    const text = texts.join('')

    if (message.role === 'system') {
      if (text) out.push({ role: 'system', content: text })
    } else if (message.role === 'developer') {
      // Tool-addition/removal declarations are already included in the complete
      // tools list sent with this request. Free text (uncommon) goes in as system.
      if (text) out.push({ role: 'system', content: text })
    } else if (message.role === 'user') {
      const parts = []
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string') parts.push({ type: 'text', text: block.text })
        else if (block?.type === 'image') parts.push({ type: 'text', text: '[图片]' })
        else if (block?.type === 'file') parts.push({ type: 'text', text: '[文件]' })
      }
      if (parts.length === 1 && parts[0].type === 'text') out.push({ role: 'user', content: parts[0].text })
      else if (parts.length > 0) out.push({ role: 'user', content: parts })
    } else if (message.role === 'assistant') {
      const toolCalls = []
      const reasoning = []
      for (const block of content) {
        if (block?.type === 'tool-call') {
          toolCalls.push({
            id: String(block.id ?? ''),
            type: 'function',
            function: { name: block.name ?? '', arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}) },
          })
        } else if (block?.type === 'reasoning' && typeof block.text === 'string') {
          reasoning.push(block.text)
        }
      }
      const entry = { role: 'assistant', content: text }
      if (toolCalls.length) entry.tool_calls = toolCalls
      if (reasoning.length) entry.reasoning_content = reasoning.join('')
      out.push(entry)
    } else if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: String(message.toolCallId ?? message.source?.callId ?? ''),
        content: text,
      })
    }
  }
  return out
}

function toOpenAiTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return []
  const out = []
  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string' || !tool.name) continue
    out.push({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: tool.parameters ?? { type: 'object', properties: {} },
      },
    })
  }
  return out
}

function classifyStatus(status, messageText) {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  if (status === 404) return 'MODEL_UNSUPPORTED'
  if (status >= 500) return 'SERVER'
  if (/context (length|window)|maximum context|too many tokens|超出.*上下文/i.test(messageText)) return 'CONTEXT_WINDOW_EXCEEDED'
  return 'HTTP_' + status
}

function failure(code, message, extra = {}) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message, ...extra } } }
}

function retryAfterMs(headers) {
  const raw = headers?.get?.('retry-after')
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return Math.max(0, Math.floor(seconds * 1000))
  const date = Date.parse(raw)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

/**
 * Turn an OpenAI-compatible SSE body into DSH StreamChunks.
 * The caller must pass a Response whose body is a ReadableStream.
 */
export async function* chunksFromSse(response, { signal } = {}) {
  const blocks = new Map() // our block index -> { kind, text, name, id, args }
  let nextIndex = 0
  let reasoning = null, textBlock = null, finished = false, done = false
  let lastFinishReason = null
  let eventLines = []
  let buffer = ''
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const encoder = new TextEncoder()

  const startBlock = (blockType) => {
    const index = nextIndex++
    const block = { index, kind: blockType, text: '', name: undefined, id: undefined, args: '' }
    blocks.set(index, block)
    return block
  }
  const closeBlock = (block) => {
    if (!block) return undefined
    if (block.kind === 'text') return { type: 'block-end', index: block.index, block: { type: 'text', text: block.text } }
    if (block.kind === 'reasoning') return { type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } }
    if (block.kind === 'tool-call') {
      const args = block.args.length > 0 ? block.args : '{}'
      return { type: 'block-end', index: block.index, block: { type: 'tool-call', id: block.id, name: block.name ?? '', arguments: args } }
    }
    return undefined
  }
  function* closeOpen(exceptTool = null) {
    if (reasoning) { const chunk = closeBlock(reasoning); reasoning = null; if (chunk) yield chunk }
    if (textBlock && textBlock !== exceptTool) { const chunk = closeBlock(textBlock); textBlock = null; if (chunk) yield chunk }
  }

  function* processDelta(delta) {
    if (!delta || typeof delta !== 'object') return
    const reasoningText = typeof delta.reasoning_content === 'string' ? delta.reasoning_content
      : typeof delta.reasoning === 'string' ? delta.reasoning : undefined
    if (reasoningText) {
      if (!reasoning) {
        yield* closeOpen()
        reasoning = startBlock('reasoning')
        yield { type: 'block-start', index: reasoning.index, blockType: 'reasoning' }
      }
      reasoning.text += reasoningText
      yield { type: 'reasoning-delta', index: reasoning.index, text: reasoningText }
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      if (!textBlock) {
        yield* closeOpen()
        textBlock = startBlock('text')
        yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
      }
      textBlock.text += delta.content
      yield { type: 'text-delta', index: textBlock.index, text: delta.content }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        const callIndex = Number.isInteger(call?.index) ? call.index : 0
        let block = null
        for (const existing of blocks.values()) if (existing.toolIndex === callIndex) { block = existing; break }
        if (!block) {
          yield* closeOpen()
          block = startBlock('tool-call')
          block.toolIndex = callIndex
          yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        }
        // Gate identity-bearing events until we have the full (possibly
        // fragmented) name and the gateway's id, even for interleaved tools.
        if (typeof call.id === 'string' && call.id) block.id = call.id
        const part = call.function?.name
        if (typeof part === 'string' && part && part !== block.name) {
          block.name = part.startsWith(block.name ?? '') ? part : (block.name ?? '') + part
        }
        if (typeof call.function?.arguments === 'string') block.args += call.function.arguments
      }
    }
  }

  function* handleEvent(dataText) {
    if (dataText.trim() === '[DONE]') { done = true; return }
    let doc
    try { doc = JSON.parse(dataText) } catch {
      finished = true
      yield failure('TRANSPORT', '模型流包含无法解析的事件')
      return
    }
    if (doc?.error) {
      yield failure('SERVER', String(doc.error.message ?? doc.error).slice(0, 500))
      finished = true
      return
    }
    const choice = Array.isArray(doc?.choices) ? doc.choices[0] : undefined
    if (choice) {
      if (choice.delta) yield* processDelta(choice.delta)
      if (typeof choice.finish_reason === 'string' && choice.finish_reason) lastFinishReason = choice.finish_reason
    }
    if (doc?.usage) {
      const prompt = Number(doc.usage.prompt_tokens) || 0
      const completion = Number(doc.usage.completion_tokens) || 0
      const cached = Number(doc.usage.prompt_tokens_details?.cached_tokens ?? doc.usage.prompt_cache_hit_tokens) || 0
      const reasoningTokens = Number(doc.usage.completion_tokens_details?.reasoning_tokens) || 0
      yield {
        type: 'usage',
        usage: {
          inputTokens: Math.max(0, prompt - cached),
          outputTokens: completion,
          ...(Number.isFinite(doc.usage.total_tokens) ? { totalTokens: doc.usage.total_tokens } : {}),
          ...(cached ? { cacheReadTokens: cached } : {}),
          ...(reasoningTokens ? { reasoningTokens } : {}),
        },
      }
    }
  }

  try {
    stream: for await (const part of response.body) {
      if (signal?.aborted) break
      buffer += decoder.decode(part, { stream: true })
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line === '') {
          if (eventLines.length) {
            const payload = eventLines.join('\n')
            eventLines = []
            yield* handleEvent(payload)
            if (finished) return
            if (done) break stream
          }
        } else if (line.startsWith('data:')) {
          eventLines.push(line.slice(5).replace(/^ /, ''))
        }
      }
    }
    if (!done && buffer) { buffer += decoder.decode(); for (const line of buffer.split('\n')) if (line.startsWith('data:')) eventLines.push(line.slice(5).trim()) }
    if (eventLines.length && !done) yield* handleEvent(eventLines.join('\n'))
    if (finished) return
  } catch (error) {
    if (signal?.aborted) {
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '已取消' } } }
      return
    }
    yield failure('TRANSPORT', '读取模型流失败: ' + (error?.message ?? String(error)))
    return
  }

  if (signal?.aborted) {
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '已取消' } } }
    return
  }
  if (lastFinishReason === null && (!done || !blocks.size)) {
    yield failure('STREAM_CLOSED', '模型流在结束前中断。')
    return
  }
  yield* closeOpen()
  for (const block of blocks.values()) {
    if (block.kind === 'tool-call' && !block.closed) {
      if (!block.id || !block.name) {
        yield failure('STREAM_CLOSED', '模型流缺少工具调用编号或名称')
        return
      }
      yield { type: 'tool-call-delta', index: block.index, id: block.id, name: block.name, argumentsDelta: block.args }
      block.closed = true
      yield closeBlock(block)
    }
  }
  const reason = lastFinishReason === 'length' ? { kind: 'max-tokens' }
    : lastFinishReason === 'tool_calls' || lastFinishReason === 'function_call' ? { kind: 'tool-calls' }
    : lastFinishReason === 'content_filter' ? { kind: 'error', failure: { code: 'CONTENT_REFUSED', message: '模型拒绝了这次请求。' } }
    : { kind: 'stop' }
  yield { type: 'finish', reason }
}

export class TokenWorksGatewayAdapter {
  /**
   * @param {{ auth: import('./auth.js').TokenWorksAuth, fetchImpl?: typeof fetch, providerId?: string }} options
   */
  constructor(options) {
    this.auth = options.auth
    this.fetchImpl = options.fetchImpl ?? fetch
    this.providerId = options.providerId ?? PROVIDER_ID
  }

  providerInfo(provider) { return { id: provider, name: PROVIDER_NAME } }
  providerRetryPolicy() { return undefined }
  imageRequestPricing() { return undefined }
  imageRequestTarget(_provider, _model, image) {
    return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
  }

  models() { return this.auth.state.bootstrap?.models ?? [] }
  modelInfo(modelId) { return this.models().find((m) => m.id === modelId) ?? { id: modelId, label: modelId, description: '', efforts: null, defaultEffort: undefined, vision: false } }

  async listModels(provider) {
    if (provider !== this.providerId) return []
    return this.models().map((model) => publicModel(provider, model))
  }

  async resolveModel(provider, model, _signal) {
    const info = this.modelInfo(model)
    const result = {
      ...publicModel(provider, info),
      inputModalities: ['text'],
    }
    if (info.contextWindow) result.context = { contextWindow: info.contextWindow }
    if (info.maxOutputTokens) result.defaultMaxTokens = info.maxOutputTokens
    if (info.efforts) {
      result.reasoning = {
        efforts: Object.keys(info.efforts).map((level) => ({ id: level, name: EFFORT_NAMES[level] ?? level })),
        ...(info.defaultEffort ? { defaultEffort: info.defaultEffort } : {}),
      }
    }
    return result
  }

  async prepareCall(provider, model, signal) {
    return { model: await this.resolveModel(provider, model, signal), stream: (options) => this.stream(options) }
  }

  async *stream(options) {
    let config
    try { config = await this.auth.ensureBootstrap() } catch { config = null }
    if (!config?.apiKey) {
      yield failure('MISSING_CREDENTIAL', '尚未登录词元工坊或没有可用的模型配置，请先在「词元工坊」面板里登录。')
      return
    }
    try { requireSecureUrl(config.gatewayBaseUrl, this.auth.allowInsecureHttp) } catch {
      yield failure('AUTH', '模型网关必须使用 HTTPS')
      return
    }
    const info = this.modelInfo(options.model)
    const wire = info.efforts && options.reasoningEffort !== undefined ? info.efforts[options.reasoningEffort] : undefined
    if (options.reasoningEffort !== undefined && info.efforts && !Object.hasOwn(info.efforts, options.reasoningEffort)) {
      yield failure('UNSUPPORTED_REASONING_EFFORT', '这个模型不支持所选思考档位: ' + options.reasoningEffort)
      return
    }
    const messages = toOpenAiMessages(options.messages ?? [])
    if (typeof options.system === 'string' && options.system) messages.unshift({ role: 'system', content: options.system })
    const tools = toOpenAiTools(options.tools)
    const body = {
      model: options.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(wire !== undefined && wire !== null ? { reasoning_effort: wire } : {}),
      ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : (info.maxOutputTokens ? { max_tokens: info.maxOutputTokens } : {})),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(Array.isArray(options.stop) && options.stop.length ? { stop: options.stop } : {}),
      ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    }
    const headers = {
      authorization: 'Bearer ' + config.apiKey,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    }
    if (options.sessionId) headers['x-tokenworks-session-id'] = String(options.sessionId).slice(0, 200)

    let response
    try {
      response = await this.fetchImpl(chatCompletionsUrl(config.gatewayBaseUrl), {
        method: 'POST', headers, body: JSON.stringify(body), signal: options.signal,
      })
    } catch (error) {
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '已取消' } } }
        return
      }
      const message = error?.name === 'TimeoutError' ? '请求学校模型超时。' : '无法连接学校模型网关: ' + (error?.message ?? String(error))
      yield failure('TRANSPORT', message)
      return
    }
    if (!response.ok) {
      let text = ''
      try { text = (await response.text()).slice(0, 1000) } catch { /* ignore */ }
      let detail = ''
      try { detail = JSON.parse(text)?.error?.message ?? JSON.parse(text)?.message ?? '' } catch { detail = text }
      const retryMs = retryAfterMs(response.headers)
      yield failure(classifyStatus(response.status, detail || text), ('学校模型网关返回 ' + response.status + (detail ? '：' + String(detail).slice(0, 300) : '')), {
        status: response.status,
        ...(retryMs === undefined ? {} : { providerRetryAfterMs: retryMs }),
      })
      return
    }
    if (!response.body) { yield failure('EMPTY_RESPONSE', '学校模型网关没有返回响应体。'); return }
    yield* chunksFromSse(response, { signal: options.signal })
  }
}