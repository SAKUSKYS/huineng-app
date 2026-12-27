'use strict'

// Annotation coordinates are image pixels. Rotation and resizing only affect the preview.
window.photoMarkup=(()=>{
  const colors=['#ff554e','#ffdb46','#19edff']
  const clamp=(x,max)=>Math.min(max,Math.max(0,x))
  function draw(ctx,mark) {
    const {x,y,u,v,type,color,text}=mark
    const {width:w,height:h}=ctx.canvas
    const size=Math.min(w,h)
    const stroke=Math.max(1,size/115)
    ctx.save()
    ctx.strokeStyle=ctx.fillStyle=color
    ctx.lineJoin=ctx.lineCap='round'
    ctx.lineWidth=stroke
    ctx.shadowColor='#000e'
    ctx.shadowBlur=stroke*.9
    ctx.shadowOffsetY=stroke*.35
    if (type==='文字') {
      const font=Math.min(size*.065,w*.91/text.length)
      ctx.font='bold '+font+'px sans-serif'
      ctx.textBaseline='middle'
      const pad=font*.24
      const width=Math.min(w,ctx.measureText(text).width+2*pad)
      const height=font+2*pad
      const a=clamp(u-width/2,w-width), b=clamp(v-height/2,h-height)
      ctx.fillStyle='#071321e8'
      ctx.fillRect(a,b,width,height)
      ctx.fillStyle=color
      ctx.fillText(text,a+pad,b+height/2,width-2*pad)
    } else if (type==='方框') {
      ctx.strokeRect(x,y,u-x,v-y)
    } else {
      const angle=Math.atan2(v-y,u-x)
      const head=Math.min(size*.075,Math.hypot(v-y,u-x)*.45)
      ctx.translate(u,v)
      ctx.rotate(angle)
      ctx.beginPath()
      ctx.moveTo(-Math.hypot(v-y,u-x),0)
      ctx.lineTo(-head*.7,0)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0,0)
      ctx.lineTo(-head,-head*.47)
      ctx.lineTo(-head*.75,0)
      ctx.lineTo(-head,head*.47)
      ctx.closePath()
      ctx.fill()
    }
    ctx.restore()
  }
  // Chromium adds an APP2 ICC profile, which the station rejects along with
  // EXIF. The canvas already uses sRGB. Keep the JFIF header and image data.
  function stripMetadata(jpeg) {
    const raw=atob(jpeg)
    let start=0, data=''
    for (let pos=2;pos+4<raw.length && raw.charCodeAt(pos)===255;) {
      const tag=raw.charCodeAt(pos+1)
      if (tag===0xda) {
        data+=raw.slice(start)
        return data.length<=262144?btoa(data):null
      }
      const size=raw.charCodeAt(pos+2)*256+raw.charCodeAt(pos+3)
      if (size<2 || pos+size+2>=raw.length) return null
      if ((tag>=0xe1 && tag<=0xef) || tag===0xfe) {
        data+=raw.slice(start,pos)
        start=pos+size+2
      }
      pos+=size+2
    }
    return null
  }
  // Produce one JPEG within the same size limits as the native camera and station.
  function flatten(image,overlay) {
    const canvas=el('canvas')
    const ctx=canvas.getContext('2d')
    for (const ratio of [1,.8,.6,.45]) {
      canvas.width=Math.max(1,Math.round(overlay.width*ratio))
      canvas.height=Math.max(1,Math.round(overlay.height*ratio))
      for (const src of [image,overlay]) ctx.drawImage(src,0,0,canvas.width,canvas.height)
      for (const quality of [.88,.72,.56]) {
        const url=canvas.toDataURL('image/jpeg',quality)
        if (url.startsWith('data:image/jpeg;base64,') && url.length<=23+349528) {
          const jpeg=stripMetadata(url.slice(23))
          if (jpeg) return jpeg
        }
      }
    }
    return null
  }
  function mount(container,img,original) {
    const frame=el('div','pm-frame')
    const overlay=el('canvas')
    const ctx=overlay.getContext('2d')
    const tools=el('div','pm-tools')
    const choices=el('div','pm-actions')
    const row=el('div','pm-actions')
    const label=el('input')
    label.maxLength=16
    label.placeholder='输入文字，再点照片定位'
    label.setAttribute('aria-label','标注文字')
    const summary=el('small','pm-summary')
    summary.setAttribute('role','status')
    const toggle=button('link','标注',()=>{editing=!editing;render()})
    const undo=button('link','撤销',()=>{if (marks.length) redo.push(marks.pop());render()})
    const restore=button('link','重做',()=>{if (redo.length) marks.push(redo.pop());render()})
    const marks=[],redo=[]
    let editing=false, drag, type='箭头', color=colors[0]
    const palette=el('div','pm-palette')
    for (const name of ['箭头','方框','文字']) {
      const b=button('',name,()=>{type=name;render();if (name==='文字') label.focus()})
      choices.append(b)
    }
    for (const [i,name] of ['红色','黄色','青色'].entries()) {
      const b=button('','',()=>{color=colors[i];render()})
      b.setAttribute('aria-label',name)
      b.style.setProperty('--ink-color',colors[i])
      palette.append(b)
    }
    function paint() {
      ctx.clearRect(0,0,overlay.width,overlay.height)
      for (const mark of marks) draw(ctx,mark)
      if (drag) draw(ctx,drag)
    }
    function render() {
      overlay.classList.toggle('active',editing)
      toggle.textContent=editing?'完成标注':'标注'
      toggle.setAttribute('aria-expanded',String(editing))
      undo.disabled=!marks.length
      restore.disabled=!redo.length
      tools.hidden=!editing
      label.hidden=type!=='文字'
      summary.hidden=!editing && !marks.length
      summary.textContent=marks.length?'已标注 '+marks.length+' 处 · 仅上传标注图':
        type==='文字'?'输入文字后点选位置':'拖动标注，轻点可快速定位'
      for (const b of choices.children) b.setAttribute('aria-pressed',String(b.textContent===type))
      for (const [i,b] of [...palette.children].entries()) b.setAttribute('aria-pressed',String(colors[i]===color))
      paint()
    }
    function point(e) {
      const {left,top,width,height}=overlay.getBoundingClientRect()
      return {u:clamp((e.clientX-left)*overlay.width/width,overlay.width),
        v:clamp((e.clientY-top)*overlay.height/height,overlay.height)}
    }
    overlay.onpointerdown=e=>{
      if (!editing || drag || !e.isPrimary || e.button!==0) return
      if (marks.length>=40) { summary.textContent='最多标注 40 处';return }
      const text=label.value.trim()
      if (type==='文字' && !text) {label.focus();summary.textContent='请先输入标注文字';return}
      e.preventDefault()
      overlay.setPointerCapture(e.pointerId)
      const {u,v}=point(e)
      drag={id:e.pointerId,x:u,y:v,u,v,type,color,text}
      paint()
    }
    overlay.onpointermove=e=>{
      if (drag?.id!==e.pointerId) return
      Object.assign(drag,point(e))
      paint()
    }
    overlay.onpointercancel=overlay.onlostpointercapture=e=>{
      if (drag?.id===e.pointerId) {drag=null;paint()}
    }
    overlay.onpointerup=e=>{
      if (drag?.id!==e.pointerId) return
      const {u,v}=point(e)
      const {width:w,height:h}=overlay
      const size=Math.min(w,h)
      const mark=drag
      drag=null
      mark.u=u
      mark.v=v
      if (Math.hypot(mark.x-u,mark.y-v)<size*.035) {
        if (mark.type==='方框') {
          const r=size*.105
          mark.x=clamp(u-r,w-2*r)
          mark.y=clamp(v-r,h-2*r)
          mark.u=mark.x+2*r
          mark.v=mark.y+2*r
        } else if (mark.type==='箭头') {
          mark.x=u+(u<w/2?1:-1)*size*.18
          mark.y=v+(v<h/2?1:-1)*size*.18
        }
      }
      if (mark.type==='方框' && Math.min(Math.abs(mark.x-mark.u),Math.abs(mark.y-mark.v))<size*.02) {
        paint()
        summary.textContent='拖出方框或点选位置'
        return
      }
      marks.push(mark)
      redo.length=0
      render()
    }
    function ready() {
      const w=img.naturalWidth,h=img.naturalHeight
      if (!ctx || !w || !h || Math.max(w,h)>1600) return
      overlay.width=w
      overlay.height=h
      toggle.disabled=false
      render()
    }
    toggle.disabled=true
    tools.hidden=summary.hidden=true
    row.append(palette,undo,restore)
    tools.append(choices,row,label)
    img.draggable=false
    frame.append(img,overlay)
    container.replaceChildren(frame,tools,summary)
    if (img.complete) ready()
    else img.onload=ready
    return {toggle,encode(){
      if (drag || !img.naturalWidth) return null
      return marks.length?flatten(img,overlay):original
    }}
  }
  return {mount}
})()
