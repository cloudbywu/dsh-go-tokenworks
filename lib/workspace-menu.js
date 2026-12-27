// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto'
import { digest } from './remote-library.js'
import { desktopModels, effortLabel } from './remote-models.js'

const pageSize = 10
const scopes = {
  created: '仅 ACP 新建的会话',
  workspace: '仅默认工作区',
  all: '全部远程会话',
}
const line = text => Array.from(String(text || '')).slice(0, 110).join('')

// All state is tied to one live connection. Give the view opaque references,
// never accept a phone folder or a caller-supplied path as a desktop workspace.
export function workspaceMenu({ library, refresh, openChat, enable }) {
  const remote = library.remote
  let menu
  const close = () => { menu = undefined }
  const current = () => {
    if (menu && (menu.connectionId !== remote.connection?.connectionId ||
        menu.scope !== remote.historyScope() || remote.connection?.closed)) close()
    return menu
  }

  function start(mode) {
    if (!remote.snapshot({ includeItems: false }).connected) return { toast: '请先连接电脑' }
    const prefs = library.preferences()
    const workspace = remote.workspaces.find(w => w.id === prefs.workspaceId)
    menu = { mode, connectionId: remote.connection.connectionId, scope: remote.historyScope(),
      workspaceId: workspace?.id, modelId: prefs.modelId, effort: prefs.effort,
      access: prefs.access || (mode === 'enable' ? 'created' : 'all') }
    show(mode === 'enable' ? 'scope' : workspace ? 'review' : 'workspace')
  }

  function show(step, page = 0) {
    menu.step = step
    menu.page = page
    menu.token = randomUUID()
    menu.requestId = undefined
    refresh()
  }

  function render() {
    if (!current()) return
    const { step, mode, token, page, access, workspaceId, modelId } = menu
    const workspaces = remote.workspaces
    const workspace = workspaces.find(w => w.id === workspaceId)
    const models = desktopModels(remote.connection.models || [])
    const model = models.find(m => m.id === modelId)
    const { levels } = remote.modelReasoning(modelId)
    const action = (id, args) => ({ id: 'workspace-' + id, args: { token, ...args } })
    const button = (label, id) => ({ label, action: action(id) })
    const data = { headline: '', detail: '', errorText: '', kv: [], hint: '', rows: [], navigation: [], actions: [] }
    const back = button('返回会话列表', 'exit')
    if (step === 'review') {
      data.headline = mode === 'new' ? '新建电脑会话' : '工作区与原生聊天'
      data.detail = mode === 'new' ? '在选中的电脑工作区创建独立会话，打开后再发送第一条消息。' :
        '原生聊天和蜂巢优先使用目录映射，未匹配时使用默认工作区。设置按远程账号和电脑分别保存。'
      data.rows = [
        { title: line(workspace?.title || workspace?.path || '选择电脑工作区'), subtitle: line(workspace?.path || '电脑工作区'),
          icon: 'folder', action: action('workspaces') },
        { title: modelId ? line(model?.name || '模型已失效，请重选') : '电脑默认模型', subtitle: '新会话初始模型',
          icon: 'model', action: action('models') },
      ]
      if (mode !== 'new') {
        data.rows.push({ title: scopes[access], subtitle: 'ACP 可见范围', icon: 'agent', action: action('access') })
        data.hint = '已打开的原生会话可能被同主机的其他 Agent 读取或发消息。更改范围不会删除宿主的缓存。'
      }
      if (levels.length || menu.effort) data.rows.push({
        title: menu.effort ? effortLabel(menu.effort) : '电脑默认档位',
        subtitle: '思考深度', action: action('efforts'),
      })
      data.actions = [mode === 'new' ? button(menu.creating ? '正在创建' : '创建并打开', 'create') :
        button(mode === 'enable' ? '保存并复制命令' : '保存为默认', 'save'), back]
      if (mode === 'settings' && library.preferences().workspaceId) {
        data.actions.push(button('停止默认新建', 'clear'))
        if (workspace) data.navigation.push(button('目录映射','folders'))
      }
      if (mode === 'settings' && model && workspace && workspaceId === library.preferences().workspaceId) {
        data.navigation.push(button('复制独立命令','copy-model'))
        data.hint += '「复制独立命令」用当前所选模型新建 Agent，无需改变默认模型。'
      }
      return data
    }
    let choices
    if (step === 'folders') {
      data.headline = '主机目录映射'
      data.detail = '绑定到电脑工作区 · ' + line(workspace?.title || workspaceId) + ' ' + line(workspace?.path)
      data.hint = '绑定立即保存，默认工作区保持不变。仅匹配原生聊天或蜂巢新建时的完整目录，子目录不会继承。点已有映射即可移除。'
      data.folderForm = action('bind')
      data.form = {folder:''}
      choices = Object.entries(library.preferences().folders || {}).map(([folder, target]) => ({
        id:[folder,target], title:folder, subtitle:workspaces.find(w=>w.id===target)?.title || target,
        trailing:'移除',
      }))
    } else if (step === 'effort') {
      data.headline = '思考深度'
      data.detail = model?.name || '模型已变化'
      choices = [{id:'',title:'电脑默认档位',selected:!menu.effort},
        ...levels.map(id => ({id,title:effortLabel(id),selected:id===menu.effort}))]
    } else if (step === 'scope') {
      data.headline = 'ACP 可见范围'
      data.detail = '蜂巢可读取已打开会话的消息并向其提问。只开放需要协作的内容。插件面板不受此设置影响。'
      const tips = { created: '不导入电脑上原有对话，适合蜂巢协作', workspace: '包含这个工作区已有的对话', all: '包含电脑列表里的全部工作区' }
      choices = Object.keys(scopes).map(id => ({ id, title: scopes[id], subtitle: tips[id], selected: access === id }))
    } else if (step === 'workspace') {
      data.headline = '选择电脑工作区'
      data.detail = workspaces.length ? '点击工作区继续选择初始模型。' :
        remote.connection.workspacesReady ? '请先在电脑上打开一个工作区。' : '正在读取电脑工作区…'
      choices = workspaces.map(w => ({ id: w.id, title: w.title || w.path || w.id, subtitle: w.path, selected: w.id === workspaceId }))
    } else {
      data.headline = '新会话初始模型'
      data.detail = '只影响后续新会话，已有会话保留原来的模型。'
      choices = [{ id: '', title: '电脑默认模型', selected: !modelId },
        ...models.map(m => ({ id: m.id, title: m.name, subtitle: m.description || m.id, selected: m.id === modelId }))]
    }
    data.rows = choices.slice(page * pageSize, (page + 1) * pageSize).map(item => ({
      title: line(item.title), subtitle: line(item.subtitle), ...(item.trailing ? {trailing:item.trailing} : {}),
      ...(item.selected ? { trailing: '已选', tone: 'good' } : {}),
      action: action('pick', { ref: digest(item.id) }),
    }))
    if (page) data.navigation.push(button('上一页', 'prev'))
    if ((page + 1) * pageSize < choices.length) data.navigation.push(button('下一页', 'next'))
    if (workspace && (mode !== 'enable' || step !== 'scope')) data.actions.push(button('返回设置', 'review'))
    data.actions.push(back)
    return data
  }

  const handle = fn => (_scope, event) => {
    const s = current()
    if (!s || event?.value?.token !== s.token) return { toast: '页面已变化，请重新打开' }
    if (s.creating) return { toast: '正在创建会话' }
    try { return fn(s, event.value) } catch (e) { return { toast: line(e.message).slice(0, 38) } }
  }

  return { current, close, render, start, actions: {
    'new-session': () => start('new'),
    'workspace-settings': () => start('settings'),
    'workspace-exit': handle(() => { close(); refresh() }),
    'workspace-copy-model': handle(s => {
      if (s.mode !== 'settings' || s.step !== 'review' || !s.modelId ||
          s.workspaceId !== library.defaultWorkspace().id) return {toast:'请先保存默认工作区并选择模型'}
      return enable(s.modelId)
    }),
    'workspace-review': handle(() => show('review')),
    'workspace-models': handle(() => show('model')),
    'workspace-efforts': handle(() => show('effort')),
    'workspace-folders': handle(s => {
      if (s.mode === 'settings' && s.step === 'review' && s.workspaceId) show('folders')
    }),
    'workspace-bind': handle((s,v) => {
      if (s.step !== 'folders' || !s.workspaceId) return
      library.mapFolder(s.connectionId, v.values?.['data.form.folder'], s.workspaceId)
      show('folders')
      return {toast:'已绑定此目录'}
    }),
    'workspace-workspaces': handle(() => show('workspace')),
    'workspace-access': handle(() => show('scope')),
    'workspace-prev': handle(s => show(s.step, Math.max(0, s.page - 1))),
    'workspace-next': handle(s => show(s.step, s.page + 1)),
    'workspace-pick': handle((s, v) => {
      const match = id => digest(id) === v.ref
      if (s.step === 'folders') {
        const binding = Object.entries(library.preferences().folders || {}).find(match)
        if (!binding) return { toast: '目录映射已变化' }
        library.mapFolder(s.connectionId, binding[0])
        show('folders')
        return {toast:'已移除目录映射'}
      } else if (s.step === 'effort') {
        const effort = remote.modelReasoning(s.modelId).levels.find(match)
        if (!effort && !match('')) return { toast:'思考档位已变化，请重选' }
        s.effort = effort
      } else if (s.step === 'scope') {
        const access = Object.keys(scopes).find(match)
        if (!access) return { toast: '请选择有效范围' }
        s.access = access
      } else if (s.step === 'workspace') {
        const w = remote.workspaces.find(w => match(w.id))
        if (!w) return { toast: '工作区已变化，请重选' }
        s.workspaceId = w.id
      } else if (s.step === 'model') {
        const model = remote.connection.models?.find(m => match(m.id))
        if (!model && !match('')) return { toast: '模型已变化，请重选' }
        if (s.modelId !== model?.id) s.effort = undefined
        s.modelId = model?.id
      } else return
      show(s.workspaceId ? 'review' : 'workspace')
    }),
    'workspace-save': handle(s => {
      if (s.step !== 'review' || s.mode === 'new') return
      library.workspace(s.workspaceId, s.connectionId)
      library.configure(s.connectionId, { workspaceId: s.workspaceId, modelId: s.modelId, effort:s.effort, access: s.access })
      close()
      refresh()
      if (s.mode === 'enable') return enable()
      return { toast: '已保存此电脑的工作区设置' }
    }),
    'workspace-clear': handle(s => {
      if (s.mode !== 'settings') return
      library.configure(s.connectionId, { workspaceId: undefined, modelId: undefined, effort:undefined })
      close()
      refresh()
      return { toast: '已停止原生聊天和蜂巢默认新建' }
    }),
    'workspace-create': handle(s => {
      if (s.step !== 'review' || s.mode !== 'new') return
      const workspace = library.workspace(s.workspaceId, s.connectionId)
      s.requestId ??= randomUUID()
      s.creating = true
      return {
        pending: { label: '新建电脑会话', timeoutMs: 45000 },
        result: async signal => {
          try {
            if (current() !== s || signal?.aborted) return
            const row = await library.create(workspace, { modelId: s.modelId, effort:s.effort, requestId: s.requestId })
            if (current() !== s || signal?.aborted) { library.releaseDraft(row); return }
            close()
            openChat(row)
          } catch (e) { return { toast: line(e.message).slice(0, 38) } }
          finally { s.creating = false }
        },
      }
    }),
  } }
}
