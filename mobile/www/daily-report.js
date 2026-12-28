'use strict'

// Mobile preview only. No archive writes or transfers to an external service.
window.dailyReport = (() => {
  const hour = 3600000, day = 24*hour, offset = 8*hour, interval = 300000
  const validTime = t=>Number.isSafeInteger(t) && t>0 && t<8640000000000000-offset
  const beijing = t=>validTime(t)?new Date(t+offset).toISOString().slice(0,19).replace('T',' '):'—'
  const clock = t=>beijing(t).slice(11,16)
  const iso = t=>beijing(t).slice(0,10)
  const today = t=>Math.floor((t+offset)/day)*day-offset
  const now = ()=>validTime(frame().timestamp) && feed.at ? frame().timestamp+Math.max(0,Date.now()-feed.at) : Date.now()
  const fmt = n=>Number.isFinite(n)?String(+n.toFixed(3)):'—'
  const join = (...values)=>values.filter(Boolean).join(' · ')
  const canRead = ()=>sitePermission('analysis.view','devices.view','monitor.view')
  const cache = new Map()
  let active

  // Same interval rules as station daily reports. The following midnight can
  // close the last interval, but is never counted as today's peak or valley.
  function summarize(data,start,end) {
    const storage = /^ess\d+\.p$/.test(data.point)
    const blank = ()=>({covered:0,area:0,charge:0,discharge:0,count:0})
    const total = blank()
    const hours = Array.from({length:24},blank)
    const unique = new Map()
    const breaks = new Set()
    for (const r of data.samples) {
      if (!Number.isSafeInteger(r?.time) || r.time<start-interval || r.time>end) continue
      if (r.gapBefore || r.breakBefore) breaks.add(r.time)
      unique.set(r.time,r)
    }
    let previous, backfilled = false
    for (const r of [...unique.values()].sort((a,b)=>a.time-b.time)) {
      if (!Number.isFinite(r.value) || r.quality==='stale') { previous=null; continue }
      if (r.time>=start && r.time<start+day) {
        if (r.backfilled) backfilled = true
        for (const bucket of [hours[Math.floor((r.time-start)/hour)],total]) {
          bucket.count++
          if (!bucket.peak || bucket.peak.value<r.value) bucket.peak = r
          if (!bucket.low || bucket.low.value>r.value) bucket.low = r
        }
      }
      if (previous && !breaks.has(r.time) && r.time-previous.time<=interval) {
        const slope = storage ? 0 : (r.value-previous.value)/(r.time-previous.time)
        for (let t=Math.max(start,previous.time);t<r.time;) {
          const index = Math.floor((t-start)/hour)
          const duration = Math.min(start+(index+1)*hour,r.time)-t
          const area = (previous.value+slope*(t-previous.time+duration/2))*duration
          for (const bucket of [hours[index],total]) {
            bucket.covered += duration
            bucket.area += area
            if (storage) {
              bucket.charge += Math.max(0,-area)
              bucket.discharge += Math.max(0,area)
            }
          }
          t += duration
        }
      }
      previous = r
    }
    for (const [i,b] of [...hours,total].entries()) {
      const span = b===total ? end-start : Math.min(hour,end-start-i*hour)
      b.coverage = span>0 ? Math.floor(b.covered/span*1000)/10+'%' : '—'
      b.mean = b.covered ? b.area/b.covered : null
      b.energy = b.covered ? b.area/hour : null
    }
    return {total,hours,storage,backfilled}
  }
  function metric(grid,label,value,extra) {
    const cell = el('div')
    cell.append(el('small','',label),el('strong','',value))
    if (extra) cell.append(el('small','',extra))
    grid.append(cell)
  }
  function table(head,rows,cls) {
    const result = el('table',cls)
    const header = result.createTHead().insertRow()
    for (const label of head) header.append(el('th','',label))
    const body = result.createTBody()
    for (const values of rows) {
      const tr = body.insertRow()
      for (const value of values) tr.insertCell().textContent = value
    }
    return result
  }
  function power(root,model,start,end) {
    const {total,hours,storage,backfilled} = model
    const grid = el('div','dr-grid')
    metric(grid,storage?'净放电量估算 · kWh':'电量估算 · kWh',fmt(total.energy))
    metric(grid,'平均功率 · kW',fmt(total.mean))
    metric(grid,'峰值 · kW',fmt(total.peak?.value),total.peak && clock(total.peak.time))
    metric(grid,'谷值 · kW',fmt(total.low?.value),total.low && clock(total.low.time))
    if (storage) {
      metric(grid,'充入 · kWh',total.covered?fmt(total.charge/hour):'—')
      metric(grid,'放出 · kWh',total.covered?fmt(total.discharge/hour):'—')
    }
    metric(grid,'峰谷差 · kW',total.count?fmt(total.peak.value-total.low.value):'—')
    metric(grid,'有效覆盖',total.coverage,total.count+' 个读数')
    root.append(grid)
    if (!total.covered) root.append(el('p','warn',total.count?'无连续采样，无法估算电量':'当日无有效功率采样'))
    const note = storage ? '储能正放负充，按区间起点功率积分。' : '均值按有效时长计算，电量按梯形积分估算。'
    root.append(el('small','dr-method',note+'缺测和超过 5 分钟的间隔不计。'+(backfilled?'含离线补传。':'')))
    const rows = []
    for (const [i,b] of hours.entries()) {
      const at = start+i*hour
      if (at>=end) break
      rows.push([clock(at),fmt(b.mean),fmt(b.peak?.value),fmt(b.energy),b.covered?b.coverage:'缺测'])
    }
    root.append(el('h3','','逐时明细'),table(['时段','均值 kW','峰值 kW','电量 kWh','覆盖率'],rows,'dr-hours'))
  }

  function operations(root,point,start,end) {
    const device = point.device
    const inDay = t=>Number.isFinite(t) && t>=start && t<end
    const same = r=>device && r.device===device
    const matches = r=>r.pointId===point.id || same(r)
    const visit = window.inspections, wo = window.workOrders
    const log = []
    const record = (t,key,text)=>log.push([t,key,text])
    const summary = el('div','dr-ops')
    const alarms = sitePermission('alarms.view')
    if (alarms) {
      const rows = events().filter(a=>matches(a) && validTime(a.start) && a.start<end && (a.end==null || a.end>=start))
      const raised = rows.filter(a=>inDay(a.start))
      const urgent = raised.filter(a=>a.level===3)
      const open = rows.filter(a=>!a.end || a.end>=end)
      summary.append(el('p','',alarmFeed.at ?
        join('新增告警 '+raised.length,'紧急 '+urgent.length,'期末未恢复 '+open.length) : '告警数据不可用'))
      for (const a of rows) {
        const time = inDay(a.start)?a.start:start
        const ended = inDay(a.end)?join(states[stateOf(a)],clock(a.end)):'未恢复'
        record(time,inDay(a.start)?'告警':'跨日告警',join(levels[a.level],a.message,alarmNumber(a.id),
          a.start<start && '始于 '+beijing(a.start).slice(5,16),ended))
      }
    }
    if (visit.canRead()) {
      const rows = visit.data.records.filter(r=>same(r) && inDay(r.executedAt))
      const faults = rows.filter(r=>r.result==='abnormal')
      summary.append(el('p','',visit.data.received ? join('巡检 '+rows.length+' 次','异常 '+faults.length) : '巡检数据不可用'))
      for (const r of rows) record(r.executedAt,'巡检',join(r.planName,r.id,r.result==='normal'?'正常':'异常',r.note))
    }
    if (wo.canRead()) {
      const rows = wo.data.orders.filter(same)
      const created = rows.filter(r=>inDay(r.createdAt)), closed = rows.filter(r=>inDay(r.completedAt))
      summary.append(el('p','',wo.data.received ? join('新建工单 '+created.length,'完工 '+closed.length) : '工单数据不可用'))
      for (const r of created) record(r.createdAt,'建单',join(r.id,r.title))
      for (const r of closed) record(r.completedAt,'完工',join(r.id,r.title,r.completion))
    }
    if (!summary.childElementCount) return
    root.append(el('h3','','设备运维'),summary)
    if (log.length) {
      log.sort((a,b)=>a[0]-b[0])
      const list = table(['时间','类型','明细'],log.map(([t,key,text])=>[clock(t),key,text]),'dr-events')
      const widths = el('colgroup')
      widths.append(el('col'),el('col'),el('col'))
      list.prepend(widths)
      const title = list.tHead.insertRow(0).insertCell()
      title.className = 'dr-continuation'
      title.colSpan = 3
      title.textContent = join('运维明细',iso(start),point.device,point.id)
      root.append(list)
    }
  }

  function availability() {
    return JSON.stringify([!!alarmFeed.data,window.inspections.data.received,window.workOrders.data.received])
  }
  function draw(v) {
    const {report,point,result} = v
    const start = Number(v.pickDay.value)
    const end = Math.min(start+day,v.asOf)
    const {data,at} = result || {}
    const site = frame().site?.name || chosen?.name || origin
    const name = join(point.device,point.name,point.id)
    const sourceName = data?.source==='ingest'?'现场采集':data?.source==='simulation'?'网关上报':source()
    const range = '00:00 至 '+(end===start+day?'24:00':clock(end))
    const heading = el('div','dr-head')
    heading.append(el('h2','',site+' · 运行日报'),el('strong','',name),
      el('small','',join(iso(start),range,'北京时间')),
      el('small','',join(sourceName,data?.gatewayId || point.gatewayId,at && '历史接收于 '+beijing(at))))
    report.replaceChildren(heading,v.warning)
    const model = data && summarize(data,start,end)
    if (model) power(report,model,start,end)
    operations(report,point,start,end)
    v.available = availability()
    v.print.disabled = v.loading || !model?.total.count || !window.HuinengTools?.printReport
    sync()
  }
  function sync() {
    const v = active
    if (!v) return
    if (!canRead() || !allPoints().some(p=>p.id===v.point.id && p.gatewayId===v.point.gatewayId && p.unit==='kW')) return reset()
    if (!v.loading && v.available!==availability()) return draw(v)
    const issues = []
    if (feed.error || gateway().connected===false) issues.push(join('采集连接中断','上次接收 '+beijing(feed.at)))
    if (v.result?.error) issues.push(join(v.result.error,v.result.at && '缓存已失效'))
    if (sitePermission('alarms.view') && alarmFeed.error) {
      issues.push(join('告警失效',alarmFeed.at && '缓存于 '+beijing(alarmFeed.at)))
    }
    for (const api of [window.workOrders,window.inspections]) {
      if (api.canRead() && api.data.problem) {
        issues.push(join(api.data.problem,api.data.received && '缓存于 '+beijing(api.data.received)))
      }
    }
    v.warning.hidden = !issues.length
    v.warning.textContent = issues.join('\n')
  }
  function dates(v) {
    const current = today(v.asOf)
    const previous = v.pickDay.value
    if (previous && Number(v.pickDay.options[0].value)===current) return
    v.pickDay.replaceChildren()
    for (let i=0;i<7;i++) {
      const t = current-i*day
      v.pickDay.add(new Option(join(i===0?'今天':i===1?'昨天':'',iso(t)),t))
    }
    v.pickDay.value = previous && Number(previous)>=current-6*day ? previous : current-day
  }
  async function load(v,manual=false) {
    clearPrint()
    const version = ++v.version
    const point = v.point
    const key = JSON.stringify([point.id,point.gatewayId])
    v.loading = v.refresh.disabled = v.print.disabled = v.pickDay.disabled = v.pickPoint.disabled = true
    v.report.replaceChildren(el('p','empty','正在读取日报…'))
    const tasks = [station.request(origin,'history?point='+encodeURIComponent(point.id)+'&hours=168&resolution=5m')]
    if (manual) tasks.push(refresh())
    if (window.inspections.canRead()) tasks.push(window.inspections.reload())
    if (window.workOrders.canRead()) tasks.push(window.workOrders.reload())
    const [{data,status}] = await Promise.all(tasks)
    if (active!==v || version!==v.version) return
    if (status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return
    }
    v.loading = v.refresh.disabled = v.pickDay.disabled = v.pickPoint.disabled = false
    v.asOf = now()
    dates(v)
    if (status===200 && data.point===point.id && data.unit==='kW' && Array.isArray(data.samples) &&
        (data.stepMs==null || data.stepMs===interval) &&
        (!data.gatewayId || !point.gatewayId || data.gatewayId===point.gatewayId)) {
      v.result = {data,at:Date.now()}
      if (cache.size>=8) cache.delete(cache.keys().next().value)
      cache.set(key,v.result)
    } else {
      if (status===403) cache.clear()
      else if (status>0 && status<500) cache.delete(key)
      const error = ({200:'历史测点或采样周期不匹配',403:'无历史查看权限',
        404:'未开放历史查询',409:'历史数据不可用'})[status] || '历史读取失败'
      v.result = {...cache.get(key),error}
    }
    draw(v)
  }

  // A modal dialog is in the top layer. Printing it directly can crop output
  // to one viewport. Copy only the report into the normal page flow for print.
  function clearPrint() {
    document.body.classList.remove('dr-printing')
    $('dailyPrint')?.remove()
  }
  window.addEventListener('afterprint',clearPrint)
  function print(v) {
    if (active!==v || v.print.disabled) return
    clearPrint()
    v.warning.querySelector('.dr-print-error')?.remove()
    v.warning.hidden = !v.warning.textContent
    const snapshot = v.report.cloneNode(true)
    snapshot.id = 'dailyPrint'
    document.body.append(snapshot)
    document.body.classList.add('dr-printing')
    try {
      if (window.HuinengTools.printReport()!==false) return
    } catch (_) {}
    printFailed()
  }
  function printFailed() {
    const v = active
    if (!v || !$('dailyPrint')) return
    clearPrint()
    v.warning.hidden = false
    v.warning.append(el('span','dr-print-error','无法启动系统打印，请重试。'))
    v.report.scrollTop = 0
  }
  function back() {
    if (!active) return false
    clearPrint()
    active.dialog.close()
    active.dialog.remove()
    active = null
    return true
  }
  function reset() {
    back()
    cache.clear()
  }
  function open() {
    if (active || !canRead()) return
    const devices = allPoints().filter(p=>p.unit==='kW' && p.id.length<=64 && /^[\w-]+\.[\w-]+$/.test(p.id))
    if (!devices.length) return
    const dialog = el('dialog')
    dialog.id = 'dailyReport'
    dialog.setAttribute('aria-label','运行日报')
    dialog.oncancel = e=>{ e.preventDefault(); back() }
    const header = el('header')
    const leave = button('','',back)
    leave.append(icon('back'))
    leave.setAttribute('aria-label','返回')
    const tools = el('div','dr-tools')
    const v = active = {dialog,version:0,asOf:now(),point:primaryPoint(devices),
      pickDay:el('select'),pickPoint:el('select'),warning:el('p','dr-warning warn'),report:el('article','dr-page'),
      refresh:button('','刷新',()=>load(v,true)),print:button('','导出 PDF',()=>print(v))}
    v.pickDay.setAttribute('aria-label','日报日期')
    v.pickPoint.setAttribute('aria-label','日报设备')
    v.warning.setAttribute('role','status')
    v.refresh.id = 'dailyRefresh'
    v.print.id = 'dailyExport'
    dates(v)
    for (const p of devices) v.pickPoint.add(new Option(join(p.device,p.id),p.id))
    v.pickPoint.value = v.point.id
    v.pickPoint.onchange = ()=>{
      v.point = devices.find(p=>p.id===v.pickPoint.value)
      load(v)
    }
    v.pickDay.onchange = ()=>{ clearPrint(); draw(v); v.report.scrollTop=0 }
    header.append(leave,el('h2','','运行日报'),v.refresh,v.print)
    tools.append(v.pickDay,v.pickPoint)
    dialog.append(header,tools,v.report)
    document.body.append(dialog)
    dialog.showModal()
    load(v)
  }
  return {open,back,reset,sync,printFailed}
})()
