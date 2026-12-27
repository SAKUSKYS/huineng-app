'use strict'

// Keep reception, acquisition and the local view separate. A slow phone poll
// cannot establish what is happening between a station and its gateway.
window.collectionData = (() => {
  const stamp = n=>Number.isSafeInteger(n) && n>0 && n<8.64e15-86400000
  const size = n=>Number.isSafeInteger(n) && n>=0
  const code = p=>p.id.split('.')[0]
  const nonempty = s=>typeof s==='string' && s.trim() && s.length<=128
  const rows = root=>Array.isArray(root?.channels) && root.channels.length ? root.channels : [root]
  function channels(root) {
    const entries=rows(root), ids=new Set()
    for (const c of entries) {
      if (!nonempty(c?.gatewayId) || ids.has(c.gatewayId)) return []
      ids.add(c.gatewayId)
    }
    return entries
  }

  function group(links,points) {
    const groups=new Map(links.map(c=>[c.gatewayId,new Map()]))
    const unmatched=[]
    for (const p of points) {
      const key=code(p)
      let id=p.gatewayId
      if (!id) {
        const owner=links.filter(c=>Array.isArray(c.devices) && c.devices.includes(key))
        if (owner.length===1) id=owner[0].gatewayId
        else if (links.length===1 && !links[0].devices?.length) id=links[0].gatewayId
      }
      const devices=groups.get(id)
      if (!devices) { unmatched.push(p); continue }
      if (!devices.has(key)) devices.set(key,{key,name:p.device || key,points:[]})
      devices.get(key).points.push(p)
    }
    return {groups,unmatched}
  }

  function reception(link) {
    if (feed.error) return 'cached'
    if (link.connected===false) return link.sentAt ? 'offline':'waiting'
    if (link.connected!==true) return 'unknown'
    const timeout=link.staleMs || gateway().staleMs
    if (stamp(link.sentAt) && stamp(timeout)) {
      const at=frame().timestamp || feed.at
      if (at-link.sentAt>=timeout) return 'offline'
      if (at+Math.max(0,Date.now()-feed.at)-link.sentAt>=timeout) return 'expired'
    }
    return 'online'
  }

  const hints={cached:'缓存失效',expired:'等待刷新',waiting:'等待首帧',unknown:'状态未知',offline:'上报中断'}
  function summarize(link,devices) {
    const state=reception(link)
    const entries=[]
    let total=0, bad=0, affected=0, limits=0
    for (const device of devices.values()) {
      const list=device.points.map(p=>{
        const issue=hints[state] || reason(p)
        const alarm=!issue && p.quality==='alarm'
        return {p,issue,alarm}
      })
      const missing=list.filter(row=>row.issue).length
      const over=list.filter(row=>row.alarm).length
      total+=list.length
      bad+=missing
      limits+=over
      if (missing) affected++
      const priority=missing===list.length ? 3 : missing ? 2 : over ? 1 : 0
      entries.push({...device,list,missing,over,priority})
    }
    entries.sort((a,b)=>b.priority-a.priority)
    return {link,state,entries,total,bad,affected,limits}
  }

  function receipt(d) {
    if (![d?.total,d?.written,d?.duplicate,d?.expired,d?.skipped].every(size) ||
      d.total!==d.written+d.duplicate+d.expired+d.skipped) return null
    return {total:d.total,written:d.written,duplicate:d.duplicate,expired:d.expired,skipped:d.skipped}
  }
  function outbox(q) {
    if (q?.enabled===false) return {enabled:false}
    if (!q || q.enabled!==true || typeof q.healthy!=='boolean' || typeof q.paused!=='boolean' ||
        ![q.pending,q.bytes,q.replayed,q.expired,q.retries].every(size) ||
        (q.reportedAt!=null && !stamp(q.reportedAt)) ||
        (q.pending ? !stamp(q.oldestAt) || !stamp(q.latestAt) || q.oldestAt>q.latestAt || !q.bytes :
          q.oldestAt!=null || q.latestAt!=null || q.bytes!==0)) return null
    return {enabled:true,healthy:q.healthy,paused:q.paused,pending:q.pending,bytes:q.bytes,
      replayed:q.replayed,expired:q.expired,retries:q.retries,oldestAt:q.oldestAt,latestAt:q.latestAt,
      reportedAt:q.reportedAt,lastReplayAt:stamp(q.lastReplayAt)?q.lastReplayAt:null}
  }
  function parse(data,links) {
    const raw=channels(data)
    if (!raw.length || raw.length!==links.length) return null
    const result=new Map()
    for (const channel of raw) {
      const link=links.find(c=>c.gatewayId===channel.gatewayId)
      if (!link || (link.mode && channel.mode!==link.mode) || !stamp(channel.serverTime)) return null
      const q=outbox(channel.outbox)
      const b=channel.backfill
      if ((channel.outbox!=null && !q) || !size(b?.frames) || !Array.isArray(b.ranges)) return null
      const ranges=[]
      for (const r of b.ranges) {
        if (!stamp(r?.start) || !stamp(r.end) || r.end<r.start || !stamp(r.receivedAt) ||
            !size(r.count) || !r.count || r.count>b.frames) return null
        const counts=receipt(r.counts)
        if (r.counts!=null && !counts) return null
        ranges.push({start:r.start,end:r.end,receivedAt:r.receivedAt,count:r.count,counts})
      }
      result.set(channel.gatewayId,{q,at:channel.serverTime,frames:b.frames,ranges})
    }
    return result
  }

  return {stamp,channels,group,summarize,parse}
})()
