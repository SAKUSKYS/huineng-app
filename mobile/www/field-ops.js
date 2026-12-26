'use strict'

// One active view and one draft guard for all three operations tabs.
window.fieldOps = (() => {
  let mode = 'events'
  const is = key => mode===key
  function open(next) {
    mode = next
    switchTab('alarms')
  }
  function events(redraw=true) {
    mode = 'events'
    if (redraw) switchTab('alarms')
  }
  function start() {
    $('eventsTab').onclick = ()=>{ if (!is('events')) events() }
    $('ordersTab').onclick = ()=>{ if (!is('orders')) window.workOrders.open() }
    $('inspectionsTab').onclick = ()=>{ if (!is('inspections')) window.inspections.open() }
  }
  function reset() {
    events(false)
    window.inspections.reset()
  }
  function panel() {
    const available = {events:true,orders:window.workOrders.canRead(),inspections:window.inspections.canRead()}
    if (!available[mode]) events(false)
    $('alertsTitle').hidden = available.orders || available.inspections
    $('opsTabs').hidden = !$('alertsTitle').hidden
    for (const [key,shown] of Object.entries(available)) {
      $(key+'Tab').hidden = !shown
      $(key+'Tab').setAttribute('aria-pressed',String(is(key)))
    }
    $('eventsBoard').hidden = !is('events')
    $('orderBoard').hidden = !is('orders')
    $('inspectionBoard').hidden = !is('inspections')
    if (!is('events')) $('clearAlarmFilters').hidden = true
    window.workOrders.panel()
    window.inspections.panel()
    return !is('events')
  }

  function protect(root,caption,check,discard) {
    root.guard = next => {
      const dialog = root.querySelector('dialog[open]')
      if (dialog) { dialog.close(); return true }
      const status = check()
      if (status.busy) return true
      if (!status.dirty) return false
      const prompt = el('dialog','wo-discard')
      prompt.setAttribute('aria-label',caption)
      const footer = el('div','wo-footer')
      const keep = button('wo-primary','继续编辑',()=>prompt.close())
      const leave = button('','放弃修改',()=>{
        prompt.close()
        if (!root.isConnected) return
        discard()
        next()
      })
      prompt.onclose = ()=>prompt.remove()
      footer.append(keep,leave)
      prompt.append(el('h3','',caption),footer)
      root.append(prompt)
      prompt.showModal()
      return true
    }
  }
  function guard(next) {
    return document.querySelector('#orderDetail,#inspectionDetail')?.guard?.(next)
  }
  // Only intercept user navigation. Session expiry always clears the sheet.
  document.addEventListener('click',event=>{
    if (!document.querySelector('#orderDetail,#inspectionDetail')) return
    const target = event.target
    const action = target.id==='overlay' ? target : target.closest(
      'nav button,#stationInfo,#close,#detailBack,#opsTabs button,#newOrder,#newPlan,#orderList .wo-repair,[data-order],.alarm-row,#ipList [data-plan],#ipList [data-visit],#ipList [data-create-plan],#detailInfo .relation')
    if (action && guard(()=>{ if (action.isConnected) action.click() })) {
      event.preventDefault()
      event.stopPropagation()
    }
  },true)
  return {open,is,events,start,reset,panel,protect,guard}
})()
