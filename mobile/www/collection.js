'use strict'

window.collectionDesk = (() => {
  const {stamp,channels,group,summarize,parse}=window.collectionData
  const wide=matchMedia('(min-width:760px)')
  const {ymd,time}=window.acquisitionData
  const clock=(at,full=false)=>!stamp(at) ? '—' : (full?ymd(at)+' ':'')+time(at,true)
  const short=at=>stamp(at) ? clock(at,true).slice(5) : '—'
  const secs=n=>stamp(n) ? (n/1000)+' 秒' : '—'
  const canInspect=()=>localOperator() || (session?.mode==='authenticated' &&
    session.user?.administrator===true && !session.user.sso)
  const mayReadHistory=()=>sitePermission('monitor.view','devices.view','analysis.view')
  const unit=(n,u)=>n.toLocaleString('zh-CN')+' '+u
  const make=(cls,...children)=>{
    const node=el('div','dc-'+cls)
    node.append(...children)
    return node
  }
  function choice(cls,label,active,action) {
    const b=button('dc-'+cls,label,action)
    b.setAttribute('aria-pressed',String(active))
    return b
  }
  function marked(tag,text,term) {
    const node=el(tag)
    highlight(node,text,term)
    return node
  }
  function open(id,row) {
    if (sample || !session) return
    openSheet('collection',id || '',row)
  }

  function build(v,panel) {
    const input=el('input')
    input.type='search'
    input.autocomplete='off'
    input.placeholder='设备、测点或编号'
    input.setAttribute('aria-label','搜索诊断设备和测点')
    input.value=v.search
    input.oninput=()=>{
      v.search=input.value
      v.device=''
      render(v,true)
    }
    const search=make('search',icon('search'),input)
    const tabs=make('gates')
    tabs.setAttribute('role','group')
    tabs.setAttribute('aria-label','选择采集网关')
    const status=make('status'), filters=make('filters'), devices=make('devices')
    const directory=make('directory',search,filters,devices)
    const pointHead=make('point-head'), list=make('readings')
    const detail=make('detail',pointHead,list)
    const body=make('body',directory,detail)
    const queue=make('queue')
    const desk=make('desk',tabs,status,body,queue)
    panel.replaceChildren(desk)
    v.ui={panel,tabs,status,filters,devices,directory,detail,pointHead,list,body,queue,desk}
    devices.onscroll=()=>{v.top=devices.scrollTop}
    list.onscroll=()=>{v.scroll=list.scrollTop}
    queue.onscroll=()=>{v.queueScroll=queue.scrollTop}
  }

  function mount(panel,page) {
    const v=page.diagnosis ||= {id:page.id,device:'',filter:'all',search:'',detail:false,queueOpen:false,
      samples:null,request:0,busy:false,error:'',checked:false}
    if (v.ui?.panel!==panel) build(v,panel)
    $('collectionRefresh').onclick=reload
    render(v)
    if (!v.checked && !v.busy && v.links.length && canInspect() && !feed.error) inspect(v)
  }

  async function reload() {
    const page=selected, v=page?.diagnosis
    if (!v || v.busy || v.refreshing) return
    v.refreshing=true
    v.error=''
    render(v)
    await refresh()
    v.refreshing=false
    if (page!==selected) return
    inspect(v)
    render(v)
  }

  async function inspect(v) {
    if (v.busy || feed.error || !v.links.length || !canInspect()) return
    const token=++v.request, version=epoch, links=v.links
    v.busy=v.checked=true
    render(v)
    const {status,data}=await station.request(origin,'edge-collection')
    if (version!==epoch || token!==v.request) return
    v.busy=false
    if (status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return
    }
    const rows=status===200 && canInspect() ? parse(data,links) : null
    if (rows) {
      for (const [id,snapshot] of rows) {
        const before=v.samples?.get(id)
        const prior=before?.q, q=snapshot.q
        if (!prior?.enabled || !q?.enabled) continue
        const since=prior.reportedAt || before.at
        if ((q.reportedAt || snapshot.at)<=since) continue
        snapshot.change={since,delta:q.pending-prior.pending,
          added:q.pending>0 && q.latestAt>(prior.latestAt || since)}
      }
      v.samples=rows
      v.error=''
    } else {
      v.samples=null
      v.error=status===403 ? '无权读取现场队列' : status===404 ? '本站未提供队列查询' :
        status===200 ? '队列数据与本站不符' : '未取得队列状态'
    }
    if (v===selected?.diagnosis) render(v)
  }

  function resetView(v) {
    v.device=v.search=''
    v.queueOpen=v.detail=false
    v.filter='all'
    v.top=v.scroll=v.queueScroll=0
    v.ui.directory.querySelector('input').value=''
  }
  function back(page) {
    const v=page.diagnosis
    if (!v || !v.queueOpen && (!v.detail || wide.matches)) return false
    if (v.queueOpen) v.queueOpen=false
    else v.detail=false
    render(v)
    if (!wide.matches) v.ui.devices.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
    return true
  }

  function render(v,rewind=false) {
    if (selected?.diagnosis!==v) return
    const ui=v.ui
    const links=v.links=channels(gateway())
    const binding=JSON.stringify([frame().site?.id,links.map(c=>[c.gatewayId,c.mode,c.devices])])
    if (v.binding && binding!==v.binding) {
      resetView(v)
      v.request++
      v.checked=v.busy=false
      v.samples=null
      v.error=''
    }
    v.binding=binding
    const inspectable=canInspect()
    if (!inspectable) {
      v.samples=null
      v.queueOpen=false
    }
    $('collectionRefresh').disabled=!!(v.busy || v.refreshing)
    const {groups,unmatched}=group(links,allPoints())
    const rows=links.map(c=>summarize(c,groups.get(c.gatewayId)))
    const current=rows.find(s=>s.link.gatewayId===v.id) || rows.find(s=>s.bad) || rows[0]
    if (rewind) v.top=v.scroll=0
    const onlyDetail=v.detail && !wide.matches && !v.queueOpen
    ui.tabs.hidden=links.length<2 || onlyDetail
    ui.status.hidden=onlyDetail && !!current
    ui.body.hidden=v.queueOpen || !current
    ui.queue.hidden=!v.queueOpen || !current
    $('detailBack').hidden=!(v.queueOpen || onlyDetail || sheetHistory.length)
    if (!current) {
      ui.status.replaceChildren(el('p','empty',feed.error || '未取得网关信息'))
      ui.devices.replaceChildren()
      ui.list.replaceChildren()
      ui.pointHead.replaceChildren()
      ui.queue.replaceChildren()
      return
    }
    v.id=current.link.gatewayId
    if (!ui.tabs.hidden) {
      const x=ui.tabs.scrollLeft
      ui.tabs.replaceChildren(...rows.map(r=>{
        const b=choice('gate',r.link.gatewayId,r===current,()=>{
          const keep=v.queueOpen
          resetView(v)
          v.queueOpen=keep
          v.ui.queue.replaceChildren()
          v.id=r.link.gatewayId
          render(v)
        })
        b.append(el('small',r.bad?'warn':'',r.total-r.bad+'/'+r.total))
        return b
      }))
      ui.tabs.scrollLeft=x
    }
    const snapshot=v.samples?.get(v.id)
    status(v,current,unmatched.length,inspectable,snapshot)
    if (v.queueOpen) {
      drawQueue(v,current,snapshot)
      return
    }
    directory(v,current)
  }

  function status(v,row,unmatched,inspectable,snapshot) {
    const {link,state,total,bad,affected}=row
    const title={online:!total?'无关联测点':!bad?'采集正常':total===bad?'全部失效':affected+' 台设备受影响',
      expired:'本机数据过期',cached:'实时请求失败',offline:'网关上报中断',waiting:'等待网关首帧',unknown:'链路状态未知'}
    const condition=el('strong',state!=='online' || !total || bad?'warn':'ok',title[state])
    const head=make('headline',condition,el('small','',v.id+' · '+source()))
    const last=state==='cached' || state==='expired'
    const timeLabel=last?'本机缓存':'站点接收'
    const lastAt=last?feed.at:link.lastReceivedAt
    const stampLabel=make('last',el('small','',timeLabel),el('strong','',short(lastAt)))
    const summary=make('summary',make('rate',el('small','','有效测点'),el('strong','',total?total-bad+' / '+total:'—')),
      make('rate',el('small','','越限'),el('strong',row.limits?'warn':'',state==='online'?row.limits:'—')),stampLabel)
    const top=make('top',head,summary)
    const result=[top]
    if (inspectable) {
      const tab=choice('route',v.queueOpen?'设备测点':'上报与补传',v.queueOpen,()=>{
        v.queueOpen=!v.queueOpen
        if (v.queueOpen) v.queueScroll=0
        render(v)
      })
      tab.prepend(icon(v.queueOpen?'cabinet':'servers'))
      const q=snapshot?.q
      const label=v.busy?'读取中':v.error || (!snapshot?'未读取':!q?'无队列上报':!q.enabled?'未启用队列':
        !q.healthy?'队列异常':(q.paused?'暂停 · ':'')+'待传 '+unit(q.pending,'批'))
      const when=q?.reportedAt || snapshot?.at
      const old=!!(when && (last || (stamp(q?.reportedAt) && snapshot.at-q.reportedAt>=(link.staleMs || 30000))))
      const info=el('small',v.error || q?.enabled && (!q.healthy || q.pending || q.paused)?'warn':'',
        (when ? (old?'上次 ':'')+short(when)+' · ' : '')+label)
      result.push(make('jump',info,tab))
    }
    if (unmatched) result.push(el('small','warn',unmatched+' 个测点未匹配网关'))
    v.ui.status.replaceChildren(...result)
  }

  const matches=(term,...words)=>!term || words.some(word=>String(word || '').toLowerCase().includes(term))
  function directory(v,row) {
    const ui=v.ui, term=v.search.trim().toLowerCase()
    const found=row.entries.flatMap(d=>{
      const own=matches(term,d.name,d.key)
      const items=d.list.filter(({p})=>own || matches(term,p.id,p.name))
      return items.length?[{...d,items}]:[]
    })
    const modes={all:found,invalid:found.filter(d=>d.items.some(r=>r.issue)),limit:found.filter(d=>d.items.some(r=>r.alarm))}
    const visible=modes[v.filter]
    ui.filters.replaceChildren(...[['all','全部'],['invalid','失效'],['limit','越限']].map(([id,name])=>{
      const b=choice('filter',name+' '+modes[id].length,v.filter===id,()=>{
        v.filter=id
        v.device=''
        render(v,true)
      })
      b.dataset.filter=id
      return b
    }))
    const current=visible.find(d=>d.key===v.device) || visible[0]
    if (v.device!==current?.key) {
      v.device=current?.key || ''
      v.scroll=0
      v.detail=false
    }
    ui.directory.hidden=!wide.matches && v.detail
    ui.detail.hidden=!wide.matches && !v.detail
    ui.status.hidden=ui.directory.hidden
    ui.tabs.hidden=v.links.length<2 || ui.directory.hidden
    $('detailBack').hidden=!(ui.directory.hidden || sheetHistory.length)
    const entries=visible.map(d=>{
      const active=d.key===v.device
      const b=choice('device','',active,()=>{
        if (!active) v.scroll=0
        v.detail=true
        v.device=d.key
        render(v)
      })
      b.dataset.device=d.key
      const missing=d.missing>0, limit=d.over>0
      const info=make('label',marked('strong',d.name,term),marked('small',d.key,term))
      const count=el('b',missing?'warn':limit?'urgent':'',d.list.length-d.missing+' / '+d.list.length)
      const hint=missing?(d.missing===d.list.length?'全部失效':d.missing+' 失效'):limit?d.over+' 越限':'有效'
      b.append(info,make('quantity',count,el('small',missing || limit?'warn':'',hint)),icon('next'))
      return b
    })
    const empty=term?'无匹配设备':v.filter==='all'?'暂无关联设备':'无匹配状态'
    const y=v.top||0
    ui.devices.replaceChildren(...(entries.length ? entries:[el('p','empty',empty)]))
    if (!ui.directory.hidden) ui.devices.scrollTop=y
    if (!current) {
      ui.pointHead.replaceChildren()
      ui.list.replaceChildren(el('p','empty','暂无测点'))
      return
    }
    const chosen=current.items.filter(r=>v.filter==='all' || (v.filter==='invalid'?r.issue:r.alarm))
    const name=button('dc-name','',()=>openSheet('device',current.name,name))
    name.append(marked('strong',current.name,term))
    name.disabled=!current.points[0].device || allPoints().some(p=>p.device===current.name && !current.points.includes(p))
    if (!name.disabled) name.append(icon('next'))
    ui.pointHead.replaceChildren(name,el('small','',chosen.length+' 个测点 · 北京时间'))
    const pos=v.scroll||0
    ui.list.replaceChildren(...chosen.map(r=>readingRow(r,term)))
    if (!ui.detail.hidden) ui.list.scrollTop=pos
  }

  function readingRow({p,issue,alarm},term) {
    const latest=reading(p)
    const has=Number.isFinite(latest.value)
    const label=issue || (alarm?'越限':'有效')
    const item=button('dc-point','',()=>openSheet('point',p.id,item))
    item.dataset.point=p.id
    const name=make('label',marked('strong',p.name || p.id,term),marked('small',p.id,term))
    const val=el('b',issue?'dc-old':alarm?'warn':'',valueOf(p)+(has && p.unit?' '+p.unit:''))
    const sample=stamp(latest.time) ? short(latest.time):'—'
    const state=el('small',issue?'warn':alarm?'urgent':'ok',label)
    const time=el('small','',issue && has?'上次 '+sample:sample)
    item.append(name,make('quantity',val,time),state,icon('next'))
    const line=make('reading',item)
    if (mayReadHistory()) {
      const history=button('dc-history','',()=>changeAnalysis('coverage',p.id))
      history.append(icon('analysis'))
      history.setAttribute('aria-label',p.id+' 采集质量与历史统计')
      line.append(history)
    }
    return line
  }

  function properties(title,pairs) {
    const block=make('props',el('h3','',title))
    for (const [label,value] of pairs) block.append(make('prop',el('small','',label),el('strong','',value)))
    return block
  }

  function drawQueue(v,row,snapshot) {
    const box=v.ui.queue, {link}=row
    const path=properties('采集链路',[
      ['网关发送',clock(link.sentAt,true)],['站点接收',clock(link.lastReceivedAt,true)],['客户端更新',clock(feed.at,true)],
      ['上报周期',secs(link.intervalMs)],['网关超时',secs(link.staleMs)],['采样有效期',secs(link.freshMs)]])
    if (!snapshot) {
      box.replaceChildren(path,el('p','empty',v.busy?'正在读取队列':v.error || '暂无队列记录'))
      return
    }
    const {q,at,frames,ranges}=snapshot
    const panels=[path]
    if (q?.enabled) {
      const bytes=q.bytes<1024 ? q.bytes+' B':q.bytes<1048576?(q.bytes/1024).toFixed(1)+' KiB':(q.bytes/1048576).toFixed(1)+' MiB'
      const facts=[
        [q.reportedAt?'现场上报':'状态读取',clock(q.reportedAt || at,true)],
        ['本地缓冲',!q.healthy?'队列异常':q.paused?'上报暂停':q.pending?'等待传输':'无积压'],
        ['待传',unit(q.pending,'批')+' · '+bytes]]
      if (snapshot.change) {
        const {since,delta,added}=snapshot.change
        facts.push(['较 '+short(since), (delta>0?'+':'')+delta+' 批'+(added?' · 有新入队':'')])
      }
      if (q.pending) facts.push(['最早待传',clock(q.oldestAt,true)],['最新待传',clock(q.latestAt,true)])
      facts.push(['重试 / 过期',unit(q.retries,'次')+' / '+unit(q.expired,'批')],['已补传',unit(q.replayed,'批')],
        ['上次补传',clock(q.lastReplayAt,true)])
      panels.push(properties('现场队列快照',facts))
    } else {
      panels.push(properties('现场队列快照',[['读取时间',clock(at,true)],['队列',q?'未启用':'暂无现场上报']]))
    }
    const receipts=make('receipts',make('receipt-title',el('h3','','站点补传记录'),el('small','',unit(frames,'帧')+' · 北京时间')))
    for (const r of ranges) {
      const span=short(r.start)+(r.end!==r.start?' 至 '+(ymd(r.start)===ymd(r.end)?clock(r.end):short(r.end)):'')
      const entry=make('receipt',make('receipt-range',el('strong','',span),el('small','',unit(r.count,'帧'))),
        el('small','','接收 '+clock(r.receivedAt,true)))
      if (r.counts) {
        const items=make('parts')
        for (const [k,label] of [['written','写入'],['duplicate','已存在'],['expired','过期'],['skipped','跳过']]) {
          const n=r.counts[k]
          items.append(make('part',el('small','',label),el('b',n && (k==='expired' || k==='skipped')?'warn':'',n)))
        }
        entry.append(items)
      }
      receipts.append(entry)
    }
    if (!ranges.length) receipts.append(el('p','empty','暂无补传明细'))
    const pos=v.queueScroll||0
    const y=box.querySelector('.dc-pipeline')?.scrollTop || 0, z=box.querySelector('.dc-receipts')?.scrollTop || 0
    const pipeline=make('pipeline',...panels)
    box.replaceChildren(pipeline,receipts)
    box.scrollTop=pos
    pipeline.scrollTop=y
    receipts.scrollTop=z
  }

  wide.addEventListener('change',()=>{
    if (selected?.kind==='collection') render(selected.diagnosis)
  })
  return {open,mount,back}
})()
