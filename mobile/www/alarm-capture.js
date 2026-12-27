'use strict'

// Point alarms have a separate, asymmetric trace. Its samples come from the
// station's live archive only, never from a trend or a subsequent backfill.
window.alarmCapture = (() => {
  const validTime = ms=>Number.isSafeInteger(ms) && ms>0 && ms<8.64e15-86400000
  const stamp = ms=>validTime(ms)?new Date(ms+28800000).toISOString().slice(0,23).replace('T',' '):'—'
  const bounds = a=>({from:a.start-120000,to:a.start+300000})
  const permitted = ()=>sitePermission('alarms.view') && sitePermission('analysis.view')
  const allowed = a=>permitted() && a && /^simulation-[1-9][0-9]{0,14}$/.test(a.id) && validTime(a.start) &&
    typeof a.pointId==='string' && a.pointId.length<=64 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(a.pointId)

  function validDirectory(data,days,before) {
    if (data?.days!==days || !validTime(data.generatedAt) || !Array.isArray(data.items) || data.items.length>30) return false
    const sequence = id=>Number(id.split('-')[1])
    let previous = before?sequence(before):Infinity
    for (const item of data.items) {
      if (!allowed(item) || sequence(item.id)>=previous ||
          typeof item.gatewayId!=='string' || !item.gatewayId || item.gatewayId.length>128 ||
          typeof item.unit!=='string' || item.unit.length>32 || !Number.isFinite(item.value) ||
          typeof item.device!=='string' || typeof item.message!=='string' || ![1,2,3].includes(item.level)) return false
      previous = sequence(item.id)
    }
    return data.nextBefore===null || (data.items.length>0 && data.nextBefore===data.items[data.items.length-1].id)
  }

  function valid(data,a) {
    const {from,to} = bounds(a)
    if (data?.alarmId!==a.id || data.point!==a.pointId || data.triggerAt!==a.start ||
      data.start!==from || data.end!==to || typeof data.unit!=='string' || data.unit.length>32 ||
      !['simulation','ingest'].includes(data.source) || typeof data.gatewayId!=='string' ||
      !data.gatewayId || data.gatewayId.length>128 || (a.gatewayId && data.gatewayId!==a.gatewayId) ||
      !validTime(data.generatedAt) || !(data.lastReceivedAt===null || validTime(data.lastReceivedAt)) ||
      typeof data.stale!=='boolean' || typeof data.truncated!=='boolean' ||
      !(data.pointTableVersion===null || Number.isSafeInteger(data.pointTableVersion) && data.pointTableVersion>=0) ||
      !Array.isArray(data.samples) || data.samples.length>5000) return false
    if (data.state==='unavailable') return !data.samples.length
    if (!['recording','closed'].includes(data.state)) return false
    let last = from-1, trigger = false
    for (const s of data.samples) {
      if (!validTime(s?.time) || s.time<=last || s.time>to || !Number.isFinite(s.value) ||
          typeof s.breakBefore!=='boolean') return false
      if (s.time===a.start) trigger = a.value===undefined || s.value===a.value
      last = s.time
    }
    return trigger
  }

  function draw(chart,right,a,resource,loading,plot) {
    chart.classList.add('capture-chart')
    const data = resource?.data
    if (!data || !valid(data,a)) {
      chart.append(el('p','empty',loading?'正在读取留档…':resource?.error==='未开放或不存在'?
        '本站未提供现场留档':resource?.error || '暂无现场留档'))
      return
    }
    const rows = data.samples
    const offline = resource.error || alarmFeed.error || window.workOrders.offline()
    const state = {recording:'采集中',closed:'已结束',unavailable:'暂无留档'}[data.state]
    const label = offline ? '缓存 · 已失效' : state
    const heading = el('div','duty-pair capture-heading')
    heading.append(el('small','',rows.length+' 条原始读数 · 北京时间'),el('span',offline?'warn':'',label))
    chart.append(heading)
    const notices = [data.stale && '当前测点已失效',data.truncated && '记录已截断'].filter(Boolean)
    if (notices.length) chart.append(el('small','warn',notices.join(' · ')))
    if (rows.length) trace(chart,right,data,plot)
    const source = data.source==='ingest'?'现场采集':'网关上报'
    const version = data.pointTableVersion==null?'':' · 点表 v'+data.pointTableVersion
    chart.append(el('small','capture-source',source+' · '+data.gatewayId+version),
      el('small','','最近收帧 '+stamp(data.lastReceivedAt)),el('small','','留档查询 '+stamp(data.generatedAt)))
  }

  function trace(chart,right,data,plot) {
    const rows = data.samples
    const trigger = rows.findIndex(s=>s.time===data.triggerAt)
    let low = 0, high = 0, index = trigger
    const gaps = []
    rows.forEach((s,i)=>{
      if (s.value<rows[low].value) low = i
      if (s.value>rows[high].value) high = i
      if (s.breakBefore) gaps.push(i)
    })
    const metrics = el('div','capture-metrics')
    const targets = [trigger,high,low]
    for (const [j,title] of ['触发','最大','最小'].entries()) {
      const i = targets[j]
      const item = button('','',()=>select(i))
      item.append(el('small','',title+(data.unit?' / '+data.unit:'')),el('strong','',rows[i].value))
      metrics.append(item)
    }
    chart.append(metrics)
    const table = el('div','capture-rows')
    const title = el('div','duty-pair')
    title.append(el('strong','','原始记录'))
    if (gaps.length) {
      const jump = button('warn','间断 '+gaps.length+' 处',()=>select(gaps.find(i=>i>index) ?? gaps[0]))
      jump.setAttribute('aria-label','定位下一处间断')
      jump.append(icon('next'))
      title.append(jump)
    }
    const size = 5
    let page = -1
    const pages = el('div','duty-pair capture-pages')
    const prev = button('','上一组',()=>select((page-1)*size))
    const next = button('','下一组',()=>select((page+1)*size))
    const count = el('small')
    pages.append(prev,count,next)
    const select = plot(chart,data,data.start,data.end,i=>{
      index = i
      targets.forEach((target,j)=>metrics.children[j].setAttribute('aria-pressed',String(target===i)))
      if (page!==Math.floor(index/size)) {
        page = Math.floor(index/size)
        const first = page*size, end = Math.min(first+size,rows.length)
        prev.disabled = first===0
        next.disabled = end===rows.length
        count.textContent = (first+1)+'–'+end+' / '+rows.length
        table.replaceChildren()
        for (let j=first;j<end;j++) {
          const s = rows[j]
          const row = button('','',()=>select(j))
          const note = [j===trigger && '触发',s.breakBefore && '间断'].filter(Boolean).join(' · ')
          row.append(el('span','',stamp(s.time).slice(11)),el('small','warn',note),
            el('strong','',s.value+(data.unit?' '+data.unit:'')))
          table.append(row)
        }
      }
      for (const [j,row] of [...table.children].entries()) row.setAttribute('aria-pressed',String(j===i%size))
    })
    const log = el('section','group capture-log')
    log.append(title,table)
    if (rows.length>size) log.append(pages)
    right.append(log)
  }

  return {permitted,allowed,valid,validDirectory,draw,stamp,bounds}
})()
