'use strict'

// The wall and comparison share the foreground station session. Only the
// layout belongs in preferences. Samples and alarm state stay in memory.
window.watchDesk = (() => {
  const kinds = {curve:'曲线',meter:'仪表',status:'设备状态',calculated:'虚拟测点'}
  const canCalculate = ()=>sitePermission('devices.view')
  const titles = {wall:'值守看板',edit:'自定义看板',compare:'设备对比'}
  const colors = ['#86c3ff','#56d8bd','#ffbe7a','#c9acff']
  const maximum = 6
  const pageLimit = 5
  const durations = [[0,'手动翻页'],[15,'15 秒轮播'],[30,'30 秒轮播'],[60,'60 秒轮播'],[120,'2 分钟轮播']]
  const history = new Map()
  let view, layout, layoutSite, clock, resize, drawing, awake = false
  let page=0, seconds=0

  const hostId = id => id.split('.')[0]
  const numeric = p => !p.id.endsWith('.s')
  const keyFor = p => JSON.stringify([pointKey(p),p.unit || ''])
  const first = rows => primaryPoint(rows.filter(numeric)) || rows[0]
  const number = n => Math.abs(n)>=1e6 || (n && Math.abs(n)<.001) ? n.toExponential(2) : String(+n.toFixed(3))
  function control(text,symbol,action,cls='') {
    const item = button('wd-action '+cls,'',action)
    if (symbol) item.append(icon(symbol))
    item.append(text)
    return item
  }
  function picker(name,values,chosen,action) {
    const select = el('select')
    select.setAttribute('aria-label',name)
    for (const [key,text] of values) select.add(new Option(text,key))
    if (chosen!=null) select.value = chosen
    select.onchange = () => action(select.value)
    return select
  }
  function defaults(devices) {
    const main = first(allPoints())
    if (!main) return []
    const id = hostId(main.id)
    const others = Array.from(devices.keys()).filter(key=>key!==id)
    const secondary = devices.get(id).rows.filter(p=>numeric(p) && p.id!==main.id)
    const meters = ['u','i','soc','irr','pf'].map(key=>secondary.find(p=>pointKey(p)===key)).filter(Boolean)
    const result = []
    if (numeric(main)) result.push({kind:'curve',id:main.id})
    for (const p of [...new Set([...meters,...secondary])].slice(0,2)) result.push({kind:'meter',id:p.id})
    for (const target of [id,...others].slice(0,5-result.length)) result.push({kind:'status',id:target})
    return result
  }
  function readLayout() {
    const site = frame().site || {}
    const key = site.instanceId || site.id || ''
    if (layoutSite===key) return
    layoutSite = key
    layout = null
    page=seconds=0
    if (sample) return
    try {
      const prefs = JSON.parse(window.HuinengNative.getPreference('wall'))
      if (prefs?.site!==key) return
      // Keep items as the first page so single-page installations can read it.
      const pages = [{name:prefs.name,items:prefs.items},...(prefs.more || [])]
      if (pages.length>pageLimit || pages.some(p=>!Array.isArray(p.items) || !p.items.length ||
        p.items.length>maximum || !p.items.every(item=>item && Object.hasOwn(kinds,item.kind) &&
          typeof item.id==='string' && item.id.length>0 && item.id.length<=128 &&
          (item.kind!=='calculated' || /^calc-[0-9a-f]{32}$/.test(item.id))))) return
      layout = pages.map((p,i)=>({name:typeof p.name==='string' && p.name.trim()?p.name.slice(0,16):'看板 '+(i+1),items:p.items}))
      if (durations.some(([s])=>s===prefs.seconds)) seconds=prefs.seconds
    } catch (_) { /* A fresh installation starts with the station defaults. */ }
  }
  function save() {
    const pages = view.pages.map((p,i)=>({name:p.name.trim() || '看板 '+(i+1),items:p.items}))
    if (pages.some(p=>!p.items.length)) return
    const interval=pages.length>1?view.seconds:0
    if (!sample) {
      let saved = false
      try {
        saved = window.HuinengNative.putPreference('wall',JSON.stringify({site:layoutSite,
          ...pages[0],more:pages.slice(1),seconds:interval})) === true
      } catch (_) {}
      if (!saved) {
        $('wdMessage').textContent = '保存失败，请重试'
        return
      }
    }
    layout = pages
    page=view.page
    seconds=interval
    open('wall')
  }
  function wallMode(enabled) {
    if (awake===enabled) return
    try {
      window.HuinengNative?.setWallMode?.(enabled)
      awake = enabled
    } catch (_) { awake = false }
  }
  function close() {
    if (!view) return
    clearInterval(clock)
    cancelAnimationFrame(drawing)
    resize?.disconnect()
    wallMode(false)
    const dialog = view.dialog
    view = null
    dialog.close()
    dialog.remove()
  }
  function reset() {
    close()
    layout = layoutSite = null
    history.clear()
  }
  function back() {
    if (!view) return false
    if (view.returnToWall) open('wall')
    else close()
    return true
  }
  function open(kind) {
    if (!feed || !document.body.classList.contains('tablet')) return
    const returnToWall = kind==='edit' && view?.kind==='wall'
    close()
    if (kind==='fault') return window.tablet.locateFaults()
    if (!Object.hasOwn(titles,kind)) return
    const dialog = el('dialog','wd-'+kind)
    dialog.id = 'watchDesk'
    dialog.setAttribute('aria-label',titles[kind])
    dialog.oncancel = e => { e.preventDefault(); back() }
    const header = el('header','wd-head')
    const brand = el('div','wd-name')
    brand.append(el('h2','',titles[kind]),block('wdSite'))
    header.append(brand)
    if (kind==='wall') {
      const time = el('time','wd-time')
      const tick = () => {
        const now=Date.now()
        time.textContent = date(now)
        if (view?.virtual?.at && now-view.virtual.at>30000 && !view.virtual.expired) {
          view.virtual.expired=true
          wallValues()
        }
        if (!seconds || !view?.next || view.paused || layout?.length<2) return
        if (document.hidden || feed?.error || !view.points?.size || $('calculated')) view.next=now+seconds*1000
        else if (now>=view.next) turnPage(1)
      }
      tick()
      clock = setInterval(tick,1000)
      header.append(time,control('自定义','home',()=>open('edit')))
    }
    if (kind!=='edit' && !sample) {
      header.append(control('刷新','refresh',()=>{
        history.clear()
        if (view.virtual) view.virtual.refresh=true
        refresh()
        update()
      }))
    }
    const exit = control(kind==='edit'?'取消':kind==='wall'?'退出值守':'关闭','close',back,'wd-close')
    exit.autofocus = true
    header.append(exit)
    const body = block('wdBody')
    const status = block('wdSource')
    dialog.append(header,status,body)
    view = {dialog,body,kind,returnToWall,hours:1,plots:[]}
    document.body.append(dialog)
    dialog.showModal()
    if (kind==='wall') wallMode(true)
    resize = new ResizeObserver(redraw)
    resize.observe(body)
    update()
  }

  function sourceLine() {
    const root = gateway()
    const lost = allPoints().filter(p=>reason(p)).length
    const active = events().filter(a=>a.end==null).length
    const received = root.lastReceivedAt || feed.at
    const line = $('wdSource')
    const method = sample ? '固定快照' : $('interval').value==='0' ? '手动刷新' : $('interval').value+' 秒刷新'
    const meta = [source(),root.gatewayId,(sample?'采样于 ':'最后接收 ')+date(received,true),method]
    $('wdSite').textContent = $('site').textContent
    line.replaceChildren(el('span','',meta.filter(Boolean).join(' · ')))
    const count = alarmFeed.error ? (alarmFeed.at?'告警缓存 '+date(alarmFeed.at):'告警不可用') :
      alarmFeed.data ? '未恢复告警 '+active : '告警同步中'
    const state = feed.error ? '连接中断 · 缓存失效' : lost ? lost+' 个测点失效' :
      allPoints().length ? allPoints().length+' 个测点有效' : '暂无测点'
    line.append(el('strong',feed.error || lost?'warn':'',state),
      el('strong',alarmFeed.error?'warn':active?'urgent':'',count))
  }
  function update() {
    if (!view) return
    if (!feed) return reset()
    if (innerWidth<600) return close()
    sourceLine()
    const {devices} = window.tablet.deviceIndex()
    view.devices = devices
    const points = allPoints()
    view.points = new Map(points.map(p=>[p.id,p]))
    const signature = JSON.stringify([frame().site?.instanceId,frame().site?.id,gateway().gatewayId,canCalculate(),
      points.map(p=>[p.id,p.name,p.device,p.unit,p.gatewayId])])
    const changed = signature!==view.signature
    view.signature = signature
    if (!points.length) {
      view.virtual=null
      if (!feed.data) history.clear()
      view.plots = []
      view.body.replaceChildren(el('p','empty',feed.error || (!feed.at?'等待站点数据':'本站暂无测点')))
      return
    }
    const oldSite = layoutSite
    readLayout()
    if (oldSite!==layoutSite) {
      history.clear()
      view.virtual=view.tileKind=null
      view.pages = view.ids = null
      view.next=0
      view.paused=false
      view.dialog.querySelector('.wd-pages')?.remove()
    }
    if (!canCalculate()) view.virtual=view.tileKind=null
    if (view.kind==='edit') {
      if (changed) editor()
      return
    }
    if (changed) {
      view.body.replaceChildren()
      view.plots = []
      if (view.kind==='compare') compare()
      else wall()
    }
    if (view.kind==='compare') compareValues()
    else {
      if (view.tiles.some(t=>t?.kind==='calculated')) syncVirtual()
      wallValues()
    }
    for (const plot of view.plots) {
      if (plot.virtual) continue
      plot.lines = plot.ids.map(id=>id ? load(view.points.get(id)) : {error:'无对应测点'})
    }
    redraw()
  }

  function turnPage(step) {
    if (view?.kind!=='wall' || !layout?.length) return
    page=(page+step+layout.length)%layout.length
    view.virtual=null
    view.signature=null
    update()
  }
  function pageBar() {
    view.dialog.querySelector('.wd-pages')?.remove()
    const bar=el('div','wd-pages')
    view.body.before(bar)
    return bar
  }
  function editPages() {
    const bar=pageBar()
    const pages=view.pages
    const dropdown=picker('值守页面',pages.map((p,i)=>[i,(i+1)+' · '+p.name]),view.page,index=>{
      view.page=Number(index)
      editor()
    })
    const title=el('input')
    title.setAttribute('aria-label','看板名称')
    title.placeholder='看板名称'
    title.maxLength=16
    title.value=pages[view.page].name
    title.oninput=()=>{
      pages[view.page].name=title.value
      dropdown.options[view.page].text=(view.page+1)+' · '+title.value
    }
    const add=control('新建页','plus',()=>{
      view.page=pages.length
      pages.push({name:'看板 '+(view.page+1),items:[]})
      editor()
    })
    add.disabled=pages.length>=pageLimit || pages.some(p=>!p.items.length)
    const remove=control('删除页',null,()=>{
      if (remove.textContent==='删除页') {remove.textContent='确认删除';return}
      pages.splice(view.page,1)
      view.page=Math.min(view.page,pages.length-1)
      editor()
    })
    remove.disabled=pages.length===1
    const interval=picker('轮播间隔',durations,view.seconds,value=>{view.seconds=Number(value)})
    interval.disabled=pages.length===1
    const name=el('label','wd-page-name','页名')
    name.append(title)
    bar.append(dropdown,name,add,remove,interval)
  }
  function wallPages() {
    if (!layout || layout.length<2) return
    const bar=pageBar()
    const previous=control('','back',()=>turnPage(-1))
    const next=control('','next',()=>turnPage(1))
    previous.setAttribute('aria-label','上一页看板')
    next.setAttribute('aria-label','下一页看板')
    bar.append(el('strong','',layout[page].name),previous,el('small','',(page+1)+' / '+layout.length),next)
    if (!seconds) return
    view.next=Date.now()+seconds*1000
    const pause=control(view.paused?'继续轮播':'暂停轮播',null,()=>{
      view.paused=!view.paused
      view.next=Date.now()+seconds*1000
      pause.textContent=view.paused?'继续轮播':'暂停轮播'
    })
    bar.append(pause)
  }

  // Edit the same ordered tiles that will appear on the wall. Never replace
  // a saved, now-unavailable ID with a different point on a refreshed list.
  function editor() {
    const {body,devices,points} = view
    if (!view.pages) {
      view.page=page
      view.seconds=seconds
      view.pages=layout?.map(p=>({name:p.name,items:p.items.slice()})) || [{name:'看板 1',items:defaults(devices)}]
    }
    editPages()
    const items = view.pages[view.page].items
    if (view.tileKind==='calculated' || items.some(t=>t.kind==='calculated')) syncVirtual()
    const list = el('div','wd-items')
    const panel = el('div','wd-config')
    const form = el('div','wd-picker')
    const message = block('wdMessage')
    message.setAttribute('role','status')
    const apply = control('保存并值守',null,save,'wd-primary')
    const reset = control('恢复推荐','refresh',()=>{
      items.splice(0,items.length,...defaults(devices))
      editor()
    })
    const title = el('div','wd-row')
    title.append(el('h3','','显示顺序 · '+items.length+' / '+maximum),reset)
    list.append(title)
    function change(index,move) {
      const [item] = items.splice(index,1)
      if (move) items.splice(index+move,0,item)
      editor()
    }
    items.forEach(({kind,id},i)=>{
      const row = el('div','wd-item')
      const p = points.get(id)
      const name = devices.get(kind==='status'?id:hostId(id))?.name
      const text = el('div')
      const target = kind==='calculated' ? view.virtual?.points.get(id)?.name || (view.virtual?.busy?'读取中…':'') :
        kind==='status' ? name : p ? name+' · '+(p.name || id) : ''
      text.append(el('small','',(i+1)+'  /  '+kinds[kind]),el('strong',target?'':'warn',target || '目标不可用'))
      row.append(text)
      for (const [step,label,symbol] of [[-1,'上移','back'],[1,'下移','next'],[0,'移除','close']]) {
        const b = control('',symbol,()=>change(i,step),'wd-move')
        b.setAttribute('aria-label',label+'第 '+(i+1)+' 项')
        b.disabled = i+step<0 || i+step>=items.length
        row.append(b)
      }
      list.append(row)
    })
    if (!items.length) list.append(el('p','empty','请选择看板内容'))
    apply.disabled = view.pages.some(p=>!p.items.length)
    const modes = el('div','wd-modes')
    let kind = view.tileKind || 'curve'
    let device = devices.has(view.device) ? view.device : devices.keys().next().value
    const choices = Array.from(devices,([id,item])=>[id,item.name+' · '+id])
    const select = picker('选择设备',choices,device,value=>{
      device = view.device = value
      options()
    })
    function options() {
      message.textContent = ''
      for (const b of modes.children) b.setAttribute('aria-pressed',String(b.dataset.kind===kind))
      const virtual=kind==='calculated'
      if (virtual) syncVirtual()
      const candidates = virtual ? [...view.virtual.points.values()] : devices.get(device).rows.filter(numeric)
      const preferred = virtual ? candidates[0] : first(candidates)
      const measure = picker(virtual?'选择虚拟测点':'选择测点',candidates.map(p=>[p.id,
        (p.name || p.id)+(p.unit?' ('+p.unit+')':'')+' · '+(virtual?p.gatewayId:p.id)]),preferred?.id,validate)
      const add = control('添加到看板','plus',()=>{
        items.push({kind,id:kind==='status'?device:measure.value})
        editor()
      })
      function validate() {
        const id = kind==='status'?device:measure.value
        const duplicate = items.some(item=>item.kind===kind && item.id===id)
        const hint = virtual && feed.error ? '连接中断' :
          virtual && view.virtual.busy ? '正在读取虚拟测点…' :
          virtual && view.virtual.error ? view.virtual.error :
          items.length>=maximum ? '已满 6 项，可先移除一项' : !id ? '没有可用测点' :
          duplicate ? '已在看板中' : ''
        add.disabled = !!hint
        message.textContent = hint
      }
      if (virtual) form.replaceChildren(el('small','','虚拟测点 · 来源网关'),measure)
      else {
        form.replaceChildren(el('small','','设备'),select)
        if (kind!=='status') form.append(el('small','','测点'),measure)
      }
      form.append(add,message)
      validate()
    }
    for (const [key,label] of Object.entries(kinds)) {
      if (key==='calculated' && !canCalculate()) continue
      const b = button('',label,()=>{ kind = view.tileKind = key; options() })
      b.dataset.kind = key
      modes.append(b)
    }
    options()
    const footer = el('div','wd-save')
    footer.append(el('small','',sample?'离线样例仅保留至本次退出':'保存在本机当前站点和账号下'),apply)
    panel.append(el('h3','','添加内容'),modes,form,footer)
    body.replaceChildren(list,panel)
  }

  // Calculated values and traces have distinct station permissions. Keep both
  // out of the physical device index and discard the cache on page changes.
  async function syncVirtual() {
    if (!canCalculate()) return
    const d=view.virtual ||= {points:new Map(),lines:new Map(),epoch,origin}
    const editing=view.kind==='edit'
    if (!sitePermission('analysis.view')) d.lines.clear()
    if (d.busy || document.hidden || $('calculated') || feed.error ||
        !d.refresh && (editing ? d.checked!=null : d.checked===feed.at)) return
    const current=()=>view?.virtual===d && d.epoch===epoch && d.origin===origin && canCalculate()
    const force=d.refresh || $('interval').value==='0'
    d.refresh=false
    d.checked=feed.at
    d.busy=true
    const {status,data}=await station.request(origin,'calculated-points')
    if (!current()) return
    d.busy=false
    if (status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return
    }
    if (status===200 && calculated.validList(data)) {
      d.error=''
      d.at=Date.now()
      d.expired=false
      d.history=data.canHistory!==false && sitePermission('analysis.view')
      d.points=new Map(data.items.map(p=>[p.id,p]))
      for (const [id,line] of d.lines) {
        const p=d.points.get(id)
        if (!d.history || !p || !calculated.matches(line.point,p)) d.lines.delete(id)
      }
    } else if (status>=400 && status<500) {
      d.points.clear()
      d.lines.clear()
      d.error=status===404?'本站未提供虚拟测点':status===403?'无虚拟测点权限':'暂时无法查看虚拟测点'
    } else d.error=status===200?'数据格式异常':'连接中断'
    if (editing) return editor()
    if (d.history && !d.error && !document.hidden) {
      for (const tile of view.tiles) {
        if (tile?.kind!=='calculated') continue
        const p=d.points.get(tile.id)
        if (!p) continue
        const previous=d.lines.get(p.id)
        if (previous && (previous.pending || !force && Date.now()-previous.at<15000)) continue
        const line={...previous,point:p,pending:true,error:'正在读取趋势…'}
        d.lines.set(p.id,line)
        station.request(origin,'calculated-points?id='+p.id).then(response=>{
          if (!current() || d.lines.get(p.id)!==line || !sitePermission('analysis.view')) return
          if (response.status===401) {
            clear()
            entry('credentials','会话已过期，请重新登录。')
            return
          }
          line.pending=false
          line.at=Date.now()
          if (response.status===200 && calculated.validTrace(response.data,p)) {
            const rows=response.data.samples
            if (rows.length) {
              line.rows=rows
              line.low=Math.min(...rows.map(r=>r.value))
              line.high=Math.max(...rows.map(r=>r.value))
              line.gap=Infinity // Station marks all gaps using breakBefore.
            } else {
              line.rows=null
              line.error='近 5 分钟暂无数据'
            }
          } else if (response.status===403) {
            d.lines.clear()
            d.history=false
          } else if (response.status===404 || response.status===200) {
            d.points.delete(p.id)
            d.lines.delete(p.id)
          } else {
            line.rows=null
            line.error='趋势读取失败'
          }
          wallValues()
          redraw()
        })
      }
    }
    wallValues()
    redraw()
  }
  function virtualValue({id,label,value,info,card,chart}) {
    const d=view.virtual
    const p=d?.points.get(id)
    const error=!canCalculate()?'无虚拟测点权限':feed.error || navigator.onLine===false?'连接中断':d?.error
    if (!p) {
      label.replaceChildren(el('h3','','虚拟测点'))
      value.replaceChildren()
      info.replaceChildren()
      chart.lines=[{error:error || (d?.busy?'正在读取虚拟测点…':'目标不可用，请重新选择')}]
      return
    }
    const invalid=error || p.reason || (Date.now()-d.at>30000?'数据已过期':p.stale?'失效':'')
    card.classList.toggle('wd-stale',!!invalid)
    const originLabel=(p.source==='ingest'?'现场采集':'网关上报')+(invalid?' · '+p.gatewayId:'')
    if (label.firstChild?.textContent!==p.name || label.lastChild?.textContent!==originLabel) {
      const title=button('wd-formula',p.name,()=>calculated.open(id))
      title.append(icon('next'))
      label.replaceChildren(title,el('small','',originLabel))
    }
    const current=el('span',invalid?'warn':'')
    current.append(el('b','',calculated.number(p.value)),el('small','',p.unit))
    if (invalid) current.append(el('small','warn',p.value==null?'失效':'上次值'))
    value.replaceChildren(current)
    const history=d.history && sitePermission('analysis.view')
    const line=d.lines.get(id)
    chart.lines=[history && line || {error:history?'趋势待更新':'无历史查看权限'}]
    info.replaceChildren(el('span',invalid?'warn':'',invalid || p.gatewayId),
      el('span','','接收 '+(p.lastReceivedAt?date(p.lastReceivedAt):'—')))
    if (history && line?.rows && !invalid) info.prepend(el('span','','近 5 分钟'))
  }
  function plot(parent,ids,meter=false) {
    const box = el('div',meter?'wd-plot wd-scale':'wd-plot')
    const canvas = el('canvas')
    const note = el('small','wd-note')
    box.append(canvas,note)
    parent.append(box)
    const item = {ids,canvas,note,meter}
    view.plots.push(item)
    return item
  }
  function wall() {
    const items = layout?.[page]?.items || defaults(view.devices)
    wallPages()
    const body = view.body
    body.dataset.size = items.length
    view.tiles = items.map(({kind,id})=>{
      const card = el('section','wd-tile wd-'+kind)
      card.dataset.target = id
      const label = el('div','wd-label')
      const value = el('div','wd-value')
      const info = el('div','wd-info')
      card.append(label,value)
      body.append(card)
      if (kind==='calculated') {
        const chart=plot(card,[id])
        chart.virtual=true
        card.append(info)
        return {kind,id,label,value,info,card,chart}
      }
      const item = view.devices.get(kind==='status'?id:hostId(id))
      const p = view.points.get(id)
      if (!item || (kind!=='status' && !p)) {
        label.append(el('h3','',kinds[kind]))
        value.append(el('small','warn','目标不可用，请重新选择'))
        return null
      }
      const text = el('h3','',item.name)
      label.append(text,el('small','',kind==='status'?id:(p.name || id)))
      if (kind==='status') card.append(info)
      else {
        const chart = plot(card,[id],kind==='meter')
        chart.source = id
        card.append(info)
      }
      return {kind,id,value,info,card}
    })
  }
  function showPoint(p) {
    const invalid = reason(p)
    const readingEl = el('span',invalid?'warn':p.quality==='alarm'?'urgent':'')
    readingEl.append(el('b','',valueOf(p)),el('small','',p.unit))
    if (invalid) readingEl.append(el('small','warn',reading(p).time?'上次值':'失效'))
    else if (p.quality==='alarm') readingEl.append(el('small','urgent','告警'))
    return readingEl
  }
  function wallValues() {
    for (const tile of view.tiles) {
      if (!tile) continue
      const {kind,id,value,info,card} = tile
      if (kind==='calculated') {
        virtualValue(tile)
        continue
      }
      if (kind==='status') {
        const item = view.devices.get(id)
        const {rows,status,fault} = item
        const state = fault==='alarm' ? '设备告警' : status.label
        value.replaceChildren(el('strong',fault==='alarm'?'urgent':status.cls,state),
          el('small','',status.count+' / '+rows.length+' 有效'))
        info.replaceChildren()
        if (item.note) info.append(el('small',fault==='alarm'?'urgent':'warn',item.note))
        const primary = first(rows)
        const keys = [primary,rows.find(p=>p.id.endsWith('.s')),
          ...rows.filter(p=>['soc','irr','i','u','temp'].includes(pointKey(p))),...rows]
        for (const p of Array.from(new Set(keys.filter(Boolean))).slice(0,item.note?2:3)) {
          const line = el('div','wd-row')
          line.append(el('span','',p.name || p.id),showPoint(p))
          info.append(line)
        }
      } else {
        const p = view.points.get(id)
        const invalid = reason(p)
        card.classList.toggle('wd-stale',!!invalid)
        value.replaceChildren(showPoint(p))
        info.replaceChildren(el('span',invalid?'warn':'',invalid || (kind==='curve'?'近 1 小时':'近 1 小时范围')),
          el('span','','采样 '+date(reading(p).time)))
      }
    }
  }

  function compare() {
    const {body,devices} = view
    if (devices.size<2) {
      view.ids = null
      body.append(el('p','empty','至少需要两台有测点的设备'))
      return
    }
    const main = first(allPoints())
    const ranked = Array.from(devices.values()).sort((a,b)=>
      Number(b.rows.some(p=>keyFor(p)===keyFor(main)))-Number(a.rows.some(p=>keyFor(p)===keyFor(main))))
    let ids = (view.ids || []).filter(key=>devices.has(key))
    if (ids.length<2) ids = ranked.slice(0,3).map(item=>item.id)
    view.ids = ids
    const table = el('div','wd-table')
    const head = el('div','wd-cols')
    table.style.setProperty('--wd-devices',ids.length)
    const label = el('div','wd-caption')
    const set = values => {
      view.ids = values
      view.signature = null
      update()
    }
    if (ids.length<Math.min(devices.size,4)) {
      label.append(control('添加','plus',()=>set([...ids,ranked.find(d=>!ids.includes(d.id)).id])))
    } else label.append(el('strong','','实时参数'))
    head.append(label)
    view.columns = ids.map((id,i)=>{
      const col = el('div','wd-device')
      col.style.setProperty('--wd-color',colors[i])
      const choices = Array.from(devices.values()).filter(d=>d.id===id || !ids.includes(d.id))
        .map(d=>[d.id,d.name+' · '+d.id])
      if (ids.length>2) choices.push(['','移除此设备'])
      const select = picker('对比设备 '+(i+1),choices,id,value=>{
        set(ids.map(key=>key===id?value:key).filter(Boolean))
      })
      const state = el('small')
      const status = el('div','wd-state')
      status.append(el('i'),state)
      col.append(select,status)
      head.append(col)
      return {id,state}
    })
    const data = el('div','wd-data')
    view.data = data
    table.append(head,data)
    body.append(table)
    // Only combine channels with the same parameter code AND unit.
    const metrics = new Map()
    for (const id of ids) for (const p of devices.get(id).rows) {
      const key = keyFor(p)
      if (!metrics.has(key)) metrics.set(key,{key,name:p.name || pointKey(p),unit:p.unit,params:new Map()})
      metrics.get(key).params.set(id,p.id)
    }
    const order = ['p','i','u','soc','irr','pf','temp','f','s','ia','ua']
    const rank = m=>order.indexOf(pointKey(view.points.get(m.params.values().next().value)))
    const sorted = Array.from(metrics.values()).sort((a,b)=>b.params.size-a.params.size ||
      (rank(a)<0?100:rank(a))-(rank(b)<0?100:rank(b)))
    const options = sorted.filter(m=>m.params.size>=2 && numeric(view.points.get(m.params.values().next().value)))
    const current = options.find(m=>m.key===view.metric) || options[0]
    view.metric = current?.key
    view.metrics = [current,...sorted.filter(m=>m!==current)].filter(Boolean).slice(0,4)
    const panel = el('div','wd-chart')
    body.append(panel)
    if (!current) {
      panel.append(el('p','empty','所选设备没有相同参数和单位的趋势测点'))
      return
    }
    const header = el('div','wd-row')
    const select = picker('趋势参数',options.map(m=>[m.key,m.name+(m.unit?' ('+m.unit+')':'')]),
      current.key,key=>{ view.metric = key; set(ids) })
    const buttons = el('div','wd-modes')
    for (const hours of [1,6,24]) {
      const b = button('',hours+'小时',()=>{ view.hours = hours; set(ids) })
      b.setAttribute('aria-pressed',String(view.hours===hours))
      buttons.append(b)
    }
    header.append(select,buttons)
    panel.append(header)
    const chart = plot(panel,ids.map(id=>current.params.get(id)))
    chart.unit = current.unit || ''
    const canvas = chart.canvas
    const legend = el('div','wd-legend')
    chart.labels = ids.map((id,i)=>{
      const name = el('span','',devices.get(id).name)
      const text = el('small')
      const key = el('div')
      key.style.setProperty('--wd-color',colors[i])
      key.append(el('i'),name,text)
      legend.append(key)
      return text
    })
    panel.append(legend)
    function inspect(event) {
      chart.cursor = event.clientX-canvas.getBoundingClientRect().left
      redraw()
    }
    canvas.onpointerdown = e=>{
      if (!e.isPrimary || e.button!==0) return
      canvas.setPointerCapture(e.pointerId)
      inspect(e)
    }
    canvas.onpointermove = e=>{ if (canvas.hasPointerCapture(e.pointerId)) inspect(e) }
    canvas.onlostpointercapture = ()=>{ chart.cursor = null; redraw() }
  }
  function compareValues() {
    if (!view.ids) return
    for (const {id,state} of view.columns) {
      const item = view.devices.get(id)
      state.className = item.fault==='alarm'?'urgent':item.status.cls
      state.textContent = item.fault==='alarm'?'设备告警':item.status.label
    }
    const rows = view.metrics.map(metric=>{
      const row = el('div','wd-cols')
      row.append(el('span','',metric.name))
      for (const id of view.ids) {
        const p = view.points.get(metric.params.get(id))
        const readout = p ? showPoint(p) : el('span','','—')
        if (p && reason(p)) readout.append(el('small','warn',date(reading(p).time)))
        row.append(readout)
      }
      return row
    })
    view.data.replaceChildren(...rows)
  }

  // Keep query boundaries and actual observation times. A null sample or
  // missing interval breaks the line and is never interpolated on inspection.
  function series(data,p,hours) {
    if (!data || data.point!==p.id || (data.unit || '')!==(p.unit || '') || !Array.isArray(data.samples) ||
        (p.gatewayId && data.gatewayId && p.gatewayId!==data.gatewayId))
      return {error:'没有匹配的历史数据'}
    const unique = new Map()
    for (const row of data.samples) {
      if (Number.isSafeInteger(row?.time) && row.time>0 && row.time<=8640000000000000)
        unique.set(row.time,Number.isFinite(row.value)?row.value:null)
    }
    const rows = Array.from(unique,([time,value])=>({time,value})).sort((a,b)=>a.time-b.time)
    const valid = rows.filter(row=>row.value!=null)
    if (!valid.length) return {error:'该时段无有效历史'}
    const step = Number.isFinite(data.stepMs) && data.stepMs>0 ? data.stepMs : {1:10000,6:60000,24:240000}[hours]
    const gap = step*(data.transport==='push' || !data.stepMs ? 2 : 1.5)
    const low = valid.reduce((n,s)=>Math.min(n,s.value),Infinity)
    const high = valid.reduce((n,s)=>Math.max(n,s.value),-Infinity)
    return {rows,gap,low,high}
  }
  function load(p) {
    const hours = view.hours
    const key = JSON.stringify([p.id,p.unit,hours,p.gatewayId || gateway().gatewayId,frame().source])
    const hit = history.get(key)
    if (hit && (sample || hit.pending || $('interval').value==='0' || Date.now()-hit.at<60000)) return hit
    if (sample) {
      const data = sampleHistory?.[p.id]?.[hours]
      const line = data ? series(data,p,hours) : {error:'该时段无离线样例'}
      history.set(key,line)
      return line
    }
    if (feed.error) return hit || {error:'连接中断'}
    if (!origin || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(p.id) || p.id.length>64) return {error:'暂无历史'}
    const line = {error:'正在读取历史…',pending:true}
    history.set(key,line)
    if (history.size>24) history.delete(history.keys().next().value)
    const version = epoch
    station.request(origin,'history?point='+encodeURIComponent(p.id)+'&hours='+hours).then(response=>{
      if (epoch!==version) return
      if (response.status===401) {
        clear()
        entry('credentials','会话已过期，请重新登录。')
        return
      }
      const result = response.status===200 ? series(response.data,p,hours) :
        {error:response.status===403?'没有历史查看权限':'历史读取失败'}
      Object.assign(line,{at:Date.now(),pending:false,error:''},result)
      if (view) redraw()
    })
    return line
  }
  function redraw() {
    cancelAnimationFrame(drawing)
    drawing = requestAnimationFrame(()=>{
      if (!view) return
      for (const chart of view.plots) paint(chart)
    })
  }
  function paint(chart) {
    const {canvas,note,lines,labels} = chart
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!lines || !w || !h) return
    const ratio = Math.min(devicePixelRatio,2)
    const ctx = canvas.getContext('2d')
    if (canvas.width!==Math.round(w*ratio)) canvas.width = Math.round(w*ratio)
    if (canvas.height!==Math.round(h*ratio)) canvas.height = Math.round(h*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.clearRect(0,0,w,h)
    ctx.textBaseline = 'middle'
    ctx.font = '12px system-ui,sans-serif'
    ctx.setLineDash([])
    const valid = lines.filter(line=>line.rows)
    note.hidden = !!valid.length
    if (labels) lines.forEach((line,i)=>{ labels[i].textContent = line.error || '' })
    if (!valid.length) {
      note.textContent = labels ? lines.some(line=>line.pending)?'正在读取历史…':'所选时段没有可用趋势' : lines[0].error
      return
    }
    if (chart.meter) {
      const p = view.points.get(chart.source)
      return dial(ctx,w,h,valid[0],reason(p)?null:p.value)
    }
    const start = Math.min(...valid.map(line=>line.rows[0].time))
    const end = Math.max(...valid.map(line=>line.rows.at(-1).time))
    const low = Math.min(...valid.map(line=>line.low)), high = Math.max(...valid.map(line=>line.high))
    const ticks = h<145 ? 2 : 4
    const pad = high===low ? Math.abs(high)*.05 || 1 : 0
    const top = 10, right = w-8, bottom = h-22
    const values = Array.from({length:ticks+1},(_,i)=>number(high+pad-(high-low+pad*2)*i/ticks))
    const left = Math.min(w*.28,Math.max(...values.map(s=>ctx.measureText(s).width))+10)
    const x = time=>left+(end>start?(time-start)/(end-start):.5)*(right-left)
    const y = reading=>top+(high+pad-reading)/(high-low+pad*2)*(bottom-top)
    ctx.fillStyle = '#a6b8ce'
    ctx.strokeStyle = '#2c4059'
    ctx.textAlign = 'right'
    ctx.lineWidth = 1
    values.forEach((text,i)=>{
      const row = top+(bottom-top)*i/ticks
      ctx.fillText(text,left-8,row,left-8)
      ctx.beginPath()
      ctx.moveTo(left,row)
      ctx.lineTo(right,row)
      ctx.stroke()
    })
    const count = start===end ? 0 : Math.max(1,Math.min(6,Math.floor((right-left)/74)))
    for (let i=0;i<=count;i++) {
      const time = start + (end-start)*i/(count || 1)
      ctx.textAlign = !i?'left':i===count?'right':'center'
      const text = date(time).slice(0,end-start<360000?8:5)
      ctx.fillText(text,x(time),h-8)
    }
    let cursor
    if (chart.cursor!=null) {
      const px = Math.max(left,Math.min(right,chart.cursor))
      cursor = start+(end-start)*(px-left)/(right-left)
      ctx.strokeStyle = '#a6b8ce'
      ctx.beginPath()
      ctx.moveTo(px,top)
      ctx.lineTo(px,bottom)
      ctx.stroke()
    }
    lines.forEach((line,i)=>{
      if (!line.rows) return
      ctx.lineJoin = 'round'
      ctx.lineWidth = 2
      ctx.strokeStyle = ctx.fillStyle = colors[i]
      ctx.setLineDash([[],[9,4],[4,4],[9,3,2,3]][i])
      function dot(point,r) {
        ctx.beginPath()
        ctx.arc(x(point.time),y(point.value),r,0,2*Math.PI)
        ctx.fill()
      }
      const rows = line.rows
      for (let j=0;j<rows.length;j++) {
        if (rows[j].value===null) continue
        const first = j
        ctx.beginPath()
        ctx.moveTo(x(rows[j].time),y(rows[j].value))
        while (rows[j+1] && !rows[j+1].breakBefore && rows[j+1].value!==null && rows[j+1].time-rows[j].time<=line.gap) {
          j++
          ctx.lineTo(x(rows[j].time),y(rows[j].value))
        }
        if (j===first) dot(rows[j],2)
        else ctx.stroke()
      }
      if (labels && cursor!=null) {
        const near = rows.reduce((a,b)=>Math.abs(a.time-cursor)<Math.abs(b.time-cursor)?a:b)
        const missing = near.value===null || Math.abs(near.time-cursor)>line.gap/2
        labels[i].textContent = missing?'缺测':number(near.value)+' '+chart.unit+' · '+date(near.time)
        if (!missing) dot(near,4)
      }
    })
  }
  function dial(ctx,w,h,{low,high},value) {
    const x = w/2, y = h-23, r = Math.min(w*.38,h-33)
    if (r<8) return
    ctx.textAlign = 'center'
    ctx.fillStyle = '#a6b8ce'
    if (low===high) {
      ctx.fillText('历史恒值 '+number(low),x,h/2)
      return
    }
    const fraction = value==null ? null : Math.min(1,Math.max(0,(value-low)/(high-low)))
    function arc(to,color) {
      ctx.beginPath()
      ctx.arc(x,y,r,Math.PI,Math.PI*(1+to))
      ctx.strokeStyle = color
      ctx.lineWidth = 6
      ctx.stroke()
    }
    arc(1,'#344961')
    if (fraction!=null) arc(fraction,'#80bdff')
    ctx.save()
    ctx.translate(x,y)
    for (let i=0;i<=20;i++) {
      ctx.beginPath()
      ctx.moveTo(7-r,0)
      ctx.lineTo((i%5?10:14)-r,0)
      ctx.strokeStyle = '#8ba6c4'
      ctx.lineWidth = i%5 ? 1 : 2
      ctx.stroke()
      ctx.rotate(Math.PI/20)
    }
    ctx.restore()
    if (fraction!=null) {
      ctx.save()
      ctx.translate(x,y)
      ctx.rotate(Math.PI*fraction)
      ctx.fillStyle = '#dbeeff'
      ctx.beginPath()
      ctx.moveTo(0,3)
      ctx.lineTo(10-r,0)
      ctx.lineTo(0,-3)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(0,0,5,0,Math.PI*2)
      ctx.fill()
      ctx.restore()
      if (value<low || value>high) ctx.fillText(value<low?'低于下界':'高于上界',x,h-8)
    }
    ctx.fillText(number(low),x-r,h-8,w*.28)
    ctx.fillText(number(high),x+r,h-8,w*.28)
  }
  return {open,back,update,reset}
})()
