'use strict'

// The plan and visit lists are snapshots from the current site. They are read
// together when the operator opens the workspace, independently of telemetry.
window.inspections = (() => {
  const segments = {
    plans:{all:'全部计划',late:'已逾期',today:'今日应检',paused:'已暂停'},
    records:{all:'全部记录',normal:'正常',abnormal:'异常',pending:'待转单'}
  }
  const initial = ()=>({plans:[],records:[],devices:[],received:0,problem:''})
  let state=initial(), view='plans', phase='all', limit=40, day='', sequence=0
  let loading=false, writing=false, currentDay=''
  const canRead = ()=>sitePermission('inspections.view')
  const canWrite = ()=>canRead() && !state.denied && !session.user?.sso &&
    (localOperator() || session.user?.permissions?.includes('inspections.manage'))
  const blocked = ()=>loading || writing || window.workOrders.busy || window.workOrders.offline() || !!state.problem
  const record = id=>state.records.find(r=>r.id===id)
  const plan = id=>state.plans.find(p=>p.id===id)
  function canConvert(id) {
    const r = record(id)
    return canRead() && window.workOrders.canWrite() && !blocked() && r?.result==='abnormal' && !r.workOrderId
  }
  function validPlan(p) {
    return p && /^IP-[0-9]{1,15}$/.test(p.id) && Number.isSafeInteger(p.revision) && p.revision>0 &&
      [p.device,p.name,p.checklist].every(v=>typeof v==='string' && v.trim()) &&
      Number.isInteger(p.intervalDays) && p.intervalDays>0 && p.intervalDays<=365 &&
      Number.isSafeInteger(p.nextDue) && p.nextDue>0 && typeof p.active==='boolean'
  }
  function validRecord(r) {
    return r && /^IR-[0-9]{1,15}$/.test(r.id) && /^IP-[0-9]{1,15}$/.test(r.planId) &&
      [r.device,r.planName,r.checklist,r.actor,r.note].every(v=>typeof v==='string') &&
      Number.isSafeInteger(r.dueAt) && Number.isSafeInteger(r.executedAt) &&
      ['normal','abnormal'].includes(r.result) && (r.workOrderId==null || /^WO-[0-9]{1,15}$/.test(r.workOrderId))
  }
  const iso = ms=>date(ms,true).slice(0,10)
  function status(p) {
    if (!p.active) return 'paused'
    const due = iso(p.nextDue)
    return due===currentDay ? 'today' : due<currentDay ? 'late' : 'future'
  }
  function matches(item,key) {
    if (key==='all') return true
    if (view==='plans') return status(item)===key
    return key==='pending' ? item.result==='abnormal' && !item.workOrderId : item.result===key
  }
  function panel() {
    const open = window.fieldOps.is('inspections')
    $('newPlan').hidden = !open || !canWrite()
    if (!open) return
    $('newPlan').disabled = blocked() || !state.devices.length
    $('ipReload').disabled = loading || writing
    for (const row of $('ipList').querySelectorAll('[data-create-plan]')) row.disabled = $('newPlan').disabled
    if (currentDay!==iso(Date.now())) renderList()
  }
  function clearFilters() {
    day = ''
    phase = 'all'
    limit = 40
    $('ipSearch').value = $('ipDevice').value = ''
  }
  function devices(preferred) {
    const options = $('ipDevice')
    options.options.length = 1
    const names = new Set([...state.devices,...state.plans.map(p=>p.device),...state.records.map(r=>r.device)])
    if (preferred) names.add(preferred)
    for (const name of names) options.add(new Option(name,name))
    options.value = preferred || ''
  }
  function reset() {
    ++sequence
    state = initial()
    view = 'plans'
    loading = writing = false
    clearFilters()
    devices('')
    for (const id of ['ipStats','ipCount','ipList']) $(id).replaceChildren()
    $('ipDrafts').hidden=true
    $('ipDrafts').textContent=''
  }
  function setView(next) {
    view = next
    phase = 'all'
    limit = 40
    day = ''
    renderList()
  }
  function open(device) {
    if (!canRead()) return
    clearFilters()
    if (device) devices(device)
    view = 'plans'
    window.fieldOps.open('inspections')
    reload()
  }
  function start() {
    $('newPlan').onclick = ()=>create($('ipDevice').value,$('newPlan'))
    $('ipReload').onclick = reload
    $('ipDrafts').onclick = ()=>window.fieldKit.open('drafts')
    $('ipClear').onclick = ()=>{ clearFilters(); renderList() }
    $('ipDevice').onchange = $('ipSearch').oninput = ()=>{ limit=40; renderList() }
    for (const b of $('ipModes').children) b.onclick = ()=>setView(b.dataset.view)
  }
  function create(device,row) {
    if (!canWrite() || blocked()) return
    openSheet('newPlan',state.devices.includes(device) ? device : '',row)
  }
  function makeStats(rows) {
    const root = $('ipStats')
    root.replaceChildren()
    for (const [key,label] of Object.entries(segments[view])) {
      const stat = button('ip-stat','',()=>{
        phase = phase===key ? 'all' : key
        day = ''
        limit = 40
        renderList()
      })
      stat.dataset.filter = key
      stat.setAttribute('aria-pressed',String(!day && phase===key))
      stat.append(el('span','',label),el('strong','',state.received ? rows.filter(r=>matches(r,key)).length : '—'))
      root.append(stat)
    }
  }
  function schedule(rows) {
    const week = el('div','ip-week')
    const counts = new Map()
    for (const item of rows) {
      if (!item.active) continue
      const key = iso(item.nextDue)
      counts.set(key,(counts.get(key) || 0)+1)
    }
    const d = new Date()
    d.setHours(12,0,0,0)
    for (let n=0;n<7;n++,d.setDate(d.getDate()+1)) {
      const key = iso(+d)
      const count = counts.get(key) || 0
      const cell = button(count?'scheduled':'','',()=>{
        day = day===key?'':key
        phase = 'all'
        limit = 40
        renderList()
      })
      cell.setAttribute('aria-label',key+' · '+count+' 项')
      cell.setAttribute('aria-pressed',String(day===key))
      cell.append(el('span','',n ? '周'+'日一二三四五六'[d.getDay()] : '今天'),
        el('strong','',d.getDate()),el('small','',count ? count+' 项' : '—'))
      week.append(cell)
    }
    return week
  }
  function row(item,q) {
    const isPlan = view==='plans'
    const kind = isPlan?'plan':'visit'
    const line = button('row ip-row','',()=>openSheet(kind,item.id,line))
    line.dataset[kind] = item.id
    const head = el('div','grow')
    const name = el('strong')
    const context = el('span')
    const detail = el('small')
    highlight(name,isPlan?item.name:item.planName,q)
    highlight(context,item.device+' · '+item.id,q)
    const summary = isPlan ? '每 '+item.intervalDays+' 天 · '+(item.lastRun?'上次 '+iso(item.lastRun):'尚未执行') :
      item.actor+' · '+(item.workOrderId || (item.result==='normal'?'正常':item.note))
    highlight(detail,summary,q)
    head.append(name,context,detail)
    const key = isPlan ? status(item) : item.workOrderId ? 'linked' : item.result
    const labels = {paused:'已暂停',today:'今日应检',future:'待巡检',late:'已逾期',linked:'已转单',normal:'正常',abnormal:'异常'}
    const right = el('div','ip-when')
    right.append(el('b','ip-'+key,labels[key]),el('small','',isPlan?iso(item.nextDue):date(item.executedAt,true).slice(5,-3)))
    line.append(head,right,icon('next'))
    return line
  }
  function shortcuts(root,q,device) {
    const names=state.devices.filter(d=>(!device || d===device) && d.toLowerCase().includes(q))
    if (!names.length) return false
    root.append(el('h3','ip-prompt','按设备新建巡检计划'))
    const group = el('div','wo-repairs')
    const points = deviceRows()
    for (const name of names.slice(0,limit)) {
      const item = button('wo-repair','',()=>create(name,item))
      item.dataset.createPlan = name
      const label=el('strong')
      highlight(label,name,q)
      item.append(deviceIcon(points.get(name)||[]),label,icon('plus'))
      group.append(item)
    }
    root.append(group)
    if (names.length>limit) more(root)
    return true
  }
  function more(root) {
    root.append(button('plain','加载更多',()=>{ limit+=40; renderList() }))
  }
  function renderList() {
    if (!window.fieldOps.is('inspections')) return
    currentDay = iso(Date.now())
    for (const b of $('ipModes').children) b.setAttribute('aria-pressed',String(view===b.dataset.view))
    const q = $('ipSearch').value.trim().toLowerCase()
    const device = $('ipDevice').value
    const plans = view==='plans'
    $('ipSearch').placeholder = plans ? '搜索计划、设备或编号' : '搜索巡检人、设备或记录'
    $('ipClear').hidden = !(q || device || phase!=='all' || day)
    const rows = state[view].filter(r=>(!device || r.device===device) &&
      (!q || [r.id,r.device,r.name,r.planName,r.actor,r.note,r.workOrderId].some(t=>t?.toLowerCase().includes(q))))
    makeStats(rows)
    const root = $('ipList')
    root.replaceChildren()
    if (plans && state.plans.length) root.append(schedule(rows))
    const filtered = rows.filter(r=>day ? r.active && iso(r.nextDue)===day : matches(r,phase))
    const info = $('ipCount')
    const stamp = state.received ? date(state.received,true).slice(5) : ''
    info.classList.toggle('warn',!!state.problem)
    info.textContent = loading ? '正在读取巡检…' : state.problem ?
      state.problem+(stamp?' · 缓存于 '+stamp:'') : '共 '+filtered.length+' 项 · '+stamp+' 更新'
    if (filtered.length) {
      const list = el('div','group ip-group')
      for (const item of filtered.slice(0,limit)) list.append(row(item,q))
      root.append(list)
      if (filtered.length>limit) more(root)
    } else if (state.received && !(plans && !state.plans.length && phase==='all' && !day &&
      canWrite() && !state.problem && shortcuts(root,q,device))) {
      root.append(el('p','wo-empty',plans?'暂无匹配的巡检计划':'暂无匹配的执行记录'))
    }
    panel()
    window.tablet.highlightSelection()
  }
  async function reload() {
    if (!canRead() || writing || loading) return
    const token = ++sequence
    loading = true
    renderList()
    const [a,b] = await Promise.all(['inspections','inspection-records'].map(path=>station.request(origin,path)))
    if (token!==sequence) return
    loading = false
    const statuses=[a.status,b.status]
    if (statuses.includes(401)) { clear(); entry('credentials','会话已过期，请重新登录。'); return }
    if (statuses.every(code=>code===200) && Array.isArray(a.data.plans) && a.data.plans.every(validPlan) &&
        Array.isArray(a.data.devices) && a.data.devices.every(d=>typeof d==='string' && d) &&
        Array.isArray(b.data.records) && b.data.records.every(validRecord)) {
      state = {plans:a.data.plans,records:b.data.records,devices:[...new Set(a.data.devices)],received:Date.now(),problem:'',
        supportsSignature:a.data.supportsSignature===true}
      devices($('ipDevice').value)
    } else {
      if (statuses.includes(403) || statuses.includes(404)) {
        reset()
        state.denied=true
        window.fieldKit.sync()
        if (['plan','visit','newPlan'].includes(selected?.kind)) closeSheet()
      }
      state.problem = statuses.includes(403) ? '无巡检查看权限' : statuses.includes(404) ? '本站未开放巡检' :
        statuses.includes(0) ? '巡检连接中断' : '巡检数据不可用'
    }
    window.fieldKit.draftCount()
    renderList()
    if (selected) details()
  }
  function storeItem(p,r) {
    if (p) {
      state.plans=[p,...state.plans.filter(v=>v.id!==p.id)].sort((a,b)=>Number(b.active)-Number(a.active)||a.nextDue-b.nextDue)
    }
    if (r) {
      const {signature,...entry}=r
      state.records=[entry,...state.records.filter(v=>v.id!==r.id)].sort((a,b)=>b.executedAt-a.executedAt)
    }
    renderList()
  }
  function linkOrder(order) {
    const visit = record(order.inspectionRecordId)
    if (visit && visit.workOrderId!==order.id) {
      visit.workOrderId = order.id
      renderList()
    }
  }
  function refresh() {
    if (window.fieldOps.is('inspections')) reload()
  }
  return {start,reset,open,panel,refresh,reload,canRead,canWrite,canConvert,blocked,plan,record,
    validPlan,validRecord,iso,status,storeItem,linkOrder,setView,
    get data(){return state}, get busy(){return loading || writing},
    lock(value){writing=value;panel()}}
})()
