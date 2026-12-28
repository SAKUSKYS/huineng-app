'use strict'

// UTC+8. PV follows solarPlant and solarDiagnosis (piecewise linear, matched
// coverage). Storage power applies to the following interval, per storageOperations.
window.renewableDesk = (() => {
  const hour = 3600000, day = 24*hour, step = 300000
  const units = {p:'kW',pdc:'kW',irr:'W/m²',soc:'%',soh:'%',tmin:'℃',tmax:'℃',vmin:'V',vmax:'V'}
  const keys = pv=>pv?['p','pdc','irr']:['p','soc','soh','tmin','tmax','vmin','vmax']
  const ms = t=>Number.isSafeInteger(t) && t>0 && t<8.64e15-day
  const stamp = t=>ms(t)?new Date(t+8*hour).toISOString().slice(5,16).replace('T',' '):'—'
  const clock = t=>stamp(t).slice(-5)
  const fmt = (n,p=2)=>Number.isFinite(n)?String(+n.toFixed(p)):'—'
  const pct = n=>!Number.isFinite(n)?'—':n>.999 && n<1?'>99.9%':Math.floor(1000*n)/10+'%'
  const pos = n=>Number.isFinite(n) && n>0?n:null
  let active

  function directory(points) {
    const bindings = frame().site?.bindings || []
    const result = []
    for (const point of points) {
      if (point.unit!=='kW' || !/^(?:pv|ess)\d+\.p$/.test(point.id) || point.id.length>64) continue
      const id = point.id.split('.')[0], pv = id.startsWith('pv')
      const binding = bindings.find(b=>b.deviceId===id)
      const link = channelFor(point,gateway())
      const gatewayId = point.gatewayId || binding?.gatewayId || link.gatewayId
      const available = keys(pv).filter(k=>points.some(p=>p.id===id+'.'+k && p.unit===units[k] && (!p.gatewayId || p.gatewayId===gatewayId)))
      result.push({id,pv,gatewayId,available,name:point.device || id,mode:link.mode || frame().source,
        dc:pos(binding?.dcKwp),ac:pos(binding?.ratedKw)})
    }
    return result
  }
  function valid(data,d,k) {
    return data?.point===d.id+'.'+k && data.unit===units[k] && data.source===d.mode && data.transport==='push' &&
      data.stepMs===step && (!data.gatewayId || data.gatewayId===d.gatewayId) && Array.isArray(data.samples) &&
      data.samples.every((r,i)=>ms(r?.time) && (!i || r.time>data.samples[i-1].time))
  }
  function segments(rows=[],positive=false) {
    const out = []
    for (let i=1;i<rows.length;i++) {
      const a = rows[i-1], b = rows[i]
      if (b.breakBefore || b.gapBefore || b.time-a.time>step ||
          !Number.isFinite(a.value) || !Number.isFinite(b.value) || positive && Math.min(a.value,b.value)<0) continue
      out.push({a:a.time,b:b.time,x:a.value,y:b.value,replay:a.backfilled || b.backfilled})
    }
    return out
  }
  // Integrate only intersections; never compare arrays by sample index.
  function common(lines,from,to) {
    const sums = lines.map(()=>0), indices = lines.map(()=>0)
    let covered = 0, replay = false
    while (true) {
      const spans = lines.map((line,i)=>line[indices[i]])
      if (spans.some(s=>!s)) break
      const a = Math.max(from,...spans.map(s=>s.a))
      const edge = Math.min(...spans.map(s=>s.b)), b = Math.min(to,edge)
      if (b>a) {
        covered += b-a
        for (const [i,s] of spans.entries()) {
          const mean = s.x+(s.y-s.x)*((a-s.a)+(b-s.a))/(2*(s.b-s.a))
          sums[i] += mean*(b-a)/hour
          if (s.replay) replay=true
        }
      }
      if (edge>=to) break
      spans.forEach((s,i)=>{if (s.b===edge) indices[i]++})
    }
    return {covered,replay,energy:covered?sums:sums.map(()=>null)}
  }
  function solar(d,history,windows,threshold) {
    const power = segments(history.p,true), sun = segments(history.irr,true), dc = segments(history.pdc,true)
    const rate = threshold && d.dc ? d.dc*threshold/100000 : null
    const reference = rate?sun.map(s=>({...s,x:Math.min(d.ac||Infinity,s.x*rate),y:Math.min(d.ac||Infinity,s.y*rate)})):[]
    return windows.map(({from,to})=>{
      const ac = common([power],from,to), radiation = common([sun],from,to)
      const matched = common([power,sun],from,to), pair = common([power,dc],from,to)
      const [kw,incident] = matched.energy
      const expected = incident>0 && rate?common([power,reference],from,to).energy[1]:null
      const production = ac.energy[0]
      return {from,to,production,expected,covered:ac.covered,common:matched.covered,converted:pair.covered,
        replay:ac.replay || radiation.replay || pair.replay,
        irradiation:radiation.covered?radiation.energy[0]/1000:null,
        specific:production!=null && d.dc?production/d.dc:null,
        pr:incident>0 && d.dc?kw*100000/incident/d.dc:null,
        efficiency:pair.energy[1]>0?pair.energy[0]*100/pair.energy[1]:null,
        gap:expected!=null?Math.max(0,expected-kw):null}
    })
  }
  function peers(devices,histories,from,to) {
    const lines = devices.map(d=>[segments(histories[d.id]?.p,true),segments(histories[d.id]?.irr,true)])
    const both = common(lines.flat(),from,to)
    const matched = both.covered?both:common(lines.map(row=>row[0]),from,to)
    const rows = devices.map((d,i)=>{
      const kwh = matched.energy[both.covered?2*i:i], sun = both.energy[2*i+1]
      const specific = d.dc && kwh!=null?kwh/d.dc:null
      return {d,kwh,specific,pr:specific!=null && sun>0?specific*100000/sun:null}
    })
    const sorted = rows.map(r=>r.pr).filter(Number.isFinite).sort((a,b)=>a-b), n = sorted.length
    return {rows,covered:matched.covered,median:n<2?null:(sorted[Math.floor(n/2)]+sorted[Math.floor((n-1)/2)])/2}
  }
  function spread(low=[],high=[],factor) {
    const a = new Map(low.map(s=>[s.time,s])), b = new Map(high.map(s=>[s.time,s]))
    return [...new Set([...a.keys(),...b.keys()])].sort((x,y)=>x-y).map(time=>{
      const x = a.get(time), y = b.get(time)
      const paired = Number.isFinite(x?.value) && Number.isFinite(y?.value)
      const invalid = paired?x.value>y.value:Number.isFinite(x?.value) || Number.isFinite(y?.value)
      return {time,invalid,value:paired && !invalid?+((y.value-x.value)*factor).toFixed(6):null,
        breakBefore:x?.breakBefore || y?.breakBefore || x?.gapBefore || y?.gapBefore,backfilled:x?.backfilled || y?.backfilled}
    })
  }
  function battery(h,windows,threshold) {
    const power = segments(h.p), temp = spread(h.tmin,h.tmax,1), voltage = spread(h.vmin,h.vmax,1000)
    const thermal = segments(temp)
    const percent = rows=>(rows||[]).filter(r=>Number.isFinite(r.value) && r.value>=0 && r.value<=100)
    const soc = percent(h.soc), soh = percent(h.soh)
    return windows.map(({from,to})=>{
      let covered=0,charge=0,discharge=0,charging=0,discharging=0,over=0,observed=0,replay=false
      for (const p of power) {
        const span = Math.min(p.b,to)-Math.max(p.a,from)
        if (span<=0) continue
        covered+=span
        if (p.replay) replay=true
        if (p.x>0) { discharge+=p.x*span/hour; discharging+=span }
        if (p.x<0) { charge-=p.x*span/hour; charging+=span }
      }
      for (const p of thermal) {
        if (p.a<from || p.b>to) continue
        observed+=p.b-p.a
        if (threshold!=null && Math.min(p.x,p.y)>threshold) over+=p.b-p.a
      }
      const within = r=>r.time>=from && r.time<=to
      const levels = soc.filter(within), health = soh.filter(within)
      const t = temp.filter(within), u = voltage.filter(within)
      const peak = rows=>rows.reduce((best,r)=>r.value!=null && (!best || r.value>best.value)?r:best,null)
      return {from,to,covered,charge:covered?charge:null,discharge:covered?discharge:null,charging,discharging,
        observed,over,low:levels.length?Math.min(...levels.map(r=>r.value)):null,
        high:levels.length?Math.max(...levels.map(r=>r.value)):null,soc:levels.at(-1),soh:health.at(-1),
        temperature:peak(t),voltage:peak(u),invalid:[...t,...u].filter(r=>r.invalid).length,
        replay:replay || [levels,health,t,u].some(rows=>rows.some(r=>r.backfilled))}
    })
  }

  const hours = t=>fmt(t/hour,2)
  const rate = r=>pct(r.covered/(r.to-r.from))
  const note = text=>el('small','rd-note',text)
  function row(cls,...children) {
    const r = el('div','rd-'+cls)
    r.append(...children)
    return r
  }
  function choice(cls,title,selected,action) {
    const item = button('rd-'+cls,title,action)
    item.setAttribute('aria-pressed',String(selected))
    return item
  }
  function cells(...values) {
    return values.map(t=>el('span','',t))
  }
  function stats(values) {
    return row('stats',...values.map(([label,value,unit])=>
      row('stat',el('small','',label),el('b','',value),el('small','',value==='—'?'':unit))))
  }
  function metrics(pv,r) {
    return stats(pv?[['发电估算',fmt(r.production),'kWh'],['等效时数',fmt(r.specific),'h'],
      ['性能比 PR',fmt(r.pr,1),'%'],['转换效率',fmt(r.efficiency,1),'%']]:
      [['充电估算',fmt(r.charge),'kWh'],['放电估算',fmt(r.discharge),'kWh'],
        ['最低 SOC',fmt(r.low,1),'%'],['最高 SOC',fmt(r.high,1),'%']])
  }
  function table(v,rows,page) {
    const pv = v.d.pv, daily = v.days===7
    const labels = pv?['发电','PR','效率']:['充电','放电','SOC']
    const list = row('table',row('head',...cells('起始',...labels,'覆盖')))
    const size=daily?7:6, total=Math.ceil(rows.length/size)
    for (const [i,r] of [...rows.entries()].reverse().slice(page*size,(page+1)*size)) {
      const line = choice('item','',v.index===i,()=>{
        focus(v,i)
        v.detail.scrollIntoView({block:'center'})
      })
      line.dataset.index=String(i)
      const readings = pv?[fmt(r.production,1),fmt(r.pr,1),fmt(r.efficiency,1)]:
        [fmt(r.charge,1),fmt(r.discharge,1),fmt(r.soc?.value,1)]
      line.append(...cells(daily?stamp(r.from).slice(0,5):clock(r.from),...readings,rate(r)))
      if (r.replay) line.firstChild.append(el('sup','warn','补'))
      list.append(line)
    }
    if (total>1) {
      const move=dir=>{
        const b=button('link',dir===1?'下一页':'上一页',()=>table(v,rows,page+dir))
        b.disabled=page+dir<0 || page+dir>=total
        return b
      }
      list.append(row('range',move(-1),el('small','',page+1+' / '+total),move(1)))
    }
    v.table.replaceChildren(list)
    v.page=page
  }
  function plot(v,rows) {
    const pv = v.d.pv
    const labels = pv?['发电','目标']:['充电','放电']
    const series = rows.map(r=>pv?[r.production,r.expected]:[r.charge,r.discharge])
    const max = Math.max(...series.flat(),0)
    const chart = row('plot')
    for (const [i,r] of rows.entries()) {
      const bar = choice('bar','',v.index===i,()=>focus(v,i))
      bar.setAttribute('aria-label',stamp(r.from)+' '+labels[0]+' '+fmt(series[i][0])+' kWh，覆盖 '+rate(r))
      for (const [k,n] of series[i].entries()) {
        if (n==null) continue
        const fill = el('i',k?'rd-b':'rd-a')
        fill.style.height = max?n/max*100+'%':'0'
        bar.append(fill)
      }
      if (!r.covered) bar.classList.add('rd-missing')
      chart.append(bar)
    }
    const head = row('legend',el('strong','','电量 · kWh'),el('span','',labels[0]))
    if (!pv || series.some(s=>s[1]!=null)) head.append(el('span','',labels[1]))
    head.append(el('small','','峰值 '+(rows.some(r=>r.covered)?fmt(max):'—')))
    return row('figure',head,chart,row('axis',...cells(...[0,Math.floor(rows.length/2),rows.length-1].map(i=>
      v.days===7?stamp(rows[i].from).slice(0,5):clock(rows[i].from)))))
  }
  function focus(v,index) {
    v.index=index
    const r = v.rows[index]
    for (const [i,item] of v.main.querySelectorAll('.rd-bar').entries()) item.setAttribute('aria-pressed',String(index===i))
    const page=Math.floor((v.rows.length-index-1)/(v.days===7?7:6))
    if (v.page!==page) table(v,v.rows,page)
    for (const item of v.table.querySelectorAll('.rd-item')) item.setAttribute('aria-pressed',String(index===Number(item.dataset.index)))
    const move = dir=>{
      const b=button('rd-arrow',dir===1?'›':'‹',()=>focus(v,index+dir))
      b.disabled=!v.rows[index+dir]
      b.setAttribute('aria-label',dir===1?'下一时段':'上一时段')
      return b
    }
    const heading = row('range',move(-1),el('strong','',stamp(r.from)+' – '+(v.days===7?stamp(r.to):clock(r.to))),move(1))
    const detail = row('slice',heading,metrics(v.d.pv,r),
      note('功率覆盖 '+rate(r)+(r.replay?' · 含补传':'')+(!r.covered?' · 无连续功率采样':'')))
    if (v.d.pv) detail.append(pair('辐照量 · kWh/m²',fmt(r.irradiation)),pair('功率与辐照共同覆盖',pct(r.common/(r.to-r.from))))
    else detail.append(pair('最大温差 · ℃',peak(r.temperature)),pair('最大压差 · mV',peak(r.voltage)))
    v.detail.replaceChildren(detail)
  }
  const peak = p=>p?stamp(p.time)+'　'+fmt(p.value,1):'—'
  const pair = (name,value)=>row('pair',el('small','',name),el('span','',value))
  function diagnose(v,r) {
    const d=v.d, pv=d.pv
    const panel=row('panel',el('strong','',pv?'发电诊断':'电芯一致性'))
    if (pv) {
      panel.append(pair('直流装机 · kWp',fmt(d.dc)),pair('累计辐照 · kWh/m²',fmt(r.irradiation)),
        pair('功率与辐照共同覆盖',pct(r.common/(r.to-r.from))),
        pair('交直流共同覆盖',pct(r.converted/(r.to-r.from))))
      if (!d.dc) { panel.append(note('未配置装机容量，无法核算 PR 与目标电量')); return panel }
    } else {
      panel.append(pair('最大温差 · ℃',peak(r.temperature)),pair('最大压差 · mV',peak(r.voltage)),
        pair('最近 SOH · %',peak(r.soh)),pair('温差有效时长 · h',hours(r.observed)))
      if (r.invalid) panel.append(note('排除未配对或极值倒置记录 '+r.invalid+' 条'))
    }
    const name = pv?'目标 PR · %':'温差参考 · ℃'
    const input=el('input')
    input.inputMode='decimal'
    input.setAttribute('aria-label',name)
    input.placeholder='未设'
    input.value=v.limit??''
    const error=el('small','warn')
    const commit=()=>{
      const s=input.value.trim()
      if (s && (!/^\d+(\.\d{1,2})?$/.test(s) || +s<=0 || +s>100)) {
        error.textContent='请输入大于 0 且不超过 100 的数值'
        return
      }
      v.limit=s?+s:null
      draw(v)
    }
    input.onkeydown=e=>{ if(e.key==='Enter') commit() }
    panel.append(row('limit',el('small','',name),input,button('link','应用',commit)),error)
    if (v.limit && pv) panel.append(pair('同段目标 · kWh',fmt(r.expected)),pair('发电缺口 · kWh',fmt(r.gap)))
    if (v.limit && !pv) panel.append(pair('连续超参考值 · h',r.observed?hours(r.over):'—'))
    return panel
  }
  function compare(v,r) {
    const box=row('panel',el('strong','',v.d.pv?'逆变器对标':'充放电统计'))
    if (!v.d.pv) {
      box.append(pair('充电时长 · h',r.covered?hours(r.charging):'—'),pair('放电时长 · h',r.covered?hours(r.discharging):'—'),
        pair('空闲时长 · h',r.covered?hours(r.covered-r.charging-r.discharging):'—'),
        pair('净放电量 · kWh',r.covered?fmt(r.discharge-r.charge):'—'),pair('最近 SOC · %',peak(r.soc)))
      return box
    }
    const devices=v.devices.filter(d=>d.pv)
    const match=peers(devices,v.data,r.from,r.to)
    box.append(note('共同覆盖 '+pct(match.covered/(r.to-r.from))+' · PR 中位数 '+fmt(match.median,1)+(match.median==null?'':'%')),
      row('peer',...cells('设备','kWh','时数','PR %')))
    for (const {d,kwh,specific,pr} of match.rows) {
      const item=choice('peer','',d===v.d,()=>switchDevice(v,d))
      item.append(...cells(d.name,fmt(kwh,1),fmt(specific),fmt(pr,1)))
      box.append(item)
    }
    if (!match.covered) box.append(note('无共同功率时段'))
    return box
  }
  function draw(v) {
    const d=v.d, h=v.data?.[d.id]
    status(v)
    v.main.replaceChildren()
    if (!h || !v.end) {
      v.main.append(el('p','empty',v.busy?'正在读取测点历史…':v.error||'暂无测点历史'))
      return
    }
    const to=v.end,from=to-v.days*day,span=v.days===7?day:hour
    const windows=[{from,to}]
    for (let t=from;t<to;t+=span) windows.push({from:t,to:t+span})
    const [r,...rows]=d.pv?solar(d,h,windows,v.limit):battery(h,windows,v.limit)
    v.rows=rows
    const top=row('overview',metrics(d.pv,r),
      note('功率覆盖 '+rate(r)+' · '+stamp(from)+' – '+stamp(to)+(r.replay?' · 含补传':'')))
    if (!r.covered) top.append(note('无连续功率采样，电量不可估算'))
    const figure=plot(v,rows)
    v.detail=row('detail')
    const section=row('panel',figure,v.detail)
    const links=row('links')
    for (const k of d.available) {
      const id=d.id+'.'+k, p=v.points.find(p=>p.id===id)
      links.append(button('link',p?.name||id,()=>v.openPoint(id)))
    }
    const extra=el('details','rd-method')
    extra.append(el('summary','','统计口径'),
      note('北京时间 · 滚动时段 · 5 分钟历史 · 相邻有效样本间隔超过 5 分钟或断点不计，缺测不补零。'),
      note(d.pv?'非负功率线性积分。PR 按共同覆盖的发电量、辐照量和直流装机计算，转换效率按交直流同段电量计算。目标按参考 PR 和辐照量估算，有额定交流功率时限幅。':'放电为正、充电为负，按前值累计。温压差取同时刻极值之差，超参考值时长仅累计两端均超出的连续段。'),
      note('参考值仅用于本页测算。'))
    const secondary=row('aside',compare(v,r),diagnose(v,r),row('panel',el('strong','','关联测点'),links,extra))
    v.table=row('entries')
    v.page=null
    const list=row('panel',el('strong','',v.days===7?'逐日明细':'逐时明细'),note('电量 kWh · 比率 % · 北京时间'),v.table)
    v.main.append(top,row('grid',section,secondary,list))
    const last = rows.findLastIndex(x=>x.covered)
    focus(v,v.index??(last<0?rows.length-1:last))
    revealChart(figure.querySelector('.rd-plot'))
  }

  function status(v) {
    const link=channelFor(v.points.find(p=>p.id===v.d.id+'.p'),gateway())
    v.info.replaceChildren(el('span','',[v.d.mode==='ingest'?'现场采集':'网关上报',v.d.gatewayId,
      v.received?'接收 '+stamp(v.received):'',v.busy?'读取中':''].filter(Boolean).join(' · ')))
    const stale = !v.connected || link.connected===false?'连接中断':v.timestamp-v.end>step*2?'历史待更新':''
    if (v.data && (v.error||stale)) v.info.append(el('span','warn',(v.error||stale)+' · 上次结果已失效'))
    if (v.partial) v.info.append(el('span','warn',v.partial))
  }
  function switchDevice(v,d) {
    if (!d || v.d===d) return
    v.d=d
    v.select.value=d.id
    v.limit=null
    if (d.pv && v.data?.[d.id]) draw(v)
    else {
      v.data=v.end=v.received=v.partial=null
      load(v)
    }
  }
  async function load(v) {
    const seq=++v.seq, current=()=>active===v && v.seq===seq
    v.busy=v.reload.disabled=true
    v.error=''
    if (!v.data) draw(v)
    else status(v)
    const devices=v.d.pv?v.devices.filter(d=>d.pv):[v.d]
    const data=Object.fromEntries(devices.map(d=>[d.id,{}]))
    const queue=devices.flatMap(d=>d.available.map(k=>({d,k})))
    let denied=0, network=0, invalid=false
    const errors=[], times=[]
    async function worker() {
      while (current() && !denied && queue.length) {
        const {d,k}=queue.shift(), id=d.id+'.'+k
        const response=await station.request(v.origin,'history?point='+id+'&hours=168&resolution=5m').catch(()=>({status:0}))
        if (!current()) return
        if (response.status===401 || response.status===403) { denied=response.status; return }
        if (response.status!==200 || !valid(response.data,d,k)) {
          if (!response.status || response.status>=500) network++
          else invalid=true
          errors.push(id)
          continue
        }
        const samples=response.data.samples
        data[d.id][k]=samples
        if (k==='p' && samples.length) times.push(samples.at(-1).time)
      }
    }
    await Promise.all([worker(),worker(),worker()])
    if (!current()) return
    v.busy=v.reload.disabled=false
    if (denied===401) { reset(); v.onUnauthorized(); return }
    if (denied) {
      v.data=v.end=v.received=v.partial=null
      v.error='无权查看测点历史'
    } else if (network && !invalid && v.data && !data[v.d.id].p) {
      v.error='历史读取失败'
    } else {
      v.data=data
      v.end=times.length?Math.min(...times):v.timestamp
      v.received=Date.now()
      v.partial=errors.length?'历史不可用 · '+errors.join('、'):''
    }
    draw(v)
  }
  function reset() {
    active?.desk.remove()
    active=null
  }
  function update({connected,timestamp}) {
    if (!active?.d) return
    active.connected=connected!==false
    if (ms(timestamp)) active.timestamp=timestamp
    status(active)
  }
  function mount(root,opts) {
    reset()
    const devices=directory(opts.points)
    const v=active={...opts,devices,d:devices[0],main:row('main'),desk:row('desk'),days:1,
      info:el('small','rd-info'),select:el('select'),reload:button('link','刷新',()=>load(v)),seq:0}
    root.replaceChildren(v.desk)
    if (!v.d) { v.desk.append(el('p','empty','暂无光伏或储能功率测点')); return }
    v.select.setAttribute('aria-label','分析设备')
    for (const d of devices) v.select.append(new Option(d.name,d.id))
    v.select.onchange=()=>switchDevice(v,devices.find(d=>d.id===v.select.value))
    const range=row('tabs')
    for (const days of [1,7]) range.append(choice('tab',days===1?'24 小时':'7 天',days===1,()=>{
      if (days===v.days) return
      v.days=days
      v.index=null
      for (const [i,b] of [...range.children].entries()) b.setAttribute('aria-pressed',String((i===0)===(days===1)))
      draw(v)
    }))
    v.desk.append(row('tools',v.select,range,v.reload),v.info,v.main)
    return load(v)
  }
  return {mount,reset,update}
})()
