'use strict'

// The station, not the client, classifies continuous zero-voltage intervals.
// In particular a switch change or an unobserved interval is never an outage.
window.feederReview = (() => {
  const day = 86400000
  const meter = id=>id==='hv-pt'?'hv-pt.uab':id==='in1'?'in1.u':/^out[1-4]$/.test(id)?id+'.vab':null
  const labels = {outage:'失压后恢复',uncertain:'待核实',open:'分闸',close:'合闸'}
  const reasons = {voltage:'连续零压',gap:'采样间断',boundary:'证据不足',switch:'开关变位'}
  const filters = [['all','全部'],['outage','失压复电'],['switch','开关变位'],['uncertain','待核实']]
  const ms = v=>Number.isSafeInteger(v) && v>0 && v<8.64e15-day
  const stamp = t=>ms(t)?new Date(t+day/3).toISOString().slice(5,19).replace('T',' '):'—'
  const duration = t=>t<1000?t?'<1 秒':'0 秒':[
    Math.floor(t/3600000)+' 小时',Math.floor(t/60000)%60+' 分',Math.floor(t/1000)%60+' 秒',
  ].filter(s=>!s.startsWith('0 ')).join(' ')
  const num = v=>Number.isFinite(v)?String(+v.toFixed(3)):'—'
  const pct = v=>v==null?'—':v>99.99 && v<100?'>99.99%':v>0 && v<.01?'<0.01%':+v.toFixed(2)+'%'
  const nullable = test=>n=>n===null || test(n)
  const ratio = n=>Number.isFinite(n) && n>=0 && n<=100
  const count = n=>Number.isSafeInteger(n) && n>=0
  const position = n=>n===0?'分闸':n===1?'合闸':'—'
  const originLabel = source=>source==='ingest'?'现场采集':'网关上报'
  const period = (r,days)=>r?.days===days && ms(r.start) && ms(r.end) && r.end-r.start===days*day &&
    ms(r.generatedAt) && typeof r.template==='boolean'
  const channel = r=>typeof r.gatewayId==='string' && nullable(ms)(r.lastReceivedAt) &&
    ['simulation','ingest'].includes(r.source) && typeof r.stale==='boolean'
  let active

  function validReport(r,days) {
    if (!period(r,days) || !Array.isArray(r.devices) || !Array.isArray(r.events) ||
        typeof r.truncated!=='boolean' || r.events.length>300) return false
    const ids = new Map()
    for (const d of r.devices) {
      if (!d || typeof d.id!=='string' || !/^(?:hv-(in|pt|t1|spare)|in1|out[1-4])$/.test(d.id) ||
          typeof d.name!=='string' || ids.has(d.id) || !channel(d) ||
          d.voltagePoint!==null && d.voltagePoint!==meter(d.id) ||
          d.switchPoint!==null && d.switchPoint!==d.id+'.s' || !(d.voltagePoint || d.switchPoint) ||
          !nullable(Number.isFinite)(d.voltage) || ![null,0,1].includes(d.switchState) ||
          !nullable(ms)(d.voltageTime) || !nullable(ms)(d.switchTime) ||
          !nullable(ratio)(d.reliability) || !nullable(ratio)(d.coverage) ||
          ![d.opens,d.closes,d.outages,d.observedMs,d.outageMs,d.backfillCount].every(count)) return false
      ids.set(d.id,d)
    }
    return r.events.every(e=>{
      const d = ids.get(e?.device)
      if (!d || !ms(e.start) || e.start<r.start || e.start>r.end || !nullable(ms)(e.end) ||
          e.end!=null && (e.end<e.start || e.end>r.end) || !count(e.durationMs) ||
          typeof e.backfill!=='boolean' || typeof e.point!=='string') return false
      if (e.kind==='open' || e.kind==='close') return e.point===d.switchPoint && e.reason==='switch'
      return e.point===d.voltagePoint && (e.kind==='outage'?e.reason==='voltage' &&
        e.end>e.start && e.durationMs===e.end-e.start:e.kind==='uncertain' && ['gap','boundary'].includes(e.reason))
    })
  }
  function validDiagnosis(r,d,days) {
    const series = m=>m && typeof m.point==='string' && m.point.startsWith(d.id+'.') && ratio(m.coverage) &&
      [m.observedMs,m.samples,m.backfillCount].every(count) && nullable(Number.isFinite)(m.current) &&
      nullable(ms)(m.sampleAt) && typeof m.stale==='boolean'
    const s = r?.switching
    return period(r,days) && r.device===d.id && channel(r) && r.gatewayId===d.gatewayId && r.source===d.source &&
      Array.isArray(r.metrics) && r.metrics.every(m=>series(m) && typeof m.label==='string' && typeof m.unit==='string' &&
        [m.mean,m.minimum,m.maximum,m.rms].every(nullable(Number.isFinite)) && nullable(ms)(m.peakAt)) &&
      (s===null || series(s) && s.point===d.switchPoint && [s.opens,s.closes,s.cycles].every(count))
  }

  function pointLink(v,id,label) {
    if (!v.pointIds.has(id)) return el('span','',label)
    const link = button('fr-point',label,()=>{ if (active===v) v.openPoint(id) })
    link.dataset.point = id
    link.append(icon('next'))
    return link
  }
  function stat(label,value,extra='') {
    const item = el('div')
    item.append(el('small','',label),el('strong','',value))
    if (extra) item.append(el('small','',extra))
    return item
  }
  function source(d) {
    return el('small','fr-source'+(d.stale?' warn':''),[
      originLabel(d.source),d.gatewayId,'最近接收 '+stamp(d.lastReceivedAt),d.backfillCount?'补传 '+d.backfillCount+' 点次':'',
      d.stale?'快照失效':'',
    ].filter(Boolean).join(' · '))
  }
  function choose(v,id,pane='events',event=null,page=0) {
    const from = v.pane
    if (pane==='diagnose' && from!=='diagnose') v.previous = {id:v.id,scroll:v.root.scrollTop,page:v.page}
    if (pane!=='diagnose') v.previous = null
    if (v.id!==id) {
      v.diag = null
      v.diagError = ''
    }
    v.seq++
    v.id = id
    v.event = event
    v.pane = pane
    v.page = page
    render(v)
    v.root.scrollTop = 0
    if (pane==='diagnose' && !v.error) diagnose(v)
  }
  function directory(v) {
    const cards = el('div','fr-directory')
    const picker = el('select','fr-picker')
    picker.setAttribute('aria-label','选择供电回路')
    picker.onchange = ()=>choose(v,picker.value,picker.value?v.pane:'events')
    const option = (id,label,detail,warn)=>{
      picker.add(new Option(label,id))
      const row = button('fr-circuit','',()=>choose(v,id,id?v.pane:'events'))
      row.setAttribute('aria-pressed',String(v.id===id))
      row.append(el('strong','',label),el('small',warn?'warn':'',detail))
      cards.append(row)
    }
    option('','全部回路',v.data.devices.length+' 个回路 · '+v.data.events.length+' 条记录')
    for (const d of v.data.devices) {
      const status = d.switchPoint?position(d.switchState):''
      option(d.id,d.name,[d.stale?'快照失效':status,d.voltagePoint?'有电率 '+pct(d.reliability):'无电压测点'].filter(Boolean).join(' · '),d.stale)
    }
    picker.value = v.id
    v.nav.replaceChildren(picker,cards)
  }
  function summary(v,d) {
    const group = el('div','fr-overview'), metrics = el('div','fr-counts')
    const title = el('div','fr-line')
    if (d) {
      title.append(el('h3','',d.name),el('small','',d.id))
      const observed = d.voltagePoint && d.reliability!==null
      metrics.append(stat('观测有电率',pct(d.reliability),'覆盖 '+pct(d.coverage)),
        stat('失压恢复',observed?d.outages+' 次':'—',observed?duration(d.outageMs):''),
        stat('分闸 / 合闸',d.switchPoint?d.opens+' / '+d.closes:'—','次'))
      const pair = el('div','fr-readings')
      function reading(id,label,time) {
        const item = el('div')
        item.append(pointLink(v,id,label),el('small','',stamp(time)))
        pair.append(item)
      }
      if (d.voltagePoint) reading(d.voltagePoint,num(d.voltage)+' '+d.unit,d.voltageTime)
      if (d.switchPoint) reading(d.switchPoint,position(d.switchState),d.switchTime)
      group.append(title,source(d),metrics,pair)
      if (!d.voltagePoint) group.append(el('small','fr-note','无电压测点，分闸不计作失压。'))
      else if (!observed) group.append(el('small','fr-note','缺少连续电压采样，暂无有电率。'))
    } else {
      const all = v.data.devices
      const sampled = all.filter(x=>x.voltagePoint && x.reliability!==null)
      const switches = all.filter(x=>x.switchPoint)
      const sum = (items,key)=>items.reduce((n,item)=>n+item[key],0)
      title.append(el('h3','','回路汇总'),el('small','',all.length+' 个回路'))
      metrics.append(stat('可观测电压',sampled.length+' / '+all.length,'回路'),
        stat('失压恢复',sampled.length?sum(sampled,'outages')+' 次':'—','按回路累计'),
        stat('分闸 / 合闸',switches.length?sum(switches,'opens')+' / '+sum(switches,'closes'):'—','次'))
      const sources = new Set(all.map(d=>originLabel(d.source)))
      const last = Math.max(...all.map(d=>d.lastReceivedAt || 0))
      const stale = all.filter(d=>d.stale).length
      group.append(title,metrics,el('small','fr-source'+(stale?' warn':''),
        [...sources].join('、')+' · 最近接收 '+stamp(last)+(stale?' · 快照失效 '+stale+' 个':'')))
    }
    return group
  }
  function eventRow(v,e,drill) {
    const d = v.byId.get(e.device)
    const row = el('div','fr-event')
    row.dataset.kind = e.kind
    const label = el('div','fr-line')
    label.append(el('strong',e.kind==='outage'?'urgent':e.kind==='uncertain'?'warn':'',labels[e.kind]))
    if (drill) {
      const go = button('fr-drill',d.name,()=>choose(v,d.id,'diagnose',e))
      go.append(icon('next'))
      label.append(go)
    }
    const when = el('div','fr-time')
    when.append(el('span','',stamp(e.start)))
    if (e.end && e.end!==e.start) when.append(el('span','',(e.kind==='outage'?'复电 ':'至 ')+stamp(e.end)))
    const bottom = el('div','fr-line')
    const note = [reasons[e.reason],e.kind==='outage'?duration(e.durationMs):'',e.backfill?'含补传':'']
    bottom.append(el('small','',note.filter(Boolean).join(' · ')),pointLink(v,e.point,e.point))
    row.append(label,when,bottom)
    return row
  }
  function showEvents(v) {
    const events = v.data.events.filter(e=>!v.id || e.device===v.id)
    const tabs = el('div','fr-tabs')
    const subsets = filters.map(([id])=>events.filter(e=>id==='all' || id===e.kind ||
      id==='switch' && (e.kind==='open'||e.kind==='close')))
    for (const [i,[id,label]] of filters.entries()) {
      const item = button('',label,()=>{ v.filter = i; v.page = 0; showEvents(v) })
      item.append(el('small','',subsets[i].length))
      item.dataset.filter = id
      item.setAttribute('aria-pressed',String(i===v.filter))
      tabs.append(item)
    }
    const rows = subsets[v.filter], pages = Math.max(1,Math.ceil(rows.length/12))
    v.page = Math.min(v.page,pages-1)
    v.body.replaceChildren(tabs)
    if (v.data.truncated) v.body.append(el('small','fr-note warn','仅保留最近 '+v.data.events.length+' 条事件'))
    if (!rows.length) v.body.append(el('p','empty','所选范围暂无记录'))
    for (const row of rows.slice(v.page*12,v.page*12+12)) v.body.append(eventRow(v,row,true))
    if (pages>1) {
      const nav = el('div','fr-line fr-pages')
      const move = step=>{ v.page+=step; showEvents(v); v.body.scrollIntoView({block:'start'}) }
      const prev = button('link','上一页',()=>move(-1))
      const next = button('link','下一页',()=>move(1))
      prev.disabled = !v.page
      next.disabled = v.page===pages-1
      nav.append(prev,el('small','',(v.page+1)+' / '+pages),next)
      v.body.append(nav)
    }
  }
  function showDiagnosis(v) {
    const r = v.diag
    v.body.replaceChildren()
    if (v.event) v.body.append(eventRow(v,v.event,false))
    if (v.diagError) v.body.append(el('p','fr-note warn',v.diagError+(r?' · 上次诊断已失效':'')))
    if (!r) {
      if (!v.diagError) v.body.append(el('p','empty',v.error?'请先刷新回路':'正在读取诊断指标…'))
      return
    }
    const top = el('div','fr-line')
    top.append(el('h3','','回路诊断'),el('small','','截至 '+stamp(r.end)))
    v.body.append(top,source(r))
    if (r.partial) v.body.append(el('small','fr-note warn','仅统计最近采样'))
    const s = r.switching
    if (s) {
      const grid = el('div','fr-counts')
      grid.append(stat('完整合分循环',s.cycles+' 次'),stat('开关覆盖',pct(s.coverage)),stat('开关样本',s.samples))
      v.body.append(grid)
    }
    if (!r.metrics.length) v.body.append(el('p','empty','暂无其他电气指标'))
    const group = el('div','fr-channels')
    for (const m of r.metrics) {
      const block = el('section','fr-channel')
      const name = el('div','fr-line')
      name.append(pointLink(v,m.point,m.label+(m.unit?' · '+m.unit:'')),
        el('small',m.stale?'warn':'',m.stale?'读数失效':'覆盖 '+pct(m.coverage)))
      const metrics = el('div','fr-counts')
      metrics.append(stat('采样值',num(m.current)),stat('加权均值',num(m.mean)),stat('最大值',num(m.maximum)))
      const extra = el('details')
      extra.append(el('summary','',m.samples+' 个样本'+(m.backfillCount?' · 补传 '+m.backfillCount:'')))
      const stats = el('div','fr-counts')
      stats.append(stat('最小值',num(m.minimum)),stat('有效值',num(m.rms)),stat('采样覆盖',pct(m.coverage)))
      extra.append(stats,el('small','','采样 '+stamp(m.sampleAt)+' · 峰值 '+stamp(m.peakAt)))
      block.append(name,metrics,extra)
      group.append(block)
    }
    v.body.append(group)
  }
  function render(v) {
    v.panel.hidden = !v.data?.devices.length
    if (v.panel.hidden) {
      v.nav.replaceChildren()
      v.main.replaceChildren()
      return
    }
    directory(v)
    const d = v.byId.get(v.id)
    const nav = el('div','fr-modes')
    const list = button('','供电事件',()=>choose(v,v.id))
    const diagnosis = button('','回路诊断',()=>choose(v,v.id || (v.byId.has('in1')?'in1':v.data.devices[0].id),'diagnose'))
    list.setAttribute('aria-pressed',String(v.pane==='events'))
    diagnosis.setAttribute('aria-pressed',String(v.pane==='diagnose'))
    nav.append(list,diagnosis)
    v.main.replaceChildren(summary(v,d),nav,v.body)
    if (v.pane==='events') showEvents(v)
    else showDiagnosis(v)
  }
  function status(v) {
    const items = []
    const {data} = v
    if (data) {
      items.push(el('small','','截至 '+stamp(data.end)+' · 北京时间'))
      if (data.partial) items.push(el('small','warn','部分回路仅统计最近采样'))
      if (!data.devices.length) items.push(el('p','empty','暂无配电回路'))
    }
    const stale = v.stationOnline===false?'连接中断':v.connected===false?'网关离线':''
    const warning = v.error || stale
    if (warning) items.push(el('small','warn',warning+(data?' · 上次结果已失效':'')))
    if (v.pending) items.push(el('small','','正在读取回路…'))
    v.info.replaceChildren(...items)
  }
  function fail(code) {
    return ({200:'回路数据与查询条件不符',403:'没有查看权限',404:'本站未开放此功能',409:'缺少回路采集记录'})[code] || '读取失败'
  }
  function revoke(v,code) {
    v.request++
    v.seq++
    v.data = v.diag = v.event = null
    v.byId.clear()
    v.error = fail(code)
    v.pending = false
    v.reload.disabled = false
    render(v)
    status(v)
    if (code===401) v.onUnauthorized()
  }
  async function diagnose(v) {
    const seq = ++v.seq
    const d = v.byId.get(v.id)
    v.diagError = ''
    const {status:code,data} = await station.request(v.origin,'circuit-diagnostics?device='+d.id+'&days='+v.days)
    if (active!==v || seq!==v.seq) return
    if (code===401 || code===403) return revoke(v,code)
    if (code===200 && validDiagnosis(data,d,v.days)) v.diag = data
    else {
      if (code>0 && code<500) v.diag = null
      v.diagError = fail(code)
    }
    showDiagnosis(v)
  }
  async function load(v,period) {
    const request = ++v.request
    v.seq++
    if (period!==v.days) {
      v.days = period
      v.error = v.diagError = ''
      v.page = 0
      v.previous = v.data = v.event = v.diag = null
      v.byId.clear()
      render(v)
    }
    for (const button of v.tools.querySelectorAll('[data-days]'))
      button.setAttribute('aria-pressed',String(Number(button.dataset.days)===period))
    v.pending = true
    v.reload.disabled = true
    status(v)
    const {status:code,data} = await station.request(v.origin,'feeder-review?days='+period)
    if (active!==v || request!==v.request) return
    v.reload.disabled = v.pending = false
    if (code!==200 || !validReport(data,period)) {
      if (code>0 && code<500 || !v.data) return revoke(v,code)
      v.error = fail(code)
      render(v)
      status(v)
      return
    }
    v.error = ''
    v.data = data
    v.byId = new Map(data.devices.map(d=>[d.id,d]))
    if (!v.byId.has(v.id)) { v.id=''; v.pane='events' }
    if (v.previous && !v.byId.has(v.previous.id)) v.previous.id = ''
    if (v.event) v.event = data.events.find(e=>e.device===v.event.device && e.kind===v.event.kind && e.start===v.event.start)
    const current = v.byId.get(v.id)
    if (!current || v.diag?.gatewayId!==current.gatewayId || v.diag?.source!==current.source) v.diag=null
    status(v)
    render(v)
    if (v.pane==='diagnose') await diagnose(v)
  }
  function back() {
    const v = active
    if (v?.pane!=='diagnose' || !v.data) return false
    const prior = v.previous
    choose(v,prior?.id ?? v.id,'events',null,prior?.page ?? 0)
    v.root.scrollTop = prior?.scroll || 0
    return true
  }
  function mount(root,opts) {
    reset()
    const v = active = {...opts,root,seq:0,request:0,id:'',page:0,pane:'events',filter:0,byId:new Map(),
      tools:el('div','fr-tools'),panel:el('div','fr-panel'),info:el('div','fr-info'),
      nav:el('div','fr-nav'),main:el('div','fr-main'),body:el('div','fr-body')}
    for (const n of [1,7]) {
      const b = button('',n===1?'近 24 小时':'近 7 天',()=>{ if (v.days!==n) load(v,n) })
      b.dataset.days = n
      v.tools.append(b)
    }
    v.reload = button('link','刷新',()=>load(v,v.days))
    v.tools.append(v.reload)
    v.info.setAttribute('role','status')
    v.panel.append(v.nav,v.main)
    root.replaceChildren(v.tools,v.info,v.panel)
    v.pointIds = new Set(opts.points.map(p=>p.id))
    return load(v,1)
  }
  function reset() {
    active?.root.replaceChildren()
    active = null
  }
  function update({connected,stationOnline}) {
    if (!active) return
    Object.assign(active,{connected,stationOnline})
    status(active)
  }
  return {mount,reset,back,update}
})()
