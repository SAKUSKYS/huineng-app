'use strict'

window.acquisitionStats = (() => {
  const {minute,hour,day,time,ymd,pad,validStats} = window.acquisitionData
  const periods=[['hour','选时'],['1','当日'],['7','7天'],['30','30天'],['90','90天'],['365','365天']]
  const number=n=>n==null ? '—' : Number(n.toFixed(3)).toLocaleString('zh-CN',{maximumFractionDigits:3})
  const when=(ms,days,full=false)=>ms==null ? '—' : (days>1 ? ymd(ms).slice(5)+' ' : '')+time(ms,full)
  const volume=n=>n.toLocaleString('zh-CN')
  let active

  function svgNode(tag,attrs={}) {
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag)
    for (const [key,val] of Object.entries(attrs)) node.setAttribute(key,val)
    return node
  }

  // The x axis is a uniform sequence of server buckets. Never connect across a blank bucket.
  function graph(root,d,value,v) {
    const rows=d.buckets, n=rows.length, s=d.summary
    const container=el('div','as-chart')
    const range=s.max-s.min
    const y=v=>range ? +(81-74*(v-s.min)/range).toFixed(2) : 44
    const x=i=>(i+.5)*600/n
    const svg=svgNode('svg',{viewBox:'0 0 600 88',preserveAspectRatio:'none','aria-hidden':'true'})
    let marks='',curve='',replay='',last=false
    rows.forEach((b,i)=>{
      if (b.count) {
        const pos=x(i).toFixed(2)
        marks+='M'+pos+' '+(y(b.max)-1)+'V'+(y(b.min)+1)
        curve+=(last?'L':'M')+pos+' '+y(b.avg)
        if (b.backfillCount) replay+='M'+pos+' 84v4'
      }
      last=!!b.count
    })
    const path=(d,color,width)=>svg.append(svgNode('path',{d,fill:'none',stroke:color,
      'stroke-width':width,'vector-effect':'non-scaling-stroke'}))
    path(marks,'#498ac5',Math.max(1,Math.min(6,300/n)))
    path(curve,'#91ceff',1.8)
    path(replay,'#ffbd75',Math.max(2,Math.min(12,500/n)))
    const cursor=svgNode('line',{y1:0,y2:88,stroke:'#e3f2ff','stroke-width':1,'vector-effect':'non-scaling-stroke'})
    const dot=svgNode('circle',{r:4,fill:'#ecf7ff',stroke:'#2576bb','stroke-width':2})
    svg.append(cursor,dot)
    const axis=el('div','aq-axis')
    const stamp=b=>d.stepMs===day?ymd(b.time).slice(5):when(b.time,d.days)
    axis.append(el('small','',stamp(rows[0])),el('small','',d.stepMs===minute?'每分钟':d.stepMs===hour?'每小时':'每日'),el('small','',stamp(rows[n-1])))
    const plot=el('div','as-plot')
    plot.tabIndex=0
    plot.setAttribute('role','slider')
    plot.setAttribute('aria-label','平均值与极值范围')
    plot.setAttribute('aria-valuemin','0')
    plot.setAttribute('aria-valuemax',n-1)
    plot.append(svg)
    const details=el('div','as-inspect')
    const info=el('div')
    const prev=button('','',()=>pick(index-1)),next=button('','',()=>pick(index+1))
    for (const [b,dir,title] of [[prev,'back','前一时段'],[next,'next','后一时段']]) {
      b.setAttribute('aria-label',title)
      b.append(icon(dir))
    }
    details.append(prev,info,next)
    container.append(plot,axis,details)
    root.append(container)
    let index
    function pick(i,manual=true) {
      index=Math.max(0,Math.min(n-1,i))
      const b=rows[index]
      if (manual) v.selected=b.time
      v.ctx.onPick(b.time)
      cursor.setAttribute('x1',x(index))
      cursor.setAttribute('x2',x(index))
      dot.setAttribute('cx',x(index))
      dot.setAttribute('cy',b.count?y(b.avg):-20)
      prev.disabled=!index
      next.disabled=index===n-1
      const detail=stamp(b)+' · '+(b.count ? '均值 '+value(b.avg,true) : '无有效记录')
      const line=b.count ? '样本 '+volume(b.count)+' · 补传 '+volume(b.backfillCount) : '样本 0'
      info.replaceChildren(el('strong','',detail),el('small','',line))
      plot.setAttribute('aria-valuenow',index)
      plot.setAttribute('aria-valuetext',detail+' · '+line)
    }
    plot.onkeydown=e=>{
      const direction={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:n-1}[e.key]
      if (direction!=null) { e.preventDefault();pick(direction) }
    }
    function seek(e) {
      const rect=plot.getBoundingClientRect()
      pick(Math.floor((e.clientX-rect.left)*n/rect.width))
    }
    plot.onclick=seek
    plot.onpointermove=e=>{ if (e.buttons===1) seek(e) }
    pick(Math.floor(((v.selected ?? s.lastAt)-d.start)/d.stepMs),false)
    return at=>pick(Math.floor((at-d.start)/d.stepMs))
  }

  function draw(v) {
    const {detail,report:d,ctx}=v
    detail.replaceChildren()
    const s=d.summary
    const contact=d.point.endsWith('.s')
    const value=(n,avg=false)=>n==null ? '—' : contact ?
      avg ? number(100*n)+'% 合闸样本' : n===1?'合闸':n===0?'分闸':number(n) :
      number(n)+(d.unit?' '+d.unit:'')
    const dates=d.days===1 ? ymd(d.start)+' · '+time(d.start)+' – '+
      (d.end===d.start+(ctx.span==='hour'?hour:day) && time(d.end)==='00:00'?'24:00':time(d.end)) :
      ymd(d.start)+' – '+ymd(d.end-1)
    const line=el('div','as-info')
    line.append(el('small','',dates),el('small','','样本 '+volume(s.count)+' · 补传 '+volume(s.backfillCount)))
    detail.append(line)
    if (s.count) {
      const metrics=el('div','as-metrics')
      let jump
      for (const [title,val,at] of [[contact?'合闸样本占比':'均值',s.avg,null],['最大值',s.max,s.maxAt],['最小值',s.min,s.minAt]]) {
        const metric=at==null ? el('div') : button('','',()=>jump(at))
        metric.append(el('small','',title),el('b','',at==null && contact?number(val*100)+'%':value(val)))
        if (at!=null) metric.append(el('small','',when(at,d.days,true)))
        metrics.append(metric)
      }
      detail.append(metrics)
      v.jump=jump=graph(detail,d,value,v)
    } else detail.append(el('p','as-empty','该时段无有效样本'))
  }

  function render(v) {
    const {host,ctx}=v
    const head=el('div','aq-subhead')
    const select=el('select','as-period')
    select.setAttribute('aria-label','历史统计周期')
    for (const [id,text] of periods) select.add(new Option(id==='hour'?pad(ctx.hour)+' 时':text,id))
    select.value=ctx.span
    select.onchange=()=>{
      ctx.onSpan(select.value)
      mount(v.host,{...v.ctx,span:select.value,focusAt:null})
    }
    head.append(el('h3','','历史统计'),select)
    const notice=el('p','as-notice')
    notice.setAttribute('role','status')
    const detail=el('div','as-detail')
    Object.assign(v,{detail,notice})
    host.replaceChildren(head,notice,detail)
    if (v.report) draw(v)
    if (v.error) notice.textContent=v.error
    if (v.busy && !v.report) {
      notice.textContent='正在读取统计…'
      if (v.reserve) detail.classList.add('as-reserve')
    }
  }

  async function load(v) {
    v.busy=true
    v.error=''
    const {row,ch,opts,date,span,hour}=v.ctx
    const spec=span==='hour' ? {days:1,hour} : {days:Number(span)}
    const route='history-statistics?point='+encodeURIComponent(row.point)+'&days='+spec.days+
      '&date='+date+(spec.hour==null?'':'&hour='+spec.hour)
    render(v)
    const result=await station.request(opts.origin,route)
    if (active!==v) return
    v.busy=false
    v.detail.classList.remove('as-reserve')
    if (result.status===401) return opts.onUnauthorized()
    if (result.status===403) return v.ctx.onForbidden()
    if (result.status===200 && validStats(result.data,row,ch,date,spec)) {
      v.report=result.data
      v.notice.textContent=''
      draw(v)
      return
    }
    const transient=!result.status || result.status>=500
    if (!transient) { v.report=null;v.detail.replaceChildren() }
    v.error=({400:'时段超出查询范围',404:'本站未提供测点统计',
      409:'本站未启用网关历史记录',200:'统计数据与所选时段不匹配'})[result.status] || '统计读取失败'
    if (v.report) v.error+=' · 保留 '+time(v.report.generatedAt,true)+' 的统计'
    v.notice.textContent=v.error
  }

  function mount(host,ctx) {
    const key=JSON.stringify([ctx.opts.origin,ctx.opts.epoch,ctx.ch.gatewayId,ctx.ch.source,ctx.row.point,ctx.date,
      ctx.span,ctx.span==='hour' ? ctx.hour : null])
    const prior=active?.key===key ? active : null
    if (prior && prior.ctx.revision===ctx.revision && !prior.error) {
      prior.ctx=ctx
      if (ctx.focusAt!=null) prior.selected=ctx.focusAt
      if (prior.selected!=null) prior.jump?.(prior.selected)
      if (host!==prior.host) {
        host.replaceChildren(...prior.host.childNodes)
        prior.host=host
      }
      return
    }
    active={host,ctx,key,report:prior?.report,selected:ctx.focusAt ?? prior?.selected,reserve:!!host.querySelector('.as-chart')}
    load(active)
  }

  return {mount,reset(){ active=null }}
})()
