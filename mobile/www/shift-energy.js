'use strict'

// Same production day and common-coverage rules as src/energyShifts.ts.
// All timestamps on this report use the station clock (UTC+8).
window.shiftEnergy = (() => {
  const hour = 3600000, day = 24*hour, cadence = 300000
  const shiftNames = ['早班','中班','晚班']
  const stamp = t=>new Date(t+8*hour).toISOString().slice(0,19).replace('T',' ')
  const dateLabel = t=>stamp(t).slice(0,10)
  const clock = t=>stamp(t).slice(11,16)
  const validTime = t=>Number.isSafeInteger(t) && t>0 && t<8.64e15-10*day
  const productionDay = t=>Math.floor((t+2*hour)/day)*day-2*hour
  const number = n=>Number.isFinite(n)?String(+n.toFixed(2)):'—'
  const pct = n=>Math.floor(n*1000)/10+'%'
  const shiftTime = row=>clock(row.start)+'–'+(dateLabel(row.start)!==dateLabel(row.end)?'次日 ':'')+clock(row.end)
  const renewable = id=>/^(pv|ess)\d+\./.test(id)
  let active

  function intervals(samples,asOf) {
    const unique = new Map()
    const breaks = new Set()
    for (const row of samples) {
      if (!validTime(row?.time) || row.time>asOf || row.time<asOf-7*day) continue
      if (row.gapBefore || row.breakBefore) breaks.add(row.time)
      unique.set(row.time,row)
    }
    const sorted = Array.from(unique.values()).sort((a,b)=>a.time-b.time)
    const result = []
    for (let i=1;i<sorted.length;i++) {
      const a = sorted[i-1], b = sorted[i]
      if (breaks.has(b.time) || b.time-a.time>cadence || !Number.isFinite(a.value) || !Number.isFinite(b.value)) continue
      result.push({start:a.time,end:b.time,p:a.value,q:b.value})
    }
    return result
  }
  function energy(seg,start,end) {
    const midpoint = ((start-seg.start)+(end-seg.start))/2
    return (seg.p+(seg.q-seg.p)*midpoint/(seg.end-seg.start))*(end-start)/hour
  }
  function analyze(model,start) {
    // Project yesterday's intervals onto today's timeline. Integrate both
    // traces over their exact overlap, even when a gap starts mid-hour.
    const segments = model.intervals
    const reference = segments.map(seg=>({...seg,start:seg.start+day,end:seg.end+day}))
    function measure(start,end) {
      let duration = 0, common = 0, actual = 0, current = 0, base = 0, j = 0
      for (const seg of segments) {
        if (seg.start>=end) break
        if (seg.end<=start) continue
        const a = Math.max(start,seg.start), b = Math.min(end,seg.end)
        actual += energy(seg,a,b)
        duration += b-a
        while (reference[j] && reference[j].end<=a) j++
        for (let k=j;reference[k]?.start<b;k++) {
          const prev = reference[k]
          const left = Math.max(a,prev.start), right = Math.min(b,prev.end)
          if (left>=right) continue
          current += energy(seg,left,right)
          base += energy(prev,left,right)
          common += right-left
        }
      }
      const coverage = duration/(end-start), overlap = common/(end-start)
      const rate = common && base>0 ? (current-base)/base*100 : null
      const state = start>=model.asOf ? '未开始' : end>model.asOf ? '进行中' :
        !duration ? '缺测' : !common ? '缺基准' : overlap<.8 ? '覆盖不足' : rate==null ? '基准非正' :
        rate>5+1e-8 ? '超耗' : '未超阈值'
      return {start,end,coverage,overlap,actual:duration?actual:null,current:common?current:null,base:common?base:null,
        rate,state,excess:state==='超耗',gap:['缺测','缺基准','覆盖不足'].includes(state)}
    }
    const shifts = shiftNames.map((name,i)=>{
      const begin = start+i*8*hour
      const hours = Array.from({length:8},(_,j)=>{
        const from = begin+j*hour
        return {...measure(from,from+hour),name}
      })
      return {...measure(begin,begin+8*hour),name,hours}
    })
    return shifts
  }

  function allowed() {
    return feed && !sample && sitePermission('analysis.view','monitor.view','devices.view')
  }
  function points() {
    return allPoints().filter(p=>p.unit==='kW' && p.id.length<=64 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(p.id))
  }
  function reset() {
    if (!active) return
    active.dialog.close()
    active.dialog.remove()
    active = null
  }
  function back() {
    if (!active) return false
    reset()
    return true
  }
  function sourceLine() {
    const {point,model,error,info} = active
    const channel = point && channelFor(point,gateway())
    const stale = point && reason(point)
    const read = channel?.lastReceivedAt || feed.at
    const modes = {simulation:'网关上报',ingest:'现场采集'}
    const parts = [modes[model?.source] || source(),model?.gatewayId || point?.gatewayId || channel?.gatewayId,
      validTime(read) && '最后接收 '+stamp(read),
      model?.asOf && '历史截至 '+stamp(model.asOf),model?.backfilled && '含补传']
    info.replaceChildren(el('span','',parts.filter(Boolean).join(' · ')))
    const warn = [stale,error,model && (stale || error) && '缓存于 '+stamp(model.received)].filter(Boolean)
    if (warn.length) info.append(el('span','warn',warn.join(' · ')))
  }
  async function load(keep=false) {
    const view = active
    const {point,body,reload,dateSelect} = view
    const version = ++view.version, sessionId = epoch
    view.error = ''
    view.requested = Date.now()
    reload.disabled = true
    if (!keep) {
      view.model = null
      dateSelect.disabled = true
      dateSelect.replaceChildren(new Option('生产日',''))
      body.replaceChildren(el('p','empty',point?'正在读取 7 天功率历史…':'暂无可分析的功率测点'))
    }
    sourceLine()
    if (!point) return
    const {status,data} = await station.request(origin,'history?point='+encodeURIComponent(point.id)+'&hours=168&resolution=5m')
    if (epoch!==sessionId) return
    if (status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return
    }
    if (active!==view || view.version!==version) return
    reload.disabled = false
    const gatewayId = point.gatewayId || channelFor(point,gateway()).gatewayId
    if (status!==200 || data.point!==point.id || data.unit!=='kW' || data.stepMs!==cadence ||
      !Array.isArray(data.samples) || (gatewayId && data.gatewayId && data.gatewayId!==gatewayId)) {
      view.error = ({403:'无历史查看权限',404:'站点暂无该历史',409:'暂无网关历史',200:'返回的测点或采样间隔不符'})[status] || '历史读取失败'
      if (status>0 && status<500) view.model = null
      if (!view.model) {
        dateSelect.disabled = true
        dateSelect.replaceChildren(new Option('生产日',''))
        body.replaceChildren()
      }
      sourceLine()
      return
    }
    // A dense station response includes the requested boundaries, even with
    // no samples at either end. Manual refresh can be newer than telemetry.
    const first = data.samples[0]?.time, last = data.samples.at(-1)?.time
    const asOf = validTime(first) && validTime(last) && last-first===7*day ? last :
      validTime(frame().timestamp)?frame().timestamp:feed.at
    const latest = productionDay(asOf)
    const chosen = view.day
    view.model = {asOf,intervals:intervals(data.samples,asOf),source:data.source,gatewayId:data.gatewayId,
      backfilled:data.samples.some(p=>p?.backfilled===true),received:Date.now()}
    dateSelect.disabled = false
    dateSelect.replaceChildren()
    for (let i=0;i<7;i++) {
      const t = latest-i*day
      dateSelect.add(new Option(dateLabel(t),String(t)))
    }
    if (chosen>=latest-6*day && chosen<=latest) dateSelect.value = String(chosen)
    else view.day = null
    sourceLine()
    draw()
  }
  function update() {
    if (!active) return
    if (!allowed()) return reset()
    const choices = points()
    const key = JSON.stringify([frame().site?.instanceId,frame().site?.id,gateway().gatewayId,
      choices.map(p=>[p.id,p.name,p.device,p.gatewayId])])
    const view = active
    if (key!==view.key) {
      view.key = key
      const {select} = view
      const previous = select.value
      select.replaceChildren()
      for (const p of choices) select.add(new Option((p.device || p.name || p.id)+' · '+p.id,p.id))
      select.disabled = choices.length<2
      view.point = choices.find(p=>p.id===previous) || primaryPoint(choices)
      if (view.point) select.value = view.point.id
      load()
    } else {
      view.point = choices.find(p=>p.id===view.select.value)
      sourceLine()
      if (!view.reload.disabled && !feed.error && $('interval').value!=='0' && Date.now()-view.requested>=cadence)
        load(true)
    }
  }

  function draw() {
    const view = active
    const {model,dateSelect,body,point} = view
    if (!model) return
    const start = Number(dateSelect.value)
    const shifts = analyze(model,start)
    const generated = renewable(point.id)
    const excess = generated?'高于同期':'超耗'
    const group = el('div','se-shifts')
    const tools = el('div','se-filters')
    const list = el('div','se-hours')
    const total = el('span')
    const rows = el('div','se-rows')
    const labels = el('div','se-hour se-labels')
    for (const text of ['时段','可比电量','前一日','偏差','共同覆盖']) labels.append(el('span','',text))
    list.append(labels,rows)
    const stateName = item=>item.excess ? excess : item.state
    const style = item=>item.excess?'urgent':item.gap || item.state==='基准非正'?'warn':''
    function filter() {
      for (const [i,b] of [...group.children].entries()) b.setAttribute('aria-pressed',String(i===view.shift))
      const all = (shifts[view.shift]?[shifts[view.shift]]:shifts).flatMap(shift=>shift.hours)
      const counts = [all.length,all.filter(h=>h.excess).length,all.filter(h=>h.gap).length]
      for (const [i,b] of [...tools.children].entries()) {
        b.textContent = ['全部',excess,'覆盖不足'][i]+' '+counts[i]
        b.setAttribute('aria-pressed',String(i===view.filter))
      }
      total.textContent = (shifts[view.shift]?.name || '全日')+' · kWh'
      rows.replaceChildren()
      for (const item of all) {
        if (view.filter===1 && !item.excess || view.filter===2 && !item.gap) continue
        const row = el('div','se-hour')
        row.dataset.state = item.state
        const time = el('span')
        time.append(el('strong','',clock(item.start)),el('small','',(item.start>=start+18*hour?'次日 ':'')+item.name))
        const change = el('span',style(item))
        const valid = item.excess || item.state==='未超阈值'
        change.append(el('strong','',valid?(item.rate>0?'+':'')+number(item.rate)+'%':'—'),
          el('small',style(item),stateName(item)))
        const cover = el('span',item.gap?'warn':'',pct(item.overlap))
        row.append(time,el('span','',number(item.current)),el('span','',number(item.base)),change,cover)
        rows.append(row)
      }
      if (!rows.children.length) rows.append(el('p','empty','当前范围没有符合条件的时段'))
    }
    for (const [i,shift] of shifts.entries()) {
      const b = button('se-shift','',()=>{
        view.shift = view.shift===i ? -1 : i
        filter()
      })
      const name = el('div')
      name.append(el('strong','',shift.name),el('small','',shiftTime(shift)))
      const amount = el('b','',number(shift.actual))
      const stats = el('div','se-stats')
      const count = shift.hours.filter(h=>h.excess).length
      stats.append(el('small','',shift.state==='未开始'?'未开始':'覆盖 '+pct(shift.coverage)),
        el('small',count?'urgent':'',count?excess+' '+count+' 小时':shift.state==='未开始'?'':stateName(shift)))
      const pair = el('div','se-pair')
      pair.append(el('small','','可比 '+number(shift.current)),el('small','','前日 '+number(shift.base)))
      b.append(name,amount,pair,stats)
      group.append(b)
    }
    for (let i=0;i<3;i++) tools.append(button('','',()=>{ view.filter = i; filter() }))
    const control = el('div','se-controls')
    control.append(total,tools)
    const title = el('div','se-title')
    const label = /^pv\d+\./.test(point.id)?'光伏净发电量':/^ess\d+\./.test(point.id)?'储能净放电量':'用电量'
    title.append(el('h3','',label+'估算 · kWh'),el('small','','点班次筛选小时'))
    const note = el('p','se-note','北京时间 06:00 换日。按 5 分钟功率历史估算，缺测不补。'+
      '逐小时只比较双方有效的时段，共同覆盖满 80%、前日基准为正且本小时已结束时，增幅超过 5% 标记为“'+excess+'”。')
    if (!model.intervals.length) note.prepend(el('strong','warn','近 7 天没有连续有效采样。'))
    filter()
    body.replaceChildren(title,group,note,control,list)
  }
  function open() {
    if (!allowed() || active) return
    const dialog = el('dialog')
    dialog.id = 'shiftEnergy'
    dialog.setAttribute('aria-label','班次能耗')
    dialog.oncancel = e=>{ e.preventDefault(); reset() }
    const header = el('header','se-header')
    const reload = button('','刷新',()=>load(true))
    const close = button('','',reset)
    close.append(icon('close'))
    close.setAttribute('aria-label','关闭班次能耗')
    header.append(el('h2','','班次能耗'),el('small','',$('site').textContent),reload,close)
    const toolbar = el('div','se-tools')
    const select = el('select'), dateSelect = el('select')
    select.setAttribute('aria-label','班次功率测点')
    dateSelect.setAttribute('aria-label','生产日')
    toolbar.append(select,dateSelect)
    const info = el('small','se-source')
    info.setAttribute('role','status')
    const body = el('div','se-body')
    active = {dialog,select,dateSelect,reload,info,body,shift:-1,filter:0,version:0}
    select.onchange = ()=>{
      active.point = points().find(p=>p.id===select.value)
      active.shift = -1
      active.filter = 0
      load()
    }
    dateSelect.onchange = ()=>{
      active.day = dateSelect.selectedIndex>0 ? Number(dateSelect.value) : null
      draw()
    }
    dialog.append(header,toolbar,info,body)
    document.body.append(dialog)
    dialog.showModal()
    update()
  }
  return {open,reset,back,update}
})()
