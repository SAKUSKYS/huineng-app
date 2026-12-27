'use strict'

window.patrolPlayer=(()=>{
  const {label,clock,boxes,frameIndex}=window.patrolData
  async function clipHash(blob) {
    const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
  }
  function create(host,camera,onItems,clipDigest) {
    const model=camera.source==='model'
    const root=el('div','pt-picture'), overlay=el('div','pt-boxes')
    const source=el('small','pt-source',model?'三维巡检':'现场采集')
    const title=el('strong','',camera.name), stamp=el('time')
    const message=el('span','pt-media-msg'), cap=el('div','pt-lens')
    const v=el(model?'video':'img')
    root.dataset.camera=camera.id
    root.style.aspectRatio=camera.width+' / '+camera.height
    root.setAttribute('aria-label',camera.zone+' · '+camera.name)
    message.setAttribute('role','status')
    cap.append(source,title,stamp)
    root.append(v,overlay,cap,message)
    host.append(root)
    let active=true, config=null, file='', error='', ready=false
    let frame=-1, request=0, shown=null, pending=null, publishedAt=0
    let signature='', lastKey='', frameCallback=null
    const fetcher=new AbortController()
    const text=(node,s)=>{ if(node.textContent!==s) node.textContent=s }
    function draw(items) {
      const focus=config.focus
      for (let i=0;i<items.length;i++) {
        const item=items[i]
        let box=overlay.children[i]
        if (!box) {
          box=el('div','pt-box')
          box.append(el('span'))
          overlay.append(box)
        }
        const {x,y,w,h,kind,score}=item
        const key=[x,y,w,h,kind,score,focus].join('/')
        if (box.key===key) continue
        box.key=key
        box.dataset.kind=kind
        box.classList.toggle('focused',!!focus && kind===focus)
        box.classList.toggle('dimmed',!!focus && kind!==focus)
        box.classList.toggle('pt-right',x>0.66 && w<0.45)
        box.classList.toggle('pt-under',y-h/2<0.14)
        box.classList.toggle('pt-foot',kind==='person' && items.some(other=>other.kind==='helmet' && Math.abs(x-other.x)<w*0.7))
        box.style.left=(x-w/2)*100+'%'
        box.style.top=(y-h/2)*100+'%'
        box.style.width=w*100+'%'
        box.style.height=h*100+'%'
        text(box.firstChild,label(kind)+(score===null?'':' '+(score*100).toFixed(1)+'%'))
      }
      while (overlay.childElementCount>items.length) overlay.lastElementChild.remove()
      // Position and confidence change on each frame. Keep the touch controls
      // mounted while the same set of classes remains on screen.
      const key=JSON.stringify([config.recognition,config.min,focus,items.map(x=>x.kind)])
      if (key!==lastKey) { lastKey=key; onItems(items) }
    }
    function display() {
      if (!active || !config) return
      const {data,row,inspect,at,stale,min,recognition}=config
      if (model) text(source,recognition?'三维巡检 · YOLOX':'三维巡检')
      const lost=stale && !at
      const missing=!model && !data?.frame
      const waiting=!!at && (model ? frame!==config.index : shown?.time!==at)
      const success=ready && !waiting && !missing && !error
      root.classList.toggle('pt-dim',lost || !!error)
      const when=model ? (at ? Math.round(at-((at+row.offset)%(row.frames*1000/row.fps))+
          Math.max(0,frame)*1000/row.fps) : row.time) : shown?.time
      text(stamp,success || lost ? clock(when,!!at) : '')
      const tip=error || (lost?'画面中断':missing?'暂无画面':!success?'载入画面…':'')
      text(message,tip)
      message.hidden=!tip
      if (!inspect || !success || lost) { draw([]); return }
      draw(boxes(model?data:{frame:shown},frame,min,recognition))
    }
    function noteFrame(seconds,exact=false) {
      if (!active || !config || v.seeking) return
      const row=config.row
      const next=Math.max(0,Math.min(row.frames-1,(exact?Math.round:Math.floor)(seconds*row.fps+0.0001)))
      if (next!==frame || !ready) {
        frame=next
        root.dataset.frame=String(frame)
        ready=true
        display()
      }
    }
    function follow() {
      if (frameCallback!=null || !v.requestVideoFrameCallback || !active || v.paused || !config?.inspect) return
      frameCallback=v.requestVideoFrameCallback((_,meta)=>{
        frameCallback=null
        if (!v.paused && config && !config.at) noteFrame(meta.mediaTime,true)
        follow()
      })
    }
    function stop() {
      if (!model) return
      if (frameCallback!=null) v.cancelVideoFrameCallback(frameCallback)
      frameCallback=null
      v.pause()
    }
    function sync(force=false) {
      if (!config || !active || v.readyState<1) return
      const {row,at,stale,index}=config
      const play=!at && !stale && !document.hidden
      if (!play) stop()
      if (!v.seeking && (play || force || at)) {
        const pos=at?(index+0.12)/row.fps:
          (((play?config.data.generatedAt+performance.now()-publishedAt:row.time)+row.offset)%(row.frames*1000/row.fps))/1000
        const gap=Math.abs(v.currentTime-pos)
        if (at ? Math.floor(v.currentTime*row.fps)!==index : force || Math.min(gap,Math.abs(v.duration-gap))>0.65) {
          v.currentTime=pos
        }
      }
      if (play && v.paused && !error) {
        v.play().catch(e=>{
          if (active && e.name!=='AbortError') { error='播放失败';display() }
        })
      }
    }
    async function loadMovie() {
      // This path is served by the native session-specific handler. The video
      // element receives only a local blob and never a customer-provided URL.
      try {
        const reply=await fetch('patrol/'+camera.id+'.mp4',{cache:'no-store',signal:fetcher.signal})
        if (!reply.ok) throw new Error()
        const blob=await reply.blob()
        if (!active) return
        if (blob.type!=='video/mp4' || !blob.size || blob.size>2097152) throw new Error()
        // The trajectory must describe this exact edit, even when a cached
        // video with the same dimensions and duration is still present.
        if (clipDigest && await clipHash(blob)!==clipDigest) {
          if (active) { error='镜头与识别版本不符';display() }
          return
        }
        if (!active) return
        file=URL.createObjectURL(blob)
        v.src=file
        v.load()
      } catch { if(active) {error='画面文件不可用'; display()} }
    }
    function showImage(f) {
      if (!f) {
        pending=shown=null
        request++
        v.removeAttribute('src')
        ready=false
        return
      }
      if (pending===f.time || (shown?.time===f.time && !error)) return
      // Pre-decode first. Do not put a new set of boxes on the previous JPEG.
      const seq=++request, image=new Image()
      pending=f.time
      image.onload=()=>{
        if (!active || request!==seq) return
        pending=null
        if (image.naturalWidth!==f.width || image.naturalHeight!==f.height) {
          error='画面尺寸不符';display();return
        }
        v.src=image.src
        root.style.aspectRatio=f.width+' / '+f.height
        shown=f
        root.dataset.captured=String(f.time)
        ready=true
        error=''
        display()
      }
      image.onerror=()=>{
        if (active && request===seq) {pending=null;error='画面无法解码';display()}
      }
      image.src='data:image/jpeg;base64,'+f.jpeg
    }
    if (model) {
      v.loop=true
      v.muted=true
      v.defaultMuted=true
      v.playsInline=true
      v.preload='auto'
      v.onloadedmetadata=()=>{
        if (!active) return
        if (v.videoWidth!==camera.width || v.videoHeight!==camera.height ||
            Math.abs(v.duration-camera.frames/camera.fps)>1/camera.fps) {error='镜头与轨迹版本不符';display();return}
        sync(true)
      }
      v.onloadeddata=()=>{noteFrame(v.currentTime);sync()}
      v.onseeked=()=>{
        noteFrame(v.currentTime)
        if (active && config?.at && config.index!==frame) sync()
      }
      v.onplaying=follow
      v.ontimeupdate=()=>{if (!v.requestVideoFrameCallback || !config?.inspect) noteFrame(v.currentTime)}
      v.onerror=()=>{ if(active) {error='视频解码失败';display()} }
      loadMovie()
    } else v.alt=camera.name
    return {
      root,
      kind:camera.source,clipDigest,
      position:()=>model ? (frame<0?frameIndex(camera,camera.time):frame) : shown?.time,
      failed:()=>!!error,
      update(next) {
        if (!active) return
        const key=[next.at,next.index,next.data?.generatedAt,next.row.time].join(':')
        if (signature!==key) publishedAt=performance.now()
        const changed=!!config && !!config.at!==!!next.at
        config=next
        signature=key
        if (model) { sync(changed);follow() }
        else showImage(next.data?.frame)
        display()
      },
      pause:stop,
      destroy() {
        active=false
        config=pending=shown=null
        stop()
        fetcher.abort()
        v.removeAttribute('src')
        if (model) v.load()
        if (file) URL.revokeObjectURL(file)
        root.remove()
      }
    }
  }
  return {create}
})()
