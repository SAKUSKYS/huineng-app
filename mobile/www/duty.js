'use strict'

// The operations lists remain the source of truth for both the queue and the
// original editors. Only replay-specific reads are cached here, per session.
window.duty = (() => {
  const captions = {queue:'值班工作台',replay:'告警回放',journal:'设备履历',review:'巡检复查',
    archive:'现场留档',record:'现场记录'}
  const hour = 3600000
  const cache = new Map(), stack = []
  const canAlarm = ()=>sitePermission('alarms.view')
  const canHistory = ()=>sitePermission('analysis.view','devices.view','monitor.view')
  const iso = ms=>date(ms,true).slice(0,10)
  const join = (...items)=>items.filter(Boolean).join(' · ')
  const orders = ()=>window.workOrders.canRead() ? window.workOrders.data.orders : []
  const visits = ()=>window.inspections.canRead() ? window.inspections.data.records : []
  const alarms = ()=>canAlarm() ? events().filter(a=>Number.isSafeInteger(a.start) && a.start>0) : []
  const eventById = id=>alarms().find(a=>a.id===id)
  let dialog, view, left, right, scroll, info, reload

  function control(name,label,fn) {
    const b = button('duty-icon','',fn)
    b.setAttribute('aria-label',label)
    b.append(icon(name))
    return b
  }
  function close() {
    dialog?.close()
    dialog?.remove()
    stack.length = 0
    dialog = view = left = right = scroll = info = reload = null
  }
  function reset() {
    close()
    cache.clear()
  }
  function back() {
    if (!view) return false
    if (stack.length) {
      view = stack.pop()
      draw()
      scroll.scrollTop = view.scroll
    } else close()
    return true
  }
  function sheet(kind,id) {
    close()
    if (selected?.kind===kind && selected.id===id) return
    const show = ()=>openSheet(kind,id)
    if (!window.fieldOps.guard(show)) show()
  }
  function open(kind,id,device,capture=false) {
    if (!session || sample || !Object.hasOwn(captions,kind)) return
    const record = kind==='record' && view?.kind==='archive' && !view.loading &&
      view.resources.get('留档目录')?.data?.items.find(a=>a.id===id)
    if (kind==='archive' && !window.alarmCapture.permitted() ||
        kind==='record' && !window.alarmCapture.allowed(record)) return
    if (kind==='review' && !window.inspections.canRead() || kind==='replay' && !eventById(id) ||
        !canAlarm() && !window.inspections.canRead() && !window.workOrders.canRead()) return
    if (view) {
      view.scroll = scroll.scrollTop
      stack.push(view)
      if (stack.length>8) stack.shift()
    } else {
      dialog = el('dialog')
      dialog.id = 'duty'
      dialog.setAttribute('aria-labelledby','dutyTitle')
      dialog.oncancel = e=>{ e.preventDefault(); back() }
      const header = el('header')
      const title = el('h2')
      title.id = 'dutyTitle'
      reload = control('refresh','刷新记录',()=>load(true))
      header.append(control('back','返回',back),title,reload)
      info = el('div','duty-info')
      info.setAttribute('role','status')
      scroll = el('div','duty-body')
      left = el('div','duty-left')
      right = el('div','duty-right')
      scroll.append(left,right)
      dialog.append(header,info,scroll)
      document.body.append(dialog)
      dialog.showModal()
    }
    view = {kind,id,device,capture,record,hours:1,limit:40,scroll:0,resources:new Map()}
    if (kind==='archive') Object.assign(view,{days:30,pages:[]})
    scroll.scrollTop = 0
    load(false)
  }
  async function load(manual) {
    const v = view
    if (!v || v.loading) return
    v.loading = true
    const tasks = []
    if (manual && !['review','archive','record'].includes(v.kind) && canAlarm()) tasks.push(refresh())
    if (v.kind==='replay') tasks.push(readReplay(v))
    else if (v.kind==='archive') {
      const before = v.pages[v.pages.length-1]
      const path = 'alarm-captures?days='+v.days+(before?'&before='+before:'')
      if (window.alarmCapture.permitted())
        tasks.push(read(v,'留档目录',path,data=>window.alarmCapture.validDirectory(data,v.days,before)))
    } else if (v.kind==='record') {
      if (window.alarmCapture.allowed(v.record)) tasks.push(readCapture(v,v.record))
    } else {
      if (window.workOrders.canRead()) tasks.push(window.workOrders.reload())
      if (window.inspections.canRead()) tasks.push(window.inspections.reload())
    }
    draw()
    await Promise.all(tasks)
    v.loading = false
    if (view===v) draw()
  }
  function sources() {
    const rows = []
    const {kind,resources} = view
    if (canAlarm() && !['review','archive','record'].includes(kind)) rows.push(['告警',alarmFeed.at,alarmFeed.error])
    if (kind!=='replay' && kind!=='archive' && kind!=='record') {
      for (const [name,api] of [['工单',window.workOrders],['巡检',window.inspections]]) {
        if (api.canRead()) rows.push([name,api.data.received,api.data.problem])
      }
    }
    for (const [name,r] of resources) rows.push([name,r.at,r.error])
    return rows
  }
  function freshness(rows) {
    const offline = window.workOrders.offline()
    const errors = rows.filter(([,at,error])=>error || !at && !view.loading)
    const times = rows.map(([,at])=>at).filter(Boolean)
    const when = times.length ? date(Math.min(...times),true) : ''
    const name = frame().site?.name || chosen?.name || origin
    const status = offline ? '连接中断 · 已失效' : view.loading ? '正在读取…' : ''
    const result = join(name,source(),status,when && (offline || errors.length?'缓存于 ':'更新于 ')+when)
    info.replaceChildren(el('small',offline?'warn':'',result))
    for (const [label,at,error] of errors) {
      info.append(el('small','warn',join(label,error || '未获取',at && '已失效 · '+date(at,true))))
    }
    reload.disabled = !!view.loading
  }
  function signature(rows) {
    const a = ['review','archive','record'].includes(view.kind) ? [] :
      alarms().map(r=>[r.id,r.pointId,r.start,r.end,r.acknowledgedAt,r.workOrderId])
    return JSON.stringify([iso(Date.now()),a,rows.map(([key,at,error])=>[key,key==='告警'?!!at:at,error])])
  }
  // Called from the existing telemetry render loop. A newer receipt alone must
  // not replace the chart or interrupt a touch selection.
  function sync() {
    if (!view) return
    const rows = sources()
    if (signature(rows)!==view.signature) draw()
    else {
      freshness(rows)
      if (view.kind==='queue') updateReadings()
    }
  }
  function draw() {
    $('dutyTitle').textContent = captions[view.kind]
    dialog.dataset.kind = view.kind
    left.replaceChildren()
    right.replaceChildren()
    const rows = sources()
    freshness(rows)
    view.signature = signature(rows)
    ;({queue,journal,review,replay,archive,record})[view.kind]()
  }

  function tabs(root,options,active,select) {
    const strip = el('div','duty-tabs')
    for (const [key,label,count] of options) {
      const btn = button('',label,()=>{ if (key!==active) select(key) })
      btn.dataset.key = key
      btn.setAttribute('aria-pressed',String(key===active))
      if (count!=null) btn.append(el('strong','',count))
      strip.append(btn)
    }
    root.append(strip)
  }
  function line(title,meta,label,action,tone='') {
    const row = action ? button('row','',action) : el('div','row')
    const text = el('div','grow')
    text.append(el('strong','',title),el('small','',meta))
    row.append(text)
    if (label) row.append(el('span','duty-tag '+tone,label))
    if (action) row.append(icon('next'))
    return row
  }
  function list(root,items,make,empty) {
    const box = el('div','group duty-list')
    for (const item of items.slice(0,view.limit)) box.append(make(item))
    if (!items.length) box.append(el('p','empty',view.loading?'正在读取…':empty))
    if (items.length>view.limit) box.append(button('plain','加载更多',()=>{ view.limit+=40; draw() }))
    root.append(box)
  }
  function filter(key) {
    view.filter = key
    view.limit = 40
    scroll.scrollTop = 0
    draw()
  }
  function queue() {
    const user = session.user
    const owners = [user?.name,user?.username,localOperator()?'本机运维':''].filter(Boolean)
    const live = orders().filter(r=>r.status!=='completed')
    const plans = window.inspections.data.plans.filter(p=>p.active).sort((a,b)=>a.nextDue-b.nextDue)
    const today = iso(Date.now())
    const groups = []
    const wo = window.workOrders.canRead(), ip = window.inspections.canRead()
    const orderRow = o=>line(o.title,join(o.id,o.device,o.assignee || '未指派'),
      window.workOrders.statuses[o.status],()=>sheet('order',o.id),o.priority==='urgent'?'urgent':'')
    const planRow = p=>line(p.name,join(p.device,p.id),iso(p.nextDue),()=>sheet('plan',p.id),iso(p.nextDue)<today?'warn':'')
    if (wo) groups.push(['mine',owners.length?'我的待办':'未指派',
      live.filter(o=>owners.length?owners.includes(o.assignee):!o.assignee),orderRow,window.workOrders.data.received])
    if (wo || canAlarm()) {
      const urgent = [...alarms().filter(a=>a.level===3 && a.end==null),...live.filter(o=>o.priority==='urgent')]
      groups.push(['urgent','紧急未结',urgent,r=>r.start ?
        line(r.message,join(alarmNumber(r.id),r.device,date(r.start,true).slice(5,-3)),'未恢复',()=>open('replay',r.id),'urgent') :
        orderRow(r),alarmFeed.at || window.workOrders.data.received])
    }
    if (ip) {
      groups.push(['today','今日巡检',plans.filter(p=>iso(p.nextDue)===today),planRow,window.inspections.data.received],
        ['late','已逾期',plans.filter(p=>iso(p.nextDue)<today),planRow,window.inspections.data.received])
    }
    if (!groups.length) return
    const active = groups.find(([key])=>key===view.filter) || groups.find(g=>g[2].length) || groups[0]
    const [key,label,items,make,at] = active
    tabs(left,groups.map(([k,title,items,,at])=>[k,title,at?items.length:'—']),key,filter)
    const actions = el('div','duty-actions')
    const kit = kind=>{ close(); window.fieldKit.open(kind) }
    if (ip) actions.append(button('','巡检复查',()=>open('review')))
    if (wo && window.fieldKit) actions.append(button('','交接班',()=>kit('handover')))
    if (ip && window.fieldKit?.canDraft()) actions.append(button('','离线巡检',()=>kit('drafts')))
    if (actions.childElementCount) left.append(actions)
    if (window.alarmCapture.permitted()) left.append(line('现场留档','告警前后原始读数','近 30 天',()=>open('archive')))
    right.append(el('h3','',join(label,key==='mine' && owners[0])))
    list(right,items,make,at?'暂无匹配记录':'暂无可用数据')
    if (canHistory() && allPoints().length) {
      const live=el('div','group duty-live')
      const title=el('div','duty-pair')
      title.append(el('h3','','运行快照'),el('small'))
      live.append(title)
      const rows=el('div','duty-meters')
      const points=allPoints()
      const main=primaryPoint(points)
      for (const point of [main,...keyReadings(main)].slice(0,4)) {
        if (!point.device) continue
        const tile=button('', '',()=>sheet('point',point.id))
        tile.dataset.reading=point.id
        tile.append(el('small','',point.name),el('strong'),el('small'))
        rows.append(tile)
      }
      live.append(rows)
      left.append(live)
      updateReadings()
    }
    const recent=alarms().sort((a,b)=>b.start-a.start).slice(0,5)
    if (recent.length) {
      const title=el('div','duty-pair')
      title.append(el('h3','','最近告警'),el('small','',join('待确认 '+alarms().filter(a=>!a.acknowledgedAt).length,'回放')))
      const log=el('div','group')
      for (const a of recent) log.append(line(a.message,join(a.device,date(a.start,true)),
        states[stateOf(a)],()=>open('replay',a.id),a.end==null?'urgent':'ok'))
      right.append(title,log)
    }
  }
  function updateReadings() {
    const box=left.querySelector('.duty-live')
    if (!box) return
    const rows=box.querySelectorAll('[data-reading]')
    const first=pointById(rows[0]?.dataset.reading)
    box.querySelector('.duty-pair small').textContent=join(first?.device,feed.error?'已失效':'',feed.at && date(feed.at))
    for (const row of rows) {
      const p=pointById(row.dataset.reading)
      const stale=p ? reason(p) : '测点已移除'
      row.disabled=!p
      row.children[1].textContent=p ? valueOf(p)+(p.unit?' '+p.unit:'') : '—'
      row.children[2].textContent=stale ? join(stale,p && reading(p).time && '上次 '+date(reading(p).time)) :
        p.quality==='alarm'?'告警':reading(p).time ? date(reading(p).time) : '—'
      row.classList.toggle('warn',!!stale || p?.quality==='alarm')
    }
  }

  function journal() {
    const name = view.id
    const rows = []
    const add = (kind,time,title,meta,show,tone)=>rows.push({kind,time,title,meta,show,tone})
    const labels = {alarm:'告警',visit:'巡检',order:'工单',repair:'维修'}
    const devicePoints = new Set((deviceRows().get(name) || []).map(p=>p.id))
    for (const a of alarms()) {
      if (a.device!==name && !devicePoints.has(a.pointId)) continue
      const show = ()=>open('replay',a.id)
      add('alarm',a.start,a.message,join(alarmNumber(a.id),levels[a.level]),show,'level'+a.level)
      if (a.end) add('alarm',a.end,join(states[stateOf(a)],a.message),alarmNumber(a.id),show,'ok')
    }
    for (const r of visits().filter(r=>r.device===name)) {
      add('visit',r.executedAt,r.planName,join(r.id,r.actor,r.result==='normal'?'正常':'异常',r.note),
        ()=>sheet('visit',r.id),r.result==='normal'?'':'warn')
    }
    for (const o of orders().filter(o=>o.device===name)) {
      const show = ()=>sheet('order',o.id)
      add('order',o.createdAt,o.title,join(o.id,window.workOrders.statuses[o.status],o.assignee),show)
      if (o.completedAt) add('repair',o.completedAt,o.title,join(o.id,o.completion),show,'ok')
    }
    rows.sort((a,b)=>b.time-a.time)
    left.append(el('h3','',name))
    const options = [['all','全部',rows.length]]
    for (const [key,label] of Object.entries(labels)) {
      const count = rows.filter(r=>r.kind===key).length
      if (count) options.push([key,label,count])
    }
    const key = options.some(o=>o[0]===view.filter)?view.filter:'all'
    tabs(left,options,key,filter)
    if (window.inspections.canRead()) left.append(button('plain','巡检复查',()=>open('review',null,name)))
    right.append(el('h3','','最近记录'))
    list(right,rows.filter(r=>key==='all' || r.kind===key),r=>{
      const item = line(r.title,join(date(r.time,true),r.meta),labels[r.kind],r.show,r.tone)
      item.dataset.time = r.time
      return item
    },'该设备暂无可用记录')
  }

  function review() {
    const records = visits().filter(r=>!view.device || view.device===r.device)
      .sort((a,b)=>b.executedAt-a.executedAt || b.id.localeCompare(a.id))
    const byOrder = new Map(orders().map(o=>[o.id,o]))
    const counts = new Map()
    const groupKey = r=>r.planId+'|'+r.device
    const faults = records.filter(r=>r.result==='abnormal')
    for (const r of faults) counts.set(groupKey(r),(counts.get(groupKey(r)) || 0)+1)
    const status = r=>!r.workOrderId?'待转单':window.workOrders.statuses[byOrder.get(r.workOrderId)?.status] || '已转单'
    const repeat = r=>counts.get(groupKey(r))>1
    if (!view.id) {
      const options = [['all','异常记录',faults],['repeat','重复异常',faults.filter(repeat)],
        ['pending','待转单',faults.filter(r=>!r.workOrderId)]]
      if (window.workOrders.canRead()) options.push(['active','整改中',faults.filter(r=>{
        const o = byOrder.get(r.workOrderId)
        return o && o.status!=='completed'
      })])
      const active = options.find(o=>o[0]===view.filter) || options[0]
      if (view.device) left.append(el('h3','',view.device))
      tabs(left,options.map(([key,label,rows])=>[key,label,window.inspections.data.received?rows.length:'—']),active[0],filter)
      left.append(el('small','','重复异常按同一设备、同一计划累计'))
      right.append(el('h3','',active[1]))
      list(right,active[2],r=>line(r.planName,join(r.device,date(r.executedAt,true),r.note,
        repeat(r) && '累计异常 '+counts.get(groupKey(r))+' 次'),status(r),()=>open('review',r.id),
        status(r)==='已完工'?'ok':'warn'),'暂无匹配记录')
      return
    }
    const item = records.find(r=>r.id===view.id)
    if (!item) {
      left.append(el('p','empty',view.loading?'正在读取…':'未找到巡检记录'))
      return
    }
    const related = records.filter(r=>groupKey(r)===groupKey(item))
    const i = related.indexOf(item)
    const total = counts.get(groupKey(item)) || 0
    left.append(el('h3','',item.planName),el('small','',join(item.device,item.planId)))
    const facts = el('div','group')
    facts.append(fields([['同计划巡检',related.length+' 次'],[total>1?'重复异常':'异常',total+' 次']]))
    const fault = related.slice(i).find(r=>r.result==='abnormal')
    if (fault) {
      const order = byOrder.get(fault.workOrderId)
      facts.append(fields([['整改进度',join(fault.id,status(fault))]]))
      if (order) {
        facts.append(line(order.title,join(order.id,order.assignee || '未指派',order.completion),null,()=>sheet('order',order.id)))
        if (order.completedAt) {
          const after = related.find(r=>r.executedAt>order.completedAt)
          facts.append(fields([['完工后巡检',after?join(after.id,after.result==='normal'?'正常':'异常'):'尚无记录']]))
        }
      }
    }
    left.append(facts)
    const actions = el('div','duty-actions')
    actions.append(button('','巡检计划',()=>sheet('plan',item.planId)),button('','设备履历',()=>open('journal',item.device)))
    left.append(actions)
    right.append(el('h3','','前后记录对照'))
    const compare = el('div','duty-compare')
    for (const [label,r] of [['上次',related[i+1]],['本次',item],['下次',related[i-1]]]) {
      const box = el('div','group')
      if (!r) box.append(el('small','',label+' · 暂无记录'))
      else {
        const normal = r.result==='normal'
        const title = el('div','duty-pair')
        title.append(el('strong','',label+' · '+r.id),el('span',normal?'ok':'warn',normal?'正常':'异常'))
        box.append(title,el('small','',join(date(r.executedAt,true),r.actor)),
          el('p','duty-note',r.note || '无补充说明'))
        const checks = el('details')
        checks.append(el('summary','','检查项目'),el('p','duty-note',r.checklist))
        const links = el('div','duty-actions')
        links.append(button('','查看原记录',()=>sheet('visit',r.id)))
        if (r!==item) links.append(button('','以此对照',()=>{ view.id=r.id; draw(); scroll.scrollTop=0 }))
        box.append(checks,links)
      }
      compare.append(box)
    }
    right.append(compare)
  }

  // Keep per-resource failures separate. A denied read must discard the old
  // response even when another part of the replay is still available.
  async function read(v,name,path,validate,key=path) {
    const version = epoch
    const last = cache.get(key)
    v.resources.set(name,last || {})
    const {status,data} = await station.request(origin,path)
    if (version!==epoch) return
    if (status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return
    }
    if (v!==view && !stack.includes(v)) return
    if (status===200 && validate(data)) {
      const result = {data,at:Date.now(),name,key}
      if (cache.size>=24) cache.delete(cache.keys().next().value)
      cache.set(key,result)
      v.resources.set(name,result)
      return data
    }
    const error = !status?'连接中断':status===403?'无查看权限':status===404?'未开放或不存在':
      status===200?'数据格式异常':data.error || '读取失败'
    if (status>=400 && status<500) {
      const revoked = status===403 && ['留档目录','现场留档'].includes(name) ? ['留档目录','现场留档'] : [name]
      for (const [id,r] of cache) if (id===key || status===403 && revoked.includes(r.name)) cache.delete(id)
      for (const prior of [...stack,view]) {
        for (const item of revoked) {
          if (prior.resources.has(item) && (status===403 || prior.resources.get(item).key===key))
            prior.resources.set(item,{error})
        }
      }
    }
    v.resources.set(name,{...cache.get(key),error})
  }
  function readCapture(v,a) {
    const path = 'alarm-capture?id='+a.id
    return read(v,'现场留档',path,d=>window.alarmCapture.valid(d,a),path+'@'+a.pointId+'@'+a.start)
  }

  function archive() {
    if (!window.alarmCapture.permitted()) return left.append(el('p','empty','无查看权限'))
    const {days,pages,resources,loading} = view
    const resource = resources.get('留档目录')
    const data = resource?.data
    function change(days,pages) {
      if (loading) return
      view = {...view,days,pages,resources:new Map()}
      scroll.scrollTop = 0
      load(false)
    }
    tabs(left,[[1,'近 24 小时'],[7,'近 7 天'],[30,'近 30 天']],days,d=>change(d,[]))
    if (!data) {
      right.append(el('p','empty',loading?'正在读取目录…':resource?.error==='未开放或不存在'?
        '本站未提供现场留档':resource?.error || '无查看权限'))
      return
    }
    left.append(el('small','','北京时间 · 查询于 '+window.alarmCapture.stamp(data.generatedAt)))
    const pager = el('div','duty-pair capture-pages')
    const prev = button('','上一页',()=>change(days,pages.slice(0,-1)))
    const next = button('','下一页',()=>change(days,[...pages,data.nextBefore]))
    prev.disabled = loading || !pages.length
    next.disabled = loading || !data.nextBefore
    pager.append(prev,el('small','','第 '+(pages.length+1)+' 页 · '+data.items.length+' 条'),next)
    left.append(pager)
    list(right,data.items,a=>{
      const row = line(a.message,join(a.device,a.pointId,a.gatewayId)+'\n'+window.alarmCapture.stamp(a.start),
        a.value+' '+a.unit,()=>open('record',a.id),'level'+a.level)
      row.disabled = loading
      return row
    },'此时段没有现场留档')
  }

  function record() {
    const a = view.record
    if (!window.alarmCapture.allowed(a)) return left.append(el('p','empty','无查看权限'))
    const resource = view.resources.get('现场留档')
    if (resource?.data) {
      left.append(el('h3','',a.message),el('small','',join(a.device,alarmNumber(a.id),window.alarmCapture.stamp(a.start))))
    }
    const chart = el('div','group duty-chart')
    if (resource?.data) chart.append(el('strong','',a.pointId))
    window.alarmCapture.draw(chart,right,a,resource,view.loading,plot)
    left.append(chart)
  }

  function bounds(a,hours) {
    const half = hours*hour/2
    const now = frame().timestamp && feed.at ? frame().timestamp+Math.max(0,Date.now()-feed.at) : Date.now()
    return {from:a.start-half,to:a.start+half,now,oldest:now-168*hour}
  }
  async function readReplay(v) {
    const a = eventById(v.id)
    v.resources.clear()
    if (!a) return
    const tasks = []
    const validLog = d=>Array.isArray(d.records) && d.records.every(r=>r && Number.isFinite(r.time))
    if (/^simulation-[0-9]{1,15}$/.test(a.id)) {
      tasks.push(read(v,'处置记录','alarm?id='+a.id,d=>d.id===a.id && validLog(d)).then(detail=>{
        if (!view || (!stack.includes(v) && view!==v)) return
        const order = detail?.workOrderId || a.workOrderId
        if (window.workOrders.canRead() && /^WO-[0-9]{1,15}$/.test(order)) {
          return read(v,'工单','workorders?id='+order,d=>d.id===order && d.alarmId===a.id &&
            window.workOrders.valid(d) && validLog(d))
        }
      }))
    }
    const {from,to,now,oldest} = bounds(a,v.hours)
    if (v.capture && window.alarmCapture.allowed(a)) {
      tasks.push(readCapture(v,a))
    } else if (canHistory() && to>oldest && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(a.pointId) && a.pointId.length<=64) {
      // The server rejects future end times and full queries older than 7 days.
      // At either boundary fetch the overlapping window and clip samples below.
      const end = from<oldest+30000 ? Math.floor(oldest+v.hours*hour+30000) : to
      const base = 'history?point='+encodeURIComponent(a.pointId)+'&hours='+v.hours
      const path = end<now ? base+'&end='+end : base
      const unit = pointById(a.pointId)?.unit
      tasks.push(read(v,'历史',path,d=>d.point===a.pointId && (!unit || !d.unit || unit===d.unit) &&
        Array.isArray(d.samples),base+'@'+a.start))
    }
    await Promise.all(tasks)
  }

  function replay() {
    const a = eventById(view.id)
    if (!a) {
      left.append(el('p','empty','未找到该告警'))
      return
    }
    const {hours,resources} = view
    const detail = resources.get('处置记录')?.data
    const order = resources.get('工单')?.data
    const history = resources.get('历史')?.data
    const capture = window.alarmCapture.allowed(a)
    const showCapture = view.capture && capture
    const {from,to,now,oldest} = showCapture ? window.alarmCapture.bounds(a) : bounds(a,hours)
    const stamp = showCapture ? window.alarmCapture.stamp : time=>date(time,true)
    left.append(el('h3','',a.message),el('small','',join(a.device,alarmNumber(a.id),stamp(a.start))))
    const actions = el('div','duty-actions')
    actions.append(button('','告警详情',()=>sheet('alarm',a.id)))
    if (a.device) actions.append(button('','设备履历',()=>open('journal',a.device)))
    left.append(actions)
    const windows = [[1,'前后 30 分钟'],[6,'前后 3 小时']]
    if (capture) windows.push(['capture','现场留档'])
    tabs(left,windows,showCapture?'capture':hours,next=>{
      view = {...view,hours:next==='capture'?hours:next,capture:next==='capture',loading:false,resources:new Map(),cursor:null}
      load(false)
    })
    const point = pointById(a.pointId)
    const chart = el('div','group duty-chart')
    if (a.pointId) chart.append(el('strong','',join(point?.name,a.pointId)))
    if (!a.pointId) chart.append(el('small','','站点告警无关联测点'))
    else if (!canHistory()) chart.append(el('small','','无历史查看权限'))
    else if (showCapture) window.alarmCapture.draw(chart,right,a,resources.get('现场留档'),view.loading,plot)
    else if (to<=oldest) chart.append(el('small','','已超出 7 天历史范围'))
    else if (history) {
      plot(chart,history,from,to)
      const kind = history.source==='ingest'?'现场采集':history.source==='simulation'?'网关上报':'站点历史'
      chart.append(el('small','',join(kind,history.gatewayId || point?.gatewayId,'接收于 '+date(resources.get('历史').at,true),
        to>now && '仅显示已采样时段',from<oldest && '仅显示最近 7 天')))
    } else chart.append(el('small','',view.loading?'正在读取历史…':'历史数据不可用'))
    left.append(chart)
    const associated = alarms().filter(r=>r.id!==a.id && r.start<=to && (r.end==null || r.end>=from) &&
      (a.pointId && a.pointId===r.pointId || a.device && a.device===r.device))
    const timeline = []
    const add = (time,title,meta,action)=>timeline.push({time,title,meta,action})
    add(a.start,'告警发生',levels[a.level])
    for (const r of detail?.records || []) {
      add(r.time,r.kind==='acknowledge'?'确认已读':'处理备注',join(r.actor,r.message))
    }
    if (a.acknowledgedAt && !detail?.records.some(r=>r.kind==='acknowledge')) add(a.acknowledgedAt,'确认已读')
    const end = a.end || detail?.end
    if (end) add(end,a.closedManually || detail?.closedManually?'人工结束':'告警恢复',
      join(detail?.stationRule?.closedBy,detail?.stationRule?.reason))
    const verbs = {create:'创建工单',assignment:'工单指派',status:'工单状态',note:'维修记录'}
    for (const r of [...(order?.records || [])].reverse()) {
      add(r.time,verbs[r.kind] || '工单记录',join(order.id,r.actor,r.message),()=>sheet('order',order.id))
    }
    timeline.sort((a,b)=>a.time-b.time)
    right.append(el('h3','','处置时序'))
    list(right,timeline,r=>line(r.title,join(stamp(r.time),r.meta),null,r.action))
    const relatedOrder = detail?.workOrderId || a.workOrderId
    if (relatedOrder && window.workOrders.canRead() && !order?.records.length) {
      right.append(button('plain','关联工单 · '+relatedOrder,()=>sheet('order',relatedOrder)))
    }
    right.append(el('h3','','关联告警 · '+associated.length))
    list(right,associated,r=>line(r.message,join(stamp(r.start),r.pointId),states[stateOf(r)],
      ()=>open('replay',r.id),'level'+r.level),'该时段同设备、同测点无其他告警')
  }

  // Use the original sample times for both the trace and the cursor. A missing
  // bucket breaks the line. No client interpolation or replay-generated value.
  function plot(chart,data,from,to,capture,trend) {
    const position = trend || view
    const format = trend?.format || String
    const times = new Map()
    for (const s of data.samples) {
      if (Number.isSafeInteger(s?.time) && s.time>=from && s.time<=to) times.set(s.time,s)
    }
    const rows = [...times.values()].sort((a,b)=>a.time-b.time)
    const valid = r=>Number.isFinite(r.value) && r.quality!=='stale'
    const samples = rows.filter(valid)
    if (!samples.length) {
      chart.append(el('p','empty','回放时段内无有效读数'))
      return
    }
    let min = Infinity, max = -Infinity
    for (const s of samples) {
      min = Math.min(min,s.value)
      max = Math.max(max,s.value)
    }
    const step = data.stepMs>0?data.stepMs:position.hours===1?10000:60000
    const x = time=>(time-from)*600/(to-from)
    const y = value=>max===min?80:148-(value-min)*136/(max-min)
    const center = capture ? data.triggerAt : (from+to)/2
    const unit = data.unit || pointById(data.point)?.unit || ''
    const graph = document.createElementNS('http://www.w3.org/2000/svg','svg')
    graph.setAttribute('viewBox','0 0 600 160')
    graph.setAttribute('preserveAspectRatio','none')
    const path = (cls,d)=>{
      const p = document.createElementNS(graph.namespaceURI,'path')
      p.setAttribute('class',cls)
      p.setAttribute('d',d)
      graph.append(p)
      return p
    }
    path('duty-grid','M0 12H600M0 80H600M0 148H600')
    if (!trend) path('duty-event','M'+x(center)+' 0V160')
    if (capture || trend) path('capture-breaks',samples.filter(s=>s.breakBefore).map(s=>'M'+x(s.time)+' 144v16').join(''))
    let d = '', last = null
    for (const s of rows) {
      if (!valid(s)) { last=null; continue }
      const gap = !last || (capture || trend ? s.breakBefore : s.gapBefore || s.time-last.time>step*2)
      d += (gap?'M':'L')+x(s.time).toFixed(2)+' '+y(s.value).toFixed(2)+(gap?'h.01':'')
      last = s
    }
    path('duty-trace',d)
    const cursor = path('duty-cursor','')
    const axis = el('div','duty-pair duty-axis')
    if (trend) {
      axis.append(el('small','',date(from)),el('small','',date(to)))
    } else if (capture) {
      axis.append(el('small','','前 2 分钟'),el('small','warn','触发'),el('small','','后 5 分钟'))
      axis.classList.add('capture-axis')
    } else axis.append(el('small','',date(from)),el('small','warn','事发 '+date(center)),el('small','',date(to)))
    const controls = el('div','duty-pair')
    const value = el('div','duty-reading')
    const prev = control('back','上一个读数',()=>select(index-1))
    const next = control('next','下一个读数',()=>select(index+1))
    controls.append(prev,value,next)
    if (!capture) chart.append(el('small','',join('最低 '+format(min),'最高 '+format(max)+' '+unit)))
    chart.append(graph,axis,controls)
    graph.setAttribute('tabindex','0')
    graph.setAttribute('role','slider')
    graph.setAttribute('aria-label',trend?'虚拟测点读数':'回放读数')
    graph.setAttribute('aria-valuemin','1')
    graph.setAttribute('aria-valuemax',samples.length)
    let index = 0
    function select(i) {
      index = Math.max(0,Math.min(samples.length-1,i))
      const s = samples[index]
      position.cursor = trend && index===samples.length-1 ? null : s.time
      prev.disabled = !index
      next.disabled = index===samples.length-1
      const stamp = capture ? window.alarmCapture.stamp(s.time) : join(date(s.time,true),s.backfilled && '补传')
      value.replaceChildren(el('strong','',format(s.value)+' '+unit),el('small','',stamp))
      graph.setAttribute('aria-valuenow',index+1)
      graph.setAttribute('aria-valuetext',join(stamp,format(s.value)+' '+unit))
      cursor.setAttribute('d','M'+x(s.time)+' 0V160M'+(x(s.time)-6)+' '+y(s.value)+'h12')
      if (capture) capture(index)
    }
    function nearest(time) {
      let i = 0
      while (i+1<samples.length && Math.abs(time-samples[i+1].time)<Math.abs(time-samples[i].time)) i++
      select(i)
    }
    function point(e) {
      const rect = graph.getBoundingClientRect()
      nearest(from+(e.clientX-rect.left)/rect.width*(to-from))
    }
    graph.onpointerdown = e=>{ graph.setPointerCapture(e.pointerId); point(e) }
    graph.onpointermove = e=>{ if (graph.hasPointerCapture(e.pointerId)) point(e) }
    graph.onkeydown = e=>{
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
      e.preventDefault()
      select({ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:samples.length-1}[e.key])
    }
    nearest(position.cursor || (trend ? to : center))
    return select
  }
  return {open,back,reset,sync,plotTrend:(chart,data,from,to,state)=>plot(chart,data,from,to,null,state)}
})()
