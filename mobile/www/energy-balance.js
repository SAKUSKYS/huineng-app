'use strict'

// Energy frames contain interval-start power. Device histories instead contain
// individual meter readings and null boundaries. Never combine these sources.
window.energyBalance = (() => {
  const hour = 3600000
  const channels = {
    solarKw:['光伏','发电量','反向电量'],
    batteryKw:['储能','放电量','充电量'],
    gridKw:['电网','购电量','上网电量'],
    loadKw:['负荷','用电量','反向电量'],
    incomer:['进线','正向电量','反向电量'],
  }
  const colors = {solarKw:'#ffcb76',batteryKw:'#61deca',gridKw:'#89adff',loadKw:'#62caff',incomer:'#70c6ff'}
  const numeric = n => Number.isFinite(n) ? String(+n.toFixed(2)) : '—'
  const coverage = fraction => fraction>0 && fraction<.001 ? '<0.1%' : Math.floor(fraction*1000)/10+'%'
  const validTime = t => Number.isSafeInteger(t) && t>0 && t<8640000000000000-8*hour
  const stamp = t => new Date(t+8*hour).toISOString().slice(5,16).replace('-','/').replace('T',' ')
  const clock = t => stamp(t).slice(-5)
  const deviceKey = id => id.startsWith('pv') ? 'solarKw' : id.startsWith('ess') ? 'batteryKw' : 'incomer'
  let active

  // Split across both clock boundaries and power zero crossings. A missing
  // interval contributes neither energy nor coverage, even at the window edge.
  function summarize(data,key,point,hours,at) {
    const unique = new Map()
    let end = validTime(at) ? at : 0
    for (const row of data.samples) {
      const time = point ? row?.time : row?.timestamp
      if (!validTime(time)) continue
      end = Math.max(end,time)
      const value = point ? row.value : row[key]
      const prev = unique.get(time)
      unique.set(time,{time,value:Number.isFinite(value) ? value : null,
        gap:row.gapBefore || row.breakBefore || prev?.gap, replay:row.backfilled || prev?.replay,
        soc:key==='batteryKw' && Number.isFinite(row.soc) && row.soc>=0 && row.soc<=100 ? row.soc : null})
    }
    const start = end-hours*hour
    const samples = [...unique.values()].filter(r=>r.time>=start).sort((a,b)=>a.time-b.time)
    const readings = samples.filter(r=>r.value!==null)
    if (!readings.length) return null
    const span = hours===24 ? hour : 24*hour
    const aligned = Math.floor((start+8*hour)/span)*span-8*hour
    const bucket = (from,to)=>({from,to,positive:0,negative:0,covered:0,peak:null})
    const total = bucket(start,end)
    const slots = []
    for (let i=aligned; i<end; i+=span) slots.push(bucket(Math.max(start,i),Math.min(i+span,end)))
    const step = Number.isFinite(data.stepMs) && data.stepMs>0 ? data.stepMs : (hours===24 ? 4 : 24)*60000
    const linear = point ? key!=='batteryKw' : key==='solarKw' && !data.samples.some(s=>Number.isFinite(s?.loadKw))
    const segments = []
    for (let i=1; i<samples.length; i++) {
      const a = samples[i-1], b = samples[i]
      if (a.value===null || b.value===null || b.gap) continue
      const dt = b.time-a.time
      // Same 15 min + 8 s tolerance as src/renewablesDemo.ts for station frames.
      if (!point ? dt>908000 : data.transport==='push'
          ? Math.floor(b.time/step)-Math.floor(a.time/step)>1 : dt>step) continue
      const interpolate = t => linear ? a.value+(b.value-a.value)*(t-a.time)/dt : a.value
      segments.push([a,b])
      for (let from=a.time; from<b.time;) {
        const slot = slots[Math.floor((from-aligned)/span)]
        const to = Math.min(slot.to,b.time)
        const x = interpolate(from), y = interpolate(to)
        const duration = (to-from)/hour
        const net = (x+y)*duration/2
        const positive = x*y<0 ? Math.max(x,y)**2*duration/(2*Math.abs(y-x)) : Math.max(0,net)
        for (const part of [total,slot]) {
          part.positive += positive
          part.negative += positive-net
          part.covered += to-from
          const peak = Math.max(Math.abs(x),Math.abs(y))
          part.peak = Math.max(peak,part.peak || 0)
        }
        from = to
      }
    }
    for (const part of [total,...slots]) part.fraction = part.covered/(part.to-part.from)
    const replay = readings.some(s=>s.replay) || (Array.isArray(data.backfillRanges) &&
      data.backfillRanges.some(r=>r && r.start<=end && r.end>=start))
    return {key,total,slots,segments,readings,start,end,linear,replay}
  }

  function plot(view,summary,root,animate) {
    const {key,start,end,readings,segments,linear} = summary
    const widget = el('div','eb-plot')
    const head = el('div','eb-line')
    const unit = key==='batteryKw' ? '放电 + / 充电 −' : key==='gridKw' ? '购电 + / 上网 −' : ''
    head.append(el('h3','',channels[key][0]+'功率 · kW'),el('small','',unit))
    const chart = el('div','eb-chart')
    const layer = el('div','eb-layer')
    const slider = el('input','eb-slider')
    slider.type = 'range'
    slider.min = 0
    slider.max = 10000
    slider.setAttribute('aria-label','功率采样时间')
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 400 120')
    svg.setAttribute('preserveAspectRatio','none')
    svg.setAttribute('aria-hidden','true')
    function path(cls,d) {
      const p = document.createElementNS(svg.namespaceURI,'path')
      p.setAttribute('class',cls)
      p.setAttribute('d',d)
      svg.append(p)
    }
    const max = readings.reduce((n,r)=>Math.max(n,r.value),0)
    const min = readings.reduce((n,r)=>Math.min(n,r.value),0)
    const top = max || (min ? 0 : 1)
    const x = t => (t-start)/(end-start)*400
    const y = v => 6+108*(top-v)/(top-min)
    const xy = (t,v)=>x(t).toFixed(2)+' '+y(v).toFixed(2)
    const base = y(0)
    const area = [], line = []
    for (const [a,b] of segments) {
      const d = 'M'+xy(a.time,a.value)+(linear?'L':'H'+x(b.time)+'L')+xy(b.time,b.value)
      line.push(d)
      area.push(d+'V'+base+'H'+x(a.time)+'Z')
    }
    path('eb-area',area.join(' '))
    path('eb-zero','M0 '+base+'H400')
    path('eb-curve',line.join(' '))
    path('eb-points',readings.map(r=>'M'+xy(r.time,r.value)+'h.05').join(' '))
    const axis = el('div','eb-axis')
    for (const fraction of [0,.5,1]) axis.append(el('span','',numeric(top-(top-min)*fraction)))
    const ticks = el('div','eb-ticks')
    for (const fraction of [0,.25,.5,.75,1]) {
      const time = start+(end-start)*fraction
      ticks.append(el('span','',view.hours===24 ? clock(time) : stamp(time).slice(0,5)))
    }
    const cursor = el('span','eb-cursor')
    const dot = el('span')
    cursor.append(dot)
    const info = el('div','eb-info')
    const time = el('time'), value = el('strong'), state = el('small')
    info.append(time,value,state)
    function inspect(index) {
      const r = readings[index]
      const px = x(r.time)/4
      dot.hidden = false
      cursor.style.left = px+'%'
      dot.style.top = y(r.value)/1.2+'%'
      time.textContent = stamp(r.time)
      value.textContent = numeric(r.value)+' kW'
      state.textContent = [r.replay && '离线补传',r.soc!==null && 'SOC '+numeric(r.soc)+'%'].filter(Boolean).join(' · ')
      slider.value = Math.round(px*100)
      slider.setAttribute('aria-valuetext',[time.textContent,value.textContent,state.textContent].join(' '))
      slider.dataset.index = index
    }
    slider.oninput = () => {
      const t = start+(end-start)*Number(slider.value)/10000
      const next = readings.findIndex(r=>r.time>=t)
      const idx = next<0 ? readings.length-1 : next>0 && t-readings[next-1].time<readings[next].time-t ? next-1 : next
      // Keep the cursor in a gap instead of silently snapping hours away.
      if (Math.abs(readings[idx].time-t)>(end-start)/120 &&
          !segments.some(([a,b])=>a.time<=t && b.time>=t)) {
        cursor.style.left = x(t)/4+'%'
        dot.hidden = true
        time.textContent = stamp(t)
        value.textContent = '缺测'
        state.textContent = ''
        slider.setAttribute('aria-valuetext',time.textContent+' 缺测')
        slider.dataset.index = next<0 ? readings.length-.5 : next-.5
      } else inspect(idx)
    }
    slider.onkeydown = e => {
      const dir = {ArrowLeft:-1,ArrowRight:1,ArrowUp:1,ArrowDown:-1}[e.key]
      if (!dir) return
      e.preventDefault()
      const index = Number(slider.dataset.index)
      const next = dir>0 ? Math.floor(index)+1 : Math.ceil(index)-1
      inspect(Math.max(0,Math.min(readings.length-1,next)))
    }
    inspect(readings.length-1)
    layer.append(svg,cursor,slider)
    chart.append(axis,layer,ticks)
    widget.append(head,chart,info)
    root.append(widget)
    if (animate) revealChart(svg)
  }

  function breakdown(view,summary,root) {
    const {slots,key} = summary
    const heading = el('div','eb-line')
    const pick = el('select')
    pick.setAttribute('aria-label','时段排序')
    pick.add(new Option('时间倒序','time'))
    pick.add(new Option('峰值优先','peak'))
    pick.add(new Option('缺测时段','gap'))
    pick.value = view.sort
    const day = view.hours===168
    heading.append(el('h3','',day ? '逐日明细' : '逐时明细'),pick)
    const table = el('table','eb-table')
    const thead = table.createTHead().insertRow()
    const [,plus,minus] = channels[key]
    const signed = ['batteryKw','gridKw','incomer'].includes(key) || summary.total.negative>0
    for (const title of [day?'日期':'时段',signed ? plus : '电量',signed ? minus : '均值','覆盖率']) {
      const th = el('th','',title)
      th.append(el('small','',title==='均值'?'kW':title==='覆盖率'?'时长占比':title==='日期'||title==='时段'?'北京时间':'kWh'))
      thead.append(th)
    }
    const body = table.createTBody()
    function draw() {
      body.replaceChildren()
      const entries = slots.slice().reverse().filter(r=>view.sort!=='gap' || r.fraction<1)
      if (view.sort==='peak') entries.sort((a,b)=>(b.peak??-1)-(a.peak??-1))
      for (const part of entries) {
        const row = body.insertRow()
        const name = day ? stamp(part.from).slice(0,5) : clock(part.from)
        const lead = row.insertCell()
        lead.textContent = name
        lead.setAttribute('aria-label',stamp(part.from)+' 至 '+stamp(part.to))
        if (part.to-part.from<(day ? 24 : 1)*hour) {
          const limit = day && clock(part.to)==='00:00' ? '24:00' : clock(part.to)
          lead.append(el('small','',day ? clock(part.from)+'–'+limit : '至 '+limit))
        }
        if (view.sort==='peak' && part.peak!==null) lead.append(el('small','',numeric(part.peak)+' kW'))
        row.insertCell().textContent = part.covered ? numeric(part.positive) : '—'
        row.insertCell().textContent = part.covered ? numeric(signed ? part.negative : part.positive*hour/part.covered) : '—'
        const frac = row.insertCell()
        frac.className = part.fraction<.95?'warn':'ok'
        frac.textContent = part.covered ? coverage(part.fraction) : '缺测'
      }
      if (!entries.length) {
        const empty = body.insertRow().insertCell()
        empty.colSpan = 4
        empty.textContent = '时段覆盖完整'
      }
    }
    pick.onchange = () => { view.sort = pick.value; draw() }
    draw()
    const group = el('div','eb-times')
    const wrap = el('div','eb-scroll')
    wrap.append(table)
    group.append(heading,wrap)
    root.append(group)
  }

  function draw(view,animate) {
    const {data,point,options,body} = view
    const keys = point ? [deviceKey(point.id)] :
      Object.keys(channels).filter(k=>k!=='incomer' && data.samples.some(s=>Number.isFinite(s?.[k])))
    const key = keys.includes(view.key) ? view.key : keys[0]
    view.key = key
    body.replaceChildren()
    const result = key && summarize(data,key,point,view.hours,view.at)
    if (!result) {
      body.append(el('p','empty','该时段暂无有效功率采样'))
      return
    }
    const {readings,total,start,end,replay,linear} = result
    const [,plus,minus] = channels[key]
    const card = el('div','eb-card')
    card.style.setProperty('--eb-color',colors[key])
    const range = el('div','eb-range')
    range.append(el('span','',stamp(start)+' – '+stamp(end)),
      el('span',total.fraction<.95?'warn':'ok','覆盖 '+coverage(total.fraction)))
    const amounts = el('div','eb-amounts')
    function metric(caption,value,unit) {
      const box = el('div')
      box.append(el('small','',caption),el('b','',numeric(value)),el('span','',value===null?'':unit))
      amounts.append(box)
    }
    const signed = ['batteryKw','gridKw','incomer'].includes(key) || total.negative>0
    metric(plus+'估算',total.covered?total.positive:null,'kWh')
    if (signed) metric(minus+'估算',total.covered?total.negative:null,'kWh')
    else metric('平均功率',total.covered?total.positive*hour/total.covered:null,'kW')
    const peak = readings.reduce((a,b)=>Math.abs(a.value)>=Math.abs(b.value)?a:b)
    const last = readings.at(-1)
    const mode = data.source || options.source
    const source = [mode==='simulation'?'网关上报':mode==='ingest'?'现场采集':'站点历史',
      data.gatewayId || point?.gatewayId || (!point || view.devices.length<=1 ? options.gatewayId : ''),point?.id,replay && '含离线补传'].filter(Boolean)
    const foot = el('div','eb-foot')
    foot.append(el('span','','峰值 '+numeric(peak.value)+' kW · '+stamp(peak.time)),
      el('span','','有效 '+numeric(total.covered/hour)+' h / '+view.hours+' h'),
      el('span','','末次采样 '+stamp(last.time)+' · 北京时间'),
      el('span','',total.covered ? (linear?'梯形积分':'区间起点积分')+' · 缺测不计' : '无连续采样，暂不可估算电量'),
      el('span','',source.join(' · ')))
    if (!point) {
      view.picker.replaceChildren()
      for (const k of keys) view.picker.add(new Option('站点 · '+channels[k][0]+'功率',k))
      view.picker.value = key
      view.picker.disabled = keys.length<2
    }
    card.append(range,amounts)
    body.append(card)
    plot(view,result,card,animate)
    if (['incomer','batteryKw','gridKw'].includes(key) && total.covered) {
      const net = total.positive-total.negative
      const direction = key==='batteryKw' ? net<0?'净充入':'净放出' : key==='gridKw' ? net<0?'净上网':'净购电' : '净电量'
      const stats = el('div','eb-net')
      stats.append(el('span','',direction+' '+numeric(key==='incomer'?net:Math.abs(net))+' kWh'))
      const soc = readings.map(r=>r.soc).filter(Number.isFinite)
      if (soc.length) {
        const low = soc.reduce((min,n)=>Math.min(n,min)), high = soc.reduce((max,n)=>Math.max(n,max))
        stats.append(el('span','','SOC '+numeric(low)+(low===high?'':' – '+numeric(high))+'%'))
      }
      card.append(stats)
    }
    card.append(foot)
    breakdown(view,result,body)
  }

  function status(view) {
    const stale = view.error || (view.options.connected===false ? '采集连接中断' : '')
    view.notice.hidden = !stale
    view.notice.textContent = stale+(stale && view.data ? ' · 上次读取 '+date(view.received,true) : '')
  }
  async function load(view,keep=false) {
    const token = ++view.version
    const {options,hours} = view
    const current = ()=>active===view && view.version===token
    view.requested = Date.now()
    view.error = ''
    view.busy = true
    if (!keep) {
      view.data = null
      view.body.replaceChildren(el('p','empty','正在读取能源历史…'))
    }
    status(view)
    view.controls.forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.hours===hours)))
    let result
    if (!view.point) {
      result = await station.request(options.origin,'energy-history?hours='+hours)
      if (!current()) return
      if (result.status===404 && view.devices.length) {
        view.picker.replaceChildren()
        view.devices.forEach(p=>view.picker.add(new Option(p.device+' · '+p.id,p.id)))
        view.point = view.devices[0]
        view.picker.disabled = view.devices.length===1
        view.body.replaceChildren(el('p','empty','正在读取设备历史…'))
        view.data = null
      }
    }
    const point = view.point
    if (point) result = await station.request(options.origin,'history?point='+encodeURIComponent(point.id)+'&hours='+hours)
    if (!current()) return
    view.busy = false
    if (result.status===401) return options.onUnauthorized()
    const {data} = result
    if (result.status!==200 || !Array.isArray(data?.samples) ||
        (point && (data.point!==point.id || data.unit!=='kW' || (point.gatewayId && data.gatewayId && point.gatewayId!==data.gatewayId)))) {
      view.error = ({403:'无能源历史查看权限',404:'本站未提供能源历史',409:'暂无网关能源历史',200:'能源历史数据不匹配'})[result.status] ||
        '能源历史读取失败'
      if (result.status>0 && result.status<500) view.data = null
      if (!view.data) view.body.replaceChildren()
    } else {
      view.data = data
      view.at = options.timestamp
      view.received = Date.now()
      draw(view,!keep)
    }
    status(view)
  }

  function reset() {
    if (active) active.host.replaceChildren()
    active = null
  }
  function mount(host,options) {
    const devices = options.points.filter(p=>p.unit==='kW' && /^(pv|ess|in)\d+\.p$/.test(p.id))
    const id = JSON.stringify([options.origin,options.epoch,options.gatewayId,
      devices.map(p=>[p.id,p.device,p.gatewayId])])
    if (active && (active.host!==host || active.id!==id || options.sample)) reset()
    if (options.sample) { host.textContent = '离线样例不提供能源历史'; return }
    if (active) {
      const force = active.options.refresh!==options.refresh
      active.options = options
      status(active)
      if (!active.busy && (force || (!options.manual && Date.now()-active.requested>=60000))) load(active,true)
      return
    }
    const picker = el('select')
    picker.setAttribute('aria-label','能源通道')
    picker.add(new Option('站点功率',''))
    picker.disabled = true
    const toolbar = el('div','eb-tools')
    const times = el('div','eb-period')
    toolbar.append(picker,times)
    const body = el('div','eb-body')
    const notice = el('p','eb-notice warn')
    notice.setAttribute('role','status')
    const view = active = {host,id,options,body,notice,picker,devices,hours:24,version:0,sort:'time'}
    view.controls = [24,168].map(hours=>{
      const b = button('',hours===24?'近 24 小时':'近 7 天',()=>{
        if (view.hours===hours) return
        view.hours = hours
        load(view)
      })
      b.dataset.hours = hours
      times.append(b)
      return b
    })
    picker.onchange = ()=>{
      if (view.point) {
        view.point = devices.find(p=>p.id===picker.value)
        load(view)
      } else if (view.data) {
        view.key = picker.value
        draw(view,true)
      }
    }
    host.replaceChildren(toolbar,notice,body)
    load(view)
  }
  return {mount,reset}
})()
