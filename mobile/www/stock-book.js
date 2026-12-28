'use strict'

// A spare-parts response contains both sides of the same station snapshot.
// Preserve its ledger order (several transactions may share a timestamp).
window.stockBook = (() => {
  let active
  const limit = 40
  const fold = text => text.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
  const amount = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647
  const low = p => p.balance <= p.minimum
  const level = p => !p.balance ? 'urgent' : low(p) ? 'warn' : 'ok'
  const label = p => !p.balance ? '零库存' : p.balance < p.minimum ? '低库存' : low(p) ? '已达下限' : '正常'
  const units = (n,p) => n.toLocaleString('zh-CN')+' '+p.unit
  const stockModes = [['全部',()=>true],['低库存',low],['零库存',p=>!p.balance]]
  const ledgerModes = [['全部',()=>true],['入库',m=>m.direction==='in'],['出库',m=>m.direction==='out'],['工单',m=>!!m.order]]
  const collate = new Intl.Collator('zh-CN',{numeric:true})

  function directory(data) {
    if (!Array.isArray(data?.parts) || !Array.isArray(data.movements)) return null
    const entries = new Map()
    for (const p of data.parts) {
      if (!p || p.siteId!=='@current-station' || entries.has(p.id) ||
          ![p.id,p.code,p.name,p.unit].every(t=>typeof t==='string' && t.trim()) ||
          typeof p.location!=='string' || typeof p.model!=='string' ||
          !amount(p.balance) || !amount(p.minimum)) return null
      entries.set(p.id,{...p,search:fold([p.name,p.code,p.model,p.location].join(' ')),moves:[]})
    }
    for (const m of data.movements) {
      const p=entries.get(m?.partId)
      if (!p || !['in','out'].includes(m.direction) || !amount(m.quantity) || !m.quantity ||
          !amount(m.balance) || typeof m.actorName!=='string' || typeof m.reason!=='string' ||
          typeof m.createdAt!=='string' || !Number.isFinite(Date.parse(m.createdAt))) return null
      // WorkCosts writes this prefix. It is a search aid, never authorization
      // or a link to protected work-order data.
      const order=/^(WO-\d{6,15}) · (?:领用|退回|冲销)(?: ·|$)/.exec(m.reason)?.[1]
      p.moves.push({...m,order,search:fold(m.reason+' '+m.actorName)})
    }
    return [...entries.values()].sort((a,b)=>Number(!b.balance)-Number(!a.balance) ||
      Number(low(b))-Number(low(a)) || collate.compare(a.code,b.code))
  }

  function highlight(tag,text,q) {
    const node=el(tag,'',text)
    if (!q) return node
    const normalized=text.normalize('NFKC').toLocaleLowerCase('zh-CN')
    const i=normalized.indexOf(q)
    if (i>=0 && text.length===normalized.length)
      node.replaceChildren(text.slice(0,i),el('mark','',text.slice(i,i+q.length)),text.slice(i+q.length))
    return node
  }
  function modes(items,rows,selected,choose) {
    const bar=el('div','sb-modes')
    items.forEach(([name,match],i)=>{
      const control=button('',name,()=>choose(i))
      control.append(el('b','',rows.filter(match).length))
      control.setAttribute('aria-pressed',String(selected===i))
      bar.append(control)
    })
    return bar
  }
  function paged(area,items,render,initial=limit) {
    area.replaceChildren()
    let n=0
    function more(end) {
      const frag=document.createDocumentFragment()
      while (n<Math.min(end,items.length)) frag.append(render(items[n++]))
      if (n<items.length) {
        const next=button('sb-more','查看更多 · '+(items.length-n),()=>{
          next.remove()
          more(n+limit)
        })
        frag.append(next)
      }
      area.append(frag)
    }
    more(initial)
  }
  function resetFilters(v,order='') {
    v.order=order
    v.search.value=order
    v.location.selectedIndex=0
    v.mode=0
    apply(v)
  }
  function row(v,p) {
    const b=button('sb-row','',()=>{
      v.selected=p.id
      v.modeMove=0
      v.detail=true
      paintDetail(v,p)
      if (!v.wide.matches) {
        v.listTop=v.root.scrollTop
        v.root.scrollTop=0
      }
      layout(v)
    })
    b.dataset.part=p.id
    const info=el('div')
    info.append(highlight('strong',p.name,v.term),highlight('small',[p.code,p.model].filter(Boolean).join(' · '),v.term),
      highlight('small',p.location || '未设库位',v.term))
    const byMove=!matchesPart(v,p) && p.moves.find(m=>matchesMove(v,m))
    if (byMove) info.append(highlight('small',[byMove.reason,byMove.actorName].filter(Boolean).join(' · '),v.term))
    const value=el('div',level(p))
    value.append(el('b','',units(p.balance,p)),el('span','',label(p)),el('small','','下限 '+p.minimum))
    b.append(info,value,icon('next'))
    return b
  }
  function movement(v,p,m) {
    const block=el('div','sb-record')
    const line=el('div','sb-line')
    const incoming=m.direction==='in'
    line.append(el('strong',incoming?'ok':'warn',(incoming?'入库 +':'出库 −')+units(m.quantity,p)),
      el('span','','结存 '+units(m.balance,p)))
    const reason=el('div')
    if (m.order) {
      const order=button('link',m.order,()=>{
        v.detail=false
        resetFilters(v,m.order)
        v.root.scrollTop=0
      })
      order.setAttribute('aria-label','按工单筛选 '+m.order)
      order.append(icon('search'))
      reason.append(order)
    }
    const note=m.order ? m.reason.slice(m.order.length+3) : m.reason
    reason.append(highlight('span',note,v.term))
    const meta=el('div','sb-line')
    meta.append(highlight('small',m.actorName,v.term),el('small','',date(Date.parse(m.createdAt),true)))
    block.append(line,reason,meta)
    return block
  }
  function paintDetail(v,p) {
    const pane=v.info
    pane.replaceChildren()
    pane.scrollTop=0
    if (!p) return
    const heading=el('div','sb-line')
    heading.append(highlight('h3',p.name,v.term),el('span',level(p),label(p)))
    const card=el('div','sb-spec')
    card.append(heading,highlight('small',[p.code,p.model].filter(Boolean).join(' · '),v.term),
      highlight('small','库位 · '+(p.location || '未设置'),v.term))
    const stock=el('div','sb-level')
    const delta=p.balance-p.minimum
    for (const [name,value] of [['结存',p.balance],['最低库存',p.minimum],[delta<0?'距下限缺口':'库存余量',Math.abs(delta)]]) {
      const cell=el('div')
      cell.append(el('small','',name),el('b',name==='结存'?level(p):'',units(value,p)))
      stock.append(cell)
    }
    card.append(stock)
    pane.append(card,el('h3','sb-title','出入库流水'))
    const rows=matchesPart(v,p) ? p.moves : p.moves.filter(m=>matchesMove(v,m))
    if (rows.length<p.moves.length)
      pane.append(button('link','查看全部流水',()=>{ v.order=v.search.value=''; apply(v) }))
    if (!rows.length) return pane.append(el('p','empty','暂无出入库记录'))
    const ledger=el('div','sb-ledger')
    const choices=modes(ledgerModes,rows,v.modeMove,i=>{
      v.modeMove=i
      for (const [k,b] of [...choices.children].entries()) b.setAttribute('aria-pressed',String(k===i))
      show()
    })
    function show() {
      const moves=rows.filter(ledgerModes[v.modeMove][1])
      paged(ledger,moves,m=>movement(v,p,m))
      if (!moves.length) ledger.append(el('p','empty','暂无该类流水'))
    }
    pane.append(choices,ledger)
    show()
  }
  function layout(v) {
    const split=v.wide.matches
    v.list.hidden=!split && v.detail
    v.info.hidden=!v.selected || (!split && !v.detail)
    for (const b of v.rows.querySelectorAll('.sb-row'))
      b.setAttribute('aria-pressed',String(split && b.dataset.part===v.selected))
  }
  function matchesPart(v,p) {
    return !v.order && (!v.term || p.search.includes(v.term))
  }
  function matchesMove(v,m) {
    return v.order ? m.order===v.order : m.search.includes(v.term)
  }
  function apply(v) {
    v.term=fold(v.search.value)
    const location=v.location.selectedIndex
    const items=v.parts.filter(p=>(location<=0 || p.location===v.location.value) &&
      (matchesPart(v,p) || p.moves.some(m=>matchesMove(v,m))))
    v.counts.replaceChildren(modes(stockModes,items,v.mode,i=>{v.mode=i;apply(v)}))
    const matches=items.filter(stockModes[v.mode][1])
    let index=matches.findIndex(p=>p.id===v.selected)
    if (index<0) {
      index=0
      v.detail=false
    }
    v.selected=matches[index]?.id
    v.modeMove=0
    v.clear.hidden=!v.term && !location && !v.mode
    v.count.textContent=matches.length+' 种备件'
    paged(v.rows,matches,p=>row(v,p),Math.max(limit,index+1))
    if (!matches.length) v.rows.append(el('p','empty',v.parts.length?'没有匹配的备件':'本站暂无备件档案'))
    paintDetail(v,matches[index])
    layout(v)
  }
  function showDirectory(v,parts) {
    v.parts=parts
    const previous=v.location.selectedIndex>0 ? v.location.value : null
    v.location.replaceChildren(new Option('全部库位',''))
    for (const place of [...new Set(parts.map(p=>p.location))].sort(collate.compare))
      v.location.append(new Option(place || '未设库位',place,false,place===previous))
    v.grid.hidden=false
    apply(v)
  }
  function unavailable(v) {
    v.state.className='warn'
    v.state.textContent=v.received ? '数据失效 · 上次接收 '+v.received : '库存读取失败，请重试'
  }
  function update({stationOnline}) {
    // This is a project database, independent of the telemetry gateway.
    const v=active
    if (!v || v.online===stationOnline) return
    v.online=stationOnline
    if (!stationOnline && v.received) unavailable(v)
    if (stationOnline && v.received) load(v)
  }
  async function load(v) {
    if (v.refresh.disabled || active!==v) return
    v.refresh.disabled=true
    v.refresh.textContent='读取中…'
    const {status,data}=await station.request(v.opts.origin,'spare-parts')
    if (active!==v) return
    v.refresh.disabled=false
    v.refresh.textContent='刷新'
    if (status===401) {
      reset()
      v.opts.onUnauthorized()
      return
    }
    const parts=status===200 && directory(data)
    if (parts) {
      v.received=date(Date.now(),true)
      showDirectory(v,parts)
      v.state.className=''
      v.state.textContent='接收于 '+v.received
      return
    }
    if (!status || status>=500) return unavailable(v)
    // A denied, removed or malformed response cannot validate cached data.
    v.received=''
    v.detail=false
    v.mode=0
    v.order=v.search.value=''
    showDirectory(v,[])
    v.grid.hidden=true
    v.state.className='warn'
    v.state.textContent=status===403?'无备件查看权限':status===404?'本站未启用备件管理':'备件数据无效，请重新读取'
  }
  function back() {
    const v=active
    if (!v || !v.detail || v.wide.matches) return false
    v.detail=false
    layout(v)
    v.root.scrollTop=v.listTop || 0
    return true
  }
  function reset() {
    if (!active) return
    active.wide.removeEventListener('change',active.resize)
    active.root.replaceChildren()
    active=null
  }
  function mount(root,opts) {
    reset()
    const page=el('div','sb-page')
    const grid=el('div','sb-grid')
    grid.hidden=true
    const v=active={root,opts,grid,mode:0,parts:[],online:opts.stationOnline,wide:matchMedia('(min-width:800px)'),
      list:el('div','sb-list'),info:el('div','sb-info'),location:el('select'),rows:el('div','sb-rows'),
      counts:el('div'),count:el('small'),state:el('small','','正在读取备件…'),search:el('input')}
    v.resize=()=>layout(v)
    v.wide.addEventListener('change',v.resize)
    const head=el('div','sb-line sb-head')
    v.state.setAttribute('role','status')
    v.refresh=button('link','刷新',()=>load(v))
    head.append(v.state,v.refresh)
    const tools=el('div','sb-tools')
    v.search.type='search'
    v.search.autocomplete='off'
    v.search.placeholder='备件、工单号、经办人'
    v.search.setAttribute('aria-label','搜索备件和流水')
    v.search.oninput=()=>{ v.order=''; apply(v) }
    v.location.setAttribute('aria-label','筛选库位')
    v.location.onchange=()=>apply(v)
    tools.append(v.search,v.location)
    const summary=el('div','sb-line')
    v.clear=button('link','清除筛选',()=>resetFilters(v))
    summary.append(v.count,v.clear)
    v.list.append(tools,v.counts,summary,v.rows)
    grid.append(v.list,v.info)
    page.append(head,grid)
    root.replaceChildren(page)
    load(v)
  }
  return {mount,update,reset,back}
})()
