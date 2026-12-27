'use strict'

// Keep each edit bound to the station session, work order and revision it was opened from.
window.orderCosts = (() => {
  const labels = {labor:'工时',other:'其他费用',issue:'领用',return:'退回',reverse:'冲销'}
  const path = 'workorders/costs'
  const amount = value => value==null ? '—' : '¥'+(value/100).toFixed(2)
  const orders = window.workOrders
  const validId = value => typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
  const valid = (data,id) => data?.id===id && Number.isSafeInteger(data.revision) && data.revision>0 &&
    data.totals && ['totalFen','laborFen','materialsFen','otherFen','minutes'].every(k=>
      Number.isSafeInteger(data.totals[k]) || (data.totals[k]===null && ['totalFen','materialsFen'].includes(k))) &&
    Array.isArray(data.entries) && data.entries.every(row=>row && validId(row.entryId) && Object.hasOwn(labels,row.kind) &&
      Number.isSafeInteger(row.amountFen) && Number.isSafeInteger(row.time)) &&
    Array.isArray(data.parts) && data.parts.every(p=>p && validId(p.id) && Number.isSafeInteger(p.revision) &&
      Number.isSafeInteger(p.balance) && p.balance>0)

  function mount(panel,selection) {
    if (panel.syncCosts) return panel.syncCosts()
    const token = epoch, id = selection.id
    const visible = () => epoch===token && selection===selected && panel.isConnected
    const root = block('orderDetail')
    const header = el('div','wo-header')
    const refresh = button('link','刷新台账',()=>load())
    refresh.id = 'costRefresh'
    header.append(el('strong','',id),refresh)
    const info = el('div'), editor = el('div')
    const feedback = el('p','wo-feedback')
    feedback.setAttribute('role','status')
    const actions = el('div','wo-actions'), lines = el('div','wo-records cost-lines')
    root.append(header,info,feedback,actions,editor,lines)
    panel.replaceChildren(root)
    let ledger, form, waiting, notice='', readAt=0, dirty=false, saving=false, loading=false, blocked=false
    const writable = () => ledger?.canPost===true && ledger.status==='in_progress' && orders.canWrite()
    const inventory = () => writable() && ledger.canMove===true && sitePermission('devices.view') &&
      session.user?.administrator===true
    window.fieldOps.protect(root,'费用有未保存的修改',()=>({dirty,busy:saving}),()=>{dirty=false})

    function sync() {
      if (!orders.canRead()) {root.replaceChildren(el('p','','无工单查看权限'));return}
      const pending = saving || loading || orders.busy
      const disabled = pending || blocked || orders.offline() || !writable()
      refresh.disabled = pending || !!form && !waiting
      refresh.textContent = waiting ? '核对记录' : '刷新台账'
      for (const node of root.querySelectorAll('.wo-actions button')) node.disabled=disabled || !!form
      if (form) {
        for (const input of form.querySelectorAll('input,select')) input.disabled=pending || !!waiting
        form.querySelector('[type=submit]').disabled=disabled
        form.querySelector('[type=submit]').textContent=waiting?'原单重试':'确认'+labels[form.dataset.action]
        form.querySelector('[type=button].cost-cancel').disabled=pending
      }
      const stale = ledger && (blocked || orders.offline())
      feedback.textContent = saving?'正在提交…':loading?'正在核对…':stale?
        '数据失效 · 最近接收 '+date(readAt,true)+(notice?' · '+notice:''):notice
      feedback.hidden = !feedback.textContent
    }
    function action(parent,caption,kind,item) {
      const control = button('',caption,()=>edit(kind,item))
      control.dataset.cost=kind
      parent.append(control)
    }
    function render() {
      info.replaceChildren()
      actions.replaceChildren()
      lines.replaceChildren()
      if (!ledger) return
      const totals=ledger.totals
      const head=el('div','cost-total','合计')
      head.append(el('strong','',amount(totals.totalFen)))
      const grid=el('div','cost-summary')
      for (const [label,sum] of [['物料净额',totals.materialsFen],['工时 · '+totals.minutes+' 分钟',totals.laborFen],['其他费用',totals.otherFen]]) {
        const cell=el('div')
        cell.append(el('small','',label),el('strong','',amount(sum)))
        grid.append(cell)
      }
      info.append(head,grid)
      if (totals.totalFen===null) info.append(el('small','','物料明细与合计需备件查看权限'))
      if (writable()) {
        if (inventory()) action(actions,'领用备件','issue')
        action(actions,'登记工时','labor')
        action(actions,'其他费用','other')
      }
      const title=el('div','wo-records-title')
      title.append(el('h3','','费用流水'),el('small','',ledger.entries.length+' 条'))
      lines.append(title)
      for (const row of ledger.entries) {
        const line=el('div','wo-record')
        const label=el('div')
        label.append(el('strong','',labels[row.kind]+(row.originalKind?' · '+labels[row.originalKind]:'')+(row.reversedBy?' · 已冲销':'')),
          el('strong','',amount(row.amountFen)))
        line.append(label)
        if (row.partId) line.append(el('p','',row.code+' · '+row.name+' '+row.model+' · '+Math.abs(row.quantity)+
          ' '+row.unit+' × '+amount(row.unitPriceFen)+' · 结存 '+row.balance))
        if (row.minutes) line.append(el('p','',Math.abs(row.minutes)+' 分钟 · '+amount(row.hourlyFen)+'/时'))
        if (row.note) line.append(el('p','',row.note))
        line.append(el('small','',date(row.time,true)+' · '+row.actor))
        if (writable() && (!row.partId || inventory()) && !row.reversedBy && row.kind!=='reverse') {
          const tools=el('div','wo-actions')
          if (row.remaining>0) action(tools,'退回','return',row)
          if (row.kind!=='issue'||row.quantity===row.remaining) action(tools,'冲销','reverse',row)
          line.append(tools)
        }
        lines.append(line)
      }
    }
    function cancel() {
      form=waiting=null
      dirty=false
      notice=''
      editor.replaceChildren()
      sync()
    }
    function edit(kind,row) {
      if (!writable() || form || blocked || saving || loading || orders.offline()) return
      notice=''
      form=el('form','wo-form')
      form.id='costForm'
      form.dataset.action=kind
      form.append(el('h3','',labels[kind]+(row?' · '+(row.name||labels[row.kind])+' · '+amount(row.amountFen):'')))
      function field(name,label,initial='',options=null) {
        const parent=el('label','wo-label',label)
        const node=el(options?'select':'input')
        node.name=name
        node.required=true
        node.autocomplete='off'
        if(options) for(const [id,text] of options) node.add(new Option(text,id))
        node.value=initial
        parent.append(node)
        form.append(parent)
        return node
      }
      function count(name,label,initial,max) {
        const input=field(name,label,initial)
        input.type='number'
        input.min='1'
        input.max=String(max)
        input.inputMode='numeric'
      }
      if(kind==='issue') field('partId','库存备件','',[
        ['',ledger.parts.length?'选择备件':'暂无可领库存'],
        ...ledger.parts.map(p=>[p.id,p.code+' · '+p.name+' '+p.model+' · 余 '+p.balance+' '+p.unit])
      ])
      if(kind==='issue'||kind==='return') count('quantity',kind==='issue'?'领用数量':'退回数量 · 最多 '+row.remaining+' '+row.unit,1,row?.remaining||2147483647)
      if(kind==='labor') count('minutes','工时（分钟）',60,60000)
      if(['issue','labor','other'].includes(kind)) {
        const unit=field('amount',({issue:'领用单价',labor:'每小时费用',other:'金额'})[kind]+'（元）')
        unit.inputMode='decimal'
        unit.maxLength=12
      }
      const note=field('note',kind==='reverse'?'冲销原因':'费用说明')
      note.required=kind==='reverse'||kind==='other'
      note.maxLength=120
      const footer=el('div','wo-footer')
      const close=button('cost-cancel','取消',cancel)
      close.type='button'
      const submit=button('wo-primary','确认',null)
      submit.type='submit'
      footer.append(close,submit)
      form.append(footer)
      form.oninput=form.onchange=()=>{dirty=true}
      form.onsubmit=event=>{
        event.preventDefault()
        if (waiting) return save(waiting)
        const fields=Object.fromEntries(new FormData(form))
        const body={id,revision:ledger.revision,kind,note:fields.note.trim(),
          entryId:Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')}
        if (row) body.originalId=row.entryId
        if (fields.quantity) body.quantity=Number(fields.quantity)
        if (fields.amount!=null) {
          if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(fields.amount.trim())) {notice='金额最多两位小数';return sync()}
          const [yuan,cents='']=fields.amount.trim().split('.')
          const fen=Number(yuan)*100+Number(cents.padEnd(2,'0'))
          if(kind==='labor') Object.assign(body,{hourlyFen:fen,minutes:Number(fields.minutes)})
          if(kind==='other') body.amountFen=fen
          if(kind==='issue') {
            const part=ledger.parts.find(p=>p.id===fields.partId)
            if (!part || body.quantity>part.balance) {notice='请核对备件和库存数量';return sync()}
            Object.assign(body,{partId:part.id,partRevision:part.revision,unitPriceFen:fen})
          }
        }
        save(body)
      }
      editor.replaceChildren(form)
      sync()
      form.scrollIntoView({block:'nearest'})
    }

    function denied(status) {
      if(status===401) {clear();entry('credentials','会话已过期，请重新登录。');return true}
      if(status!==403 && status!==404) return false
      cancel()
      ledger=undefined
      notice=status===403?'无权访问费用台账':'本站未提供此工单费用台账'
      render()
      sync()
      return true
    }
    async function load() {
      if (!visible() || loading || saving || !orders.canRead()) return
      loading=true
      sync()
      const {status,data}=await station.request(origin,path+'?id='+id)
      if (!visible()) return
      loading=false
      if (denied(status)) return
      blocked=status!==200 || !valid(data,id) || !!ledger && data.revision<ledger.revision
      if (blocked) notice='费用读取失败，请刷新'
      else {
        ledger=data
        readAt=Date.now()
        notice=''
        if (waiting) {
          const found=data.entries.some(row=>row.entryId===waiting.entryId)
          if (found || waiting.revision!==data.revision || !writable()) {
            cancel()
            notice=found?'已核对本次登记':'工单已变更，请核对台账'
            orders.reload()
          } else notice='未查到本次登记，可原单重试'
        }
        render()
      }
      sync()
    }
    async function save(body) {
      if (!visible() || !writable() || blocked || loading || saving || orders.busy || orders.offline()) return
      saving=true
      orders.lock(true)
      sync()
      const {status,data}=await station.request(origin,path,body)
      if (token!==epoch) return
      saving=false
      orders.lock(false)
      if (!visible() || denied(status)) return
      if (status===200 && valid(data,id) && data.entries.some(row=>row.entryId===body.entryId)) {
        cancel()
        ledger=data
        readAt=Date.now()
        render()
        orders.reload()
      } else if (status===409) {
        cancel()
        await load()
        if (visible() && ledger && !blocked) notice=data.error || '工单已变更，请核对台账'
      } else if (!status || status>=500 || status===200) {
        waiting=body
        await load()
      } else notice=data.error || '费用登记失败'
      if (visible()) sync()
    }
    panel.syncCosts=sync
    load()
  }
  return {mount}
})()
