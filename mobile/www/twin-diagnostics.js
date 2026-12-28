'use strict'

// The scene and its inspector share one selection. History and diagnosis are read-only.
window.twinDiagnostics = (() => {
  const day = 86400000
  const stamp = time => time ? date(time,true).slice(5) : '—'
  const number = n => Number.isFinite(n) ? String(+n.toFixed(3)) : '—'
  const modes = [['status','状态'],['trend','趋势'],['diagnosis','回路诊断'],['events','供电事件']]
  const voltage = id => id==='in1' ? 'in1.u' : id==='hv-pt' ? 'hv-pt.uab' : /^out[1-4]$/.test(id) ? id+'.vab' : null
  let active
  function reset() {
    if (!active) return
    window.monitorTrend.unmount('spatial')
    active.aside.replaceChildren()
    active = null
  }

  function create(aside,scope,id,enabled,connected) {
    const v = active = {aside,scope,id,days:1,mode:'status',seq:0,
      summary:el('div'),tabs:el('div','td-modes'),status:el('div','td-status'),
      trend:el('div','td-trend'),picker:el('select'),plot:el('div'),detail:el('div'),
      report:el('div','td-report'),period:el('div','td-period'),body:el('div','td-body')}
    v.tabs.setAttribute('role','group')
    v.tabs.setAttribute('aria-label','设备信息')
    for (const [mode,title] of modes) {
      if (!connected && mode!=='status' || !enabled && (mode==='diagnosis' || mode==='events')) continue
      const b = button('',title,()=>show(v,mode))
      b.dataset.mode = mode
      v.tabs.append(b)
    }
    v.tabs.hidden = !connected
    v.picker.setAttribute('aria-label','三维设备趋势测点')
    v.picker.onchange = ()=>plot(v)
    v.marker = el('div','td-marker')
    v.trend.append(v.picker,v.marker,v.plot,v.detail)
    for (const n of [1,7]) {
      const b = button('',n===1?'近 24 小时':'近 7 天',()=>{
        if (v.days===n) return
        v.days = n
        load(v)
      })
      b.dataset.days = n
      v.period.append(b)
    }
    v.reload = button('link','刷新',()=>load(v))
    v.reload.prepend(icon('refresh'))
    v.period.append(v.reload)
    v.body.setAttribute('role','status')
    v.report.append(v.period,v.body)
    aside.replaceChildren(v.summary,v.tabs,v.status,v.trend,v.report)
    show(v,'status')
    return v
  }

  function show(v,mode,point,replay) {
    if (active!==v) return
    v.seq++
    v.mode = mode
    for (const b of v.tabs.children) b.setAttribute('aria-pressed',String(b.dataset.mode===mode))
    v.status.hidden = mode!=='status'
    v.trend.hidden = mode!=='trend'
    v.report.hidden = mode!=='diagnosis' && mode!=='events'
    v.aside.scrollTop = 0
    if (mode==='trend') {
      if (point) {
        v.picker.value = point
        setReplay(v,replay)
      }
      plot(v)
    }
    if (!v.report.hidden) load(v)
  }

  // Keep a fixed one-hour window while comparing other points at the same instant.
  function setReplay(v,replay) {
    if (!v.replay && !replay) return
    window.monitorTrend.unmount('spatial')
    v.replay = replay
    v.marker.replaceChildren()
    if (replay) v.marker.append(el('span','',replay.label+' · '+stamp(replay.at)),
      button('link','返回近期',()=>{setReplay(v);plot(v)}))
  }

  function plot(v) {
    const p = v.points.get(v.picker.value)
    if (!p || active!==v) return
    if (v.replay) {
      window.monitorTrend.mount(v.plot,{key:'spatial',point:p,origin,epoch,sample:null,manual:true,
        replay:v.replay,onUnauthorized:window.onHuinengUnauthorized})
    } else mountTrend(v.plot,p,'spatial')
    const details = pointAction(p,'td-link')
    details.append(el('span','','测点详情 · '+p.id),icon('next'))
    v.detail.replaceChildren(details)
  }

  const count = n=>Number.isSafeInteger(n) && n>=0
  const time = t=>count(t) && t>0 && t<8.64e15
  const inPeriod = (r,t)=>time(t) && t>=r.start && t<=r.end
  const ratio = n=>Number.isFinite(n) && n>=0 && n<=100
  const channel = (v,d)=>d?.gatewayId===v.gatewayId && d.source===v.source &&
    typeof d.stale==='boolean' && (d.lastReceivedAt===null || time(d.lastReceivedAt))
  const pct = n=>n==null?'—':n>99.99 && n<100?'>99.99%':n>0 && n<.01?'<0.01%':+n.toFixed(2)+'%'
  function validDiagnosis(v,r) {
    const s = r.switching
    const series = m=>m && v.points.has(m.point) && ratio(m.coverage) && typeof m.stale==='boolean' &&
      [m.samples,m.backfillCount,m.observedMs].every(count) && m.backfillCount<=m.samples
    return r.device===v.id && channel(v,r) && Array.isArray(r.metrics) &&
      r.metrics.every(m=>series(m) && m.point!==v.id+'.s' && typeof m.label==='string' &&
        typeof m.unit==='string' && m.unit===(v.points.get(m.point).unit || '') &&
        [m.minimum,m.maximum,m.mean].every(x=>x===null || Number.isFinite(x)) &&
        (m.peakAt===null || inPeriod(r,m.peakAt))) &&
      (s===null || series(s) && s.point===v.id+'.s' && [s.opens,s.closes,s.cycles].every(count))
  }
  function circuitEvents(v,r) {
    if (!Array.isArray(r.devices) || !Array.isArray(r.events) || r.events.length>300 ||
        typeof r.truncated!=='boolean') return
    const owners = r.devices.filter(d=>d?.id===v.id)
    const d = owners[0]
    if (owners.length!==1 || !channel(v,d) || ![d.opens,d.closes,d.outages].every(count) ||
        d.switchPoint!==null && d.switchPoint!==v.id+'.s' ||
        d.voltagePoint!==null && d.voltagePoint!==voltage(v.id) ||
        d.reliability!==null && !ratio(d.reliability)) return
    const rows = r.events.filter(e=>e?.device===v.id)
    if (!rows.every(e=>{
      if (!v.points.has(e.point) || !inPeriod(r,e.start) || typeof e.backfill!=='boolean' ||
          e.end!==null && (!inPeriod(r,e.end) || e.end<e.start)) return false
      if (e.kind==='open' || e.kind==='close') return e.point===d.switchPoint && e.reason==='switch'
      return e.point===d.voltagePoint && (e.kind==='outage' ?
        e.reason==='voltage' && e.end>e.start && e.durationMs===e.end-e.start :
        e.kind==='uncertain' && ['boundary','gap'].includes(e.reason))
    })) return
    return {d,rows}
  }
  function stats(...pairs) {
    const grid = el('div','td-stats')
    for (const [label,value] of pairs) {
      const cell = el('div')
      cell.append(el('small','',label),el('strong','',value))
      grid.append(cell)
    }
    return grid
  }
  function row(v,point,label,at,end,name) {
    // The station accepts only complete windows in its seven-day retention period.
    const replay = at ? {at,label:name,end:Math.min(end,Math.max(at+1800000,end-7*day+3630000))} : null
    const b = button('td-item','',()=>show(v,'trend',point,replay))
    b.dataset.point = point
    const link = el('div','td-link')
    const title = el('span','',at?'回看趋势':'近期趋势')
    title.append(icon('next'))
    link.append(el('strong','',label),title)
    b.append(link)
    return b
  }
  function diagnosis(v,r) {
    const s = r.switching
    if (s) {
      const line = row(v,s.point,'开关变位')
      line.append(stats(['分闸 / 合闸',s.observedMs?s.opens+' / '+s.closes:'—'],
        ['完整合分循环',s.observedMs?s.cycles+' 次':'—'],['采样覆盖',pct(s.coverage)]))
      if (s.stale) line.append(el('small','warn','开关读数失效'))
      v.body.append(line)
    }
    for (const m of r.metrics) {
      const line = row(v,m.point,m.label+(m.unit?' · '+m.unit:''),m.peakAt,r.end,'峰值')
      line.append(stats(['最小值',number(m.minimum)],['加权均值',number(m.mean)],['峰值',number(m.maximum)]),
        el('small',m.stale?'warn':'',[m.stale?'读数失效':'','覆盖 '+pct(m.coverage),m.backfillCount?'补传 '+m.backfillCount+' 条':'',
          m.peakAt?'峰值 '+stamp(m.peakAt):''].filter(Boolean).join(' · ')))
      v.body.append(line)
    }
    if (!s && !r.metrics.length) v.body.append(el('p','empty','该回路暂无可诊断的指标'))
  }
  function events(v,r,{d,rows}) {
    const labels = {open:'分闸',close:'合闸',outage:'失压后恢复',uncertain:'待核实'}
    const reasons = {boundary:'证据不足',gap:'采样间断',switch:'开关变位',voltage:'连续零压'}
    v.body.append(stats(['分闸 / 合闸',d.switchPoint?d.opens+' / '+d.closes:'—'],
      ['观测有电率',pct(d.reliability)],['失压恢复',d.reliability==null?'—':d.outages+' 次']))
    if (r.truncated) v.body.append(el('small','warn','仅列出全站最近 '+r.events.length+' 条中的本回路事件'))
    if (!rows.length) v.body.append(el('p','empty','查询结果中暂无本回路事件'))
    let next = 0
    const more = button('link','查看更多事件',()=>{
      more.remove()
      append()
    })
    function append() {
      for (const e of rows.slice(next,next+8)) {
        const line = row(v,e.point,labels[e.kind]+' · '+stamp(e.start),e.start,r.end,labels[e.kind])
        line.dataset.kind = e.kind
        line.append(el('small','',[reasons[e.reason],e.kind==='outage'?'复电 '+stamp(e.end):'',
          e.backfill?'含补传':'',e.point].filter(Boolean).join(' · ')))
        v.body.append(line)
      }
      next+=8
      if (next<rows.length) v.body.append(more)
    }
    append()
  }
  async function load(v) {
    if (active!==v || v.report.hidden) return
    const token = ++v.seq
    const diagnose = v.mode==='diagnosis'
    const path = diagnose ? 'circuit-diagnostics?device='+v.id+'&days=' : 'feeder-review?days='
    for (const b of v.period.querySelectorAll('[data-days]')) b.setAttribute('aria-pressed',String(+b.dataset.days===v.days))
    v.reload.disabled = true
    v.body.replaceChildren(el('p','empty','正在读取回路数据…'))
    const {status,data:r} = await station.request(origin,path+v.days)
    if (active!==v || token!==v.seq) return
    v.reload.disabled = false
    if (status===401) return window.onHuinengUnauthorized()
    if (status===403) {
      window.monitorTrend.unmount('spatial')
      v.body.replaceChildren(el('p','warn','没有查看权限'))
      return
    }
    const result = status===200 && r?.days===v.days && time(r.start) && time(r.end) &&
      r.end-r.start===v.days*day && (diagnose ? validDiagnosis(v,r) : circuitEvents(v,r))
    if (!result) {
      const message = {200:'回路数据与当前设备或时段不符',404:'本站未开放该回路',409:'缺少回路采集记录'}
      v.body.replaceChildren(el('p','warn',message[status] || '读取失败，请刷新重试'))
      return
    }
    const d = diagnose ? r : result.d
    v.body.replaceChildren(el('small','td-asof'+(d.stale?' warn':''),[
      '截至 '+stamp(r.end),d.stale?'快照失效':'',r.partial?'仅统计最近采样':'',
    ].filter(Boolean).join(' · ')))
    if (diagnose) diagnosis(v,r)
    else events(v,r,result)
  }

  function mount(aside,{id,rows,head,info,meter,recent,readings,faults}) {
    const link = channelFor(rows[0],gateway())
    const gatewayId = rows[0].gatewayId || link.gatewayId
    const mode = link.mode || frame().source
    const connected = sample || !feed.error && link.connected!==false && rows.some(p=>!reason(p))
    const sw = rows.find(p=>p.id===id+'.s')
    const enabled = !!gatewayId && sitePermission('analysis.view') && sitePermission('alarms.view') &&
      /^(?:hv-(?:in|pt|t1|spare)|in1|out[1-4])$/.test(id) && !!(sw || rows.some(p=>p.id===voltage(id))) &&
      rows.every(p=>(p.gatewayId || channelFor(p,gateway()).gatewayId)===gatewayId)
    const scope = JSON.stringify([epoch,origin,frame().site?.id,id,gatewayId,mode,connected,enabled,
      rows.map(p=>[p.id,p.unit,p.name]).sort()])
    if (active?.scope!==scope) reset()
    const v = active || create(aside,scope,id,enabled,connected)
    v.gatewayId = gatewayId
    v.source = mode
    v.points = new Map(rows.map(p=>[p.id,p]))
    if (!v.picker.length) {
      for (const p of rows) v.picker.add(new Option((p.name || p.id)+(p.unit?' · '+p.unit:''),p.id))
      v.picker.value = primaryPoint(rows).id
    }
    const meta = el('small','td-meta'+(connected?'':' warn'),[
      source(),gatewayId,'最后接收 '+stamp(link.lastReceivedAt || feed.at),connected?'':'数据失效',
    ].filter(Boolean).join(' · '))
    if (sw) {
      const position = pointAction(sw,'tw-primary')
      position.append(el('span','','开关位置'),pointValue(sw,'meter-value'),icon('next'))
      if (meter.firstChild?.dataset.point!==sw.id) meter.append(position)
      const entry = info.querySelector('#switchOpen')
      if (entry) {
        entry.disabled = !connected
        const issue = reason(sw) || (sw.quality!=='good' || ![0,1].includes(sw.value) ? '位置待核实' : '')
        recent.prepend(el('small','td-check'+(issue?' warn':''),issue?'开关读数失效 · '+issue :
          '开关采样 '+date(sw.time)+' · 进入面板核对权限、位置与验证方式'))
      }
    }
    const previous = v.summary.querySelector('.tw-faults')?.scrollTop
    v.summary.replaceChildren(...(faults?[faults]:[]),head,meta,info)
    if (faults && previous) faults.scrollTop = previous
    v.status.replaceChildren(meter,recent,readings)
    for (const p of rows) {
      const line = el('div','td-reading')
      line.append(pointRow(p,''))
      if (connected) {
        const trend = button('td-quick','',()=>show(v,'trend',p.id))
        trend.setAttribute('aria-label','查看'+(p.name || p.id)+'趋势')
        trend.append(icon('pulse'))
        line.append(trend)
      }
      readings.append(line)
    }
    if (v.mode==='trend') plot(v)
  }
  return {mount,reset}
})()
