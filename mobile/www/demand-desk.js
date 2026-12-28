'use strict'

// Fixed station quarters (UTC+8) follow src/demandAnalysis.ts. Only the
// optional forward-only view splits linear power at a zero crossing.
window.demandDesk = (() => {
  const minute = 60000, day = 1440*minute, step = 5*minute, quarter = 15*minute
  const valid = t=>Number.isSafeInteger(t) && t>0 && t<8.64e15-8*day
  const stamp = t=>new Date(t+480*minute).toISOString().slice(0,19).replace('T',' ')
  const date = t=>stamp(t).slice(5,10).replace('-','/')
  const clock = t=>stamp(t).slice(11,16)
  const span = row=>clock(row.start)+'–'+(clock(row.end)==='00:00'?'24:00':clock(row.end))
  const num = n=>Number.isFinite(n)?String(+n.toFixed(2)):'—'
  const diffText = n=>Math.abs(n)<1e-8?'0':Math.abs(n)<.001?(n<0?'−':'')+'<0.001':String(+n.toFixed(3))
  const rank = (a,b)=>b.kw-a.kw || a.start-b.start
  const over = (slot,limit)=>limit!=null && slot.kw!=null && slot.kw>limit+1e-8
  const duration = count=>count<4?count*15+' 分钟':Math.floor(count/4)+' 小时'+(count%4?' '+count%4*15+' 分':'')
  let active

  function measure(samples,at) {
    const start = Math.ceil((at-7*day)/quarter)*quarter, end = Math.floor(at/quarter)*quarter
    const slots = []
    for (let t=start;t<end;t+=quarter) slots.push({start:t,end:t+quarter,covered:0,net:0,forward:0})
    for (let i=1;i<samples.length;i++) {
      const a = samples[i-1], b = samples[i], dt = b.time-a.time
      if (b.gapBefore || b.breakBefore || dt>step || !Number.isFinite(a.value) || !Number.isFinite(b.value)) continue
      const kw = time=>a.value+(b.value-a.value)*(time-a.time)/dt
      for (let t=Math.max(a.time,start);t<Math.min(end,b.time);) {
        const slot = slots[Math.floor((t-start)/quarter)]
        const to = Math.min(b.time,slot.end)
        const x = kw(t), y = kw(to), weight = (to-t)/quarter
        const mean = (x+y)/2
        slot.net += mean*weight
        slot.forward += (x*y<0 ? Math.max(x,y)**2/(2*Math.abs(x-y)) : Math.max(0,mean))*weight
        slot.covered += to-t
        t = to
      }
    }
    return slots
  }

  function summarize(slots,key,limit) {
    const days = [], runs = [], measured = [], missing = []
    let exceeded = 0
    for (const slot of slots) {
      const row = {...slot,kw:slot.covered===quarter ? slot[key] : null}
      const label = date(row.start)
      if (days.at(-1)?.label!==label) days.push({label,rows:[],peak:null,count:0})
      const d = days.at(-1)
      d.rows.push(row)
      if (row.kw==null) { missing.push(row); continue }
      d.count++
      if (!d.peak || row.kw>d.peak.kw) d.peak = row
      measured.push(row)
      if (over(row,limit)) {
        exceeded++
        let run = runs.at(-1)
        if (run?.end!==row.start) {
          run = {start:row.start,peak:row,count:0}
          runs.push(run)
        }
        run.end = row.end
        run.count++
        if (row.kw>run.peak.kw) run.peak = row
      }
    }
    runs.sort((a,b)=>rank(a.peak,b.peak))
    measured.sort(rank)
    const p95 = measured[measured.length-Math.ceil(measured.length*.95)]?.kw
    return {days,runs,measured,missing,exceeded,p95,peak:measured[0]}
  }

  function svgNode(name,attributes) {
    const item = document.createElementNS('http://www.w3.org/2000/svg',name)
    for (const [key,value] of Object.entries(attributes)) item.setAttribute(key,value)
    return item
  }
  function scale(values,limit) {
    const low = Math.min(0,...values), high = Math.max(0,...values,limit||0)
    return high===low ? ()=>96 : value=>4+(high-value)*92/(high-low)
  }
  function chart(width) {
    return svgNode('svg',{viewBox:'0 0 '+width+' 100',preserveAspectRatio:'none','aria-hidden':true})
  }
  function plot(svg,row,x,width,y,limit) {
    if (row?.kw==null) {
      svg.append(svgNode('rect',{x,width,y:92,height:4,fill:'#60738b'}))
      return
    }
    const a = y(0), b = y(row.kw)
    svg.append(svgNode('rect',{x,width,y:Math.min(a,b),height:Math.max(1.5,Math.abs(a-b)),rx:1,
      fill:over(row,limit)?'var(--alarm)':row.kw<0?'var(--ok)':'var(--accent)'}))
  }
  function guide(svg,width,y,limit) {
    if (limit==null) return
    svg.append(svgNode('path',{d:'M0 '+y(limit)+'h'+width,stroke:'var(--alarm)','stroke-dasharray':'4 3'}))
  }
  function daily(v,dayView) {
    const {label,rows,peak,count} = dayView
    v.day = label
    for (const node of v.days.children) node.setAttribute('aria-pressed',String(node.dataset.day===label))
    const head = el('div','dd-line')
    head.append(el('h3','',label+' · 15 分钟需量'),el('small','',count+'/'+rows.length+' 完整'))
    const block = el('div','dd-plot')
    const graph = chart(480), stride = 480/rows.length
    const y = scale(rows.map(row=>row.kw || 0),v.limit)
    rows.forEach((row,i)=>plot(graph,row,stride*i+0.5,stride-1,y,v.limit))
    guide(graph,480,y,v.limit)
    const marker = svgNode('rect',{y:0,width:Math.max(5,stride),height:100,fill:'#d5e7ff44',stroke:'#e4f3ff'})
    graph.append(marker)
    const scrub = el('input')
    scrub.type = 'range'
    scrub.min = 0
    scrub.max = rows.length-1
    scrub.value = Math.max(0,rows.findIndex(r=>r.start===(v.cursor??peak?.start)))
    scrub.setAttribute('aria-label','需量时段')
    scrub.disabled = rows.length===1
    const detail = el('div','dd-readout')
    function move() {
      const index = Number(scrub.value), row = rows[index]
      v.cursor = row.start
      marker.setAttribute('x',index*stride)
      const value = row.kw==null?'覆盖不足':num(row.kw)+' kW'
      const delta = row.kw!=null && v.limit!=null ? (over(row,v.limit)?'超出 ':'余量 ')+diffText(Math.abs(row.kw-v.limit))+' kW' :
        row.kw==null ? '覆盖 '+Math.floor(row.covered/quarter*100)+'%' : num(row.kw/4)+' kWh'
      detail.replaceChildren(el('span','',span(row)),el('b',over(row,v.limit)?'warn':'',value),el('small','',delta))
      scrub.setAttribute('aria-valuetext',span(row)+' '+value+' '+delta)
    }
    scrub.oninput = move
    move()
    block.append(graph,scrub)
    const axis = el('div','dd-line')
    axis.append(el('small','',clock(rows[0].start)),el('small','',peak?'日峰 '+num(peak.kw)+' kW':'无完整时段'),
      el('small','',clock(rows.at(-1).end)==='00:00'?'24:00':clock(rows.at(-1).end)))
    v.detail.replaceChildren(head,block,axis,detail)
  }

  function table(v) {
    const {runs,missing,measured} = v.summary
    const isRun = v.tab===1, isGap = v.tab===2
    const lists = [measured,runs,missing]
    const tabs = el('div','dd-tabs')
    ;['排行','超限','缺测'].forEach((label,i)=>{
      const item = button('',label+' '+(i===1 && !v.limit?'—':lists[i].length),()=>{
        v.tab = i
        v.count = 8
        table(v)
        v.ranking.querySelector('[aria-pressed=true]').focus({preventScroll:true})
      })
      item.setAttribute('aria-pressed',String(i===v.tab))
      tabs.append(item)
    })
    const head = el('div','dd-row dd-legend')
    for (const text of isRun?['超限起止','持续','最大超出']:['时段',isGap?'覆盖率':'需量 kW',isGap?'缺失时长':'较目标 kW'])
      head.append(el('span','',text))
    const list = el('div','dd-list')
    const entries = lists[v.tab]
    for (const row of entries.slice(0,v.count)) {
      const slot = isRun?row.peak:row
      const item = button('dd-row','',()=>{
        v.cursor = slot.start
        daily(v,v.summary.days.find(d=>d.label===date(slot.start)))
        v.detail.scrollIntoView({block:'nearest'})
      })
      const time = el('span','dd-period')
      time.append(el('small','',date(row.start)),el('span','',isRun?clock(row.start)+'–'+
        (date(row.end)!==date(row.start)?date(row.end)+' ':'')+clock(row.end):span(row)))
      const diff = isRun ? '+'+diffText(slot.kw-v.limit)+' kW' : isGap ? diffText((quarter-row.covered)/minute)+' 分' :
        !v.limit?'—':(over(slot,v.limit)?'+':'')+diffText(slot.kw-v.limit)
      item.append(time,el('b','',isRun?duration(row.count):isGap?Math.floor(row.covered/quarter*100)+'%':num(row.kw)),
        el('span',over(slot,v.limit)?'warn':'',diff))
      list.append(item)
    }
    if (!entries.length) list.append(el('p','empty',isRun && !v.limit?'输入目标需量后查看超限时段':
      isGap?'没有缺测时段':!measured.length?'暂无完整的 15 分钟时段':'完整时段内未超限'))
    if (entries.length>v.count) list.append(button('plain','加载更多',()=>{v.count+=24; table(v)}))
    v.ranking.replaceChildren(tabs,head,list)
  }

  function metric(label,value,caption) {
    const cell = el('div')
    cell.append(el('small','',label),el('b','',value),el('small','',caption))
    return cell
  }
  function draw(v) {
    if (!v.data) return
    const slots = v.data.slots
    const {days,peak,p95,measured,exceeded,runs} = v.summary = summarize(slots,v.mode.value,v.limit)
    v.metrics.replaceChildren(metric('最大需量 kW',num(peak?.kw),peak?date(peak.start)+' '+clock(peak.start):'无完整时段'),
      metric('P95 kW',num(p95),'近 7 天'),metric('完整时段',measured.length+'/'+slots.length,
        '覆盖 '+Math.floor(measured.length/slots.length*1000)/10+'%'))
    const y = scale(days.map(d=>d.peak?.kw || 0),v.limit)
    v.days.replaceChildren()
    for (const d of days) {
      const n = button('dd-day','',()=>{ v.cursor = null; daily(v,d) })
      const graph = chart(40)
      plot(graph,d.peak,9,22,y,v.limit)
      guide(graph,40,y,v.limit)
      n.dataset.day = d.label
      n.setAttribute('aria-label',d.label+(d.peak?' 最大需量 '+num(d.peak.kw)+' kW':' 无完整时段'))
      n.append(graph,el('small','',d.label))
      v.days.append(n)
    }
    v.notice.hidden = !v.limit
    v.notice.textContent = !v.limit?'':!peak?'无完整时段':exceeded?
      runs.length+' 段超限 · 累计 '+duration(exceeded)+' · 最大超出 '+diffText(peak.kw-v.limit)+' kW':
      '完整时段内未超限 · 最小余量 '+diffText(v.limit-peak.kw)+' kW'
    v.notice.classList.toggle('warn',exceeded>0)
    const chosen = days.find(d=>d.label===v.day) || days.find(d=>d.peak===peak) || days.at(-1)
    if (!chosen.rows.some(r=>r.start===v.cursor)) v.cursor = null
    daily(v,chosen)
    table(v)
  }

  function status(v) {
    const {data,point,info} = v
    const label = data?.source==='ingest'?'现场采集':data?.source==='simulation'?'网关上报':'站点历史'
    info.replaceChildren()
    if (data) {
      const parts = [label,data.gatewayId || point.gatewayId,'截至 '+stamp(data.at),'接收 '+stamp(data.received),data.replay?'含补传':'']
      info.append(el('span','',parts.filter(Boolean).join(' · ')))
    }
    const closed = !v.connected || channelFor(point,gateway()).connected===false
    const error = v.error || (closed?'连接中断':data && v.timestamp-data.at>step*2?'历史待更新':'')
    if (error) info.append(el('span','warn',error+(data?' · 上次结果已失效':'')))
    info.hidden = !info.childNodes.length
  }
  async function load(v) {
    const id = ++v.request, point = v.point
    if (!v.data) { v.error = ''; v.info.replaceChildren() }
    v.reload.disabled = true
    v.hint.hidden = !!v.data
    v.hint.textContent = '正在读取 7 天功率历史…'
    const response = await station.request(v.origin,'history?point='+encodeURIComponent(point.id)+'&hours=168&resolution=5m')
    if (active!==v || id!==v.request) return
    v.reload.disabled = false
    v.error = ''
    const {status:code,data} = response
    if (code===401) { reset(); v.onUnauthorized(); return }
    const samples = data?.samples
    const channel = point.gatewayId || channelFor(point,gateway()).gatewayId
    const ok = code===200 && data.point===point.id && data.unit==='kW' && data.stepMs===step &&
      (!channel || !data.gatewayId || channel===data.gatewayId) && Array.isArray(samples) &&
      !samples.some((s,i)=>!valid(s?.time) || i && s.time<=samples[i-1].time)
    if (!ok) {
      v.error = ({200:'历史测点、采样顺序或精度不符',403:'无历史查看权限',404:'站点未提供该测点历史',409:'网关历史暂不可用'})[code] || '历史读取失败'
      if (code>0 && code<500) v.data = null
    } else {
      const first = samples[0]?.time, last = samples.at(-1)?.time
      const at = last-first===7*day ? last : v.timestamp
      if (!valid(at)) { v.data = null; v.error = '缺少站点时钟' }
      else v.data = {slots:measure(samples.filter(s=>s.time>=at-7*day && s.time<=at),at),
        source:data.source,gatewayId:data.gatewayId,received:Date.now(),at,
        replay:samples.some(s=>s.backfilled) || Array.isArray(data.backfillRanges) &&
          data.backfillRanges.some(r=>r && r.start<=at && r.end>=at-7*day)}
    }
    v.hint.hidden = true
    v.content.hidden = !v.data
    if (!v.data) {
      v.summary = null
      for (const n of [v.metrics,v.days,v.detail,v.ranking,v.notice]) n.replaceChildren()
    }
    status(v)
    draw(v)
  }
  function update({connected,timestamp}) {
    const v = active
    if (!v?.point) return
    v.connected = connected!==false
    if (valid(timestamp)) v.timestamp = timestamp
    status(v)
  }
  function reset() {
    active?.desk.remove()
    active = null
  }
  function mount(root,opts) {
    reset()
    const choices = opts.points.filter(p=>p.unit==='kW' && p.id.length<=64 && /^[\w-]+\.[\w-]+$/.test(p.id))
    const v = active = {...opts,desk:el('div','dd-desk'),select:el('select'),mode:el('select'),reload:button('link','刷新',()=>load(v)),
      info:el('small','dd-source'),content:el('div','dd-grid'),hint:el('p','empty'),metrics:el('div','dd-metrics'),
      days:el('div','dd-days'),notice:el('small','dd-notice'),detail:el('div','dd-detail'),ranking:el('div','dd-rank'),
      request:0,tab:0,count:8,connected:opts.connected!==false}
    root.replaceChildren(v.desk)
    if (!choices.length) { v.desk.append(el('p','empty','暂无功率测点')); return }
    const tools = el('div','dd-tools')
    v.select.setAttribute('aria-label','需量测点')
    for (const p of choices) v.select.add(new Option((p.device || p.name || p.id)+' · '+p.id,p.id))
    v.select.disabled = choices.length===1
    v.mode.setAttribute('aria-label','需量口径')
    v.mode.add(new Option('净需量','net'))
    v.mode.add(new Option('正向需量','forward'))
    tools.append(v.select,v.mode,v.reload)
    v.info.setAttribute('role','status')
    const left = el('div','dd-left')
    const heading = el('div','dd-line')
    heading.append(el('h3','','每日最大需量'),el('small','','15 分钟估算 · 北京时间'))
    const target = el('label','dd-target')
    const input = el('input')
    input.inputMode = 'decimal'
    input.placeholder = '输入目标值'
    input.maxLength = 12
    input.setAttribute('aria-label','目标需量')
    target.append(el('span','','目标需量'),input,el('span','','kW'))
    const error = el('small','warn')
    error.hidden = true
    error.setAttribute('role','alert')
    input.oninput = ()=>{
      const text = input.value.trim()
      const valid = !text || /^\d+(\.\d{1,3})?$/.test(text) && Number(text)>0 && Number(text)<=1e7
      input.setAttribute('aria-invalid',String(!valid))
      error.textContent = valid?'':'目标须大于 0 且不超过 1000 万 kW，最多三位小数'
      error.hidden = valid
      v.limit = valid && text ? Number(text) : null
      v.count = 8
      draw(v)
    }
    v.select.onchange = ()=>{
      v.point = choices.find(p=>p.id===v.select.value)
      v.cursor = v.limit = v.day = v.data = v.summary = null
      v.tab = 0
      v.count = 8
      input.value = ''
      input.removeAttribute('aria-invalid')
      error.hidden = true
      v.content.hidden = v.info.hidden = true
      load(v)
    }
    v.mode.onchange = ()=>{ v.day = v.cursor = null; draw(v) }
    left.append(v.metrics,heading,v.days,target,error,v.notice,v.detail)
    v.content.append(left,v.ranking)
    v.desk.append(tools,v.info,v.hint,v.content)
    if (choices.some(p=>p.id===opts.primary?.id)) v.select.value = opts.primary.id
    v.select.onchange()
  }
  return {mount,reset,update}
})()
