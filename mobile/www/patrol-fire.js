'use strict'

window.patrolFire=(()=>{
  const {format,clock,status}=window.patrolData
  const svgNS='http://www.w3.org/2000/svg'
  function shape(tag,attrs) {
    const obj=document.createElementNS(svgNS,tag)
    for (const [key,value] of Object.entries(attrs)) obj.setAttribute(key,value)
    return obj
  }
  // Discrete detector readings are steps. Invalid samples and missing
  // reporting windows break the line instead of being drawn as normal.
  function trend(root,row,report,pin) {
    const data=report?.id===row.id?report.samples:[]
    const samples=data.filter(x=>Number.isFinite(x[1]) && x[2]!=='offline' && x[2]!=='fault')
    if (samples.length<2) {
      root.append(el('p','pt-blank',report?'有效采样不足':'暂无趋势'))
      return
    }
    const nums=samples.map(x=>x[1])
    const max=Math.max(...nums), min=Math.min(...nums)
    const span=Math.max(1,data.at(-1)[0]-data[0][0])
    const left=stamp=>Math.min(1,Math.max(0,(stamp-data[0][0])/span))
    const top=value=>max===min?50:92-84*(value-min)/(max-min)
    const graph=el('div','pt-trend'), titles=el('div','pt-scale')
    const detail=el('div','pt-cursor-caption')
    const cb=el('button','pt-release','回到最新')
    const cap=el('b'), when=el('time'), range=el('small')
    const cursor=el('i','pt-cursor'), dot=el('i','pt-spot')
    range.textContent=min===max?'无变化':format(row,min)+' – '+format(row,max)
    detail.append(when,cap,range,cb)
    const svg=shape('svg',{viewBox:'0 0 600 100',preserveAspectRatio:'none','aria-hidden':true})
    const intervals=data.slice(1).map((x,i)=>x[0]-data[i][0]).sort((a,b)=>a-b)
    const gap=Math.max(120000,intervals[Math.floor(intervals.length/2)]*2.5)
    let d='', prev
    for (const [stamp,n,state] of data) {
      const x=(600*left(stamp)).toFixed(2)
      if (!Number.isFinite(n) || state==='offline' || state==='fault') {prev=null; continue}
      const y=top(n).toFixed(2)
      const link=prev && stamp-prev<=gap
      d+=link && row.labels.length?'H'+x+'V'+y:(link?'L':'M')+x+','+y
      if (state==='alarm' || state==='attention') svg.append(shape('rect',{x,y:1,width:2,height:98,fill:'#ffb36e',opacity:0.55}))
      prev=stamp
    }
    svg.append(shape('path',{d,fill:'none',stroke:'#66d7ff','stroke-width':2,'vector-effect':'non-scaling-stroke'}))
    for (let i=0;i<=4;i++) titles.append(el('span','',clock(Math.round(data[0][0]+i*span/4)).slice(0,5)))
    function select(index,save) {
      const [stamp,n,state]=data[index]
      if (save) pin.at=stamp
      cursor.style.left=dot.style.left=left(stamp)*100+'%'
      dot.hidden=!Number.isFinite(n) || state==='offline' || state==='fault'
      if (!dot.hidden) dot.style.top=top(n)+'%'
      cap.textContent=dot.hidden?status(state):format(row,n)
      cap.dataset.state=state
      when.textContent=clock(stamp,pin.at!=null && report.minutes>360)
      cb.hidden=pin.at==null
      range.hidden=!cb.hidden
      graph.setAttribute('aria-valuenow',String(index))
      graph.setAttribute('aria-valuetext',when.textContent+' '+cap.textContent)
    }
    function closest(stamp) {
      let best=0
      for (let i=1;i<data.length;i++) if (Math.abs(data[i][0]-stamp)<Math.abs(data[best][0]-stamp)) best=i
      return best
    }
    if (pin.at!=null && pin.at<data[0][0]) pin.at=null
    cb.onclick=()=>{ pin.at=null;select(data.length-1) }
    graph.tabIndex=0
    graph.setAttribute('role','slider')
    graph.setAttribute('aria-label','消防趋势采样')
    graph.setAttribute('aria-valuemin','0')
    graph.setAttribute('aria-valuemax',String(data.length-1))
    const pick=e=>{
      const bounds=graph.getBoundingClientRect()
      select(closest(data[0][0]+span*(e.clientX-bounds.left)/bounds.width),true)
    }
    graph.onpointerdown=e=>{ graph.setPointerCapture(e.pointerId);pick(e) }
    graph.onpointermove=e=>{ if (graph.hasPointerCapture(e.pointerId)) pick(e) }
    graph.onkeydown=e=>{
      const current=Number(graph.getAttribute('aria-valuenow'))
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
      e.preventDefault()
      select(e.key==='End'?data.length-1:e.key==='Home'?0:
        Math.min(data.length-1,Math.max(0,current+(e.key==='ArrowRight'?1:-1))),true)
    }
    graph.append(svg,cursor,dot)
    root.append(detail,graph,titles)
    select(pin.at!=null?closest(pin.at):data.length-1)
  }
  function paint({host,report,row,stale,state,choose,changeTime,camera,inspect}) {
    const section=el('div','pt-fire')
    const lead=el('div','pt-lead')
    const name=el('div'), value=el('div','pt-reading')
    const reading=stale?row.lastValue??row.value:row.value
    name.append(el('small','',row.zone),el('h3','',row.name))
    value.dataset.state=stale?'offline':row.state
    value.append(el('strong','',format(row,reading)),el('small','',(stale?'上次 ':'采样 ')+clock(row.time)))
    lead.append(name,value)
    const modes=el('div','pt-segments')
    for (const n of [30,360,1440]) {
      const b=button('',n===30?'30 分钟':n/60+' 小时',()=>changeTime(n))
      b.setAttribute('aria-pressed',String(n===state.minutes))
      modes.append(b)
    }
    const link=button('pt-text','关联画面',()=>camera(row.camera))
    link.append(icon('next'))
    link.hidden=!row.camera
    const head=el('div','pt-inline')
    head.append(modes,link)
    section.append(lead,head)
    trend(section,row,report.trend,state.pin)
    const meta=el('div','pt-meta')
    meta.append(el('span','',row.id),el('span','',row.gatewayId))
    section.append(meta)
    const plant=el('div','pt-plant')
    for (const [key,title] of [['pressure','管网压力'],['level','水池液位'],['source','双电源']]) {
      const sensor=report.sensors.find(r=>r.kind===key && r.gatewayId===row.gatewayId) || report.sensors.find(r=>r.kind===key)
      if (!sensor) continue
      const b=button('',null,()=>choose(sensor.id))
      b.setAttribute('aria-pressed',String(row.id===sensor.id))
      b.dataset.state=inspect(sensor)
      b.append(el('small','',title),el('b','',b.dataset.state==='stale'?'未更新':b.dataset.state==='offline'?'离线':format(sensor,sensor.value)))
      plant.append(b)
    }
    host.replaceChildren(section,plant)
  }
  return {paint}
})()
