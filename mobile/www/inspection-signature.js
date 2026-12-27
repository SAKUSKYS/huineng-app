'use strict'

// Bounded pen strokes only, in a 768 by 256 coordinate space shared by the station and Web.
window.inspectionSignature=(()=>{
  const width=768,height=256
  function valid(strokes) {
    if (!Array.isArray(strokes) || !strokes.length || strokes.length>48) return false
    let count=0
    return strokes.every(xy=>Array.isArray(xy) && xy.length>=4 && !(xy.length%2) &&
      (count+=xy.length/2)<=1024 && xy.every((n,i)=>Number.isInteger(n) && n>=0 && n<(i%2?height:width)) &&
      xy.some((n,i)=>n!==xy[i%2]))
  }
  function sheet() {
    const canvas=el('canvas','ip-signature')
    canvas.setAttribute('aria-label','现场签名')
    canvas.width=width
    canvas.height=height
    return canvas
  }
  function draw(canvas,strokes) {
    const ctx=canvas.getContext('2d')
    ctx.clearRect(0,0,width,height)
    ctx.strokeStyle='#153656'
    ctx.lineWidth=5
    ctx.lineJoin=ctx.lineCap='round'
    for (const xy of strokes) {
      ctx.beginPath()
      ctx.moveTo(xy[0],xy[1])
      for (let i=2;i<xy.length;i+=2) ctx.lineTo(xy[i],xy[i+1])
      ctx.stroke()
    }
  }
  function preview(strokes) {
    if (!valid(strokes)) return el('p','warn','现场签名暂不可用')
    const canvas=sheet()
    canvas.setAttribute('role','img')
    draw(canvas,strokes)
    return canvas
  }
  function mount(form,saved,changed) {
    const panel=el('details','ip-sign')
    const heading=el('summary')
    const canvas=sheet()
    const row=el('div','fk-line')
    const hint=el('small','grow')
    hint.setAttribute('role','status')
    const strokes=valid(saved)?saved.slice():[]
    const undo=button('link','撤销',()=>{strokes.pop();update()})
    const clear=button('link','清空',()=>{strokes.length=0;update()})
    undo.type=clear.type='button'
    row.append(hint,undo,clear)
    panel.append(heading,canvas,row)
    form.append(panel)
    let current=null,needsReview=false
    function update(notify=true) {
      draw(canvas,strokes)
      heading.textContent=strokes.length?'现场签名 · 已签':'现场签名（选填）'
      hint.textContent=needsReview?'内容已修改，请重新签名':strokes.length?strokes.length+' 笔':'在上方签名'
      hint.classList.toggle('warn',needsReview)
      undo.disabled=clear.disabled=!strokes.length
      if (notify) changed()
    }
    function capture(e) {
      const rect=canvas.getBoundingClientRect()
      const x=Math.min(width-1,Math.max(0,Math.round((e.clientX-rect.left)*width/rect.width)))
      const y=Math.min(height-1,Math.max(0,Math.round((e.clientY-rect.top)*height/rect.height)))
      const xy=current.xy
      if (xy.length && Math.hypot(x-xy[xy.length-2],y-xy[xy.length-1])<2) return
      if (xy.length>=current.limit) {hint.textContent='笔迹已达上限，请撤销后重写';return}
      xy.push(x,y)
      draw(canvas,[...strokes,xy])
    }
    canvas.onpointerdown=e=>{
      if (!e.isPrimary || e.button!==0 || current || panel.inert) return
      const limit=2048-strokes.reduce((n,xy)=>n+xy.length,0)
      if (limit<4 || strokes.length>=48) {hint.textContent='笔迹已达上限，请撤销后重写';return}
      e.preventDefault()
      current={id:e.pointerId,xy:[],limit}
      canvas.setPointerCapture(e.pointerId)
      capture(e)
    }
    canvas.onpointermove=e=>{if (current?.id===e.pointerId) capture(e)}
    canvas.onpointerup=e=>{
      if (current?.id!==e.pointerId) return
      capture(e)
      const {xy}=current
      current=null
      if (xy.length>=4 && !panel.inert) {
        needsReview=false
        strokes.push(xy)
        update()
      } else update(false)
    }
    canvas.onpointercancel=canvas.onlostpointercapture=e=>{
      if (current?.id===e.pointerId) {current=null;update(false)}
    }
    update(false)
    return {
      lock(disabled) {
        panel.inert=disabled
        undo.disabled=clear.disabled=disabled || !strokes.length
      },
      invalidate() {
        if (!strokes.length && !current) return
        current=null
        strokes.length=0
        needsReview=true
        panel.open=true
        update(false)
      },
      get data(){ return strokes.length ? strokes : undefined }
    }
  }
  return {valid,preview,mount}
})()
