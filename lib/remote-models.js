// SPDX-License-Identifier: AGPL-3.0-only

// models.list flattens desktop groups to "route/model". A model ID can itself
// contain slashes. Preserve the complete ID for selection and only format labels.
const routes = new Map([
  ['deepseek', ['DeepSeek', 'DeepSeek']],
  ['kimi-code', ['Kimi Code', 'Kimi Code']],
  ['antigravity-acp', ['Antigravity', 'Antigravity（ACP）']],
  ['qoder', ['Qoder', 'Qoder（订阅）']],
  ['codex-chatgpt', ['Codex', 'Codex（ChatGPT 订阅）']],
  ['ustc-llm', ['词元工坊', '中国科大 · 大模型公共服务平台']],
  ['tokenworks', ['词元工坊', '中国科大 · 大模型公共服务平台']],
])

const effortLabels = new Map([
  ['off','关闭'], ['minimal','最低'], ['low','低'], ['medium','中'],
  ['high','高'], ['xhigh','很高'], ['max','最高'],
])

export const effortLabel = level => effortLabels.get(level) || level

// Prefer the explicit companion catalog. Older desktops only send id/label.
// Only a matching school route can use this account's bootstrap metadata.
export function reasoning(model, bootstrap) {
  if (!model) return { levels: [] }
  const school = /^(?:ustc-llm|tokenworks)\/(.+)$/.exec(model.id)
  const entry = school && bootstrap?.models?.find(m => m.id === school[1] && m.reasoning)
  const levels = [...new Set(model.efforts ?? Object.keys(entry?.efforts || {}))]
  const initial = model.efforts ? model.defaultEffort : entry?.defaultEffort
  return { levels, initial: levels.includes(initial) ? initial : undefined }
}

export function desktopModel({ id, label }) {
  const slash = id.indexOf('/')
  if (slash <= 0) return { id, name: label || id }
  const provider = id.slice(0, slash)
  const [source, description] = routes.get(provider) || [provider, provider]
  const name = label?.trim() || id.slice(slash + 1)
  const title = provider === 'deepseek' ? name.replace(/^DeepSeek\s+/i, '') : name
  return { id, name: source + ' · ' + title, description }
}

export function desktopModels(models) {
  const rows = models.map(desktopModel)
  const labels = new Set()
  const duplicates = new Set()
  for (const row of rows) {
    if (labels.has(row.name)) duplicates.add(row.name)
    labels.add(row.name)
  }
  return rows.map(row => duplicates.has(row.name) ? { ...row, name: row.name + ' (' + row.id + ')' } : row)
}
