'use strict'

// Print a detached, text-only report. The workbench is a fixed-height modal
// and its inputs, navigation and session details must stay off the paper.
window.analysisPrint = (() => {
  let current
  function clear() {
    if (!current) return
    current.paper.remove()
    current=null
    document.body.classList.remove('ap-printing')
  }
  window.addEventListener('afterprint',clear)
  window.addEventListener('focus',clear)
  function printFailed() {
    if (!current) return
    current.error.textContent='无法打开系统打印，请重试。'
    clear()
  }
  function actions(entries) {
    const node=el('div','ap-actions')
    const error=el('small','ap-error')
    error.setAttribute('role','alert')
    const buttons=entries.map(([label,kind,build])=>{
      const b=button('ap-export',label,()=>{
        if (b.disabled || !b.isConnected) return
        clear()
        error.textContent=''
        const paper=build()
        if (!paper) return
        paper.id='analysisPrint'
        current={paper,error}
        document.body.append(paper)
        document.body.classList.add('ap-printing')
        try {
          if (window.HuinengTools.printAnalysis(kind())!==false) return
        } catch {}
        printFailed()
      })
      b.disabled=true
      return b
    })
    node.append(...buttons,error)
    if (!window.HuinengTools?.printAnalysis) error.textContent='当前客户端不支持系统打印'
    return {node,buttons,enable(ok) {
      for (const b of buttons) b.disabled=!ok || !window.HuinengTools?.printAnalysis
      if (!ok) clear()
    }}
  }
  function report(title,point,source,received) {
    const paper=el('article')
    const at=window.HuinengEnergy.calendar.siteDateTime(received,true)
    const header=el('div','ap-header')
    header.append(el('h2','',title),el('strong','',[frame().site?.name,point].filter(Boolean).join(' · ')))
    paper.append(header,el('p','',source+' · 接收于 '+at+'（北京时间）'))
    return paper
  }
  function metrics(items) {
    const row=el('div','ap-metrics')
    for (const [name,value] of items) {
      const cell=el('div')
      cell.append(el('small','',name),el('strong','',value))
      row.append(cell)
    }
    return row
  }
  function table(title,columns,rows) {
    const table=el('table',rows.length<=8?'ap-compact':'')
    const head=table.createTHead()
    const caption=el('th','ap-caption',title)
    caption.colSpan=columns.length
    head.insertRow().append(caption)
    head.insertRow().append(...columns.map(name=>el('th','',name)))
    const body=table.createTBody()
    for (const values of rows) body.insertRow().append(...values.map(value=>el('td','',value ?? '—')))
    return table
  }
  return {actions,report,metrics,table,clear,printFailed}
})()
