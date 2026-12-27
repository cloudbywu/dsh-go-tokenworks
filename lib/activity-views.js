// SPDX-License-Identifier: AGPL-3.0-only
import { join } from 'node:path'
import { labels, webhookUrl } from './remote-activity.js'
import { draftField } from './view.js'

const bind = key => ({ $: 'data.' + key })
const cut = (s, n = 72) => Array.from(String(s || '').replace(/\s+/g,' ')).slice(0,n).join('')
const button = (label, action, icon) => ({ label, action, icon })
const controls = (...items) => ({ type:'actions', items })
const text = (value, tone) => ({ type:'text', text:value, ...(tone ? { tone } : {}) })
const card = children => ({ type:'stack', style:{card:'surface',gap:'S',padding:'M'}, children })
const stamp = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit', hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const toast = e => ({ toast:cut(e.message,38) })
const remotePanel = () => ({open:'panel:tw-remote'})
const tasks = () => ({open:'panel:tw-activity'})
const options = () => ({open:'panel:tw-options'})
const goRemote = button('词元远程','remote','computer')
const goTasks = button('任务与提醒','tasks','bell')
const goSettings = button('提醒设置','options','settings')

function line(activity) {
  const {connected,running,pending,unread} = activity.counts()
  if (!connected) return activity.remote.auth.signedIn ? '未连接 · 请打开词元远程' : '未连接 · 请登录远程身份'
  return '运行中 ' + running + '　待处理 ' + pending + '　未读 ' + unread
}

function summary(activity, scope) {
  const cards = activity.children(scope)
  const rows = [text(line(activity))]
  if (cards.length) {
    rows.push({ type:'collapsible',label:'子 Agent · ' + cards.length + ' 项', children:[
      { type:'list', items:cards.slice(0,6).map(t=>({
        title:cut(t.name || t.description || '委派任务',48), subtitle:cut(t.description || t.model),
        trailing:cut(t.status,10),icon:'agent',
      })) },
      ...(cards.length > 6 ? [text('更多记录请在词元远程的会话中查看','muted')] : []),
    ] })
  }
  const recent = activity.prefs.alerts && activity.alerts.find(a=>!a.read)
  if (recent) rows.push(text(stamp.format(recent.when) + '  ' + labels[recent.kind], 'muted'))
  rows.push(controls(goTasks,goRemote))
  return { blocks:rows }
}

function dashboard(activity) {
  const n = activity.counts()
  const blocks = [text(line(activity))]
  if (n.connected) {
    const total = activity.rows.length
    blocks.push({ type:'row', children:[
      {type:'metric',label:'会话',value:total}, {type:'metric',label:'运行中',value:n.running,tone:'info'},
      {type:'metric',label:'待处理',value:n.pending,tone:n.pending?'warn':'muted'},
    ] })
    const busy = activity.rows.filter(r=>r.state !== 'idle')
    if (busy.length) {
      blocks.push(card([text('**进行中的会话**'),{type:'list',items:busy.slice(0,8).map(r=>({
        title:cut(r.title || r.preview || '远程会话'),subtitle:cut(r.workspace,52),icon:'chat',
        trailing:r.state === 'waiting' ? '待处理' : '运行中',tone:r.state==='waiting'?'warn':'info',
        action:{id:'visit',args:{key:r.key,connectionId:r.connectionId}},
      }))}]))
      if (busy.length>8) blocks.push(text('更多会话请在词元远程查看','muted'))
    }
  }
  const entries = activity.alerts.slice(0,12)
  if (!entries.length) blocks.push(text(activity.prefs.alerts ? '暂无提醒。连接后，任务和待办提醒会出现在这里。' : '远程任务提醒已关闭。','muted'))
  else {
    blocks.push(text('**最近提醒**'), {type:'list',items:entries.map(a=>{
      const row = activity.rows.find(r=>r.key===a.key)
      return { title:labels[a.kind], subtitle:stamp.format(a.when)+(row ? ' · '+cut(row.title || row.workspace,48) : ''),
        icon:a.kind==='failed'?'warning':'bell',trailing:a.read?'已读':'未读',tone:a.read?'muted':'info',
        ...(row ? {action:{id:'visit',args:{key:row.key,connectionId:row.connectionId}}} : {}) }
    })})
  }
  if (activity.storageError) blocks.push(text('本地提醒写入失败，请检查存储空间。','bad'))
  blocks.push(controls(goRemote,goSettings))
  if (n.unread) blocks.push(controls(button('全部标为已读',{id:'read',args:{scope:activity.scope}},'check')))
  return { blocks }
}

const names = {
  auto:'自动连接已信任电脑', alerts:'远程任务提醒', attention:'审批与提问',
  finished:'任务完成和停止', failed:'任务失败', connection:'断开与恢复',
  night:'夜间暂停 Webhook（北京时间 22:00–08:00）',
}

function preferenceData(activity, form) {
  const {prefs, connectionId} = activity
  const sharing = activity.sharingState()
  const controls = Object.entries(names).map(([key,name])=>({
    title:name, trailing:prefs[key]?'已开':'已关',tone:prefs[key]?'good':'muted',
    action:{id:'change',args:{key,value:!prefs[key]}},
  }))
  controls.push({title:'完成提醒最短用时',trailing:prefs.minSeconds ? prefs.minSeconds+' 秒':'不限',
    action:{id:'threshold',args:{value:({0:30,30:120,120:0})[prefs.minSeconds]}}})
  const blocks = [{type:'list',items:controls},text('提醒显示在词元任务和状态条中。仅在插件运行且能接收远程事件时更新。','muted')]
  if (activity.connected) {
    const privacy = [
      text('**可选共享 · 当前远程账号和电脑**'),
      text('Webhook 只发送固定事件名和提示语。请使用你信任的 HTTPS 地址，不包含对话、电脑名称和工作区路径。','muted'),
      text(sharing.url ? 'Webhook 已启用' + (activity.webhookState ? ' · ' + activity.webhookState : '') : 'Webhook 未启用'),
    ]
    if (sharing.url) privacy.push({type:'actions',items:[button('关闭并清除地址',{id:'clear-url',args:{connectionId}},'delete')]})
    privacy.push(text('可向新打开的外部 Agent 提供只读的连接状态、运行数和待处理数量。此工具无法查看会话内容、发送消息或审批。','muted'),
      {type:'actions',items:[button(sharing.mcp?'关闭 MCP 共享':'开启 MCP 共享',{id:'share-mcp',args:{connectionId,value:!sharing.mcp}},'agent')]})
    blocks.push(card(privacy))
  } else blocks.push(text('连接电脑后可设置 Webhook 和只读 MCP 共享。','muted'))
  return {blocks,form}
}

const blocksView = title => ({v:2,type:'stack',title,children:[{type:'stack',children:bind('blocks')}]})

export function installActivityViews({dshGo,activity,library,panel,auth}) {
  const feeds = new Set()
  const webhook = draftField('url')
  let shape = null
  let redraw
  const feed = render => (scope,emit) => {
    const send = () => emit(render(scope))
    feeds.add(send)
    send()
    return () => feeds.delete(send)
  }
  const update = () => {
    for (const send of feeds) send()
    const current = activity.connectionId || ''
    if (shape !== null && current !== shape) {
      clearTimeout(redraw)
      redraw = setTimeout(()=>dshGo.refresh?.('tw-options'), 260)
      redraw.unref?.()
      shape = current
    }
  }
  const drop = activity.subscribe(update)
  const sign = auth.subscribe(event=>{
    if (event.type === 'signed-out') activity.observe()
  })
  const change = (key,value) => {
    try { activity.set(key,value) } catch (e) { return toast(e) }
  }
  const share = (id,patch,msg) => {
    try { activity.share(id,patch); return {toast:msg} } catch(e){return toast(e)}
  }
  dshGo.panel('tw-options',{
    view:()=>{
      const view = blocksView('词元设置')
      shape = activity.connectionId || ''
      if (activity.connected) view.children.push({
        type:'form',submit:{id:'webhook',args:{connectionId:activity.connectionId}},
        submitLabel:'保存并启用通知',children:[
          {type:'textField',label:'HTTPS Webhook（可选）',bind:'data.form.url',maxLength:1500,required:true,placeholder:'https://…'},
        ],
      })
      view.children.push(controls(goTasks,goRemote))
      return view
    },
    data:feed(()=>preferenceData(activity, webhook.data)),
    actions:{
      remote:remotePanel,tasks,
      change:(_,e)=>Object.hasOwn(names,e.value?.key) ? change(e.value.key,e.value.value) : undefined,
      threshold:(_,e)=>change('minSeconds',e.value?.value),
      'share-mcp':(_,e)=>typeof e.value?.value==='boolean' ?
        share(e.value.connectionId,{mcp:e.value.value},e.value.value?'已开启只读状态共享':'已关闭状态共享') : undefined,
      'clear-url':(_,e)=>share(e.value?.connectionId,{url:undefined},'已清除 Webhook'),
      webhook:(_,e)=>{
        try {
          const url=webhookUrl(e.value?.values?.['data.form.url'])
          activity.share(e.value.connectionId,{url})
          const form = webhook.clear()
          update()
          return {patch:{form},toast:'已保存，仅向此地址发送固定事件提示'}
        } catch(err){return toast(err)}
      },
    },
  })
  dshGo.panel('tw-activity',{
    view:blocksView('词元任务与提醒'),
    data:feed(()=>dashboard(activity)),
    actions:{
      remote:remotePanel,options,
      visit:(_,e)=>{
        if(!e.value?.connectionId) return {toast:'请刷新任务列表'}
        try {
          panel.visit(library.current(e.value.key,e.value.connectionId))
          return remotePanel()
        } catch(err){return toast(err)}
      },
      read:(_,e)=>{if(e.value?.scope && e.value.scope===activity.scope)activity.mark()},
    },
  })
  // NA v1.5 surfaces do not exist on 2.0/2.1. Their two panels remain usable.
  if (typeof dshGo.settings === 'function') {
    dshGo.settings(feed(()=>({'tw-auto':{checked:activity.prefs.auto},'tw-alert':{checked:activity.prefs.alerts}})))
    dshGo.on('tw-auto',(_,e)=>change('auto',e.value))
    dshGo.on('tw-alert',(_,e)=>change('alerts',e.value))
    dshGo.on('tw-command',remotePanel)
    dshGo.on('tw-tasks',tasks)
  }
  if (typeof dshGo.onEvent === 'function') {
    for (const name of ['app.foreground','session.opened','turn.completed','agent.toolDone']) {
      dshGo.onEvent(name, payload=>activity.event(name,payload))
    }
  }
  for (const [method,id] of [['dock','tw-dock'],['overviewCard','tw-overview']]) {
    if (typeof dshGo[method] === 'function') dshGo[method](id,{
      view:blocksView('词元任务'), data:feed(scope=>summary(activity,scope)),
      actions:{remote:remotePanel,tasks},
    })
  }
  if (typeof dshGo.mcpServer === 'function') {
    dshGo.mcpServer('tw-status-mcp',{name:'tokenworks_status',args:['./lib/status-mcp.js',join(library.store.dir,'mcp-status.json')],
      available:()=>!!activity.connected && activity.sharingState().mcp===true})
  }
  return ()=>{clearTimeout(redraw);drop();sign();feeds.clear()}
}
