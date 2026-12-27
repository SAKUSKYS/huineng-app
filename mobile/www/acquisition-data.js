'use strict'

// Station days are fixed to UTC+8. Device locale, clock and DST must not move a minute.
window.acquisitionData = (() => {
  const minute = 60000, hour = 60*minute, day = 24*hour
  const iso = ms=>new Date(ms+8*hour).toISOString()
  const ymd = ms=>iso(ms).slice(0,10)
  const start = date=>Date.parse(date+'T00:00:00+08:00')
  const time = (ms,seconds=false)=>ms==null ? '—' : iso(ms).slice(11,seconds?19:16)
  const pad = n=>String(n).padStart(2,'0')
  const clock = i=>pad(Math.floor(i/60))+':'+pad(i%60)
  const validAt = ms=>Number.isSafeInteger(ms) && ms>=0 && ms<8.64e15-day
  const pointId = id=>typeof id==='string' && id.length<=64 && /^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/.test(id)
  const source = d=>d && typeof d.gatewayId==='string' && d.gatewayId.length>0 && d.gatewayId.length<=128 &&
    ['simulation','ingest'].includes(d.source) && (d.lastReceivedAt===null || validAt(d.lastReceivedAt))
  const counts = d=>d && Number.isSafeInteger(d.count) && Number.isSafeInteger(d.backfillCount) &&
    d.backfillCount>=0 && d.count>=d.backfillCount

  function percent(total,missing) {
    if (!total) return '—'
    if (!missing) return '100%'
    if (total===missing) return '0%'
    const v = 100*(total-missing)/total
    return v>=99.95 ? '>99.9%' : v<.05 ? '<0.1%' : v.toFixed(1)+'%'
  }

  function summarize(minutes) {
    let missing=0, replay=0, total=0, run=0, longest=0
    for (const m of minutes) {
      if (m!=='-') total++
      if (m==='2') replay++
      if (m==='0') { missing++; longest=Math.max(longest,++run) }
      else run=0
    }
    return {total,missing,replay,longest,rate:percent(total,missing)}
  }

  // Compare to the entire channel before applying any UI filter.
  function exceptions(row) {
    const runs=[]
    for (let i=0;i<row.minutes.length;i++) {
      const m=row.minutes[i]
      if (m!=='0' && m!=='2') continue
      const kind=m==='2' ? 'replay' : row.covered[i] ? 'gap' : 'all'
      const prev=runs[runs.length-1]
      if (prev && prev.kind===kind && prev.end===i) prev.end++
      else runs.push({start:i,end:i+1,kind})
    }
    return runs
  }

  function validateIntervals(intervals, points, start, end, now) {
    if (intervals == null) return true
    const {thresholdMs, byPoint, incomplete}=intervals
    if (!Number.isSafeInteger(thresholdMs) || thresholdMs<=0 || !byPoint || typeof byPoint!=='object' ||
        Array.isArray(byPoint) || !Array.isArray(incomplete)) return false
    const ids=new Map(points.map(p=>[p.point,p]))
    for (const id of incomplete) if (!ids.delete(id)) return false
    return Object.entries(byPoint).every(([id,item])=>{
      const p=ids.get(id)
      if (!p || !item || !Number.isSafeInteger(item.count) || item.count<1 || item.count>p.count ||
          !Array.isArray(item.latest) || item.latest.length!==Math.min(8,item.count)) return false
      const valid=pair=>Array.isArray(pair) && pair.length===2 && pair.every(Number.isSafeInteger) &&
        pair[0]>=now-7*day && pair[1]>=start && pair[1]<end && pair[1]-pair[0]>=thresholdMs
      const peak=item.longest
      if (!valid(peak)) return false
      return item.latest.every((pair,i)=>valid(pair) && pair[1]-pair[0]<=peak[1]-peak[0] &&
        (!i || pair[1]<=item.latest[i-1][0])) &&
        (item.latest.some(pair=>pair[0]===peak[0] && pair[1]===peak[1]) ||
          (item.count>8 && peak[1]<=item.latest[item.latest.length-1][0]))
    })
  }

  function readCoverage(d,date,points,defaultGateway) {
    if (!d || !validAt(d.generatedAt) || !Array.isArray(d.channels)) return null
    const today=start(ymd(d.generatedAt))
    if (d.start!==(date ? start(date) : today) || d.start>today || today-d.start>30*day ||
        d.end!==Math.min(d.start+day, d.generatedAt-d.generatedAt%minute)) return null
    const index=new Map(points.map((p,i)=>[p.id,{p,i}]))
    const gateways=new Set(), seen=new Set(), channels=[]
    for (const ch of d.channels) {
      if (!source(ch) || gateways.has(ch.gatewayId) || typeof ch.connected!=='boolean' ||
          !Array.isArray(ch.points) || ch.observedFrom===undefined) return null
      gateways.add(ch.gatewayId)
      const from=ch.observedFrom ?? d.end
      if (!validAt(from) || from%minute || from<d.start || from>d.end) return null
      const offset=(from-d.start)/minute
      const rows=[], covered=new Uint8Array(1440)
      for (const p of ch.points) {
        if (!counts(p) || !pointId(p.point) || seen.has(p.point) || typeof p.stale!=='boolean' ||
            typeof p.minutes!=='string' || p.minutes.length!==(d.end-from)/minute || /[^012]/.test(p.minutes)) return null
        seen.add(p.point)
        const item=index.get(p.point)
        const gateway=item?.p.gatewayId || (d.channels.length===1 && defaultGateway)
        if (!item || (gateway && gateway!==ch.gatewayId)) return null
        const s=summarize(p.minutes), valid=s.total-s.missing
        if ((valid ? p.count<valid : p.count!==0) || (s.replay ? p.backfillCount<s.replay : p.backfillCount!==0) ||
            p.count-p.backfillCount<valid-s.replay) return null
        for (let i=0;i<p.minutes.length;i++) if (p.minutes[i]!=='0') covered[i+offset]=1
        rows.push({...s,...p,meta:item.p,order:item.i,covered,minutes:('-'.repeat(offset)+p.minutes).padEnd(1440,'-')})
      }
      if (!validateIntervals(ch.intervals,ch.points,d.start,d.end,d.generatedAt)) return null
      for (const row of rows) {
        row.info=ch.intervals?.byPoint[row.point]
        row.incomplete=ch.intervals?.incomplete.includes(row.point)
      }
      if (rows.length) channels.push({...ch,rows:rows.sort((a,b)=>a.order-b.order)})
    }
    return {...d,channels}
  }

  function validSummary(s,from,until) {
    if (!counts(s)) return false
    if (!s.count) return ['min','max','avg','firstAt','lastAt','minAt','maxAt'].every(k=>s[k]===null)
    return [s.min,s.max,s.avg].every(Number.isFinite) && s.min<=s.max &&
      [s.firstAt,s.lastAt,s.minAt,s.maxAt].every(t=>validAt(t) && t>=from && t<until) &&
      s.firstAt<=Math.min(s.minAt,s.maxAt) && s.lastAt>=Math.max(s.minAt,s.maxAt)
  }

  function validStats(d,row,ch,date,span) {
    const days=span.days, single=span.hour!=null
    const step=days===1 ? minute : days<=30 ? hour : day
    const last=start(date)
    if (!source(d) || !validAt(d.generatedAt) || d.gatewayId!==ch.gatewayId || d.source!==ch.source ||
        d.point!==row.point || d.unit!==(row.meta.unit||'') || d.days!==days || d.stepMs!==step ||
        typeof d.stale!=='boolean' || !Array.isArray(d.buckets)) return false
    const from=single ? last+span.hour*hour : last-(days-1)*day
    const until=Math.min(single ? from+hour : last+day,d.generatedAt+1)
    if (d.start!==from || d.end!==until || until<=from || !validSummary(d.summary,from,until) ||
        d.buckets.length!==Math.ceil((until-from)/step)) return false
    let count=0,backfill=0
    for (const [i,b] of d.buckets.entries()) {
      const t=from+i*step
      if (!b || b.time!==t || !validSummary(b,t,Math.min(t+step,until))) return false
      count+=b.count
      backfill+=b.backfillCount
    }
    return count===d.summary.count && backfill===d.summary.backfillCount
  }

  return {minute,hour,day,ymd,time,clock,pad,percent,summarize,exceptions,readCoverage,validStats}
})()
