'use strict'

// All time and geometry come from the selected station. A camera frame is
// meaningful only alongside its own timestamp, dimensions and detections.
window.patrolData=(()=>{
  const id=x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(x)
  const text=x=>typeof x==='string' && x.length>0 && x.length<=160
  const stamp=x=>Number.isSafeInteger(x) && x>0 && x<1e14
  const states={normal:'正常',attention:'关注',alarm:'报警',fault:'故障',offline:'离线',record:'记录'}
  const kinds={smoke:'烟雾',fire:'火焰',flame:'火焰',vehicle:'车辆',vest:'反光衣',person:'巡检人员',helmet:'安全帽',
    rover:'巡检车',extinguisher:'灭火器',pump:'消防泵组',switchgear:'开关柜',ats:'双电源柜',transformer:'变压器',
    storage:'储能柜',motor:'电机泵组',chiller:'冷水机组',inverter:'逆变器',array:'光伏阵列',rack:'电池簇'}
  const known=(map,k)=>Object.prototype.hasOwnProperty.call(map,k)
  const label=k=>known(kinds,k)?kinds[k]:k
  const status=k=>known(states,k)?states[k]:'未知'
  const clock=(ms,day=false)=>stamp(ms)?(day?acquisitionData.ymd(ms).slice(5)+' ':'')+acquisitionData.time(ms,true):'—'
  const format=(s,n)=>!Number.isFinite(n)?'—':s.labels[n]??(String(+n.toFixed(3))+(s.unit?' '+s.unit:''))
  function validSensor(s) {
    return common(s) && id(s.kind) && (id(s.camera) || s.camera==='') && typeof s.unit==='string' &&
      (Number.isFinite(s.value) || s.value==null) && Array.isArray(s.labels) && s.labels.every(text)
  }
  function common(x) {
    return x && id(x.id) && text(x.name) && text(x.zone) && known(states,x.state) && stamp(x.time) && id(x.gatewayId)
  }
  const digest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
  function validDetector(d,total) {
    return d && d.name==='YOLOX' && d.kind==='person' && Number.isInteger(d.minScore) &&
      d.minScore>0 && d.minScore<=10000 && Number.isInteger(d.hitFrames) && d.hitFrames>=0 && d.hitFrames<=total
  }
  function validCamera(c,model) {
    if (!common(c) || !Array.isArray(c.devices) || !c.devices.every(id) ||
      !Array.isArray(c.classes) || !c.classes.every(text) || !size(c)) return false
    return model ? c.source==='model' && !c.id.includes('.') && Number.isFinite(c.offset) &&
      Number.isInteger(c.frames) && c.frames>0 && c.frames<=6000 &&
      Number.isFinite(c.fps) && c.fps>=1 && c.fps<=60 &&
      (c.detector==null || validDetector(c.detector,c.frames)) : c.source==='camera' && c.detector==null
  }
  function size(c) {
    return [c.width,c.height].every(n=>Number.isInteger(n) && n>0 && n<=8192)
  }
  function rect(r,factor) {
    if (!Array.isArray(r) || r.length!==4 || !r.every(Number.isFinite)) return false
    const [x,y,w,h]=r
    const epsilon=factor===1?1e-6:2
    return w>0 && h>0 && w<=factor && h<=factor && x*2>=w-epsilon && y*2>=h-epsilon &&
      x*2+w<=2*factor+epsilon && y*2+h<=2*factor+epsilon
  }
  function validFrame(f,c,at) {
    return f && f.camera===c.id && stamp(f.time) && f.time===(at||c.time) && size(f) &&
      typeof f.jpeg==='string' && f.jpeg.startsWith('/9j/') && f.jpeg.length<=230000 &&
      Array.isArray(f.boxes) && f.boxes.length<=48 && f.boxes.every(b=>
        Array.isArray(b) && b.length===6 && text(b[0]) && rect(b.slice(1,5),1) &&
        Number.isFinite(b[5]) && b[5]>=0 && b[5]<=1)
  }
  function validRecognition(layer,c) {
    const d=c.detector
    if (!d) return layer==null // Previous gateways only supply projected geometry.
    if (!layer || layer.name!==d.name || layer.kind!==d.kind || layer.minScore!==d.minScore ||
        !digest(layer.clipSha256) || !digest(layer.sha256) || !Array.isArray(layer.frames) ||
        layer.frames.length!==c.frames) return false
    let hits=0
    for (const frame of layer.frames) {
      if (!Array.isArray(frame) || frame.length>48 || !frame.every(b=>Array.isArray(b) && b.length===5 &&
          b.every(Number.isInteger) && rect(b.slice(0,4),10000) && b[4]>=d.minScore && b[4]<=10000)) return false
      if (frame.length) hits++
    }
    return hits===d.hitFrames
  }
  function validTrack(t,c) {
    return t && t.camera===c.id && t.width===c.width && t.height===c.height && t.fps===c.fps &&
      t.frames===c.frames && validRecognition(t.recognition,c) && t.tracks && typeof t.tracks==='object' && !Array.isArray(t.tracks) &&
      Object.entries(t.tracks).every(([k,a])=>text(k) && Array.isArray(a) && (a.length===1 || a.length===t.frames) &&
        a.every(r=>r===null || rect(r,10000)))
  }
  function parse(d,mode,focus,at=0,minutes=30) {
    const fire=mode==='fire', model=d?.mode==='simulation'
    if (!d || (!model && d.mode!=='ingest') || !stamp(d.generatedAt) || !Array.isArray(d.channels) ||
        !Array.isArray(d.events) || !d.events.every(e=>e && stamp(e.time) && text(e.title) &&
          text(e.zone) && (id(e.camera) || (fire && e.camera==='')) &&
          (fire ? id(e.point) && known(states,e.level) && (!e.imageAt || stamp(e.imageAt)) : text(e.kind)))) return null
    const rows=fire?d.sensors:d.cameras
    if (!Array.isArray(rows) || !rows.every(x=>fire?validSensor(x):validCamera(x,model)) ||
        new Set(rows.map(x=>x.id)).size!==rows.length) return null
    const row=rows.find(x=>x.id===focus)
    if (fire) {
      const trend=d.trend
      if (trend && (!row || trend.id!==focus || trend.minutes!==minutes || !Array.isArray(trend.samples) ||
          !trend.samples.every(v=>Array.isArray(v) && stamp(v[0]) &&
            (v[1]===null || Number.isFinite(v[1])) && known(states,v[2])))) return null
    } else {
      if (d.frame && (model || !row || !validFrame(d.frame,row,at))) return null
      if (d.track && (!model || !row || mode!=='vision' || !validTrack(d.track,row))) return null
      if (d.frameTimes && (!Array.isArray(d.frameTimes) || d.frameTimes.length>1200 ||
          !d.frameTimes.every((n,i)=>stamp(n) && (!i || n>d.frameTimes[i-1])))) return null
    }
    return d
  }
  const frameIndex=(c,time)=>Math.floor(((time+c.offset)%(c.frames*1000/c.fps))*c.fps/1000)
  function boxes(data,index,threshold,recognition=false) {
    if (data.frame) return data.frame.boxes.filter(b=>b[5]*100>=threshold)
      .map(([kind,x,y,w,h,score])=>({kind,x,y,w,h,score}))
    if (!data.track) return []
    if (recognition) {
      // A missed detection is not a request to use the projection as a fallback.
      const layer=data.track.recognition
      return (layer?.frames[index] || []).filter(b=>b[4]>=threshold*100)
        .map(([x,y,w,h,score])=>({kind:layer.kind,x:x/10000,y:y/10000,w:w/10000,h:h/10000,score:score/10000}))
    }
    const rows=[]
    for (const [kind,series] of Object.entries(data.track.tracks)) {
      const r=series[series.length===1?0:index]
      if (r) rows.push({kind,x:r[0]/10000,y:r[1]/10000,w:r[2]/10000,h:r[3]/10000,score:null})
    }
    return rows
  }
  return {parse,label,status,clock,format,boxes,frameIndex}
})()
