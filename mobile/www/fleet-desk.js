'use strict'

// One summary from the parent station. No child hosts or credentials are used.
window.fleetDesk=(()=>{
  let active
  const fmt=(x,d=2)=>Number.isFinite(x)?x.toLocaleString('zh-CN',{maximumFractionDigits:d}):'—'
  const time=t=>window.HuinengEnergy.calendar.siteDateTime(t)
  const clock=t=>time(t).slice(-5)
  const day=t=>time(t).slice(5,10).replace('-','/')
  const status={online:'在线',offline:'离线',protected:'受限',unknown:'待核实'}
  const box=(cls,...nodes)=>{
    const n=el('div','fd-'+cls)
    n.append(...nodes)
    return n
  }
  const label=s=>el('small','',s)
  const heading=(s,sub)=>box('heading',el('h3','',s),label(sub))
  const metric=(name,value,unit)=>box('metric',label(name),el('strong','',value),label(unit))
  const api=()=>window.HuinengEnergy.enterprise
  const step=900000
  function check(data) {
    const ids=new Set()
    if (!Number.isSafeInteger(data?.timestamp)||data.timestamp<=0||data.timestamp>=8e15||
        !Array.isArray(data.sites)||data.sites.length>300) return false
    const latest=Math.floor(data.timestamp/step)*step
    for (const s of data.sites) {
      if (!s || typeof s.id!=='string'||!s.id||ids.has(s.id)||typeof s.name!=='string'||
          !['solar','storage','distribution'].includes(s.profile)||!Object.hasOwn(status,s.status)) return false
      ids.add(s.id)
      if (s.status!=='online') continue
      if (!Number.isSafeInteger(s.updatedAt)||s.updatedAt<=0||s.updatedAt>data.timestamp+60000||
          !Array.isArray(s.trend)||s.trend.length>672) return false
      let prev=latest-672*step
      for (const p of s.trend) {
        if (!p||!Number.isSafeInteger(p.time)||p.time<=prev||p.time%step||p.time>latest||
            !(p.powerKw===null||Number.isFinite(p.powerKw))) return false
        prev=p.time
      }
    }
    return true
  }
  function picker(name,items,value,change) {
    const node=el('select')
    node.setAttribute('aria-label',name)
    for(const [v,text] of items) node.add(new Option(text,v))
    node.value=value
    node.onchange=()=>change(node.value)
    return node
  }
  function note(v) {
    const data=v.data
    const info=data?[data.sites.filter(s=>s.status==='online').length+' / '+data.sites.length+' 站在线',
      '汇总 '+time(data.timestamp).slice(5),'接收 '+time(v.received).slice(5)]:[]
    const warning=v.error || (!v.online?'站点离线':v.busy?'更新中':'')
    v.caption.classList.toggle('warn',!!v.error||!v.online)
    v.caption.textContent=[warning && (v.error||!v.online) && data?warning+' · 上次结果已失效':warning,...info].filter(Boolean).join('　')
    v.reload.disabled=v.busy
  }
  async function load(v) {
    if (v.busy) return
    v.busy=true
    note(v)
    const {status:code,data}=await station.request(v.opts.origin,'enterprise-operations')
    if (v!==active) return
    v.busy=false
    if (code===401) return v.opts.onUnauthorized()
    if (code===200 && check(data)) {
      v.data=data
      v.received=Date.now()
      v.error=''
    } else {
      v.error=code===403?'需要综合站本机管理员授权':code===404?'本站未开放多站经营':
        code===200?'汇总数据校验失败':'汇总读取失败'
      if (code>=400 && code<500 || code===200) v.data=null
    }
    note(v)
    draw(v)
  }
  function draw(v) {
    const {body,data}=v
    body.replaceChildren()
    if (!data?.sites.length) {
      body.append(el('p','empty',v.error || '尚无授权子站'))
      return
    }
    const {channels,analyseSites,analysisDays,modes,rankRows}=api()
    const days=analysisDays(data)
    const picked=v.span===0?days.slice(-2,-1):days.slice(-v.span)
    const rows=analyseSites(data,picked,v.start,v.end,v.pricing)
    const available=Object.keys(channels).filter(key=>rows.some(row=>row.channel===key))
    if (!available.includes(v.key)) v.key=available[0]
    const subset=rows.filter(row=>row.channel===v.key)
    const list=rankRows(subset,v.mode,true)
    const focus=list.find(item=>item.row.key===v.selected)?.row || list[0]?.row
    if (!focus) return body.append(el('p','empty','当前时段暂无数据'))
    v.selected=focus.key
    const filters=box('filters')
    for (const key of available) {
      const b=button('',channels[key].label,()=>{v.key=key;v.selected='';v.date=0;draw(v)})
      b.setAttribute('aria-pressed',String(key===v.key))
      filters.append(b)
    }
    const mode=picker('排行指标',Object.entries(modes).map(([key,a])=>[key,a.name]),v.mode,key=>{v.mode=key;draw(v)})
    const complete=subset.filter(r=>r.complete)
    const head=heading('站点对比',complete.length+' / '+list.length+' 站完整')
    const left=box('list',head,mode)
    const top=Math.max(0,...subset.map(r=>r[v.mode]??0))
    for (const {row,rank} of list) {
      const s=row.site, online=s.status==='online'
      const b=button('fd-site','',()=>{
        v.selected=row.key
        v.date=0
        draw(v)
        if (v.body.clientWidth<760) v.body.querySelector('.fd-detail')?.scrollIntoView({block:'start'})
      })
      b.setAttribute('aria-pressed',String(row===focus))
      const bar=box('bar',el('i'))
      bar.firstChild.style.width=(top>0?Math.max(0,100*row[v.mode]/top):0)+'%'
      const value=online && row.valid?fmt(row[v.mode])+' '+modes[v.mode].unit:online?'暂无数据':status[s.status]
      b.append(box('row',el('b','',s.name||s.id),el('strong','',value)),bar,
        box('row',label(online?'有效 '+row.valid+' / '+row.slots.length:'未参与'),label(rank?'第 '+rank+' 名':'未排名')))
      left.append(b)
    }
    left.append(label('仅完整时段参与同类排名'))
    const panel=box('detail')
    body.append(filters,box('grid',left,panel))
    const site=focus.site
    const channel=channels[v.key]
    panel.append(heading(site.name || site.id,site.status==='online'?'子站更新 '+time(site.updatedAt).slice(5):status[site.status]))
    if (site.status!=='online') {
      panel.append(el('p','empty',site.status==='protected'?'子站未开放数据':'未收到有效子站数据'))
      return
    }
    const summary=box('metrics',
      metric(channel.amount,fmt(focus.energy),'kWh'),
      metric(channel.money+'试算',fmt(focus.cost),'元'),
      metric('峰值功率',fmt(focus.peak),'kW'),
      metric('有效时段',focus.valid+' / '+focus.slots.length,'每 15 分钟'))
    panel.append(summary)
    const dates=box('dates')
    const details=box('day')
    const peak=Math.max(0,...focus.daily.map(d=>d.energy||0))
    function select(which) {
      v.date=which.day
      Array.from(dates.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(focus.daily[i]===which)))
      drawDay(details,which)
    }
    for (const d of focus.daily) {
      const b=button('', '',()=>select(d))
      const track=box('track',el('i'))
      track.firstChild.style.height=(peak>0?Math.max(0,d.energy/peak*100):0)+'%'
      b.append(label(day(d.day)),track,el('b','',d.valid?fmt(d.energy,1):'—'))
      b.setAttribute('aria-label',day(d.day)+' '+(d.valid?fmt(d.energy)+' kWh':'缺测'))
      dates.append(b)
    }
    if (focus.daily.length>1) panel.append(heading('逐日电量','kWh · 北京时间'),dates)
    panel.append(details)
    select(focus.daily.find(d=>d.day===v.date)||[...focus.daily].reverse().find(d=>d.valid)||focus.daily.at(-1))
  }
  function drawDay(root,d) {
    root.replaceChildren(heading(day(d.day)+' · 15 分钟功率',d.valid+' / '+d.slots.length+' 有效'))
    if (!d.slots.length) return root.append(el('p','empty','暂无已结束时段'))
    const plot=box('plot')
    const high=Math.max(1,...d.slots.map(s=>s.power??0))
    const low=Math.min(0,...d.slots.map(s=>s.power??0))
    for (const s of d.slots) {
      const bar=el('i')
      bar.dataset.kind=s.power==null?'缺':s.kind
      bar.style.height=s.power==null?'3px':Math.max(1,Math.abs(s.power)*100/(high-low))+'%'
      bar.style.bottom=100*(-low+Math.min(0,s.power||0))/(high-low)+'%'
      plot.append(bar)
    }
    const cursor=el('input')
    cursor.type='range'
    cursor.min=0
    cursor.max=d.slots.length-1
    cursor.setAttribute('aria-label','查看时段功率')
    const readout=box('readout')
    cursor.oninput=()=>{
      const i=+cursor.value, s=d.slots[i]
      Array.from(plot.children).forEach((bar,j)=>bar.classList.toggle('current',j===i))
      const tip=clock(s.time)+'–'+clock(s.time+step)+' · '+s.kind
      const values=s.power==null?'缺测':fmt(s.power)+' kW　'+fmt(s.cost)+' 元'
      readout.replaceChildren(label(tip),el('strong','',values))
      cursor.setAttribute('aria-valuetext',tip+' '+values)
    }
    cursor.value=Math.max(0,d.slots.findIndex(s=>s.time===d.peakAt))
    cursor.oninput()
    root.append(plot,box('row',label(clock(d.slots[0].time)),label('峰值 '+fmt(d.peak)+' kW'),
      label(clock(d.slots.at(-1).time+step)==='00:00'?'24:00':clock(d.slots.at(-1).time+step))),cursor,readout,box('bands',label('时段'),label('有效 / 总数'),label('电量 kWh'),label('金额 元')))
    for(const b of api().splitBands(d)) root.append(box('bands',el('b','',b.kind),
      label(b.valid+' / '+b.slots.length),el('span','',fmt(b.energy)),el('span','',fmt(b.cost))))
  }
  function mount(root,opts) {
    const v=active={opts,body:box('body'),caption:label(''),start:0,end:24,span:7,mode:'energy',key:'',online:opts.stationOnline,
      pricing:api().examplePricing(),reload:button('','刷新',()=>load(v))}
    const period=picker('经营周期',[[7,'近 7 个自然日'],[1,'今日'],[0,'昨日']],7,value=>{v.span=+value;v.date=0;draw(v)})
    const hours=Array.from({length:25},(_,i)=>[i,String(i).padStart(2,'0')+':00'])
    const from=picker('起始时间',hours.slice(0,-1),0,value=>{
      v.start=+value
      if (v.end<=v.start) until.value=v.end=v.start+1
      draw(v)
    })
    const until=picker('结束时间',hours.slice(1),24,value=>{
      v.end=+value
      if (v.start>=v.end) from.value=v.start=v.end-1
      draw(v)
    })
    const plan=el('details','fd-plan')
    const name=el('summary','','试算电价 · 默认分时价')
    const editor=box('editor')
    const reset=button('','恢复默认',()=>{v.pricing=api().examplePricing();edit();draw(v)})
    const message=el('small','warn')
    const apply=button('','应用试算',()=>{
      const pricing=api().examplePricing()
      for (const field of editor.querySelectorAll('input')) {
        if (!/^\d{1,4}(\.\d{1,6})?$/.test(field.value.trim())) {
          message.textContent='请输入非负单价，最多 6 位小数'
          field.focus()
          return
        }
        pricing.rates[field.dataset.key][field.dataset.kind]=Number(field.value)
      }
      const err=api().checkPricing(pricing)
      if (err) { message.textContent=err;return }
      v.pricing=pricing
      name.textContent='试算电价 · 本次自定'
      plan.open=false
      message.textContent=''
      draw(v)
    })
    function edit() {
      message.textContent=''
      name.textContent='试算电价 · 默认分时价'
      editor.replaceChildren(label('元/kWh'),...['峰','平','谷'].map(label))
      for (const [key,entry] of Object.entries(api().channels)) {
        editor.append(label(entry.label))
        for (const [kind,value] of Object.entries(v.pricing.rates[key])) {
          const input=el('input')
          input.value=value
          input.inputMode='decimal'
          input.dataset.key=key
          input.dataset.kind=kind
          input.setAttribute('aria-label',entry.label+kind+'单价')
          editor.append(input)
        }
      }
    }
    edit()
    const schedule=v.pricing.bands.map(b=>b.kind+' '+b.start+'–'+b.end).join('　')
    plan.append(name,editor,label(schedule),box('row',message,reset,apply))
    root.append(box('workspace',box('tools',period,from,until,v.reload),v.caption,plan,v.body))
    load(v)
  }
  function update(info) {
    if (active && active.online!==info.stationOnline) {
      active.online=info.stationOnline
      note(active)
    }
  }
  return {mount,update,reset(){active=null}}
})()
