'use strict'

// One canvas follows the user between overview and the full instrument view.
window.tablet = (() => {
  let stripObserver, layoutPicker
  let wide, large, chosenId = null, scene, deck, importer, generation = 0, groups = new Map()
  let locating = false, automatic = false, faults = [], highlights = new Map(), unplaced = []
  const docked = () => !!(wide && ['points','alarms','devices'].includes(tab) && selected && selected.kind !== 'switch' && selected.kind !== 'collection' && selected.kind !== 'patrol')
  let divider, fraction, dragging
  const minPane=390
  const maxPane=()=>Math.floor(Math.min(innerWidth-570,innerWidth*.62))
  function paneWidth(px) {
    if (!docked() || maxPane()<minPane) return
    const requested=px ?? (fraction?fraction*innerWidth:Math.min(620,innerWidth*.4))
    const width=Math.round(Math.min(maxPane(),Math.max(minPane,requested)))
    if (px!=null) fraction=width/innerWidth
    document.body.style.setProperty('--dock',width+'px')
    divider.setAttribute('aria-valuemax',maxPane())
    divider.setAttribute('aria-valuenow',width)
    divider.setAttribute('aria-valuetext','详情宽度 '+Math.round(width/innerWidth*100)+'%')
  }
  function startDivider() {
    divider=el('div','dock-divider')
    divider.tabIndex=0
    divider.title='拖动调整分栏，双击复位'
    divider.setAttribute('role','separator')
    divider.setAttribute('aria-label','调整详情宽度')
    divider.setAttribute('aria-controls','sheet')
    divider.setAttribute('aria-orientation','vertical')
    divider.setAttribute('aria-valuemin',minPane)
    $('overlay').prepend(divider)
    divider.onpointerdown=e=>{
      if (!e.isPrimary || e.button!==0 || !docked()) return
      dragging={id:e.pointerId,x:e.clientX,width:$('overlay').offsetWidth}
      divider.setPointerCapture(e.pointerId)
    }
    divider.onpointermove=e=>{
      if (dragging?.id===e.pointerId) paneWidth(dragging.width+dragging.x-e.clientX)
    }
    divider.onlostpointercapture=()=>{dragging=null}
    divider.ondblclick=()=>{fraction=null;paneWidth()}
    divider.onkeydown=e=>{
      if (e.key==='Enter') {fraction=null;paneWidth();return}
      const value=$('overlay').offsetWidth
      const width={ArrowLeft:value+24,ArrowRight:value-24,Home:minPane,End:maxPane()}[e.key]
      if (width!=null) {e.preventDefault();paneWidth(width)}
    }
  }
  const isModel = id => /^(in1|out[1-4]|hv-(in|spare|t1|pt)|(?:pv|ess)[1-9]\d{0,3})$/.test(id)

  // Match by a complete point ID. A device-only alarm is safe to place only
  // when its display name is unambiguous within the current station.
  function deviceIndex() {
    const devices = new Map(), names = new Map(), points = new Map(), other = []
    for (const p of allPoints()) {
      const id = p.id.split('.')[0]
      if (!devices.has(id)) devices.set(id,{id,name:p.device || id,rows:[],alarms:[]})
      const target = devices.get(id)
      target.rows.push(p)
      points.set(p.id,target)
      if (p.device) names.set(p.device,names.has(p.device) && names.get(p.device)!==target ? null : target)
    }
    for (const alarm of events()) {
      if (alarm.end != null) continue
      const target = alarm.pointId ? points.get(alarm.pointId) : names.get(alarm.device)
      if (target) target.alarms.push(alarm)
      else other.push(alarm)
    }
    for (const item of devices.values()) {
      const {rows,alarms} = item
      item.status = statusFor(rows)
      const issue = rows.find(p=>!reason(p) && p.quality==='alarm')
      const missing = rows.find(p=>reason(p))
      const alarm = !alarmFeed.error && alarms.sort((a,b)=>b.level-a.level || b.start-a.start)[0]
      if (alarm || issue) {
        item.fault = 'alarm'
        item.priority = Number(alarm?.level || 1) + 1
        item.time = alarm?.start || 0
        item.note = alarm?.message || (issue?.name || '测点')+'越限'
      } else if (missing) {
        item.fault = 'stale'
        item.priority = 1
        item.time = 0
        item.note = reason(missing)+' · '+(rows.length-item.status.count)+' 个测点失效'
      }
    }
    return {devices,other}
  }
  function locateFaults() {
    if (!large || !feed) return
    automatic = locating = true
    switchTab('spatial')
  }
  function exitFaults() {
    if (!locating) return false
    automatic = locating = false
    choose(null)
    if (!deck) spatial()
    return true
  }
  // Overview and the dedicated 3D page share one scene, including its close-up.
  function back() {
    if (!large || (tab !== 'overview' && tab !== 'spatial')) return false
    if (scene?.leaveMeter?.()) return true
    if (locating) return exitFaults()
    if (!chosenId) return false
    choose(null)
    return true
  }
  function faultList() {
    const box = el('div','tw-faults')
    const heading = el('div','tw-follow')
    const follow = button('','自动定位',()=>{
      automatic = !automatic
      update()
    })
    follow.setAttribute('aria-pressed',String(automatic))
    heading.append(el('h3','','故障定位'),follow,button('link','退出',exitFaults))
    box.append(heading)
    const meta = el('small','tw-source',source()+' · 最后接收 '+date(gateway().lastReceivedAt || feed.at,true))
    if (feed.error) meta.append(' · 连接中断')
    if (alarmFeed.error) meta.append(' · 告警更新失败')
    box.append(meta)
    if (!faults.length && !unplaced.length) {
      box.append(el('p','empty',!feed.data ? feed.error || '等待站点数据' :
        !groups.size ? '暂无匹配的设备模型' : '当前无可定位的异常'))
    }
    for (const item of faults) {
      const b = button('tw-locate','',()=>choose(item.id))
      b.dataset.fault = item.id
      b.setAttribute('aria-pressed',String(chosenId===item.id))
      const info = el('div')
      info.append(el('strong','',item.name),el('small',item.fault==='alarm'?'urgent':'warn',item.note))
      b.append(info,icon('fit'))
      box.append(b)
    }
    if (unplaced.length) {
      box.append(el('small','tw-source','无匹配模型 · '+unplaced.length))
      for (const note of unplaced) box.append(el('p','tw-unplaced',note))
    }
    return box
  }
  function layoutSheet() {
    const previous = document.querySelector('#content .row.current')
    const split = docked()
    $('overlay').classList.toggle('collection', selected?.kind==='collection')
    $('overlay').classList.toggle('patrol', selected?.kind==='patrol')
    const modal = !!selected && !split
    document.body.classList.toggle('docked',split)
    divider.hidden=!split || maxPane()<=minPane
    if (split) paneWidth()
    else document.body.style.removeProperty('--dock')
    $('sheet').setAttribute('aria-modal',String(modal))
    $('monitor').inert = modal
    if (modal) $('monitor').setAttribute('aria-hidden','true')
    else $('monitor').removeAttribute('aria-hidden')
    highlightSelection()
    // A dock changes the list from two columns to one. Follow the selected
    // device on that transition, but never pull the list back during polling.
    const anchor = split ? document.querySelector('#content .row.current') : !selected && previous
    if (anchor && anchor.offsetWidth) anchor.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  function highlightSelection() {
    const found = docked() && (sheetHistory[0] || selected)
    document.querySelectorAll('#content .row.current').forEach(r=>r.classList.remove('current'))
    const repair = found?.kind==='newOrder' && $('orderForm')?.elements.device?.value
    for (const item of $('orderList').querySelectorAll('[data-repair]')) {
      item.classList.toggle('current',item.dataset.repair===repair)
    }
    const device = found?.kind==='newPlan' && $('ipForm')?.elements.device?.value
    for (const item of $('ipList').querySelectorAll('[data-create-plan]')) {
      item.classList.toggle('current',item.dataset.createPlan===device)
    }
    if (found) {
      const match = Array.from($(tab).querySelectorAll('.row')).find(r=>r.dataset[found.kind] === found.id)
      if (match) match.classList.add('current')
    }
  }
  function resize() {
    const was = large
    // Width and the smaller physical screen axis distinguish a phone on its side from a tablet.
    large = innerWidth >= 600 && Math.min(screen.width,screen.height) >= 600
    wide = large && innerWidth >= 960
    document.body.classList.toggle('tablet',large)
    document.body.classList.toggle('wide',wide)
    document.querySelector('[data-tab="spatial"]').hidden = !large
    if (!large && tab === 'spatial' && feed) switchTab('overview')
    layoutSheet()
    if (was !== large && feed) render()
  }
  function start() {
    startDivider()
    resize()
    window.addEventListener('resize',resize)
    window.addEventListener('orientationchange',resize)
  }
  function reset() {
    window.twinDiagnostics.reset()
    dragging=fraction=null
    document.body.style.removeProperty('--dock')
    generation++
    scene?.dispose()
    scene = null
    stripObserver?.disconnect()
    stripObserver = layoutPicker = null
    deck?.remove()
    deck = null
    chosenId = null
    groups.clear()
    locating = automatic = false
    faults = unplaced = []
    highlights.clear()
    $('modelInspector').textContent = ''
  }
  function load() {
    if (window.HuinengTwin) return Promise.resolve(window.HuinengTwin)
    if (!importer) importer = new Promise((resolve,reject) => {
      const entry = el('script')
      entry.src = 'tablet-twin.js'
      entry.onload = () => window.HuinengTwin ? resolve(window.HuinengTwin) : reject()
      entry.onerror = () => { importer = null; entry.remove(); reject() }
      document.head.append(entry)
    })
    return importer
  }
  function tool(label,symbol,fn) {
    const b = button('tw-tool','',fn)
    b.setAttribute('aria-label',label)
    b.title = label
    b.append(icon(symbol))
    return b
  }
  function choose(id,animate = true) {
    automatic = false
    chosenId = groups.has(id) ? id : null
    if (animate) scene?.select(chosenId)
    if (deck) paintData()
  }
  function deviceLink(panel,rows) {
    if (!large) return
    const id = rows[0]?.id.split('.')[0]
    if (id && isModel(id)) panel.append(relation('viewInTwin','三维定位',() => {
      chosenId = id
      switchTab('spatial')
      choose(id)
    }))
  }
  function createDeck() {
    deck = block('twinDeck')
    const top = el('div','tw-top')
    const home = button('tw-home','',()=>choose(null))
    home.append(icon('cube'),el('strong','','三维看板'))
    const focus = block('twFocus')
    const alerts = button('tw-alerts','',locateFaults)
    alerts.id = 'twAlerts'
    top.append(home,focus,alerts,tool('回到全景','refresh',()=>choose(null)),
      tool('缩小','minus',()=>scene?.zoom(.8)),tool('放大','plus',()=>scene?.zoom(1.25)),
      tool('展开三维看板','expand',()=>switchTab('spatial')))
    const stage = block('twinStage')
    const wait = block('twWait')
    wait.textContent = '正在载入设备模型…'
    stage.append(wait)
    const strip = block('twDevices')
    const picker = el('div','tw-picker')
    const shift = direction => {
      const stride = strip.firstElementChild?.offsetWidth || strip.clientWidth
      strip.scrollBy({left:direction * stride * Math.max(1,Math.floor(strip.clientWidth/stride))})
    }
    const prev = tool('上一组设备','back',()=>shift(-1))
    const next = tool('下一组设备','next',()=>shift(1))
    const updateArrows = () => {
      const max = strip.scrollWidth-strip.clientWidth
      prev.disabled = strip.scrollLeft <= 1
      next.disabled = strip.scrollLeft >= max-1
    }
    strip.addEventListener('scroll',updateArrows,{passive:true})
    picker.append(prev,strip,next)
    layoutPicker = () => {
      const count = strip.childElementCount
      if (!count || !picker.clientWidth) return
      prev.hidden = next.hidden = picker.clientWidth >= count * 105
      const visible = Math.max(1,Math.min(count,Math.floor(strip.clientWidth / 105)))
      strip.style.setProperty('--visible',visible)
      updateArrows()
    }
    stripObserver = new ResizeObserver(layoutPicker)
    stripObserver.observe(picker)
    deck.append(top,stage,picker)
    const token = ++generation
    load().then(engine => {
      if (generation !== token || !stage.isConnected) return
      scene = engine.create(stage,id=>choose(id,false))
      scene.update(modelPoints(),highlights)
      if (chosenId) scene.select(chosenId)
      wait.hidden = true
    }).catch(() => {
      if (generation !== token) return
      scene?.dispose()
      scene = null
      wait.textContent = '三维视图未能加载'
      wait.append(button('link','重新载入',()=>{ reset(); render() }))
    })
  }
  const modelPoints = () => allPoints().map(p=>reason(p) ?
    {...p,quality:'stale',value:null} : p)
  function paintData() {
    const rows = groups.get(chosenId) || []
    const strip = $('twDevices')
    const title = $('twFocus')
    title.textContent = rows[0]?.device || (groups.size+' 台设备')
    const alerts = $('twAlerts')
    alerts.hidden = locating
    alerts.textContent = faults.length ? '异常 '+faults.length : '故障定位'
    alerts.classList.toggle('urgent',faults.some(f=>f.fault==='alarm'))
    alerts.classList.toggle('warn',faults.length>0 && !alerts.classList.contains('urgent'))
    $('twinStage').dataset.focus = chosenId || ''
    const keys = Array.from(groups.keys())
    const signature = keys.join(',')
    if (strip.dataset.ids !== signature) {
      strip.textContent = ''
      strip.dataset.ids = signature
      for (const id of keys) {
        const chip = button('tw-device','',()=>choose(id === chosenId ? null : id))
        chip.dataset.id = id
        strip.append(chip)
      }
      layoutPicker()
    }
    for (const chip of strip.children) {
      const id = chip.dataset.id
      const points = groups.get(id)
      const p = primaryPoint(points)
      chip.dataset.faultKind = highlights.get(id) || ''
      if (chip.getAttribute('aria-pressed') !== String(chosenId === id)) {
        chip.setAttribute('aria-pressed',String(chosenId === id))
        if (chosenId === id) strip.scrollLeft = chip.offsetLeft - (strip.clientWidth-chip.offsetWidth)/2
      }
      chip.replaceChildren(el('small','',p.device || id),pointValue(p,'tw-value'))
    }
    if (tab !== 'spatial') {
      window.twinDiagnostics.reset()
      return
    }
    const aside = $('modelInspector')
    const scroll = aside.dataset.focus === (chosenId || '') ? aside.scrollTop : 0
    aside.dataset.focus = chosenId || ''
    const points = rows.length ? rows : allPoints()
    const primary = primaryPoint(points)
    const alarms = rows.length ? relatedAlarms(rows[0].device,rows) : events()
    const state = !alarmFeed.error && alarms.some(a=>a.end==null)
      ? {cls:'urgent',label:'未恢复告警'} : statusFor(points)
    const head = el('div','tw-caption')
    head.append(el('h3','',rows[0]?.device || '全站监测'),el('small',state.cls,state.label))
    const info = el('div','tw-details')
    const meter = el('div','tw-meter')
    if (primary) {
      const action = pointAction(primary,'tw-primary')
      action.append(el('span','',primary.name),pointValue(primary,'meter-value'),icon('next'))
      meter.append(action)
    }
    if (rows.length) {
      if (rows[0].device) info.append(deviceLinkButton(rows[0].device))
      window.switchPanel.link(info,rows)
    }
    const recent = el('div','tw-recent')
    const active = alarms.filter(a=>a.end == null)
    recent.append(el('h3','',alarmFeed.error ? '告警更新失败'+(alarmFeed.at?' · 上次记录':'') : '未恢复告警 · '+active.length))
    for (const alarm of active.slice(0,4)) recent.append(alarmRow(alarm))
    const readings = el('div','tw-readings')
    const visible = rows.length ? rows : Array.from(groups.values()).map(primaryPoint)
    const bar = el('div','line')
    bar.append(el('h3','',(rows.length ? '实时测点 · ' : '设备主测点 · ')+visible.length))
    if (!rows.length) {
      const more = button('link','全部 '+points.length,()=>switchTab('points',true))
      more.append(icon('next'))
      bar.append(more)
    }
    readings.append(bar)
    const faultPanel = locating ? faultList() : null
    if (rows.length) {
      window.twinDiagnostics.mount(aside,{id:chosenId,rows,head,info,meter,recent,readings,faults:faultPanel})
    } else {
      window.twinDiagnostics.reset()
      for (const p of visible) readings.append(pointRow(p,''))
      aside.replaceChildren(...(faultPanel ? [faultPanel] : []),head,meter,recent,readings)
    }
    aside.scrollTop = scroll
  }
  function deviceLinkButton(device) {
    return relation('twDeviceInfo','设备详情',()=>openSheet('device',device))
  }
  function spatial() {
    if (!groups.size) {
      const panel = $('modelInspector')
      if (locating) panel.replaceChildren(faultList())
      else panel.textContent = feed.error || (!feed.data ? '等待站点数据' : '暂无匹配的设备模型')
    }
  }
  function update() {
    highlightSelection()
    if (!large || tab!=='spatial') locating = automatic = false
    if (!large || !['overview','spatial'].includes(tab)) {
      if (deck) reset()
      return
    }
    if (deck && !allPoints().some(p=>isModel(p.id.split('.')[0]))) {
      const keep = locating, follow = automatic
      reset()
      locating = keep
      automatic = follow
    }
    groups.clear()
    faults = []
    highlights.clear()
    const {devices,other} = deviceIndex()
    unplaced = other.map(a=>(a.device || '站点')+' · '+a.message)
    for (const item of devices.values()) {
      if (isModel(item.id)) {
        groups.set(item.id,item.rows)
        if (item.fault) {
          highlights.set(item.id,item.fault)
          faults.push(item)
        }
      } else if (item.fault) unplaced.push(item.name+' · '+item.note)
    }
    faults.sort((a,b)=>b.priority-a.priority || b.time-a.time || a.id.localeCompare(b.id))
    if (!groups.size) {
      if (tab === 'spatial') spatial()
      return
    }
    const previous = chosenId
    if (!groups.has(chosenId)) chosenId = null
    // A station-wide outage is not evidence of a specific cabinet fault.
    if (automatic) {
      const top = faults[0]
      chosenId = top && (top.fault==='alarm' || faults.length<groups.size || top.status.count ||
        top.rows.some(p=>p.staleReason==='deviceOffline')) ? top.id : null
    }
    if (!deck) createDeck()
    const parent = tab === 'overview' ? $('overview') : $('modelDock')
    if (deck.parentNode !== parent) parent.append(deck)
    try {
      scene?.update(modelPoints(),highlights)
      if (previous!==chosenId) scene?.select(chosenId)
    }
    catch (_) {
      scene?.dispose()
      scene = null
      $('twWait').hidden = false
      $('twWait').textContent = '当前模型规模超出设备限制'
    }
    paintData()
  }
  return {start,reset,update,layoutSheet,highlightSelection,docked,deviceLink,spatial,deviceIndex,locateFaults,back}
})()
