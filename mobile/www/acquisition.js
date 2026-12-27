'use strict'

window.acquisition = (() => {
  const {minute,hour,day,ymd,time,clock,pad,percent,summarize,exceptions,readCoverage} = window.acquisitionData
  const wide = matchMedia('(min-width:960px)')
  let current
  const label = {all:'同网关全部缺测',gap:'部分测点缺测',replay:'含补传'}
  const make = (cls,...children)=>{
    const box=el('div',cls)
    box.append(...children)
    return box
  }
  function control(tag,title) {
    const node=el(tag)
    node.setAttribute('aria-label',title)
    return node
  }

  function toolbar(v) {
    const date=control('input','统计日期')
    date.type='date'
    date.disabled=true
    date.onchange=()=>{
      if (!date.value || !date.validity.valid || (v.report && date.value===ymd(v.report.start))) return
      v.date=date.value===date.max ? '' : date.value
      request(v,false)
    }
    const gateway=control('select','采集网关')
    gateway.disabled=true
    gateway.add(new Option('采集网关',''))
    gateway.onchange=()=>{
      v.gateway=gateway.value
      resetFilters(v)
      show(v)
    }
    const reset=button('aq-today','今天',()=>{
      if (v.busy) return
      v.date=''
      request(v,false)
    })
    const caption=el('div','aq-caption')
    const notice=el('p','aq-alert')
    notice.setAttribute('role','status')
    notice.hidden=true
    const head=make('aq-head',make('aq-date',date,reset),gateway,caption)
    const search=control('input','搜索测点、编号或设备')
    search.type='search'
    search.placeholder='测点、编号或设备'
    search.autocomplete='off'
    const device=control('select','按设备筛选采集记录')
    const tabs=make('aq-tabs')
    const summary=make('aq-summary')
    const list=make('aq-rows')
    const index=make('aq-index',summary,tabs,make('aq-tools',search,device),list)
    const detail=make('aq-detail')
    const body=make('aq-body',index,detail)
    body.hidden=true
    search.oninput=device.onchange=()=>filter(v,true)
    Object.assign(v,{calendar:date,gate:gateway,today:reset,notice,caption,search,device,tabs,summary,list,index,detail,body})
    v.host.replaceChildren(head,notice,body)
  }

  function resetFilters(v) {
    v.search.value=''
    v.device.value=''
    v.filter='all'
    v.selected=''
    v.hour=null
    v.detailOpen=false
    v.listPos=0
  }

  function status(v) {
    const {ch,opts,notice,caption}=v
    const problem=v.error || (!v.report && v.busy ? '正在读取采集记录…' : '')
    if (notice.textContent!==problem) notice.textContent=problem
    notice.hidden=!problem
    if (!v.report || !ch) return
    const liveLink=channelFor(ch.rows[0].meta,gateway())
    const now=(frame().timestamp || feed.at)+Math.max(0,Date.now()-feed.at)
    const expired=liveLink.sentAt && liveLink.staleMs && now>=liveLink.sentAt+liveLink.staleMs
    const same=liveLink.gatewayId===ch.gatewayId
    const newer=same && Number.isSafeInteger(liveLink.lastReceivedAt) && liveLink.lastReceivedAt>=(ch.lastReceivedAt||0)
    const down=feed.error || v.error || (same && expired) || (newer ? liveLink.connected===false :
      !ch.connected || (!gateway().channels?.length && opts.connected===false))
    const source=ch.source==='simulation' ? '网关上报' : '现场采集'
    const stamp=newer && !feed.error ? liveLink.lastReceivedAt : ch.lastReceivedAt
    const received=stamp==null ? '无收帧记录' :
      (ymd(stamp)===ymd(v.report.generatedAt)?'':ymd(stamp).slice(5)+' ')+time(stamp,true)+' 收帧（北京）'
    const state=down ? (v.error || feed.error ? '缓存' : '离线') : '在线'
    const text=[source,state,received].join(' · ')
    if (caption.textContent!==text) {
      caption.replaceChildren(el('span',down?'aq-warn':'aq-good',source+' · '+state),' · '+received)
    }
  }

  function options(node,items,key) {
    if (node.dataset.items!==JSON.stringify(items)) {
      node.dataset.items=JSON.stringify(items)
      node.replaceChildren(...items.map(([id,text])=>new Option(text,id)))
    }
    node.value=key
  }

  function show(v) {
    const channels=v.report.channels
    const ch=v.ch=channels.find(c=>c.gatewayId===v.gateway) ||
      channels.find(c=>c.rows.some(p=>p.point===v.selected)) || channels[0]
    if (!ch) {
      v.body.hidden=true
      v.gate.disabled=true
      v.caption.replaceChildren()
      v.error='本站暂无可核对的测点'
      window.acquisitionStats.reset()
      status(v)
      return
    }
    v.gateway=ch.gatewayId
    options(v.gate,channels.map(c=>[c.gatewayId,c.gatewayId]),v.gateway)
    v.gate.disabled=channels.length===1
    const devices=[...new Set(ch.rows.map(r=>r.meta.device).filter(Boolean))]
    options(v.device,[['','全部设备'],...devices.map(s=>[s,s])],devices.includes(v.device.value)?v.device.value:'')
    v.body.hidden=false
    status(v)
    filter(v,false)
  }

  function discard(v) {
    v.report=v.ch=v.rows=null
    v.body.hidden=true
    for (const node of [v.summary,v.list,v.detail,v.caption,v.tabs,v.device]) node.replaceChildren()
    options(v.gate,[['','采集网关']],'')
    v.gate.disabled=true
    window.acquisitionStats.reset()
  }

  function denied(v) {
    if (current!==v) return
    v.version++
    v.today.disabled=v.busy=false
    discard(v)
    resetFilters(v)
    v.error='无本站历史查看权限'
    status(v)
  }

  async function request(v,keep) {
    const version=++v.version, date=v.date
    v.busy=true
    v.requested=Date.now()
    v.error=''
    v.today.disabled=true
    if (!keep) {
      v.report=null
      v.body.hidden=true
      v.caption.replaceChildren()
      v.gate.disabled=true
      v.hour=null
      window.acquisitionStats.reset()
    }
    status(v)
    const result=await station.request(v.opts.origin,'history-quality'+(date ? '?date='+date : ''))
    if (v!==current || version!==v.version) return
    v.busy=false
    v.today.disabled=false
    if (result.status===401) return v.opts.onUnauthorized()
    const report=result.status===200 && readCoverage(result.data,date,v.opts.points,v.opts.gatewayId)
    if (!report) {
      const transient=!result.status || result.status>=500
      if (result.status===403) return denied(v)
      if (!transient) discard(v)
      v.error=({200:'采集记录与本站测点不匹配',400:'日期超出统计范围',
        404:'本站暂未提供采集质量查询',409:'本站未启用网关历史记录'})[result.status] || '采集记录读取失败'
      if (v.report) v.error+=' · 保留 '+time(v.report.generatedAt,true)+' 的记录'
      status(v)
      return
    }
    if (v.report && v.report.start!==report.start) v.hour=null
    v.report=report
    const input=v.calendar
    input.disabled=false
    const max=ymd(report.generatedAt)
    if (max!==input.max) {
      input.max=max
      input.min=ymd(report.generatedAt-30*day)
    }
    input.value=ymd(report.start)
    input.setAttribute('value',input.value)
    show(v)
  }

  function filter(v,resetScroll) {
    const q=v.search.value.trim().toLowerCase()
    const rows=v.ch.rows.filter(r=>(!v.device.value || r.meta.device===v.device.value) &&
      (!q || [r.meta.name,r.meta.device,r.point].some(s=>s?.toLowerCase().includes(q))))
    const groups={all:rows,gap:rows.filter(r=>r.missing),replay:rows.filter(r=>r.replay),stale:rows.filter(r=>r.stale)}
    const filters=[['all','全部'],['gap','缺测'],['replay','补传'],['stale','失效']]
    if (v.ch.intervals) {
      groups.interval=rows.filter(r=>r.info)
      filters.push(['interval','长间隔'])
    } else if (v.filter==='interval') v.filter='all'
    v.tabs.replaceChildren(...filters.map(([key,title])=>{
      const b=button('','',()=>{
        if (v.filter!==key) { v.filter=key; v.hour=null; v.span='hour'; filter(v,true) }
      })
      b.append(el('span','',title),el('span','',groups[key].length))
      b.dataset.filter=key
      b.setAttribute('aria-pressed',v.filter===key)
      return b
    }))
    const match=groups[v.filter]
    const total=match.reduce((n,p)=>n+p.total,0)
    const missing=match.reduce((n,p)=>n+p.missing,0)
    const first=v.ch.observedFrom
    const windowText=first==null ? '暂无已统计分钟' :
      time(first)+' – '+clock((v.report.end-v.report.start)/minute)
    v.summary.replaceChildren(make('aq-total',el('strong','',percent(total,missing)),el('small','','分钟覆盖率')),
      make('aq-range',el('span','',match.length+' 个测点'),el('small','',windowText)))
    const firstOpen=!v.rows && !!v.selected
    const last=resetScroll?0:v.list.scrollTop
    v.rows=match
    v.list.replaceChildren()
    let count=0
    function batch() {
      const subset=match.slice(count,count+50)
      count+=subset.length
      v.limit=count
      for (const row of subset) {
        const b=button('aq-row','',()=>choose(v,row))
        b.dataset.id=row.point
        const title=el('strong')
        const name=el('small')
        highlight(title,row.meta.name || row.point,q)
        highlight(name,[row.meta.device,row.point].filter(Boolean).join(' · '),q)
        const value=row.missing ? '缺 '+row.missing+' 分' : row.replay ? '补传 '+row.replay+' 分' :
          row.total ? (row.total-row.missing)+' 分钟' : '无记录'
        b.append(make('aq-name',title,name),make('aq-rate',el('b',row.missing?'aq-gap':'',row.rate),
          el('small',row.replay?'aq-warn':'',value)),icon('next'))
        if (row.stale) title.prepend(el('span','aq-stale','失效'))
        if (row.info) title.append(el('span','aq-flag','长间隔 '+row.info.count))
        if (row.incomplete) title.append(el('span','aq-flag','待核对'))
        v.list.append(b)
      }
      if (count<match.length) {
        const more=button('aq-more','更多测点 · '+count+' / '+match.length,()=>{ more.remove();batch();mark(v) })
        v.list.append(more)
      }
    }
    if (match.length) {
      const row=match.find(p=>p.point===v.selected) || match[0]
      const limit=Math.min(match.length,Math.max(resetScroll?0:v.limit||0,match.indexOf(row)+1))
      do {
        v.list.querySelector('.aq-more')?.remove()
        batch()
      } while (count<limit)
      if (row.point!==v.selected) { v.hour=null; v.span='hour' }
      v.selected=row.point
      mark(v)
      paintDetail(v,row)
    } else {
      window.acquisitionStats.reset()
      v.list.append(el('p','empty','没有匹配的测点'))
      v.detail.replaceChildren(el('p','empty','暂无测点记录'))
      v.detailOpen=false
    }
    layout(v)
    v.list.scrollTop=last
    if (firstOpen && wide.matches) revealRow(v)
  }

  function revealRow(v) {
    v.list.querySelector('.aq-row[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
  }

  function mark(v) {
    for (const b of v.list.querySelectorAll('.aq-row')) b.setAttribute('aria-pressed',b.dataset.id===v.selected)
  }

  function layout(v) {
    const detail=v.detailOpen || wide.matches
    v.index.hidden=detail && !wide.matches
    v.detail.hidden=!detail
    if (!detail) window.acquisitionStats.reset()
  }

  function choose(v,row) {
    if (!wide.matches) v.listPos=$('content').scrollTop
    v.detailOpen=true
    if (v.selected!==row.point) { v.hour=null; v.span='hour' }
    v.selected=row.point
    mark(v)
    layout(v)
    paintDetail(v,row)
    if (wide.matches) v.detail.scrollTop=0
    else $('content').scrollTop=0
  }

  function back() {
    const v=current
    if (!v || wide.matches || !v.detailOpen) return false
    v.detailOpen=false
    layout(v)
    $('content').scrollTop=v.listPos || 0
    if (v.listPos==null) revealRow(v)
    return true
  }

  function intervalSpan(t) {
    if (t<minute) return t/1000+' 秒'
    if (t<hour) return Math.floor(t/minute)+' 分 '+Math.floor(t/1000)%60+' 秒'
    if (t<day) return Math.floor(t/hour)+' 小时 '+Math.floor(t/minute)%60+' 分'
    return Math.floor(t/day)+' 天 '+Math.floor(t/hour)%24+' 小时'
  }

  function intervalList(v,row,hourView) {
    const box=make('aq-intervals')
    if (row.incomplete) box.append(el('small','aq-warn','采样间隔明细待核对，请刷新。'))
    if (!row.info) return box
    const {longest,latest,count}=row.info
    const stamp=t=>(t<v.report.start ? ymd(t).slice(5)+' ' : '')+time(t,true)
    const threshold=v.ch.intervals.thresholdMs/1000
    box.append(make('aq-interval-title',el('strong','','长间隔 '+count+' 次'),
      el('small','','≥ '+threshold+' 秒'+(count>8?' · 最长及最近 8 次':''))))
    const list=make('aq-interval-list')
    for (const [before,after] of [longest,...latest.filter(pair=>pair[1]!==longest[1])]) {
      const i=Math.floor((after-v.report.start)/minute)
      const b=button('','',()=>hourView(Math.floor(i/60),true,i))
      b.dataset.minute=i
      b.append(el('span','',stamp(before)+' → '+stamp(after)),
        el('b','',(after===longest[1]?'最长 ':'')+intervalSpan(after-before)),icon('next'))
      list.append(b)
    }
    box.append(list)
    return box
  }

  function paintDetail(v,row) {
    if (!wide.matches && !v.detailOpen) { v.detail.replaceChildren(); return }
    const {detail,report}=v
    const prior=detail.scrollTop
    const title=el('strong','',row.meta.name || row.point)
    const prev=button('aq-back','',back)
    prev.append(icon('back'))
    prev.setAttribute('aria-label','返回测点列表')
    const link=button('aq-point','测点详情',()=>v.opts.openPoint(row.point,link))
    link.append(icon('next'))
    const top=make('aq-title',prev,make('aq-name',title,el('small','',[row.meta.device,row.point].filter(Boolean).join(' · '))),link)
    if (row.stale) title.append(el('span','aq-stale','失效'))
    const metrics=make('aq-metrics')
    for (const [label,value,color] of [
      ['分钟覆盖',row.rate,''],['缺测分钟',row.total?row.missing:'—','aq-gap'],
      ['最长缺测',row.total?row.longest:'—',''],['补传分钟',row.total?row.replay:'—','aq-warn']
    ]) metrics.append(make('',el('small','',label),el('b',Number(value)>0?color:'',value)))
    const runs=exceptions(row)
    const issues=make('aq-issues')
    const legend=make('aq-legend')
    for (const [id,text] of [['1','有记录'],['2','含补传'],['0','缺测'],['-','未统计']]) {
      const item=el('span','',text)
      item.dataset.state=id
      legend.append(item)
    }
    const hours=make('aq-hours')
    const track=button('aq-track','',()=>{})
    const caption=make('aq-axis')
    const stats=make('aq-stats')
    const maxHour=Math.min(23,Math.floor((report.generatedAt-report.start)/hour))
    const last=runs[runs.length-1]
    const peak=row.info && Math.floor((row.info.longest[1]-report.start)/hour)
    const initial=peak!=null && (v.filter==='interval' || !last) ? peak : last ? Math.floor((last.end-1)/60) : maxHour
    const head=make('aq-subhead',el('h3','','分钟分布'),legend)
    const intervals=intervalList(v,row,hourView)
    const timeline=make('aq-timeline',head,hours,track,caption,intervals,issues)
    detail.replaceChildren(top,metrics,timeline,stats)
    function hourView(h,click,focus) {
      if (click) { v.hour=h; v.span='hour' }
      for (const [i,b] of Array.from(hours.children).entries()) b.setAttribute('aria-pressed',i===h)
      const part=row.minutes.slice(60*h,60*h+60)
      const values=Array.from(part,m=>{
        const cell=el('i')
        cell.dataset.state=m
        return cell
      })
      const pairs=intervals.querySelectorAll('button')
      for (const b of pairs) {
        const i=Number(b.dataset.minute)-60*h
        if (values[i]) values[i].dataset.interval='true'
        b.setAttribute('aria-pressed','false')
      }
      track.replaceChildren(...values)
      track.onclick=e=>{
        const rect=track.getBoundingClientRect()
        const i=e.detail ? Math.max(0,Math.min(59,Math.floor((e.clientX-rect.left)*60/rect.width))) :
          Math.max(0,part.search(/[012]/))
        if (60*h+i<=(report.generatedAt-report.start)/minute) hourView(h,true,60*h+i)
      }
      function marker(ms) {
        const i=Math.floor((ms-report.start)/minute)-60*h
        track.querySelector('.selected')?.classList.remove('selected')
        if (v.span==='hour' && values[i]) values[i].classList.add('selected')
        for (const b of pairs) b.setAttribute('aria-pressed',v.span==='hour' && Number(b.dataset.minute)===60*h+i)
      }
      const s=summarize(part)
      track.setAttribute('aria-label',pad(h)+' 时，缺测 '+s.missing+' 分钟，含补传 '+s.replay+' 分钟')
      caption.replaceChildren(...[0,15,30,45,60].map(i=>el('small','',clock(h*60+i))))
      for (const b of issues.querySelectorAll('button')) b.classList.toggle('active',Number(b.dataset.hour)===h)
      window.acquisitionStats.mount(stats,{row,ch:v.ch,date:ymd(report.start),hour:h,span:v.span,
        focusAt:focus==null?null:report.start+focus*minute,onPick:marker,onForbidden:()=>denied(v),
        onSpan:span=>{ v.span=span; marker(-1) },opts:v.opts,revision:v.version})
    }
    for (let h=0;h<24;h++) {
      const part=row.minutes.slice(60*h,60*h+60)
      const s=summarize(part)
      const b=button('',pad(h),()=>hourView(h,true))
      b.dataset.hour=h
      b.dataset.state=s.missing?'0':s.replay?'2':s.total?'1':'-'
      b.disabled=h>maxHour
      b.setAttribute('aria-label',pad(h)+' 时'+(s.total?' · 缺测 '+s.missing+' 分钟 · 补传 '+s.replay+' 分钟':' · 未统计'))
      hours.append(b)
    }
    if (runs.length) {
      for (const run of runs.reverse()) {
        const h=Math.floor(run.start/60)
        const b=button('','',()=>hourView(h,true,run.start))
        b.dataset.hour=h
        b.append(el('span',run.kind==='replay'?'aq-warn':'aq-gap',label[run.kind]),
          el('span','',clock(run.start)+' – '+clock(run.end)),el('small','',(run.end-run.start)+' 分'),icon('next'))
        issues.append(b)
      }
    } else if (!row.total) issues.append(el('small','','当日尚无可核对的完整分钟'))
    hourView(v.hour ?? initial,false)
    detail.scrollTop=prior
  }

  function reset() {
    window.acquisitionStats.reset()
    if (current) current.host.replaceChildren()
    current=null
  }

  function mount(host,opts) {
    const id=JSON.stringify([opts.origin,opts.epoch,opts.focusPoint,opts.source,opts.gatewayId,
      opts.points.map(p=>[p.id,p.gatewayId,p.device,p.unit,p.name])])
    if (current && (current.id!==id || current.host!==host)) reset()
    if (current) {
      const refresh=current.opts.refresh!==opts.refresh
      current.opts=opts
      status(current)
      if (!current.busy && (refresh || (!opts.manual && Date.now()-current.requested>=60000))) request(current,true)
      return
    }
    const v=current={host,opts,id,version:0,filter:'all',date:'',gateway:'',selected:opts.focusPoint,
      detailOpen:!!opts.focusPoint,hour:null,span:'hour'}
    toolbar(v)
    request(v,false)
  }

  wide.addEventListener('change',()=>{
    const v=current
    if (!v?.report || v.body.hidden) return
    layout(v)
    const row=v.rows.find(p=>p.point===v.selected)
    if (row && !v.detail.hidden) paintDetail(v,row)
  })
  return {mount,reset,back}
})()
