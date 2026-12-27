'use strict'

window.patrolDesk=(()=>{
  const {parse,clock,format,status,label,frameIndex}=window.patrolData
  const wide=matchMedia('(min-width:840px)')
  const sections=[['fire','消防监测','fire'],['equipment','设备监控','camera'],['vision','智能设备','scan']]
  const names={fire:'消防监测',equipment:'设备实时监控',vision:'智能设备'}
  const permitted=()=>sitePermission('monitor.view') && (session.mode==='authenticated' || localOperator())
  const make=(cls,...kids)=>{ const n=el('div','pt-'+cls);n.append(...kids);return n }
  const next=(cls,title,fn)=>{const b=button('pt-'+cls,title,fn);b.append(icon('next'));return b}
  const mark=(tag,text,term)=>{const n=el(tag);highlight(n,text,term);return n}
  const select=(b,ok)=>b.setAttribute('aria-pressed',String(!!ok))
  const toggle=(title,active,fn)=>{const b=button('',title,fn);select(b,active);return b}
  let current=null
  function shortcuts() {
    const root=$('shortcuts')
    if (!permitted()) { $('patrolLinks')?.remove();return }
    if ($('patrolLinks')) return
    const links=block('patrolLinks')
    for (const [mode,title,symbol] of sections) {
      const b=button('',title,()=>open(mode,b))
      b.prepend(icon(symbol))
      b.dataset.monitor=mode
      links.append(b)
    }
    root.append(links)
  }
  function open(mode,anchor,device='') {
    if (!permitted()) return
    openSheet('patrol',{mode,device},anchor)
  }
  function dispose(v,all=true) {
    for (const [id,p] of v.players) {
      if (!all && !p.failed()) continue
      p.destroy()
      v.players.delete(id)
    }
    if (all) v.more.clear()
  }
  function stop(v) {
    clearTimeout(v.timer)
    clearTimeout(v.aging)
    clearTimeout(v.rotate)
    v.serial++
  }
  function detach() {
    const v=current
    if (!v) return
    current=null
    stop(v)
    dispose(v)
    $('patrolRefresh').onclick=null
  }
  function enter(mode,options={}) {
    if (!current) return
    const {page,panel}=current
    const fromPoint=options.fromPoint
    detach()
    page.patrol={mode,fromPoint,requested:options.device || '',id:options.id || '',query:'',zone:'',filter:'all',
      events:!!options.events,at:options.at||0,index:-1,minutes:30,pin:{},min:0,focus:'',
      layout:options.id || options.device || mode!=='equipment' || !wide.matches ? 1 : 4}
    mount(panel,page)
    $('detailTitle').textContent=names[mode]
  }
  function mount(panel,page) {
    if (!permitted()) { detach();panel.replaceChildren(el('p','empty','本站监测不可用'));return }
    if (current?.page===page && current.panel===panel) {
      if (current.report && current.s.mode!=='fire' && current.lastKey===requestPath(current.s)) readings(current)
      return
    }
    detach()
    const v=current={page,panel,epoch,serial:0,players:new Map(),more:new Map(),s:page.patrol,stale:false,error:''}
    if (!v.s) return enter(page.id.mode,{device:page.id.device})
    const s=v.s
    const modeBar=make('modes')
    for (const [mode,title,symbol] of sections) {
      const b=toggle(title,mode===s.mode,()=>{if (mode!==s.mode) enter(mode)})
      b.dataset.monitor=mode
      b.prepend(icon(symbol))
      modeBar.append(b)
    }
    const stamp=el('time','pt-clock'), error=make('error'), summary=make('summary')
    error.setAttribute('role','status')
    const filters=make('filters'), list=make('list'), search=el('input')
    search.type='search'
    search.autocomplete='off'
    search.placeholder=s.mode==='fire'?'测点、区域或编号':'镜头、区域或设备'
    search.setAttribute('aria-label','搜索'+search.placeholder)
    search.value=s.query
    search.oninput=()=>{s.query=search.value;if(v.report) directory(v,true)}
    const zone=el('select')
    zone.setAttribute('aria-label','区域筛选')
    zone.onchange=()=>{s.zone=zone.value;directory(v,true)}
    const pick=make('pick',make('search',icon('search'),search),zone)
    const aside=make('directory',filters,pick,list)
    const toolbar=make('toolbar'), wall=make('wall'), layers=make('layers'), chips=make('chips'), controls=make('controls')
    const devices=make('devices'), fire=make('fire-body'), blank=el('p','pt-blank','正在读取站点…')
    const stage=make('stage',toolbar,wall,controls,make('inspection',layers,chips),devices,fire,blank)
    const split=make('split',aside,stage)
    const root=make('desk',modeBar,error,summary,split)
    root.dataset.view=s.mode
    panel.replaceChildren(root)
    const refresh=$('patrolRefresh')
    refresh.onclick=()=>{dispose(v,false);load(v)}
    $('patrolStamp').replaceChildren(stamp)
    v.ui={root,stamp,error,summary,aside,filters,pick,list,search,zone,stage,split,toolbar,wall,controls,layers,chips,devices,fire,blank}
    empty(v,'正在读取站点…')
    load(v)
  }
  function empty(v,message) {
    const ui=v.ui
    dispose(v)
    ui.blank.textContent=message
    ui.blank.hidden=false
    ui.summary.hidden=ui.filters.hidden=ui.pick.hidden=true
    ui.toolbar.hidden=ui.controls.hidden=ui.layers.hidden=ui.chips.hidden=ui.devices.hidden=ui.fire.hidden=ui.wall.hidden=true
    ui.list.replaceChildren()
    ui.aside.hidden=true
    ui.split.classList.add('pt-empty')
    ui.stamp.textContent=''
  }
  function valid(v,n) {
    return current===v && v.epoch===epoch && v.page===selected && n===v.serial && !document.hidden
  }
  function rows(v) {return v.s.mode==='fire'?v.report.sensors:v.report.cameras}
  function active(v) {return rows(v).find(r=>r.id===v.s.id)}
  function stateOf(v,row) {return v.stale?'stale':row.state}
  function onError(v,msg,keep) {
    v.error=msg
    v.stale=true
    v.rolling=false
    clearTimeout(v.rotate)
    if (!keep) {
      v.report=null
      v.rolling=false
      clearTimeout(v.rotate)
      clearTimeout(v.aging)
    }
    if (!v.report) {
      empty(v,msg)
      if (v.s.at) v.ui.blank.append(button('pt-text','返回实时',()=>live(v)))
      else if (v.s.id) v.ui.blank.append(button('pt-text','查看全部',()=>enter(v.s.mode)))
    } else paint(v)
    v.ui.error.hidden=!v.report
  }
  function restart(v) {
    stop(v)
    v.ui.error.hidden=true
    v.rolling=false
    v.ui.split.scrollTop=v.ui.stage.scrollTop=0
    v.ui.stage.querySelectorAll('.pt-position').forEach(b=>b.disabled=true)
    v.aging=setTimeout(()=>{if (v===current) onError(v,'监测更新超时',false)},8000)
    load(v)
  }
  function requestPath(s,id=s.id) {
    const key=s.mode+'-monitoring'
    return id ? key+(s.mode==='fire'?'?point='+id+'&minutes='+s.minutes:
      '?camera='+id+(s.at?'&at='+s.at:'')) : key
  }
  function authLost() {
    clear()
    entry('credentials','会话已过期，请重新登录。')
  }
  async function load(v) {
    if (!v || v!==current || document.hidden) return
    clearTimeout(v.timer)
    const s=v.s, n=++v.serial
    const key=s.id
    const ui=v.ui
    ui.root.setAttribute('aria-busy','true')
    const {status:code,data}=await station.request(origin,requestPath(s))
    if (!valid(v,n)) return
    ui.root.setAttribute('aria-busy','false')
    if (code===401) return authLost()
    if (code===403 || !permitted()) return onError(v,'无本站监测权限',false)
    if (code===410) return onError(v,'该画面已超出回看范围',false)
    if (code===404) return onError(v,key?'本站未找到该对象':'本站未开通此模块',false)
    const result=code===200?parse(data,s.mode,key,s.at,s.minutes):null
    if (!result) {
      onError(v,code===200?'站点监测数据格式异常':'监测连接中断',!!v.report && v.lastKey===requestPath(s))
      v.timer=setTimeout(()=>load(v),4500)
      return
    }
    v.report=result
    v.lastKey=requestPath(s)
    v.error=''
    v.stale=false
    ui.error.hidden=true
    clearTimeout(v.aging)
    v.aging=setTimeout(()=>{
      if (v===current && !document.hidden) onError(v,'监测更新超时',true)
    },8000)
    const list=rows(v)
    if (list.length && !key) {
      const requested=s.requested && list.find(c=>c.devices?.includes(s.requested))
      const preferred=s.mode==='fire' ?
        list.find(p=>p.state==='alarm') || list.find(p=>p.state==='attention') || list.find(p=>p.kind==='pressure') : null
      s.id=(requested || preferred || list[0]).id
      if (s.requested && !requested) v.unbound=true
      if (s.mode!=='equipment' || result.mode==='ingest') {
        if (s.mode!=='fire') previewList(v)
        return load(v)
      }
      v.lastKey=requestPath(s)
    }
    if (!list.length || !active(v)) {
      onError(v,s.mode==='fire'?'未收到消防采样':'未收到镜头信息',false)
      v.timer=setTimeout(()=>load(v),3000)
      return
    }
    if (s.mode!=='fire' && s.at && active(v).source==='model' && s.index<0) s.index=frameIndex(active(v),s.at)
    if (s.mode==='vision' && result.mode==='simulation' && !result.track && active(v).state!=='offline') {
      onError(v,'未收到对应轨迹',true)
    } else paint(v)
    if (s.layout===4 && result.mode==='ingest' && s.mode==='equipment') {
      // The bridge has a bounded worker pool. Read at most two auxiliary cameras at once.
      const waiting=visibleCameras(v).filter(c=>c.id!==s.id)
      while (waiting.length && valid(v,n)) {
        await Promise.all(waiting.splice(0,2).map(async c=>{
          const r=await station.request(origin,requestPath(s,c.id))
          if (!valid(v,n)) return
          if (r.status===401) return authLost()
          if (r.status===403) {stop(v);return onError(v,'无本站监测权限',false)}
          const next=r.status===200?parse(r.data,s.mode,c.id):null
          if (next?.frame) v.more.set(c.id,next)
          else v.more.delete(c.id)
          drawWall(v)
        }))
      }
    }
    if (valid(v,n)) v.timer=setTimeout(()=>load(v),s.at?4000:result.mode==='ingest' && s.mode!=='fire'?1000:3000)
  }
  function previewList(v) {
    v.ui.filters.hidden=v.ui.pick.hidden=v.ui.aside.hidden=false
    v.ui.split.classList.remove('pt-empty')
    directory(v)
  }
  function choose(v,id,at=0) {
    if (!v.report || !id) return
    const s=v.s
    if (!at && s.id===id && !s.at) {
      v.ui.split.scrollTop=0
      return
    }
    v.unbound=false
    if (s.id!==id) { s.recognition=undefined; s.min=0 }
    s.id=id;s.at=at;s.index=-1;s.focus='';s.pin={}
    if (at) s.layout=1
    if (s.layout===4 && s.mode==='equipment' && v.report.mode==='simulation') {
      // Keep in-view decoders alive when changing the telemetry focus.
      paint(v)
      restart(v)
      return
    }
    if (s.mode!=='fire') {
      v.ui.chips.replaceChildren()
      v.ui.layers.hidden=true
      dispose(v)
      v.ui.blank.textContent='正在读取画面…'
      v.ui.blank.hidden=false
      v.ui.controls.hidden=v.ui.chips.hidden=v.ui.devices.hidden=true
    }
    directory(v)
    restart(v)
  }
  function live(v) {
    const s=v.s
    s.at=0;s.index=-1;s.focus=''
    if (v.report) v.ui.controls.replaceChildren()
    restart(v)
  }
  function directory(v,top=false) {
    const {s,ui}=v, list=rows(v)
    const fire=s.mode==='fire', events=s.events && s.mode!=='equipment'
    const filters=ui.filters
    const match=(key,r)=>{
      const state=stateOf(v,r)
      if (key==='all') return true
      if (key==='live') return state!=='offline' && state!=='stale'
      if (key==='issue') return ['alarm','attention','fault'].includes(state)
      return state===key
    }
    const tabs=fire?[['all','全部'],['issue','异常'],['offline','离线'],['events','事件']]:
      [['all','镜头'],['live','在线'],['offline','离线'],...(s.mode==='vision'?[['events','事件']]:[])]
    const items=tabs.map(([k,name])=>[k,name+' '+(k==='events'?v.report.events.length:list.filter(r=>match(k,r)).length)])
    const key=JSON.stringify([items,s.filter,events])
    if (v.dirKey!==key) {
      filters.replaceChildren(...items.map(([key,title])=>toggle(title,events?key==='events':s.filter===key,()=>{
        s.events=key==='events'
        s.filter=s.events?'all':key
        directory(v,true)
      })))
      v.dirKey=key
    }
    const zones=Array.from(new Set(list.map(x=>x.zone)))
    if (JSON.stringify(zones)!==v.zoneKey) {
      ui.zone.replaceChildren(new Option('全部区域',''),...zones.map(zone=>new Option(zone,zone)))
      if (!zones.includes(s.zone)) s.zone=''
      ui.zone.value=s.zone
      v.zoneKey=JSON.stringify(zones)
    }
    const term=s.query.trim().toLowerCase()
    const byId=new Map(list.map(r=>[r.id,r]))
    const prior=ui.list.scrollTop
    const frag=document.createDocumentFragment()
    const prevFocus=ui.list.contains(document.activeElement)?document.activeElement.dataset.key:''
    let count=0
    for (const item of events?v.report.events:list) {
      if ((s.zone && item.zone!==s.zone) || (!events && !match(s.filter,item))) continue
      const ref=events?byId.get(fire?item.point:item.camera):item
      const assigned=ref?.devices || []
      const equipment=allPoints().filter(p=>assigned.includes(p.id.split('.')[0])).map(p=>p.device)
      const name=events?item.title:item.name
      const matchName=term && [...assigned,...equipment].find(t=>t && t.toLowerCase().includes(term))
      const sub=(events?clock(item.time,true)+' · ':'')+item.zone+
        (matchName?' · '+matchName:term && ref?.id.toLowerCase().includes(term)?' · '+ref.id:'')
      if (term && !(name+' '+sub).toLowerCase().includes(term)) continue
      const state=events?(fire?item.level:'record'):stateOf(v,item)
      const target=events?item.camera:item.id
      const review=events && (fire?(v.report.mode==='simulation'?item.time:item.imageAt):item.time)
      const b=button('pt-row','',()=>{
        if (fire && events && target && review) {
          enter('vision',{id:target,at:review,events:true,fromPoint:item.point})
        } else if (events && fire) choose(v,item.point)
        else choose(v,target,review||0)
      })
      b.dataset.key=item.id
      b.dataset.state=state
      select(b,events?s.at===review && s.id===target:target===s.id)
      const identity=make('item',mark('b',name,term),mark('small',sub,term))
      const end=events?(fire?(item.endedAt?'已恢复':status(state)):'回看'):state==='stale'?'未更新':
        fire?(state==='offline'||state==='fault'?status(state):format(item,item.value)):state==='normal'?'在线':status(state)
      const side=make('end',el('b','',end))
      if (events && fire && target && review) side.append(el('small','','回看'))
      if (events && !fire && Number.isFinite(item.score) && item.score>=0 && item.score<=1)
        side.append(el('small','',(item.score*100).toFixed(1)+'%'))
      if (!events && !fire) side.append(el('small','',clock(item.time)))
      b.append(el('i','pt-dot'),identity,side,icon('next'))
      frag.append(b)
      count++
    }
    if (!count) frag.append(el('p','pt-blank',s.query || s.zone ? '没有匹配的记录':events?'暂无事件':'暂无记录'))
    ui.list.replaceChildren(frag)
    if (prevFocus) Array.from(ui.list.children).find(b=>b.dataset.key===prevFocus)?.focus({preventScroll:true})
    ui.list.scrollTop=top?0:prior
  }
  function paint(v) {
    const {s,report,ui}=v, row=active(v)
    if (!row) return
    const fire=s.mode==='fire'
    const valid=rows(v).filter(r=>r.state!=='offline')
    const last=Math.max(...rows(v).map(r=>r.time))
    ui.stamp.textContent=(v.stale?'上次 ':'更新 ')+clock(last)
    ui.stamp.dataset.state=v.stale?'offline':'normal'
    ui.error.textContent=v.error || (v.unbound?'该设备未关联镜头，当前显示本站列表':'')
    ui.error.hidden=!ui.error.textContent
    ui.blank.hidden=true
    ui.summary.hidden=!fire || v.stale
    ui.controls.hidden=ui.toolbar.hidden=ui.wall.hidden=ui.devices.hidden=fire
    ui.fire.hidden=!fire
    ui.chips.hidden=s.mode!=='vision'
    ui.stage.classList.toggle('pt-model-vision',s.mode==='vision' && row.source==='model')
    ui.stage.classList.toggle('pt-replay',!!s.at)
    previewList(v)
    if (fire) {
      const states=[['normal','正常'],['alarm','火警'],['attention','预警'],['fault','故障'],['offline','离线']]
      ui.summary.replaceChildren(...states.map(([key,title])=>{
        const b=toggle('',!s.events && s.filter===key,()=>{
          s.filter=s.filter===key?'all':key;s.events=false
          paint(v);ui.list.scrollTop=0
          if (!wide.matches) ui.aside.scrollIntoView({block:'start'})
        })
        b.dataset.state=key
        b.append(el('span','',title),el('b','',report.sensors.filter(r=>stateOf(v,r)===key).length))
        return b
      }))
      patrolFire.paint({host:ui.fire,report,row,stale:v.stale || row.state==='offline',state:s,
        choose:id=>choose(v,id),inspect:r=>stateOf(v,r),
        changeTime:minutes=>{s.minutes=minutes;s.pin={};restart(v)},
        camera:id=>enter('equipment',{id})})
      return
    }
    toolbar(v,valid.length)
    layers(v)
    drawWall(v)
    controls(v)
    readings(v)
  }
  function toolbar(v,count) {
    const {ui,s}=v, row=active(v), list=rows(v)
    const top=ui.toolbar
    const heading=make('current',el('b','',s.at?'事件回看':row.zone),
      el('small','',s.at?clock(s.at,true):v.stale?'上次画面':count+' / '+list.length+' 在线'+(s.layout===4 && v.report.mode==='simulation'?' · 三维巡检':'')))
    const tools=make('tools')
    if (s.mode==='equipment') {
      const multi=s.layout===4
      const m=button('pt-tool',multi?'单画面':'四画面',()=>{
        v.rolling=false
        clearTimeout(v.rotate)
        s.layout=multi?1:4
        paint(v)
        if (v.report.mode==='ingest') load(v)
      })
      m.disabled=list.length<2
      tools.append(m)
      if (multi && list.length>4) {
        const auto=toggle('轮巡',v.rolling,()=>{
          v.rolling=!v.rolling
          if (v.rolling) rotate(v)
          else clearTimeout(v.rotate)
          toolbar(v,count)
        })
        tools.append(auto)
      }
      tools.append(button('pt-tool','识别',()=>enter('vision',{id:s.id})))
    } else if (s.at) {
      const b=button('pt-tool','返回实时',()=>live(v))
      b.id='patrolLive'
      tools.append(b)
    } else {
      const b=button('pt-tool','定格',()=>{
        const p=v.players.get(row.id), pos=p?.position()
        if (row.source==='model') {
          s.at=v.report.generatedAt
          s.index=pos??frameIndex(row,s.at)
          paint(v)
        } else if (pos) choose(v,row.id,pos)
      })
      b.disabled=v.stale || row.state==='offline' || row.source==='camera' && !v.report.frame
      tools.append(b)
    }
    const expand=button('pt-tool','',()=>{
      v.large=!v.large
      ui.root.classList.toggle('pt-expanded',v.large)
      toolbar(v,count)
    })
    expand.setAttribute('aria-label',v.large?'退出画面放大':'放大画面')
    expand.append(icon(v.large?'fit':'expand'))
    tools.append(expand)
    top.replaceChildren(heading,tools)
  }
  function rotate(v) {
    clearTimeout(v.rotate)
    if (current!==v || !v.rolling || !v.report || document.hidden || v.stale) return
    v.rotate=setTimeout(()=>{
      if (current!==v || !v.report || v.stale) return
      const list=rows(v)
      const start=list.findIndex(r=>r.id===v.s.id)
      const id=list[(start+4>=list.length?0:start+4)].id
      choose(v,id)
      v.rolling=true
      rotate(v)
    },12000)
  }
  function visibleCameras(v) {
    const list=rows(v), row=active(v)
    if (v.s.layout!==4) return [row]
    const i=list.indexOf(row)
    const first=Math.max(0,Math.min(list.length-4,4*Math.floor(i/4)))
    return list.slice(first,first+4)
  }
  function useRecognition(v) {
    const d=active(v)?.detector
    return !!d && (v.s.recognition ?? (d.hitFrames>0))
  }
  function confidence(v,minimum=0) {
    const input=el('select')
    input.setAttribute('aria-label','最低置信度')
    for (const n of [minimum,...[25,50,70,80,85,90,95].filter(n=>n>minimum)]) {
      input.append(new Option(n?'≥ '+n+'%':'全部置信度',n))
    }
    input.value=String(Math.max(v.s.min,minimum))
    input.onchange=()=>{
      v.s.min=Number(input.value)
      v.s.focus=''
      layers(v)
      drawWall(v)
    }
    return input
  }
  function layers(v) {
    const {s,ui}=v, row=active(v), host=ui.layers
    const layer=v.report.track?.recognition
    host.hidden=s.mode!=='vision' || !row.detector || !layer
    if (host.hidden) return
    const recognition=useRecognition(v)
    const minimum=row.detector.minScore/100
    const key=[row.id,layer.clipSha256,layer.sha256,minimum].join('/')
    if (host.dataset.key!==key) {
      const switches=make('switches')
      switches.setAttribute('role','group')
      switches.setAttribute('aria-label','画面图层')
      for (const [name,detect] of [['人员识别',true],['模型标注',false]]) {
        const b=toggle(name,recognition===detect,()=>{
          s.recognition=detect
          s.focus=''
          layers(v)
          drawWall(v)
        })
        switches.append(b)
      }
      const peak=button('pt-peak','最佳帧',()=>{
        const i=Number(peak.dataset.index)
        if (i<0 || peak.disabled || !v.report) return
        if (!s.at) s.at=v.report.generatedAt
        s.index=i
        paint(v)
      })
      peak.prepend(icon('image'))
      peak.setAttribute('aria-label','定位最高置信度帧')
      host.replaceChildren(switches,confidence(v,minimum),peak)
      host.dataset.key=key
    }
    const [switches,threshold,peak]=host.children
    select(switches.firstChild,recognition)
    select(switches.lastChild,!recognition)
    threshold.hidden=peak.hidden=!recognition
    if (!recognition) return
    threshold.value=String(Math.max(s.min,minimum))
    let best=0,index=-1
    layer.frames.forEach((boxes,i)=>{
      for (const box of boxes) if (box[4]>best && box[4]>=s.min*100) { best=box[4];index=i }
    })
    peak.dataset.index=String(index)
    peak.disabled=index<0 || v.stale || (!s.at && row.state==='offline')
    peak.title=index<0?'当前阈值无检出':'定位到第 '+(index+1)+' 帧'
  }
  function drawWall(v) {
    if (!v.report || current!==v) return
    const {s,ui}=v, cameras=visibleCameras(v)
    const inspect=s.mode==='vision'
    const clipDigest=inspect?v.report.track?.recognition?.clipSha256:undefined
    ui.wall.classList.toggle('pt-multi',cameras.length>1)
    for (const [id,p] of v.players) {
      if (clipDigest!==p.clipDigest || !cameras.some(c=>c.id===id && c.source===p.kind)) {
        p.destroy();v.players.delete(id);v.more.delete(id)
      }
    }
    for (const [i,cam] of cameras.entries()) {
      const focused=cam.id===s.id
      const data=focused || cam.source==='model'?v.report:v.more.get(cam.id)
      const live=data?.cameras.find(r=>r.id===cam.id) || cam
      let p=v.players.get(cam.id)
      if (!p) {
        p=patrolPlayer.create(ui.wall,cam,items=>{
          if (v===current && s.id===cam.id && inspect) targets(v,items)
        },clipDigest)
        v.players.set(cam.id,p)
        const act=()=>{
          if (s.layout===4) {
            if (s.id!==cam.id) choose(v,cam.id)
            else {s.layout=1;v.rolling=false;clearTimeout(v.rotate);paint(v)}
          } else if (p.failed()) {dispose(v,false);drawWall(v)}
        }
        p.root.onclick=act
        p.root.onkeydown=e=>{if (e.key==='Enter' || e.key===' ') {e.preventDefault();act()}}
      }
      if (ui.wall.children[i]!==p.root) ui.wall.insertBefore(p.root,ui.wall.children[i] || null)
      p.root.classList.toggle('pt-focused',focused)
      p.root.tabIndex=cameras.length>1?0:-1
      p.root.setAttribute('role',cameras.length>1?'button':'img')
      p.update({data,row:live,inspect,stale:v.stale || live.state==='offline' ||
        (cam.source==='camera' && !!data && v.report.generatedAt-live.time>=8000),
        at:s.at,index:s.index,min:s.min,focus:s.focus,recognition:inspect && useRecognition(v)})
    }
  }
  function targets(v,items) {
    const {ui,s}=v
    const counts=new Map()
    for (const {kind} of items) counts.set(kind,(counts.get(kind) || 0)+1)
    const tools=Array.from(counts,([kind,count])=>{
      const b=toggle(label(kind)+(count>1?' ×'+count:''),kind===s.focus,()=>{
        s.focus=s.focus===kind?'':kind
        drawWall(v)
      })
      b.dataset.kind=kind
      return b
    })
    const total=el('b','',items.length+' 个目标')
    if (v.report.mode==='ingest') {
      const threshold=ui.chips.querySelector('select') || confidence(v)
      if (!threshold.isConnected) ui.chips.replaceChildren(total,threshold)
      else ui.chips.firstChild.replaceWith(total)
      while (threshold.nextSibling) threshold.nextSibling.remove()
      ui.chips.append(...tools)
    } else ui.chips.replaceChildren(total,...tools)
  }
  function controls(v) {
    const {s,ui}=v
    ui.controls.hidden=!s.at
    if (!s.at) { ui.controls.replaceChildren();return }
    const model=v.report.mode==='simulation'
    const times=v.report.frameTimes || []
    const index=model?s.index:times.indexOf(s.at)
    const total=model?active(v).frames:times.length
    if (index<0 || total<1) {
      ui.controls.replaceChildren(el('small','','未找到对应帧'))
      return
    }
    const seek=i=>{
      if (i===index || i<0 || i>=total) return
      if (model) {
        s.index=i
        drawWall(v)
        controls(v)
      } else choose(v,s.id,times[i])
    }
    const prev=button('pt-position','',()=>seek(index-1))
    const next=button('pt-position','',()=>seek(index+1))
    prev.append(icon('back'))
    prev.setAttribute('aria-label','上一帧')
    next.append(icon('next'))
    next.setAttribute('aria-label','下一帧')
    prev.disabled=index===0
    next.disabled=index===total-1
    const position=el('output','',index+1+' / '+total)
    const bar=el('input')
    bar.type='range'
    bar.min='0';bar.max=String(total-1);bar.step='1'
    bar.setAttribute('aria-label','回看帧位置')
    bar.value=String(index)
    bar.disabled=total<=1
    bar.oninput=()=>{position.textContent=(Number(bar.value)+1)+' / '+total}
    bar.onchange=()=>seek(Number(bar.value))
    ui.controls.replaceChildren(prev,bar,next,position)
  }
  function readings(v) {
    const {ui,s}=v, row=active(v)
    if (!row || s.mode==='fire') return
    const host=ui.devices
    const frag=document.createDocumentFragment()
    const points=allPoints()
    let count=0
    for (const key of row.devices) {
      const items=points.filter(p=>p.id.split('.')[0]===key)
      if (!items.length) continue
      const name=items[0].device
      const b=button('pt-reading-link','',()=>openSheet('device',name))
      b.append(el('strong','',name),icon('next'))
      const line=make('items')
      const sorted=[...new Set(['p','i','u','s','soc','temp'].map(m=>items.find(p=>p.id===key+'.'+m)).filter(Boolean).concat(items))]
      for (const p of sorted.slice(0,3)) {
        const problem=reason(p)
        const sample=reading(p)
        const tile=button('',null,()=>openSheet('point',p.id))
        tile.append(el('small','',p.name),el('b','',valueOf(p)+(p.unit && Number.isFinite(sample.value)?' '+p.unit:'')))
        if (problem) {
          tile.className='pt-invalid'
          tile.append(el('small','',sample.time?'上次 '+clock(sample.time):problem))
        }
        line.append(tile)
      }
      frag.append(make('device',b,line))
      count++
    }
    host.hidden=!count || !!s.at
    host.replaceChildren(frag)
  }
  function back() {
    const v=current
    if (!v) return false
    if (v.large) {
      v.large=false
      v.ui.root.classList.remove('pt-expanded')
      if (v.report) paint(v)
    } else if (v.s.at) live(v)
    else if (v.s.fromPoint) enter('fire',{id:v.s.fromPoint,events:true})
    else return false
    return true
  }
  document.addEventListener('visibilitychange',()=>{
    const v=current
    if (!v) return
    if (document.hidden) {
      stop(v)
      v.rolling=false
      for (const p of v.players.values()) p.pause()
    } else {
      if (v.report && !v.s.at) onError(v,'正在核对采样时间',true)
      load(v)
    }
  })
  window.addEventListener('online',()=>{if (current) load(current)})
  return {open,mount,detach,shortcuts,back,permitted,names}
})()
