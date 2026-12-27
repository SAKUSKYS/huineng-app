'use strict'

// The station owns the formula, units and values. Calculated points are never
// added to the physical telemetry list, favorites or control targets.
window.calculated = (() => {
  const wide = matchMedia('(min-width: 760px)')
  const base = 'calculated-points'
  const allowed = ()=>sitePermission('devices.view')
  const history = ()=>desk?.canHistory!==false && sitePermission('analysis.view')
  const join = (...parts)=>parts.filter(Boolean).join(' · ')
  // Keep the original values for chart selection. Round only the visible labels.
  const number = n=>!Number.isFinite(n) ? '—' : Math.abs(n)>=1e9 ? n.toExponential(5) : String(+n.toPrecision(8))
  const value = p=>number(p.value)+(p.unit?' '+p.unit:'')
  const time = t=>Number.isSafeInteger(t) && t>0 && t<8.64e15
  const optionalTime = t=>t===null || time(t)
  const text = (s,max)=>typeof s==='string' && s.length<=max
  const reading = p=>p && (p.value===null || Number.isFinite(p.value)) && text(p.unit,48) &&
    optionalTime(p.sampleTime) && typeof p.stale==='boolean' && (p.stale || (p.value!==null && p.sampleTime!==null))
  function validPoint(p) {
    return reading(p) && typeof p.id==='string' && /^calc-[0-9a-f]{32}$/.test(p.id) &&
      Number.isSafeInteger(p.version) && p.version>0 && text(p.name,128) && p.name &&
      text(p.formula,2048) && p.formula && ['simulation','ingest'].includes(p.source) &&
      text(p.gatewayId,128) && p.gatewayId && text(p.reason,160) && optionalTime(p.lastReceivedAt) &&
      Array.isArray(p.inputs) && p.inputs.length>=1 && p.inputs.length<=16 &&
      p.inputs.every(i=>reading(i) && text(i.pointId,64) && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(i.pointId))
  }
  const matches = (a,b)=>a.id===b.id && a.version===b.version && a.formula===b.formula &&
    a.unit===b.unit && a.gatewayId===b.gatewayId && a.source===b.source
  function validList(data) {
    return time(data?.generatedAt) && Array.isArray(data.items) &&
      data.items.length<=64 && data.items.every(validPoint) &&
      new Set(data.items.map(p=>p.id)).size===data.items.length
  }
  function validTrace(data,p) {
    return time(data?.generatedAt) && validPoint(data.item) && matches(data.item,p) &&
      Array.isArray(data.samples) && data.samples.length<=3001 && data.samples.every((s,i,rows)=>
        time(s?.time) && (!i || rows[i-1].time<s.time) && Number.isFinite(s.value) && typeof s.breakBefore==='boolean')
  }

  let desk
  function reset() {
    if (!desk) return
    clearTimeout(desk.expiry)
    desk.modal.close()
    desk.modal.remove()
    desk = null
  }
  function current(d) {
    return d===desk && d.epoch===epoch && d.origin===origin && !document.hidden && allowed()
  }
  function back() {
    if (!desk) return false
    if (desk.id && !wide.matches) choose(desk,null)
    else reset()
    return true
  }
  function action(symbol,label,fn) {
    const b = button('duty-icon','',fn)
    b.setAttribute('aria-label',label)
    b.append(icon(symbol))
    return b
  }
  function open(id) {
    if (!allowed() || !feed || desk) return
    const modal=el('dialog'), left=el('div','calc-list'), detail=el('article')
    modal.id='calculated'
    modal.setAttribute('aria-labelledby','calcTitle')
    modal.oncancel=e=>{e.preventDefault(); back()}
    const search=el('input')
    search.type='search'
    search.placeholder='名称、测点编号或网关'
    search.setAttribute('aria-label','搜索虚拟测点')
    search.autocomplete='off'
    const title=el('h2','','虚拟测点')
    title.id='calcTitle'
    const status=el('small')
    status.setAttribute('role','status')
    const refresh=action('refresh','刷新虚拟测点',()=>load(d))
    const header=el('header','duty-pair')
    header.append(action('back','返回',back),title,refresh)
    const lookup=el('div','lookup')
    lookup.append(icon('search'),search)
    const counter=el('div','duty-pair')
    const entries=el('div','calc-rows')
    left.append(lookup,counter,entries)
    const body=el('div','calc-body')
    body.append(left,detail)
    modal.append(header,status,body)
    const d=desk={id,epoch,origin,modal,refresh,status,detail,search,counter,entries,items:[],request:0}
    search.oninput=()=>{
      entries.scrollTop=0
      const rows=filtered(d)
      if (wide.matches && !rows.some(p=>p.id===d.id)) choose(d,rows[0]?.id)
      else list(d)
    }
    document.body.append(modal)
    modal.showModal()
    load(d)
  }
  const selectedPoint = d=>d.items.find(p=>p.id===d.id)
  const offline = d=>!!(d.error || feed.error || navigator.onLine===false)
  const stale = (d,p)=>offline(d) || p.stale || Date.now()-d.at>30000
  function sync() {
    $('calculatedOpen').hidden=!allowed()
    const d=desk
    if (!d) return
    if (!allowed() || d.epoch!==epoch || d.origin!==origin || (feed.error && !feed.at && !feed.unreachable)) return reset()
    if (!history()) {
      d.trace=null
      d.traceError=''
    }
    if (!d.busy && !document.hidden && feed.at && d.feedAt!==feed.at) load(d)
    else if (d.offline!==offline(d) || d.history!==history() || d.expired!==(Date.now()-d.at>30000)) draw(d)
  }
  function choose(d,id) {
    d.id=id
    d.trace=null
    d.traceError=''
    d.position={format:number}
    d.detail.scrollTop=0
    d.request++
    d.loadingTrace=false
    draw(d)
    if (!d.busy && !d.error) loadTrace(d)
  }
  function purge(d,message) {
    d.items=[]
    d.id=null
    d.trace=null
    d.generatedAt=null
    d.error=message
  }
  async function load(d) {
    if (!current(d) || d.busy) return
    d.busy=true
    d.feedAt=feed.at
    d.request++
    d.loadingTrace=false
    d.refresh.disabled=true
    if (!d.generatedAt) draw(d)
    const {status,data}=await station.request(origin,base)
    if (d!==desk) return
    d.busy=false
    d.refresh.disabled=false
    if (!current(d)) { d.feedAt=0; return }
    if (status===200 && validList(data)) {
      d.error=''
      d.at=Date.now()
      clearTimeout(d.expiry)
      d.expiry=setTimeout(()=>{if (current(d)) draw(d)},30010)
      d.canHistory=data.canHistory!==false
      d.generatedAt=data.generatedAt
      const previous=selectedPoint(d)
      d.items=data.items
      const p=selectedPoint(d)
      if (!p || !previous || !matches(previous,p)) {
        d.trace=null
        d.position={format:number}
        d.traceError=''
      }
      if (!p) d.id=wide.matches ? filtered(d)[0]?.id : null
    } else if (status>=400 && status<500) {
      purge(d,status===404?'本站未提供虚拟测点':status===403?'无虚拟测点权限':'暂时无法查看虚拟测点')
    } else d.error=status===200?'数据格式异常':'连接中断'
    draw(d)
    if (!d.error) loadTrace(d)
  }
  async function loadTrace(d) {
    const p=selectedPoint(d)
    if (!p || !history() || !current(d)) return
    const token=++d.request
    d.loadingTrace=true
    d.traceError=''
    if (!d.trace) show(d)
    const {status,data}=await station.request(origin,base+'?id='+p.id)
    if (d!==desk || token!==d.request) return
    d.loadingTrace=false
    if (!current(d) || !history()) { d.feedAt=0; return }
    if (status===200 && validTrace(data,p)) {
      d.trace=data
      d.traceAt=Date.now()
    } else if (status===403 || status===401) {
      purge(d,'访问权限已变更，请刷新')
    } else if (status>=400 && status<500 || status===200 && data.item?.version!==p.version) {
      d.trace=null
      d.traceError='测点已变化，请刷新'
    } else d.traceError='趋势读取失败'
    draw(d)
  }
  function draw(d) {
    d.history=history()
    d.offline=offline(d)
    d.expired=Date.now()-d.at>30000
    d.modal.classList.toggle('has-reading',!!d.id)
    d.status.className=d.offline || d.expired?'warn':''
    d.status.textContent=join(frame().site?.name || chosen?.name || origin,
      d.error || (d.offline?'连接中断':d.expired?'数据过期':d.busy?'正在读取…':''),
      d.generatedAt && ((d.offline || d.expired?'已失效 · 缓存于 ':'更新于 ')+date(d.generatedAt)))
    list(d)
    show(d)
  }
  function filtered(d) {
    const q=d.search.value.trim().toLowerCase()
    return d.items.filter(p=>[p.name,p.formula,p.gatewayId].some(s=>s.toLowerCase().includes(q)))
  }
  function list(d) {
    const q=d.search.value.trim().toLowerCase()
    const rows=filtered(d)
    d.counter.replaceChildren(el('small','','测点 '+rows.length+' / '+d.items.length),
      el('small','',rows.length?'有效 '+rows.filter(p=>!stale(d,p)).length:''))
    const offset=d.entries.scrollTop
    d.entries.replaceChildren()
    for (const p of rows) {
      const b=button('row','',()=>choose(d,p.id))
      b.setAttribute('aria-pressed',String(p.id===d.id))
      const title=el('div','grow'), name=el('strong')
      highlight(name,p.name,q)
      title.append(name,el('small','',join(p.gatewayId,date(p.sampleTime))))
      const num=el('div','value')
      num.append(el('strong','',value(p)))
      if (stale(d,p)) num.append(el('small','warn','已失效'))
      b.append(title,num,icon('next'))
      d.entries.append(b)
    }
    if (!rows.length) d.entries.append(el('p','empty',d.error || (d.busy?'正在读取…':q?'无匹配测点':'本站暂无虚拟测点')))
    d.entries.scrollTop=offset
  }
  function show(d) {
    const p=selectedPoint(d)
    const panel=d.detail
    panel.replaceChildren()
    if (!p) {
      if (d.items.length) panel.append(el('p','empty','选择虚拟测点查看明细'))
      return
    }
    const main=el('section','group calc-current')
    const title=el('div','duty-pair')
    title.append(el('h3','',p.name),el('small','','v'+p.version))
    const invalid=stale(d,p)
    const metric=el('div','duty-pair')
    metric.append(el('strong',invalid?'':'ok',value(p)),el('span',invalid?'warn':'',invalid?'已失效':'正常'))
    main.append(title,metric)
    if (p.reason) main.append(el('small','warn',p.reason))
    main.append(el('small','',join(p.source==='ingest'?'现场采集':'网关上报',p.gatewayId)),
      el('small','','计算采样 '+date(p.sampleTime,true)),el('small','','最近收帧 '+date(p.lastReceivedAt,true)),
      el('code','',p.formula))
    panel.append(main)
    if (history()) {
      const data=d.trace
      const chart=el('section','group duty-chart')
      const heading=el('div','duty-pair')
      heading.append(el('h3','','近 5 分钟'),el('small','',data?join(data.samples.length+' 条',date(data.generatedAt)):''))
      chart.append(heading)
      if (d.traceError || data && (d.offline || Date.now()-d.traceAt>30000))
        chart.append(el('small','warn',join(d.traceError,data && '缓存 · 已失效')))
      if (data?.samples.length) {
        const end=data.generatedAt
        window.duty.plotTrend(chart,{samples:data.samples,unit:p.unit},end-300000,end,d.position)
      } else if (!d.traceError) chart.append(el('p','empty',d.loadingTrace?'正在读取趋势…':'时段内无有效读数'))
      panel.append(chart)
    } else panel.append(el('small','',d.canHistory===false?'本站未开放趋势或无分析权限':'趋势需要分析查看权限'))
    panel.append(el('h3','','输入测点 · '+p.inputs.length))
    const inputs=el('section','group calc-inputs')
    for (const inp of p.inputs) {
      const target=pointById(inp.pointId)
      const row=target ? button('row','',()=>{reset();openSheet('point',inp.pointId)}) : el('div','row')
      const label=el('div','grow')
      if (target) label.append(el('strong','',join(target.device,target.name)))
      label.append(el('small','',join(inp.pointId,date(inp.sampleTime))))
      const num=el('div','value')
      num.append(el('strong','',value(inp)))
      if (stale(d,inp)) num.append(el('small','warn','已失效'))
      row.append(label,num)
      if (target) row.append(icon('next'))
      inputs.append(row)
    }
    panel.append(inputs)
  }
  wide.addEventListener('change',()=>{
    if (!desk) return
    if (wide.matches && !desk.id && desk.items.length) choose(desk,filtered(desk)[0]?.id)
    else draw(desk)
  })
  window.addEventListener('offline',sync)
  return {open,back,reset,sync,validList,validTrace,matches,number}
})()
