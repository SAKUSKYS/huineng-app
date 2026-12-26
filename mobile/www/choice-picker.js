'use strict'

// Keep the form control as the only data source. Many panels replace their
// options on each poll and a change handler can replace the whole form.
window.choicePicker = (() => {
  let active
  const control = node => node instanceof HTMLSelectElement && !node.multiple && node.size <= 1
  const usable = node => node.isConnected && !node.matches(':disabled') && node.getClientRects().length > 0
  const available = option => !option.hidden && !option.closest('optgroup[hidden]')
  const labelFor = node => node.getAttribute('aria-label') ||
    Array.from(node.labels?.[0]?.childNodes || []).find(n => n.nodeType === 3 && n.textContent.trim())?.textContent.trim() ||
    node.title || '选择'
  function reset(restore = false) {
    const v = active
    if (!v) return
    active = null
    v.observer.disconnect()
    v.dialog.close()
    v.dialog.remove()
    if (restore && usable(v.source)) v.source.focus({preventScroll:true})
  }
  function back() {
    if (!active) return false
    reset(true)
    return true
  }
  function choose(v, i) {
    if (v !== active) return
    const s = v.source, current = s.options[i]
    if (!usable(s)) return reset()
    // Never apply an index to a different option after a background refresh.
    if (!current || current.matches(':disabled') || !available(current) ||
        current.value !== v.rows[i].value || current.label !== v.rows[i].label) return sync(v)
    const changed = s.selectedIndex !== i
    reset(true)
    if (!changed) return
    s.selectedIndex = i
    s.dispatchEvent(new Event('input',{bubbles:true}))
    s.dispatchEvent(new Event('change',{bubbles:true}))
  }
  function filter(v) {
    const q = v.search.value.trim().toLowerCase()
    let count = 0
    for (const {button,label,value} of v.rows) {
      if (!button) continue
      const i = label.toLowerCase().indexOf(q)
      button.hidden = i < 0 && !value.toLowerCase().includes(q)
      if (button.hidden) continue
      count++
      const text = button.firstElementChild
      text.textContent = label
      if (q && i >= 0) text.replaceChildren(label.slice(0,i), el('mark','',label.slice(i,i+q.length)), label.slice(i+q.length))
    }
    v.nothing.hidden = count > 0
    v.nothing.textContent = q ? '未找到匹配项' : '暂无选项'
    v.list.scrollTop = 0
  }
  function focusRow(v, row) {
    if (!row) return
    for (const b of v.list.querySelectorAll('[tabindex="0"]')) b.tabIndex = -1
    row.tabIndex = 0
    row.focus({preventScroll:true})
    row.scrollIntoView({block:'nearest'})
  }
  function sync(v) {
    if (v !== active) return
    if (!usable(v.source)) return reset()
    const data = Array.from(v.source.options, o => ({
      label:o.label, value:o.value, disabled:o.matches(':disabled'), selected:o.selected, show:available(o)
    }))
    const stamp = JSON.stringify(data)
    if (v.stamp === stamp) return
    v.stamp = stamp
    const focused = v.list.contains(document.activeElement)
    const fragment = document.createDocumentFragment()
    v.rows = data
    data.forEach((row,i) => {
      if (!row.show) return
      const b = row.button = el('button','cp-row')
      b.type = 'button'
      b.setAttribute('role','option')
      b.setAttribute('aria-selected',String(row.selected))
      b.disabled = row.disabled
      b.tabIndex = -1
      b.append(el('span','',row.label))
      b.onclick = () => choose(v,i)
      fragment.append(b)
    })
    v.list.replaceChildren(fragment)
    v.box.hidden = data.filter(row => row.show).length < 9
    v.dialog.classList.toggle('cp-long',!v.box.hidden)
    if (v.box.hidden) v.search.value = ''
    filter(v)
    const selected = v.list.querySelector('[aria-selected=true]:enabled:not([hidden])') || v.list.querySelector(':enabled:not([hidden])')
    if (selected) selected.tabIndex = 0
    if (focused) focusRow(v, selected || v.close)
  }
  function move(e,v) {
    if (e.isComposing) return
    const fromSearch = e.target === v.search
    const rows = Array.from(v.list.querySelectorAll('button:enabled:not([hidden])'))
    const i = rows.indexOf(document.activeElement)
    let index
    if (e.key === 'ArrowDown') index = i + 1
    else if (e.key === 'ArrowUp') index = i < 0 ? rows.length - 1 : i - 1
    else if (e.key === 'Home' && !fromSearch) index = 0
    else if (e.key === 'End' && !fromSearch) index = rows.length - 1
    else if (e.key === 'Enter' && fromSearch) {
      e.preventDefault()
      rows[0]?.click()
      return
    } else return
    e.preventDefault()
    focusRow(v, rows[Math.max(0,Math.min(index,rows.length-1))])
  }
  function open(source) {
    if (!usable(source) || active) return
    const dialog = el('dialog')
    const v = active = {source,dialog,close:el('button','cp-close'),box:el('label','cp-search'),
      search:el('input'),list:el('div','cp-list'),nothing:el('div','cp-empty')}
    const title = labelFor(source)
    const head = el('div','cp-head')
    dialog.id = 'choicePanel'
    dialog.setAttribute('aria-label',title)
    v.close.setAttribute('aria-label','关闭')
    v.close.type = 'button'
    v.close.append(icon('close'))
    v.close.onclick = back
    head.append(el('strong','',title), v.close)
    v.search.type = 'search'
    v.search.placeholder = '搜索选项'
    v.search.setAttribute('aria-label','搜索选项')
    v.search.autocomplete = 'off'
    v.search.oninput = () => filter(v)
    v.box.append(icon('search'),v.search)
    v.list.setAttribute('role','listbox')
    v.list.setAttribute('aria-label',title)
    v.nothing.setAttribute('role','status')
    dialog.append(head,v.box,v.list,v.nothing)
    dialog.oncancel = e => { e.preventDefault(); back() }
    dialog.onkeydown = e => move(e,v)
    dialog.onclick = e => {
      if (e.target !== dialog) return
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) back()
    }
    document.body.append(dialog)
    v.observer = new MutationObserver(() => sync(v))
    v.observer.observe(source,{subtree:true,attributes:true,childList:true,characterData:true})
    for (let p = source.parentElement; p; p = p.parentElement) {
      v.observer.observe(p,{childList:true,attributes:true,attributeFilter:['hidden','open','disabled','class','style']})
    }
    sync(v)
    if (v !== active) return
    dialog.showModal()
    focusRow(v,v.list.querySelector('[tabindex="0"]'))
  }

  for (const event of ['pointerdown','mousedown']) document.addEventListener(event,e => {
    if (control(e.target) && e.button === 0) e.preventDefault()
  },true)
  document.addEventListener('click',e => {
    if (!control(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    open(e.target)
  },true)
  document.addEventListener('keydown',e => {
    if (!control(e.target) || !['Enter',' ','ArrowUp','ArrowDown','F4','Home','End'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) open(e.target)
  },true)
  return {back,reset}
})()
