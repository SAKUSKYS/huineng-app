'use strict'

// Read-only counterpart of electricityBill.ts and electricityYear.ts. Inputs
// come from the signed-in user's saved worksheets, never from power history.
window.billBook = (() => {
  function review(data,year) {
    if (data?.siteId!=='@current-station' || !Number.isSafeInteger(data.revision) || data.revision<0)
      throw new Error('站点或版本无效')
    const {decodeYear,annualReview} = window.HuinengEnergy.year
    const rows = decodeYear(data.value,year)
    return {rows,revision:data.revision,...annualReview(rows)}
  }
  const decimal = (n,digits=2)=>n==null ? '—' : window.HuinengEnergy.bill.decimal(n,digits,true)
  const box = (cls,...children)=>{
    const node=el('div',cls)
    node.append(...children)
    return node
  }
  const label = (text,cls='')=>el('small',cls,text)
  const pair = (text,amount,cls='',note='')=>{
    const name=el('span',cls==='bb-accent'?'bb-category':'',text)
    if (note) name.append(label(note))
    return box('bb-pair',name,el('strong',cls,amount))
  }
  const metric = (text,value,cls='')=>box('bb-metric',label(text),el('strong',cls,value))
  const numberOf = row=>Number(row.date.slice(-2))
  const monthOf = row=>numberOf(row)+'月'
  const caption = (title,detail)=>box('bb-caption',el('h3','',title),label(detail))
  function basicReview({comparable,rows,applied,choices}) {
    const {billModes,difference} = window.HuinengEnergy.bill
    const section = el('details','bb-choices')
    section.open = !!comparable.length && matchMedia('(min-width:760px)').matches
    const title = el('summary','','基本费比选')
    title.append(label('可比 '+comparable.length+' / '+rows.length+' 月'))
    section.append(title)
    if (!comparable.length) {
      section.append(label('暂无三种基本费参数齐全的两部制账期'))
      return section
    }
    section.append(pair('已选方式合计',decimal(applied),'',comparable.map(monthOf).join('、')))
    for (const {key,cost,delta} of choices)
      section.append(pair(billModes[key],decimal(cost),'','较已选方式 '+difference(delta)))
    return section
  }

  function components({bill:b,result:r}) {
    const {billKinds,billModes} = window.HuinengEnergy.bill
    const lines = box('bb-lines',pair('电量费',decimal(r.power),'bb-accent',decimal(r.energy,3)+' kWh'))
    for (const [i,t] of b.bands.entries()) {
      if (r.bands[i]!=null) lines.append(pair(billKinds[i],decimal(r.bands[i]),'',t.kwh+' × '+t.price))
    }
    lines.append(pair('按量附加',decimal(r.extra),'bb-accent'))
    for (const {key,title,amount} of r.unitsByType) {
      if (amount!=null) lines.append(pair(title,decimal(amount),'',b[key]+' 元/kWh'))
    }
    lines.append(pair('基本电费',decimal(r.base),'bb-accent',billModes[b.mode]))
    if (b.mode==='capacity') lines.append(pair('计费容量',b.capacity+' kVA','','单价 '+b.capacityPrice+' 元/kVA'))
    if (['actual','contract'].includes(b.mode)) lines.append(pair('月最大需量',b.peak+' kW','','单价 '+b.demandPrice+' 元/kW'))
    if (b.mode==='contract') {
      lines.append(pair('合同基费',decimal(r.basic.signedBase),'',b.contract+' kW'),
        pair('超限费用',decimal(r.basic.excess),'','宽限 '+b.allowance+'% · 倍率 '+b.multiplier))
    }
    lines.append(pair('力调',decimal(r.adjustment),'',b.adjustBase?b.adjustBase+' × '+b.adjustPercent+'%':''),
      pair('其他调整',b.other?decimal(r.other):'—'))
    return lines
  }
  function changes(row,prev) {
    if (!prev) return label(numberOf(row)===1?'未读取上年 12 月':'上月暂无底稿')
    const {compareMonths,difference} = window.HuinengEnergy.bill
    const change = compareMonths(row.bill,row.result,prev.bill)
    const lines = box('bb-lines',pair('较上月',difference(change.total),'bb-accent',
      '上月核算 '+decimal(prev.result.total)))
    for (const [key,value] of change.items) lines.append(pair(key,difference(value)))
    return lines
  }
  function detail(row,prev) {
    const {billModes,difference} = window.HuinengEnergy.bill
    const {total,delta,mean} = row.result
    const head = caption(row.date+' · '+billModes[row.bill.mode],'V'+row.revision+' · 元')
    const amounts = box('bb-amounts',metric('核算合计',decimal(total),'bb-accent'),
      metric('账单应付',delta==null?'—':decimal(total-delta)),
      metric('差额',difference(delta),delta?'bb-warn':delta===0n?'bb-ok':''))
    const body = box('bb-detail',head,amounts,pair('综合单价',mean==null?'—':decimal(mean,4)+' 元/kWh'))
    const month = el('details','bb-change')
    month.append(el('summary','','环比分析'),changes(row,prev))
    body.append(month,components(row))
    return body
  }

  function billReport(v,annual) {
    const {report,metrics,table}=window.analysisPrint
    const {billModes,billKinds,compareMonths,difference}=window.HuinengEnergy.bill
    const s=v.report
    if (active!==v || !s?.rows.length || v.refresh.disabled || v.error) return
    const row=s.rows.find(r=>numberOf(r)===v.month)
    const paper=report(annual?v.year.value+' 年度电费账单':row.date+' 月度电费账单',
      v.point.selectedOptions[0].text,'个人底稿 · 年度记录 V'+s.revision+(annual?'':' · 月度 V'+row.revision),v.at)
    const note=text=>paper.append(el('p','',text))
    note('按已保存底稿复核，分项四舍五入至分。差额 = 核算 − 应付，— 表示未录或不适用。仅供核对。')
    const invoice=r=>r.delta==null?'—':decimal(r.total-r.delta)
    if (annual) {
      paper.append(metrics([['累计核算 / 元',decimal(s.total)],['电量 / kWh',decimal(s.energy,3)],
        ['加权单价 / 元/kWh',decimal(s.mean,4)],['绝对差额 / 元',s.reconciled.length?decimal(s.absDelta):'—']]))
      note('已录 '+s.rows.length+' / 12 月 · 已核 '+s.reconciled.length+' 月 · 差异 '+s.differences.length+
        ' 月。含所有已录月份，未录月份不折算。')
      paper.append(table('月度核对 · 金额单位为元',['账期','版本','计费方式','电量 kWh','核算','应付','差额'],
        Array.from({length:12},(_,i)=>{
          const item=s.rows.find(r=>numberOf(r)===i+1)
          const r=item?.result
          return item?[monthOf(item),'V'+item.revision,billModes[item.bill.mode],decimal(r.energy,3),
            decimal(r.total),invoice(r),difference(r.delta)]:[i+1+'月','未录',null,null,null,null,null]
        })))
      paper.append(table('费用构成 · 元',['账期','电量费','按量附加','基本费','力调','其他调整'],
        s.rows.map(item=>{
          const r=item.result
          return [monthOf(item),decimal(r.power),decimal(r.extra),decimal(r.base),decimal(r.adjustment),
            item.bill.other?decimal(r.other):'—']
        })))
      if (s.comparable.length) paper.append(table('基本费比选 · 仅含 '+s.comparable.map(monthOf).join('、'),
        ['计费方式','合计 / 元','较已选方式 / 元'],[['各月已选',decimal(s.applied),null],
          ...s.choices.map(c=>[billModes[c.key],decimal(c.cost),difference(c.delta)])]))
      else note('暂无三种基本费参数齐全的两部制账期。')
      return paper
    }
    const {bill:b,result:r}=row
    paper.append(metrics([['核算 / 元',decimal(r.total)],['账单应付 / 元',invoice(r)],
      ['差额 / 元',difference(r.delta)],['综合单价 / 元/kWh',decimal(r.mean,4)]]),
      table('分时电量与附加',['项目','用电量 kWh','单价 元/kWh','金额 元'],[
        ...b.bands.map((band,i)=>[billKinds[i],band.kwh||null,band.price||null,decimal(r.bands[i])]),
        ['电量费',decimal(r.energy,3),null,decimal(r.power)],
        ...r.unitsByType.map(u=>[u.title,u.amount==null?null:decimal(r.energy,3),b[u.key]||null,decimal(u.amount)]),
        ['按量附加合计',null,null,decimal(r.extra)]]))
    const basis=b.mode==='capacity'?b.capacity+' kVA × '+b.capacityPrice+' 元/kVA':
      b.mode==='none'?'—':'最大需量 '+b.peak+' kW · 单价 '+b.demandPrice+' 元/kW'
    paper.append(table('基本电费与调整',['项目','计费依据','金额 元'],[
      [billModes[b.mode],basis,decimal(r.base)],
      ...(b.mode==='contract'?[['其中合同基费',b.contract+' kW',decimal(r.basic.signedBase)],
        ['其中超限费用','宽限 '+b.allowance+'% · 倍率 '+b.multiplier,decimal(r.basic.excess)]]:[]),
      ['力调',b.adjustBase?b.adjustBase+' × '+b.adjustPercent+'%':null,decimal(r.adjustment)],
      ['其他调整',null,b.other?decimal(r.other):'—']]))
    const prev=s.rows.find(r=>numberOf(r)===v.month-1)
    if (prev) {
      const change=compareMonths(b,r,prev.bill)
      paper.append(table('环比 · 上期 '+prev.date+' V'+prev.revision,['项目','变动 / 元'],
        [...change.items,['合计',change.total]].map(([name,value])=>[name,difference(value)])))
    } else note(v.month===1?'未读取上年 12 月，不计算环比。':'上月暂无底稿，不计算环比。')
    return paper
  }

  function draw(v) {
    const s = v.report
    if (!s.rows.length) {
      v.output.replaceChildren(el('p','empty','本年度暂无已保存的月度底稿'))
      return
    }
    const annual = box('bb-annual',metric('累计核算 / 元',decimal(s.total),'bb-accent'),
      metric('累计电量 / kWh',decimal(s.energy,3)),
      metric('加权单价（元/kWh）',decimal(s.mean,4)),
      metric('绝对差额 / 元 · 已核 '+s.reconciled.length+' 月',s.reconciled.length?decimal(s.absDelta):'—',s.absDelta?'bb-warn':''))
    const toggle = button('bb-diff','仅看差异 '+s.differences.length,()=>{
      v.onlyDiff=!v.onlyDiff
      select()
    })
    toggle.disabled = !s.differences.length
    const title = box('bb-caption',el('h3','','月度核算'),label('已录 '+s.rows.length+' 月'),toggle)
    const calendar = box('bb-calendar')
    calendar.setAttribute('role','group')
    calendar.setAttribute('aria-label','账期')
    const max = Number(s.max) || 1
    const buttons = Array.from({length:12},(_,i)=>{
      const row = s.rows.find(r=>numberOf(r)===i+1)
      const title = !row ? '未录' : row.result.delta ? '差异' : row.result.delta===0n ? '相符' : '待核'
      const item = button('bb-month','',()=>select(i+1))
      const track = el('span','bb-track')
      if (row) {
        const bar = el('i')
        bar.style.height=(Math.abs(Number(row.result.total))/max*100)+'%'
        track.append(bar)
      }
      item.append(el('span','',i+1+'月'),track,label(title))
      item.setAttribute('aria-label',i+1+'月 '+title+(row?' '+decimal(row.result.total)+' 元':''))
      item.classList.toggle('bb-warn',!!row?.result.delta)
      calendar.append(item)
      return item
    })
    const panel = box('bb-panel')
    function select(month=v.month) {
      const choices = v.onlyDiff ? s.differences : s.rows
      const row = choices.find(r=>numberOf(r)===month) || choices[choices.length-1]
      v.month = numberOf(row)
      v.exports.buttons[0].textContent='导出 '+monthOf(row)+' PDF'
      toggle.setAttribute('aria-pressed',String(v.onlyDiff))
      buttons.forEach((b,i)=>{
        b.disabled = !choices.some(r=>numberOf(r)===i+1)
        b.hidden = v.onlyDiff && b.disabled
        b.setAttribute('aria-pressed',String(i+1===v.month))
      })
      const prev = s.rows.find(r=>numberOf(r)===v.month-1)
      const inspecting = panel.querySelector('.bb-change')?.open
      panel.replaceChildren(detail(row,prev))
      if (inspecting) panel.querySelector('.bb-change').open=true
      if (panel.isConnected && !matchMedia('(min-width:760px)').matches) {
        const distance = panel.getBoundingClientRect().top+160-v.root.getBoundingClientRect().bottom
        if (distance>0) v.root.scrollBy({top:distance,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'})
      }
    }
    select()
    const summary = box('bb-summary',annual,title,calendar,basicReview(s))
    v.output.replaceChildren(summary,panel)
  }

  let active
  const stamp = t=>new Date(t+8*3600000).toISOString().slice(5,19).replace('T',' ')
  function status(v,message='') {
    const info = v.at ? '个人底稿 · '+stamp(v.at)+' 接收（北京）' : ''
    v.error=message
    v.exports.enable(!!v.report?.rows.length && !message && !v.refresh.disabled)
    v.status.classList.toggle('bb-warn',!!message)
    v.status.textContent = [message || (v.refresh.disabled?'读取中…':''),info].filter(Boolean).join(' · ')
  }
  function update({stationOnline}) {
    if (active?.report && stationOnline===false && !active.refresh.disabled && !active.error)
      status(active,'站点离线 · 上次结果已失效')
  }
  function discard(v) {
    v.at=0
    v.month=0
    v.exports.buttons[0].textContent='导出月账 PDF'
    v.onlyDiff=false
    v.report=null
    v.output.replaceChildren()
  }
  async function load(v,refresh=false) {
    if (active!==v) return
    const seq=++v.seq, year=v.year.value
    if (!refresh) discard(v)
    v.refresh.disabled=true
    status(v)
    const query='analysis/electricity-year?point='+v.point.value+'&year='+year
    const {status:code,data} = await station.request(v.opts.origin,query)
    if (active!==v || v.seq!==seq) return
    v.refresh.disabled=false
    if (code===401) {
      discard(v)
      v.opts.onUnauthorized()
      return
    }
    if (code!==200) {
      if (code && code<500) discard(v)
      const error = {403:'无电费账本查看权限',404:'本站未启用电费账本'}[code] || '账本读取失败'
      status(v,error+(v.report?' · 上次结果已失效':''))
      return
    }
    try { v.report=review(data,year) }
    catch {
      discard(v)
      status(v,'账本校验失败，请刷新')
      return
    }
    if (!v.report.differences.length) v.onlyDiff=false
    v.at=Date.now()
    status(v)
    draw(v)
  }
  function mount(root,opts) {
    reset()
    const points = opts.points.filter(p=>p.unit==='kW' && p.id.length<=64 && /^(in1|out\d+)\.p$/.test(p.id))
    if (!points.length) return root.replaceChildren(el('p','empty','暂无可核对的配电回路'))
    const point=el('select'), year=el('select')
    point.setAttribute('aria-label','电费回路')
    year.setAttribute('aria-label','电费年度')
    for (const p of points) point.add(new Option((p.device || p.name || p.id)+' · '+p.id,p.id))
    const selected=points.find(p=>p.id===opts.primary?.id) || points.find(p=>p.id==='in1.p') || points[0]
    point.value=selected.id
    point.disabled=points.length===1
    const now=new Date(Date.now()+8*3600000)
    const latest=now.getUTCFullYear()-(now.getUTCMonth()===0?1:0)
    for (let y=2099;y>=2000;y--) year.add(new Option(y+' 年',String(y)))
    year.value=String(latest)
    const refresh=button('bb-refresh','',()=>load(v,true))
    refresh.append(icon('refresh'))
    refresh.setAttribute('aria-label','刷新账本')
    const controls=box('bb-controls',point,year,refresh)
    const line=el('p','bb-status')
    line.setAttribute('role','status')
    const output=box('bb-output')
    const exports=window.analysisPrint.actions([
      ['导出月账 PDF',()=>'month',()=>billReport(v,false)],
      ['导出全年 PDF',()=>'year',()=>billReport(v,true)]])
    const v=active={root,opts,point,year,refresh,status:line,output,exports,seq:0}
    year.onchange=point.onchange=()=>load(v)
    root.replaceChildren(controls,box('bb-actions',line,exports.node),output)
    load(v)
  }
  function reset() {
    if (active) window.analysisPrint.clear()
    active?.root.replaceChildren()
    active=null
  }
  return {mount,update,reset}
})()
