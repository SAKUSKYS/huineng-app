'use strict'

// Keep the actual date input for FormData, validation and programmatic fills.
// Calendar arithmetic uses whole UTC days. Only "today" follows the local clock.
window.calendar = (() => {
  const selector = 'input[type=date]'
  const day = 86400000
  const pad = n=>String(n).padStart(2,'0')
  const yearText = y=>String(y).padStart(4,'0')
  const iso = t=>new Date(t).toISOString().slice(0,10)
  const stamp = s=>Date.parse(s+'T00:00:00Z')
  const weekday = t=>(new Date(t).getUTCDay()+6)%7
  const week = '一二三四五六日'
  const today = ()=>{
    const d = new Date()
    return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())
  }
  const monthOf = s=>Number(s.slice(0,4))*12+Number(s.slice(5,7))-1
  const first = m=>yearText(Math.floor(m/12))+'-'+pad(m%12+1)+'-01'
  const usable = input=>input.isConnected && input.matches(selector) && !input.matches(':disabled,[readonly]') &&
    !input.closest('[hidden],[inert],dialog:not([open])') && input.getClientRects().length
  let active

  function update(input) {
    const value = input.nextElementSibling?.querySelector('.cal-value')
    if (value) value.textContent = input.value || '选择日期'
  }
  function attach(input) {
    if (!input.isConnected || input.parentElement?.classList.contains('cal-field')) return
    const field = el('span','cal-field')
    const face = el('span','cal-face')
    face.setAttribute('aria-hidden','true')
    const mark = icon('orders')
    mark.firstChild.setAttribute('d','M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18M7 14h2m2 0h2m2 0h2M7 17h2m2 0h2')
    face.append(el('span','cal-value'),mark)
    input.before(field)
    field.append(input,face)
    input.setAttribute('aria-haspopup','dialog')
    input.setAttribute('aria-expanded','false')
    input.inputMode = 'none'
    update(input)
  }
  function reset() {
    if (!active) return
    const {input,dialog} = active
    active = null
    input.setAttribute('aria-expanded','false')
    dialog.close()
    dialog.remove()
  }
  function back() {
    if (!active) return false
    if (active.mode==='day') reset()
    else paint(active,'day',true)
    return true
  }
  function commit(v) {
    const {input,selected} = v
    if (v!==active || !usable(input) || !valid(v,selected)) return
    reset()
    if (input.value===selected) return
    input.value = selected
    input.dispatchEvent(new Event('input',{bubbles:true}))
    input.dispatchEvent(new Event('change',{bubbles:true}))
  }
  function valid(v,s) {
    if (!s || s<v.min || s>v.max) return false
    v.probe.value = s
    return v.probe.validity.valid
  }
  function control(text,fn,style='') {
    const b = button(style,text,fn)
    b.type = 'button'
    return b
  }
  function arrow(name,label,enabled,fn) {
    const b = control('',fn,'cal-arrow')
    b.setAttribute('aria-label',label)
    b.disabled = !enabled
    b.append(icon(name))
    return b
  }
  function choose(v,value) {
    if (!valid(v,value)) return
    v.selected = value
    v.month = monthOf(value)
    paint(v,'day',true)
  }
  function paint(v,mode,focus=false) {
    v.mode = mode
    const y = Math.floor(v.month/12)
    const m = v.month%12
    const min = monthOf(v.min), max = monthOf(v.max)
    const from = Math.floor(min/12), to = Math.floor(max/12)
    const isDay = mode==='day', isYear = mode==='year'
    const step = isDay ? 1 : isYear ? 144 : 12
    const base = Math.floor((y-1)/12)*12+1
    const move = dir=>{
      v.month = Math.max(min,Math.min(max,v.month+dir*step))
      paint(v,mode,true)
    }
    const bar = el('div','cal-bar')
    const period = isDay?'月':isYear?'组年份':'年'
    bar.append(arrow('back','上一'+period,isDay?v.month>min:(isYear?base:y)>from,()=>move(-1)))
    if (isYear) bar.append(el('strong','',yearText(base)+' – '+yearText(Math.min(9999,base+11))))
    else {
      const year = control(yearText(y)+' 年',()=>paint(v,'year',true),'cal-switch')
      year.append(icon('next'))
      bar.append(year)
      if (isDay) {
        const month = control((m+1)+' 月',()=>paint(v,'month',true),'cal-switch')
        month.append(icon('next'))
        bar.append(month)
      }
    }
    bar.append(arrow('next','下一'+period,isDay?v.month<max:(isYear?base+11:y)<to,()=>move(1)))
    const grid = el('div',isDay?'cal-days':'cal-periods')
    grid.setAttribute('role','group')
    grid.setAttribute('aria-label',isDay?yearText(y)+' 年 '+(m+1)+' 月':isYear?'选择年份':'选择月份')
    if (isDay) {
      for (const label of week) grid.append(el('small','',label))
      const start = stamp(first(v.month))
      const offset = weekday(start)
      for (let i=0;i<42;i++) {
        const time = start+(i-offset)*day
        if (i<offset || new Date(time).getUTCMonth()!==m) {
          grid.append(el('span'))
          continue
        }
        const value = iso(time)
        const b = control(i-offset+1,()=>choose(v,value))
        b.dataset.date = value
        b.setAttribute('aria-label',value+' 周'+week[i%7])
        b.setAttribute('aria-pressed',String(value===v.selected))
        if (value===v.today) b.setAttribute('aria-current','date')
        b.disabled = !valid(v,value)
        b.tabIndex = -1
        grid.append(b)
      }
    } else {
      for (let i=0;i<12;i++) {
        const value = isYear?base+i:y*12+i
        if (isYear && value>9999) {
          grid.append(el('span'))
          continue
        }
        const b = control(isYear?yearText(value):(i+1)+' 月',()=>{
          v.month = isYear?Math.max(min,Math.min(max,value*12+m)):value
          paint(v,isYear?'month':'day',true)
        })
        b.setAttribute('aria-pressed',String(isYear?value===y:i===m))
        b.disabled = isYear ? value<from || value>to : value<min || value>max
        grid.append(b)
      }
    }
    const current = grid.querySelector('button[aria-pressed=true]:enabled') || grid.querySelector('button:enabled')
    if (current) current.tabIndex = 0
    v.body.replaceChildren(bar,grid)
    v.summary.textContent = v.selected ? v.selected+' · 周'+week[weekday(stamp(v.selected))] : '选择日期'
    v.confirm.disabled = !isDay || !valid(v,v.selected)
    if (focus) (current || v.cancel).focus({preventScroll:true})
  }
  function navigate(v,e) {
    const value = e.target.dataset.date
    if (!value) return
    const t = stamp(value)
    const direction = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key]
    if (direction) {
      e.preventDefault()
      const next = t+direction*day
      if (next<stamp(v.min) || next>stamp(v.max)) return
      const value = iso(next)
      if (!valid(v,value) && v.probe.validity.stepMismatch) {
        if (direction>0) v.probe.stepUp()
        else v.probe.stepDown()
        choose(v,v.probe.value)
      } else choose(v,value)
    } else if (e.key==='Home' || e.key==='End') {
      e.preventDefault()
      const days = v.body.querySelectorAll('[data-date]:enabled')
      choose(v,days[e.key==='Home'?0:days.length-1].dataset.date)
    } else if (e.key==='PageUp' || e.key==='PageDown') {
      e.preventDefault()
      v.body.querySelectorAll('.cal-arrow')[e.key==='PageUp'?0:1].click()
    }
  }
  function open(input) {
    if (active || !usable(input)) return
    attach(input)
    update(input)
    const boundary = (s,fallback)=>/^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(stamp(s))?s:fallback
    const dialog = el('dialog')
    dialog.id = 'calendarDialog'
    dialog.setAttribute('aria-label','选择日期')
    const v = active = {input,dialog,probe:input.cloneNode(false),today:today(),selected:input.value,
      min:boundary(input.min,'0001-01-01'),max:boundary(input.max,'9999-12-31'),
      summary:el('strong'),body:el('div','cal-body'),cancel:control('取消',reset),confirm:control('确定',()=>commit(v),'cal-confirm')}
    v.month = Math.max(monthOf(v.min),Math.min(monthOf(v.max),monthOf(v.selected || v.today)))
    const header = el('header')
    const now = control('今天',()=>choose(v,v.today),'cal-today')
    now.disabled = !valid(v,v.today)
    v.summary.setAttribute('aria-live','polite')
    header.append(v.summary,now)
    const footer = el('footer')
    footer.append(v.cancel,v.confirm)
    dialog.append(header,v.body,footer)
    dialog.oncancel = e=>{ e.preventDefault(); back() }
    dialog.onkeydown = e=>navigate(v,e)
    dialog.onclick = e=>{
      if (e.target!==dialog) return
      const r = dialog.getBoundingClientRect()
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) reset()
    }
    document.body.append(dialog)
    input.setAttribute('aria-expanded','true')
    paint(v,'day')
    dialog.showModal()
    dialog.querySelector('[data-date][tabindex="0"]')?.focus({preventScroll:true})
  }

  function scan(node) {
    if (node.nodeType!==1) return
    if (node.matches(selector)) attach(node)
    else if (node.childElementCount) node.querySelectorAll(selector).forEach(attach)
  }
  function init() {
    scan(document.body)
    new MutationObserver(changes=>{
      for (const c of changes) {
        if (c.type==='childList') c.addedNodes.forEach(scan)
        else if (c.target.matches(selector)) {
          attach(c.target)
          if (c.attributeName==='value') update(c.target)
          if (active?.input===c.target && ['min','max','step'].includes(c.attributeName)) reset()
        }
      }
      if (active && (!usable(active.input) || window.workOrders?.offline())) reset()
    }).observe(document.body,{subtree:true,childList:true,
      attributeFilter:['disabled','hidden','readonly','inert','type','value','min','max','step','open']})
  }
  document.addEventListener('DOMContentLoaded',init,{once:true})
  for (const event of ['input','change']) document.addEventListener(event,e=>{
    if (e.target.matches?.(selector)) update(e.target)
  },true)
  document.addEventListener('reset',e=>queueMicrotask(()=>e.target.querySelectorAll(selector).forEach(update)))
  for (const event of ['pointerdown','mousedown']) document.addEventListener(event,e=>{
    if (e.target.matches?.(selector)) e.preventDefault()
  },true)
  document.addEventListener('click',e=>{
    if (!e.target.matches?.(selector)) return
    e.preventDefault()
    open(e.target)
  },true)
  document.addEventListener('keydown',e=>{
    if (!e.target.matches?.(selector) || e.key==='Tab' || e.key==='Escape' || e.ctrlKey || e.metaKey) return
    if (['Enter',' ','ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown','F4','Backspace','Delete'].includes(e.key) ||
        /^\d$/.test(e.key)) {
      e.preventDefault()
      if (!e.repeat) open(e.target)
    }
  },true)
  window.addEventListener('pagehide',reset)
  window.addEventListener('offline',reset)
  return {back,reset}
})()
