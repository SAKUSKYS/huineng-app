'use strict'

// Account prices and meter samples form one snapshot. Never mix a failed
// price read with a different plan or a new meter reading.
window.tariffDesk = (() => {
  let active
  const colors = {'尖峰':'#ff9083',峰:'#ffbf78',平:'#72b6ff',谷:'#56d6c4',深谷:'#a29df9',单一:'#8aa6c5'}
  const number = (n,d=2)=>Number.isFinite(n)?n.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}):'—'
  const stamp = t=>window.HuinengEnergy.calendar.siteDateTime(t)
  const clock = t=>stamp(t).slice(11)
  const percent = fraction=>(Math.floor(fraction*1000)/10)+'%'
  const small = text=>el('small','',text)
  function box(cls,...items) {
    const div = el('div',cls)
    div.append(...items)
    return div
  }
  function select(id,name,entries) {
    const node = el('select')
    node.id=id
    node.setAttribute('aria-label',name)
    for (const [value,text] of entries) node.add(new Option(text,value))
    return node
  }
  function field(label,input) {
    const node=el('label')
    node.append(small(label),input)
    return node
  }
  function input(id,name,value,placeholder='') {
    const node=el('input')
    node.id=id
    node.inputMode='decimal'
    node.setAttribute('aria-label',name)
    node.value=value
    node.maxLength=16
    node.placeholder=placeholder
    node.autocomplete='off'
    return node
  }
  function metric(label,n,id='',cls='',digits=2) {
    const value=el('strong',cls,number(n,digits))
    if (id) value.id=id
    return box('td-metric',small(label),value)
  }
  function heading(title,note) {
    return box('td-heading',el('h3','',title),small(note))
  }
  function caption(v) {
    const {model,point,error,info} = v
    info.replaceChildren()
    const live = pointById(point.id)
    const closed = !v.connected || !live || channelFor(live,gateway()).connected===false
    if (model) {
      const {at,received,source,revision,replay,custom} = model
      info.append(el('span','',[source,model.gatewayId,custom?'本人电价 V'+revision:'默认分时价',
        replay?'含补传':''].filter(Boolean).join(' · ')),
        el('span','','截至 '+stamp(at).slice(5)+' · 接收 '+stamp(received).slice(5)))
    }
    const warning=error || (closed?'连接中断':model && v.timestamp-model.at>=(v.hours===168 && v.mode==='exchange'?48:10)*60000?'历史待更新':'')
    v.exports.enable(!!v.printable && !!model && !warning && !v.reload.disabled)
    if (warning) info.append(el('span','warn',warning+(model?' · 上次结果已失效':'')))
  }
  function snapshot(v,history,record) {
    const {tariff,calendar,decodeTariffRecord} = window.HuinengEnergy
    const {point,unit,samples,stepMs,gatewayId}=history
    const expected=v.point.gatewayId || channelFor(v.point,gateway()).gatewayId
    if (point!==v.point.id || unit!=='kW' || (gatewayId && expected && gatewayId!==expected) ||
        (v.mode==='shift' && v.hours===168 && stepMs!==300000) || !Array.isArray(samples) ||
        samples.some((s,i)=>!Number.isSafeInteger(s?.time) || s.time<1 || s.time>8.63e15 ||
          i && s.time<=samples[i-1].time || s.value!==null && !Number.isFinite(s.value))) throw Error('功率历史校验失败')
    let plan,book
    if (record) {
      if (record.siteId!=='@current-station' || !Number.isSafeInteger(record.revision) || record.revision<0) throw Error('电价记录无效')
      if (record.value!==null) {
        try { ({plan,book}=decodeTariffRecord(record.value)) }
        catch { throw Error('电价规则无效') }
      }
    }
    if (!samples.length) throw Error('暂无功率历史')
    const base=plan || calendar.defaultPlan
    const at=samples.at(-1).time
    const span={start:at-v.hours*3600000,end:at}
    return {at,span,received:Date.now(),revision:record?.revision,custom:!!(plan||book),
      gatewayId:gatewayId || expected,source:history.source==='ingest'?'上报历史':history.source==='simulation'?'网关仿真历史':'网关历史',
      replay:samples.some(s=>s.backfilled) || Array.isArray(history.backfillRanges) &&
        history.backfillRanges.some(r=>r && r.start<=at && r.end>=span.start),
      samples:samples.map(s=>s.gapBefore ? {...s,breakBefore:true}:s),
      book:{current:[tariff.fromStation(base,plan?'本人基础价':'默认分时价'),...(book?.current || [])],
        alternative:book?.alternative || [tariff.fromStation(base,'基础平价',true)]}}
  }
  async function load(v,refresh=false) {
    const request=++v.request
    const fine=v.mode==='shift' && v.hours===168
    if (!refresh) {
      v.model=null
      v.day=''
      v.result.replaceChildren(el('p','empty','正在读取…'))
    }
    v.error=''
    v.reload.disabled=true
    caption(v)
    const [history,rate] = await Promise.all([
      station.request(v.origin,'history?point='+encodeURIComponent(v.point.id)+'&hours='+v.hours+(fine?'&resolution=5m':'')),
      v.account ? station.request(v.origin,'analysis/tariffs') : null,
    ])
    if (active!==v || request!==v.request) return
    v.reload.disabled=false
    const replies=rate?[history,rate]:[history]
    if (replies.some(r=>r.status===401)) return v.onUnauthorized()
    const denied = replies.find(r=>r.status>=400 && r.status<500)
    if (denied || replies.some(r=>r.status!==200)) {
      if (denied) v.model=null
      v.error=denied?.status===403?'无权查看本站电价或历史':
        denied?.status===404?'站点未开放该功能':history.status!==200?'功率历史读取失败':'电价读取失败'
    } else if (!history.data || (v.account && !rate.data)) {
      v.model=null
      v.error='站点记录不完整'
    } else {
      try { v.model=snapshot(v,history.data,rate?.data) }
      catch (e) { v.error=e.message; v.model=null }
    }
    render(v)
  }
  function switchMode(v,mode) {
    v.mode=mode
    for (const b of v.nav.children) b.setAttribute('aria-pressed',String(b.dataset.tdMode===mode))
    v.exchange.hidden=mode!=='exchange'
    v.shift.hidden=mode!=='shift'
    if (v.model && !v.error && v.hours===24 && !v.reload.disabled) render(v)
    else load(v)
  }
  function pickDay(v,days,enabled) {
    const usable=days.filter(enabled)
    const chosen=days.find(d=>d.date===v.day) || usable.at(-1) || days.at(-1)
    const picker=select('tdDay','明细日期',days.map(d=>[d.date,d.date.slice(5).replace('-','/')+(enabled(d)?'':' · 缺测')]))
    picker.value=chosen.date
    picker.onchange=()=>{v.day=picker.value;render(v);$('tdDay').focus({preventScroll:true})}
    return {chosen,picker}
  }
  function bandTotals(rows) {
    const {sumExchange}=window.HuinengEnergy.exchange
    return Object.entries(colors).map(([label,color])=>{
      const selected=rows.filter(r=>r.current.kind===label)
      return {label,color,selected,totals:sumExchange(selected,null)}
    }).filter(g=>g.selected.length)
  }
  function drawBands(rows) {
    const groups=bandTotals(rows)
    const max=Math.max(0,...groups.map(g=>g.totals.purchased || 0))
    const table=box('td-bands',heading('分时购电','电量 kWh · 购电费 元'))
    for (const {label,color,totals} of groups) {
      const line=box('td-band',el('b','',label))
      const bar=el('span')
      const fill=el('i')
      fill.style.backgroundColor=color
      fill.style.width=(max ? 100*totals.purchased/max : 0)+'%'
      bar.append(fill)
      line.append(bar,el('span','',number(totals.purchased)),el('strong','',number(totals.current.expense)))
      table.append(line)
    }
    return table
  }
  function printReport(v) {
    if (v!==active || !v.printable || v.exports.buttons[0].disabled) return
    const {report,metrics,table}=window.analysisPrint
    const {source,span,received,revision,custom,replay,gatewayId}=v.model
    const {exchange,shift,calendar}=window.HuinengEnergy
    const {rows,s,sale,plan,terms}=v.printable
    const paper=report(plan?'日内移峰试算':'分时购售电分析',(v.point.device||v.point.name)+' · '+v.point.id,
      [source,gatewayId,replay?'含补传':'',custom?'个人电价':'默认分时价',revision!=null?'电价记录 V'+revision:''].filter(Boolean).join(' · '),received)
    const note=text=>paper.append(el('p','',text))
    note(calendar.siteDateTime(span.start,true)+' 至 '+calendar.siteDateTime(span.end,true)+
      '（北京） · 全部 '+v.hours+' 小时 · 仅供试算，缺测不外推，— 表示未计或不适用。')
    if (!plan) {
      note(v.direction.selectedOptions[0].text+' · 有效覆盖 '+percent(s.coverage)+' · 缺测 '+
        number((span.end-span.start-s.covered)/60000)+' 分钟 · 售电价 '+(sale==null?'未填':sale+' 元/kWh'))
      note('按有效功率线性积分，购电和送出分开核算。净费用 = 购电费 − 送出收益，不含基本费和力调。')
      paper.append(metrics([['购电 / kWh',number(s.purchased)],['送出 / kWh',number(s.sent)],
        ['送出收益 / 元',number(s.revenue)],['当前净费用 / 元',number(s.current.net)]]),
        table('购电方案对比',['方案','购电费 / 元','均价 / 元/kWh','净费用 / 元'],
          [['当前',s.current],['备选',s.alternative]].map(([name,q])=>[name,number(q.expense),number(q.average,4),number(q.net)])),
        table('分时汇总 · 当前方案',['档位','有效覆盖','购电量 kWh','送出量 kWh','购电费 元'],
          bandTotals(rows).map(({label,totals:t})=>[label,percent(t.coverage),number(t.purchased),number(t.sent),number(t.current.expense)])))
      for (const day of exchange.exchangeDays(rows)) {
        const d=exchange.sumExchange(day.rows,sale)
        paper.append(table(day.date+' · 购电 '+number(d.purchased)+' kWh · 送出 '+number(d.sent)+' kWh · 覆盖 '+percent(d.coverage),
          ['时段','当前 元/kWh','备选 元/kWh','覆盖','购电 kWh','送出 kWh','购电费 元'],
          day.rows.map(r=>[clock(r.start)+'–'+(clock(r.end)==='00:00'?'24:00':clock(r.end)),r.current.kind+' '+r.current.price,
            r.alternative.kind+' '+r.alternative.price,percent(r.covered/(r.end-r.start)),number(r.purchased),
            number(r.sent),number(exchange.sumExchange([r],sale).current.expense)])))
      }
      return paper
    }
    note(v.side.selectedOptions[0].text+' · '+v.range.selectedOptions[0].text+' · '+shift.scheduleLabel(terms.schedule)+
      ' · 每段 15 分钟，纳入 '+plan.count+' / '+plan.total+' 段，缺测 '+plan.missing+' 段，反送 '+plan.reverse+' 段。')
    note('可移比例 '+terms.ratio+'% · 功率 '+(terms.power==null?'按比例':terms.power+' kW')+
      ' · 移入上限 '+(terms.limit==null?'日内峰值':terms.limit+' kW')+' · 单位成本 '+terms.unitCost+' 元/kWh')
    note('只计完整正向窗口，等功率日内配对，移入不超过当天观测峰值。不含基本费及力调，收益与成本分别汇总至分。')
    paper.append(metrics([['移峰前 / 元',number(plan.before)],['移峰后含成本 / 元',number(plan.after)],
      ['可移电量 / kWh',number(plan.moved)],['预计净节省 / 元',number(plan.net)]]))
    note('价差收益 '+number(plan.gross)+' 元 · 移峰成本 '+number(plan.cost)+' 元 · 盈亏平衡成本 '+number(plan.breakEven,4)+' 元/kWh')
    paper.append(table('每日试算',['日期','有效 / 全部','原峰值 kW','调整后 kW','移峰 kWh','净节省 元'],
      plan.days.map(d=>[d.date,d.slots.length+' / '+d.total,number(d.peak),number(d.afterPeak),
        number(d.slots.length?d.moved:null),number(d.slots.length?d.net:null)])))
    for (const d of plan.days) if (d.pairs.length)
      paper.append(table(d.date+' · 配对明细（时刻为窗口起点）',
        ['移出','移入','移出 元/kWh','移入 元/kWh','功率 kW','移峰 kWh','节省 元'],
        d.pairs.map(p=>[clock(p.from.start),clock(p.to.start),number(p.from.price,4),number(p.to.price,4),
          number(p.kw),number(p.kwh),number(p.net)])))
    return paper
  }
  function quote(v) {
    const {exchangeRows,sumExchange,exchangeDays,parseSalePrice}=window.HuinengEnergy.exchange
    const sale=parseSalePrice(v.sale.value)
    const {samples,span,book}=v.model
    const rows=exchangeRows(samples,v.hours,span,book,Number(v.direction.value))
    const s=sumExchange(rows,sale)
    if (s.covered && !Number.isNaN(sale)) v.printable={rows,s,sale}
    const {current:c,alternative:a}=s
    const totals=box('td-summary',
      small('有效覆盖 '+percent(s.coverage)+' · '+(v.hours===24?'24 小时':'7 天')),
      box('td-line',metric('购电费 / 元',c.expense,'tdExpense','td-lead'),metric('净费用 / 元',c.net,'tdNet','td-lead')),
      box('td-line',metric('购电量 / kWh',s.purchased,'tdPurchase'),metric('送出量 / kWh',s.sent,'tdExport')),
      box('td-line',metric('购电均价 / 元/kWh',c.average,'','',4),metric('送出收益 / 元',s.revenue)))
    if (Number.isNaN(sale)) totals.append(el('small','warn','请核对售电单价，最多 8 位小数'))
    else if (sale===null && s.sent>0) totals.append(small('有反送电量，填入售电价后计算净费用'))
    const delta=s.covered?a.expense-c.expense:null
    const comparison=box('td-card',heading('购电方案对比','相同时段'),
      box('td-line',metric('备选购电费 / 元',a.expense),metric('备选 − 当前 / 元',delta,'',delta<0?'td-good':delta>0?'warn':'')))
    const detail=box('td-card td-detail')
    const {chosen,picker}=pickDay(v,exchangeDays(rows),d=>d.rows.some(r=>r.covered))
    const daily=sumExchange(chosen.rows,sale)
    detail.append(box('td-heading',el('h3','','时段明细'),picker),
      small('购电 '+number(daily.purchased)+' kWh · 送出 '+number(daily.sent)+' kWh · 覆盖 '+percent(daily.coverage)))
    const grid=box('td-intervals',box('td-interval',small('时段'),small('当前单价'),small('购电量'),small('购电费')))
    for (const r of chosen.rows) {
      const part=sumExchange([r],sale)
      const row=el('details')
      const title=el('summary','td-interval')
      const kind=el('span','',r.current.kind+' '+r.current.price)
      kind.style.color=colors[r.current.kind]
      title.append(el('span','',clock(r.start)),kind,el('span','',number(r.purchased)),el('b','',number(part.current.expense)))
      row.append(title,small(clock(r.start)+' – '+(clock(r.end)==='00:00'?'24:00':clock(r.end))+' · 覆盖 '+percent(part.coverage)+
        ' · 送出 '+number(r.sent)+' kWh'),small(r.current.rule.name+' · '+r.current.price+' 元/kWh'),
        small('备选 · '+r.alternative.rule.name+' · '+r.alternative.kind+' '+r.alternative.price+' 元/kWh'))
      grid.append(row)
    }
    detail.append(grid)
    const bands=drawBands(rows)
    return [box('td-overview',totals,comparison,bands),detail]
  }
  function shiftPlot(day) {
    const {siteDayStart}=window.HuinengEnergy.calendar
    const {quarterLabel}=window.HuinengEnergy.shift
    const start=siteDayStart(day.date)
    const slots=Array(96).fill(null)
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 480 102')
    svg.setAttribute('preserveAspectRatio','none')
    svg.setAttribute('aria-hidden','true')
    const plot=box('td-plot',svg)
    function rect(x,y,width,height,fill) {
      const bar=document.createElementNS(svg.namespaceURI,'rect')
      for (const [attr,n] of Object.entries({x,y,width,height,fill})) bar.setAttribute(attr,n)
      svg.append(bar)
      return bar
    }
    const scale=92/(day.peak || 1)
    for (const slot of day.slots) slots[(slot.start-start)/900000]=slot
    let selected=day.slots[0]
    slots.forEach((s,i)=>{
      if (!s) { rect(i*5,96,4,3,'#47607a'); return }
      if (Math.abs(s.delta)>Math.abs(selected.delta)) selected=s
      const y=96-s.kw*scale, after=96-(s.kw+s.delta)*scale
      rect(i*5,Math.max(y,after),4,Math.max(1,96-Math.max(y,after)),'#538dcc')
      if (s.delta) rect(i*5,Math.min(y,after),4,Math.max(1,Math.abs(y-after)),s.delta<0?'#ffb96b':'#66d5bd')
    })
    const marker=rect(0,0,5,101,'#ffffff49')
    const slider=el('input')
    slider.type='range'
    slider.min='0'
    slider.max='95'
    slider.value=String((selected.start-start)/900000)
    slider.setAttribute('aria-label','移峰时段')
    const readout=box('td-heading td-readout')
    slider.oninput=()=>{
      const i=Number(slider.value), slot=slots[i]
      marker.setAttribute('x',i*5)
      const time=quarterLabel(i)+'–'+quarterLabel(i+1)
      const label=slot ? number(slot.kw)+' → '+number(slot.kw+slot.delta)+' kW' : '未纳入'
      slider.setAttribute('aria-valuetext',time+' '+label)
      readout.replaceChildren(small(time),el('b','',label))
    }
    slider.oninput()
    plot.append(slider)
    return box('td-chart',box('td-key',small('原负荷保留量'),el('small','warn','移出'),el('small','td-good','移入')),
      plot,box('td-heading',...['00:00','06:00','12:00','18:00','24:00'].map(small)),readout)
  }
  function estimate(v) {
    const {shift}=window.HuinengEnergy
    const {samples,span,book}=v.model
    const value=(node,optional=false)=>{
      const text=node.value.trim()
      return optional && !text ? null : /^(?:\d+\.?\d*|\.\d+)$/.test(text)?Number(text):NaN
    }
    const terms={ratio:value(v.ratio),power:value(v.power,true),limit:value(v.limit,true),mode:v.range.value,
      unitCost:value(v.cost),schedule:v.schedule}
    const problem=shift.shiftError(terms)
    if (problem) return [el('p','warn',problem)]
    const windows=shift.shiftWindows(samples,v.hours,span,book,v.side.value)
    const plan=windows && shift.shiftPlan(windows,terms)
    if (!plan?.count) return [el('p','empty','暂无完整的正向用电窗口')]
    v.printable={plan,terms}
    const totals=box('td-summary',
      small('有效时段 '+plan.count+' / '+plan.total+' · 每段 15 分钟'),
      box('td-line',metric('预计净节省 / 元',plan.net,'tdSaving','td-lead'),metric('可移电量 / kWh',plan.moved,'','td-lead')),
      box('td-line',metric('移峰前 / 元',plan.before),metric('移峰后含成本 / 元',plan.after)),
      box('td-line',metric('价差收益 / 元',plan.gross),metric('移峰成本 / 元',plan.cost)))
    const check=box('td-card',heading('测算范围','15 分钟 · 日内配对'),
      box('td-line',metric('纳入时段',plan.count,'','',0),metric('缺测',plan.missing,'','',0),metric('反送',plan.reverse,'','',0)),
      small(shift.scheduleLabel(v.schedule)),small('盈亏平衡成本 '+number(plan.breakEven,4)+' 元/kWh'),
      small('移入不超过当日观测峰值 · 不计基本费及力调'))
    const detail=box('td-card td-detail')
    if (!v.day) v.day=plan.days.reduce((a,b)=>b.net>a.net || b.net===a.net && b.slots.length>a.slots.length?b:a).date
    const {chosen:d,picker}=pickDay(v,plan.days,d=>d.slots.length)
    detail.append(box('td-heading',el('h3','','日内对照'),picker),
      small('峰值 '+number(d.peak)+' → '+number(d.afterPeak)+' kW · 可移 '+number(d.slots.length?d.moved:null)+' kWh'))
    if (d.slots.length) detail.append(shiftPlot(d))
    if (!d.pairs.length) detail.append(el('p','empty',!d.slots.length?'无完整正向窗口':!d.enabled?'非作业日':'当前条件下无可节省的配对'))
    else {
      detail.append(box('td-interval',small('移出'),small('移入'),small('移峰 kWh'),small('节省 元')))
      for (const p of d.pairs) {
        const row=el('details')
        const title=el('summary','td-interval')
        title.append(el('span','',clock(p.from.start)),el('span','',clock(p.to.start)),el('span','',number(p.kwh)),el('b','td-good',number(p.net)))
        row.append(title,small(p.from.band+' '+number(p.from.price,4)+' → '+p.to.band+' '+number(p.to.price,4)+' 元/kWh'),
          small('等功率转移 '+number(p.kw)+' kW · 价差收益 '+number(p.gross)+' 元'))
        detail.append(row)
      }
    }
    return [box('td-overview',totals,check),detail]
  }
  function render(v) {
    if (active!==v) return
    v.printable=null
    if (!v.model) v.result.replaceChildren()
    else v.result.replaceChildren(...(v.mode==='exchange'?quote(v):estimate(v)))
    caption(v)
  }
  function advanced(v) {
    const {shiftWeek,quarterLabel}=window.HuinengEnergy.shift
    const panel=el('details','td-settings')
    const days=box('td-week')
    shiftWeek.forEach((name,i)=>{
      const b=button('',name,()=>{
        v.schedule.weekdays[i]=!v.schedule.weekdays[i]
        b.setAttribute('aria-pressed',String(v.schedule.weekdays[i]))
        render(v)
      })
      b.setAttribute('aria-label','星期'+name)
      b.setAttribute('aria-pressed','true')
      days.append(b)
    })
    panel.append(el('summary','','功率约束与作业时段'),box('td-line',field('可移功率 / kW',v.power),field('移入上限 / kW',v.limit)),days)
    for (const [key,label] of [['out','移出'],['into','移入']]) {
      const row=box('td-line')
      for (const i of [0,1]) {
        const name=label+(i?'截止':'开始')
        const slot=select('td-'+key+i,name,Array.from({length:i?97:96},(_,j)=>[j,quarterLabel(j)]))
        slot.value=String(v.schedule[key][i])
        slot.onchange=()=>{v.schedule[key][i]=Number(slot.value);render(v)}
        row.append(field(name,slot))
      }
      panel.append(row)
    }
    return panel
  }
  function mount(root,opts) {
    reset()
    const available=opts.points.filter(p=>p.unit==='kW' && /^(?:in1|out[0-9]+)\.p$/.test(p.id))
    const point=available.find(p=>p.id===opts.primary?.id) || available[0]
    if (!point) {root.append(el('p','empty','暂无配电回路'));return}
    const v=active={...opts,point,mode:'exchange',hours:24,request:0,day:'',schedule:window.HuinengEnergy.shift.shiftSchedule()}
    const circuit=select('tdPoint','配电回路',available.map(p=>[p.id,(p.device||p.name)+' · '+p.id]))
    circuit.value=point.id
    circuit.disabled=available.length===1
    circuit.onchange=()=>{v.point=available.find(p=>p.id===circuit.value); load(v)}
    const hours=select('tdHours','核算范围',[[24,'24 小时'],[168,'近 7 天']])
    hours.onchange=()=>{v.hours=Number(hours.value);load(v)}
    v.reload=button('link','刷新',()=>load(v,true))
    v.reload.id='tdReload'
    v.info=el('small','td-source')
    v.info.id='tdStatus'
    v.info.setAttribute('role','status')
    v.nav=box('td-nav')
    for (const [id,name] of [['exchange','购售电核算'],['shift','移峰策略']]) {
      const b=button('',name,()=>{if(v.mode!==id)switchMode(v,id)})
      b.dataset.tdMode=id
      v.nav.append(b)
    }
    v.direction=select('tdDirection','购电方向',[[1,'正向购电'],[-1,'负向购电']])
    v.sale=input('tdSale','售电价','','未设置')
    v.exchange=box('td-line',field('功率方向',v.direction),field('售电价 / 元/kWh',v.sale))
    v.side=select('tdSide','移峰电价',[['current','当前方案'],['alternative','备选方案']])
    v.range=select('tdRange','移峰范围',[['spread','全部价差'],['peak-valley','峰转谷']])
    v.ratio=input('tdRatio','可移比例','20')
    v.cost=input('tdCost','单位成本','0')
    v.power=input('tdPower','可移功率','','按比例')
    v.limit=input('tdLimit','移入上限','','日内峰值')
    v.shift=box('td-terms',box('td-line',v.side,v.range),
      box('td-line',field('可移比例 / %',v.ratio),field('单位成本 / 元/kWh',v.cost)),advanced(v))
    for (const node of [v.direction,v.side,v.range]) node.onchange=()=>render(v)
    for (const node of [v.sale,v.ratio,v.cost,v.power,v.limit]) node.oninput=()=>render(v)
    v.result=box('td-results')
    v.result.id='tdResult'
    v.exports=window.analysisPrint.actions([['导出 PDF',()=>v.mode,()=>printReport(v)]])
    root.replaceChildren(box('td-page',box('td-tools',circuit,hours,v.reload),v.info,v.nav,v.exchange,v.shift,
      box('td-export',small('北京时间 · 按有效功率历史测算 · 不含缺测时段'),v.exports.node),v.result))
    switchMode(v,'exchange')
  }
  function reset() {
    if (active) window.analysisPrint.clear()
    active=null
  }
  function update(state) {
    if (!active) return
    Object.assign(active,state)
    caption(active)
  }
  return {mount,reset,update}
})()
