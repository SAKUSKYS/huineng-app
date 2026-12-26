'use strict'

// Work orders share the alarm workspace. List reads are explicit, independent
// of fast telemetry polling. Keep the last successful list in this session only.
window.workOrders = (() => {
  const statuses = {pending:'待处理',in_progress:'处理中',completed:'已完工'}
  const priorities = {urgent:'紧急',high:'高',normal:'普通',low:'低'}
  const priorityRank = Object.keys(priorities)
  let active = false, rows = [], devices = [], received = 0, problem = ''
  let phase = '', unassigned = false, pageSize = 40, sequence = 0, loadingList = false
  let writing = false, verifyList = false

  function has(permission) {
    return Array.isArray(session?.user?.permissions) && session.user.permissions.includes(permission)
  }
  function canRead() {
    if (sample || !session) return false
    if (session.mode === 'demo') return true
    const user = session.user
    const scope = user?.siteScope
    return session.mode === 'authenticated' && has('workorders.view') && (user.administrator ||
      scope === undefined || scope === 'all' || (Array.isArray(scope) && scope.includes('@current-station')))
  }
  function canWrite() {
    return canRead() && !session.user?.sso && (localOperator() || has('workorders.manage'))
  }
  function offline() {
    return !!(feed?.unreachable && alarmFeed?.unreachable)
  }
  function valid(order) {
    return order && /^WO-[0-9]{1,15}$/.test(order.id) && Object.hasOwn(statuses,order.status) &&
      Object.hasOwn(priorities,order.priority) && Number.isSafeInteger(order.revision) && order.revision>0 &&
      [order.device,order.title,order.description,order.assignee].every(v=>typeof v==='string') &&
      Number.isFinite(order.createdAt) && Number.isFinite(order.updatedAt)
  }
  function tag(key, labels) {
    return el('span','wo-tag wo-'+key,labels[key])
  }
  function showMode() {
    const allowed = canRead()
    if (!allowed) active = false
    $('alertsTitle').hidden = allowed
    $('opsTabs').hidden = !allowed
    $('ordersTab').setAttribute('aria-pressed',String(active))
    $('eventsTab').setAttribute('aria-pressed',String(!active))
    $('eventsBoard').hidden = active
    $('orderBoard').hidden = !active
    if (active) $('clearAlarmFilters').hidden = true
    $('newOrder').hidden = !active || !canWrite()
    const unavailable = !devices.length || loadingList || !!problem || offline() || writing || verifyList
    $('newOrder').disabled = unavailable
    if (active) {
      for (const link of $('orderList').querySelectorAll('.wo-repair')) link.disabled = unavailable
    }
    return active
  }
  function resetFilter() {
    unassigned = false
    phase = ''
    pageSize = 40
    $('orderSearch').value = $('orderDevice').value = $('orderPriority').value = ''
    $('orderSort').value = 'recent'
    $('orderFilterToggle').setAttribute('aria-expanded','false')
  }
  function reset() {
    sequence++
    active = writing = verifyList = loadingList = false
    rows = []
    devices = []
    received = 0
    problem = ''
    resetFilter()
    $('orderList').replaceChildren()
    for (const stat of $('orderStats').children) stat.querySelector('strong').textContent = '—'
    $('orderDevice').options.length = 1
    $('orderCount').textContent = ''
    $('accountOrders')?.remove()
  }
  function fromAlarm(alarm) {
    if (!canRead()) return
    if (alarm.workOrderId) return relation('alarmOrder','关联工单 · '+alarm.workOrderId,
      () => openSheet('order',alarm.workOrderId))
    if (!canWrite() || !(session.mode==='demo' || has('alarms.view'))) return
    const link = relation('alarmOrder','创建告警工单',() => {
      if (!alarmFeed.error && canWrite() && !writing) openSheet('newOrder',alarm.id)
    })
    link.dataset.create = 'true'
    link.disabled = !!alarmFeed.error || writing
    return link
  }
  function makeRow(order,term) {
    const row = button('row wo-row','',() => openSheet('order',order.id,row))
    row.dataset.order = order.id
    const label = (tagName,text,cls) => {
      const item = el(tagName,cls)
      highlight(item,text,term)
      return item
    }
    const head = el('div','wo-summary')
    const owner = el('div','wo-owner')
    head.append(tag(order.priority,priorities),label('strong',order.title))
    owner.append(label('span',order.device),label('span',order.assignee || '未指派',order.assignee?'':'warn'))
    const meta = el('div','wo-meta')
    meta.append(label('span',order.id),el('time','',date(order.updatedAt,true).slice(5,-3)))
    row.append(head,owner,meta,tag(order.status,statuses),icon('next'))
    return row
  }
  function setDevices(preferred) {
    const select = $('orderDevice')
    const names = new Set([...devices,...rows.map(r=>r.device)])
    if (preferred) names.add(preferred)
    select.options.length = 1
    for (const name of names) select.add(new Option(name,name))
    select.value = preferred || ''
  }
  function createForDevice(device,row) {
    if (!canWrite() || $('newOrder').disabled) return
    openSheet('newOrder','',row)
    if (device && devices.includes(device) && $('orderForm')) $('orderForm').elements.device.value = device
    window.tablet.highlightSelection()
  }
  function repairShortcuts(root,names,query) {
    const matches = names.filter(name=>name.toLowerCase().includes(query))
    const title = el('div','wo-records-title')
    title.append(el('h3','','按设备报修'),el('small','',matches.length+' 台'))
    const grid = el('div','wo-repairs')
    const visibleDevices = deviceRows()
    for (const name of matches.slice(0,pageSize)) {
      const row = button('wo-repair','',()=>createForDevice(name,row))
      row.dataset.repair = name
      const points = visibleDevices.get(name) || []
      const label = el('strong')
      highlight(label,name,query)
      row.disabled = $('newOrder').disabled
      row.append(deviceIcon(points),label,icon('plus'))
      grid.append(row)
    }
    root.append(title,grid)
    if (!matches.length) root.append(el('p','wo-empty','未找到匹配的设备'))
    if (matches.length>pageSize) root.append(button('plain','加载更多',()=>{ pageSize+=40; filterRows() }))
  }
  function filterRows() {
    const q = $('orderSearch').value.trim().toLowerCase()
    const priority = $('orderPriority').value
    const device = $('orderDevice').value
    const sort = $('orderSort').value
    const visible = rows.filter(r => (!unassigned || !r.assignee) && (!device || r.device===device) &&
      (!priority || r.priority===priority) &&
      (!q || [r.id,r.title,r.device,r.assignee].some(v=>v.toLowerCase().includes(q))))
    const extra = [unassigned,priority,device,sort!=='recent'].filter(Boolean).length
    $('orderClear').hidden = !(phase || q || extra)
    $('orderFilterToggle').textContent = extra ? '筛选 '+extra : '筛选'
    $('orderFilterToggle').classList.toggle('filtered',extra>0)
    $('orderUnassigned').setAttribute('aria-pressed',String(unassigned))
    for (const stat of $('orderStats').children) {
      const key = stat.dataset.status
      stat.setAttribute('aria-pressed',String(key===phase))
      stat.querySelector('strong').textContent = !received ? '—' :
        key ? visible.filter(r=>r.status===key).length : visible.length
    }
    const result = visible.filter(r => !phase || r.status===phase)
    result.sort((a,b) => {
      if (sort==='oldest') return a.createdAt-b.createdAt
      if (sort==='priority' && a.priority!==b.priority) return priorityRank.indexOf(a.priority)-priorityRank.indexOf(b.priority)
      return b.updatedAt-a.updatedAt
    })
    const root = $('orderList')
    root.replaceChildren()
    const repair = !!received && !rows.length && !!devices.length && canWrite() && !problem && !verifyList
    $('orderBoard').classList.toggle('wo-first',repair)
    $('orderSearch').placeholder = repair ? '搜索报修设备' : '搜索工单或设备'
    if (repair) {
      repairShortcuts(root,device && devices.includes(device) ? [device] : devices,q)
    } else if (!result.length && received) {
      const box = el('div','wo-empty')
      box.append(icon('orders'),el('h3','',rows.length?'没有匹配的工单':'暂无工单'))
      if (rows.length) box.append(button('link','查看全部',()=>{ resetFilter(); filterRows() }))
      root.append(box)
    }
    if (result.length) {
      const group = el('div','group wo-group')
      for (const order of result.slice(0,pageSize)) group.append(makeRow(order,q))
      if (pageSize < result.length) group.append(button('plain','加载更多',()=>{ pageSize+=40; filterRows() }))
      root.append(group)
    }
    const timestamp = received ? date(received,true) : ''
    const info = $('orderCount')
    info.classList.toggle('warn',!!problem || verifyList)
    info.textContent = loadingList ? '正在读取工单…' : problem ? problem+(received?' · 缓存于 '+timestamp:'') :
      (verifyList ? '上次建单结果待核对 · ' : '') + '共 '+result.length+' 单 · '+timestamp+' 更新'
    $('orderReload').disabled = loadingList || writing
    window.tablet.highlightSelection()
  }

  function discardList() {
    rows = []
    devices = []
    received = 0
    resetFilter()
    setDevices('')
  }
  async function reload() {
    if (!canRead() || writing || loadingList) return
    const request = ++sequence
    loadingList = true
    if (active) { showMode(); filterRows() }
    const {status,data} = await station.request(origin,'workorders')
    if (request!==sequence) return
    loadingList = false
    if (status===401) { clear(); entry('credentials','会话已过期，请重新登录。'); return }
    if (status===200 && Array.isArray(data.orders) && data.orders.every(valid) &&
        Array.isArray(data.devices) && data.devices.every(name=>typeof name==='string' && name)) {
      received = Date.now()
      problem = ''
      devices = [...new Set(data.devices)]
      rows = data.orders
      setDevices($('orderDevice').value)
      verifyList = false
    } else {
      if (status===403 || status===404) discardList()
      problem = status===403 ? '当前账号无工单查看权限' : status===404 ? '本站未开放工单' :
        data.error || (status===200?'工单数据格式异常':'工单连接中断')
    }
    if (active) { showMode(); filterRows() }
    if (selected?.kind==='newOrder') details()
    return !problem
  }
  function open(device) {
    if (!canRead()) return
    if (device) {
      resetFilter()
      setDevices(device)
      $('orderFilterToggle').setAttribute('aria-expanded','true')
    }
    active = true
    switchTab('alarms')
    reload()
  }
  function showEvents(redraw=true) {
    active = false
    if (redraw) switchTab('alarms')
  }
  function start() {
    $('ordersTab').onclick = () => { if (!active) open() }
    $('eventsTab').onclick = () => { if (active) showEvents() }
    $('orderReload').onclick = reload
    $('orderFilterToggle').onclick = e => {
      const toggle = e.currentTarget
      toggle.setAttribute('aria-expanded',String(toggle.getAttribute('aria-expanded')!=='true'))
    }
    $('newOrder').onclick = () => createForDevice($('orderDevice').value,$('newOrder'))
    const change = () => { pageSize = 40; filterRows() }
    for (const [key,label] of Object.entries({'':'全部',...statuses})) {
      const stat = button('wo-stat','',() => { phase = key===phase ? '' : key; change() })
      stat.dataset.status = key
      stat.append(el('span','',label),el('strong','','—'))
      $('orderStats').append(stat)
    }
    for (const [key,label] of Object.entries(priorities)) $('orderPriority').add(new Option(label,key))
    $('orderSearch').oninput = change
    $('orderPriority').onchange = $('orderDevice').onchange = $('orderSort').onchange = change
    $('orderClear').onclick = () => {
      const toggle = $('orderFilterToggle')
      const expanded = toggle.getAttribute('aria-expanded')
      resetFilter()
      toggle.setAttribute('aria-expanded',expanded)
      change()
    }
    $('orderUnassigned').onclick = () => { unassigned = !unassigned; change() }
  }
  function lock(value) {
    writing = value
    if (active) showMode()
    $('orderReload').disabled = writing || loadingList
  }
  function committed(order) {
    // A slow list request must never overwrite the version just acknowledged.
    sequence++
    loadingList = false
    if (!rows.length && $('orderBoard').classList.contains('wo-first')) $('orderSearch').value = ''
    rows = [order,...rows.filter(row=>row.id!==order.id)]
    if (active) filterRows()
    if (order.alarmId) {
      const alarm = events().find(a=>a.id===order.alarmId)
      if (alarm) alarm.workOrderId = order.id
    }
  }
  function refreshOrders() {
    if (tab==='alarms' && active) reload()
    $('orderRefresh')?.click()
  }
  return { start, reset, canRead, canWrite, valid, statuses, priorities, tag, offline, open,
    panel:showMode, events:showEvents, fromAlarm, reload, refresh:refreshOrders, lock, committed,
    get devices() {return devices},
    get busy() {return writing},
    get canCreate() {return !verifyList && !problem && !!received && !loadingList},
    checkCreation() {verifyList = true; if (active) showMode()} }
})()
