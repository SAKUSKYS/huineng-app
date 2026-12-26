'use strict'

// The sheet is mounted once. A telemetry redraw only updates the availability
// of its controls, never the contents of an unfinished form.
window.orderEditor = (() => {
  const orders = window.workOrders
  const labels = {create:'新建工单',assignment:'指派',notes:'添加记录',start:'开始处理',complete:'提交完工'}
  const verbs = {create:'创建工单',assignment:'调整指派',status:'状态变更',note:'处理记录'}
  function control(id,caption,action,style='') {
    const b = button(style,caption,action)
    b.id = id
    b.type = 'button'
    return b
  }
  function addField(parent,caption,input,name,value,required=false) {
    const label = el('label','wo-label',caption)
    input.name = name
    input.required = required
    input.autocomplete = 'off'
    input.value = value || ''
    label.append(input)
    parent.append(label)
    return input
  }
  function field(parent,label,name,value,max,required=true) {
    const input = el(max>100 ? 'textarea':'input')
    input.maxLength = max
    if (max>100) input.rows = 4
    return addField(parent,label,input,name,value,required)
  }
  function choose(parent,label,name,options,value) {
    const select = el('select')
    for (const [id,text] of options) select.add(new Option(text,id))
    return addField(parent,label,select,name,value,true)
  }
  function stamp(time) {
    return el('time','',date(time,true))
  }
  function drawRecords(node,order) {
    node.replaceChildren()
    const head = el('div','wo-records-title')
    head.append(el('h3','','处理记录'),el('small','',order.records.length+' 条'))
    node.append(head)
    for (const record of order.records) {
      const line = el('div','wo-record')
      const info = el('div')
      info.append(el('strong','',verbs[record.kind] || '记录'),stamp(record.time))
      line.append(info,el('p','',record.message))
      if (record.actor) line.append(el('small','',record.actor))
      node.append(line)
    }
  }
  function drawSummary(node,order) {
    node.replaceChildren()
    const lead = el('div','wo-lead')
    lead.append(orders.tag(order.priority,orders.priorities),el('h3','',order.title))
    const steps = el('ol','wo-steps')
    let reached = true
    for (const [status,label] of Object.entries(orders.statuses)) {
      const item = el('li',reached?'reached':'',label)
      if (status===order.status) {
        item.setAttribute('aria-current','step')
        reached = false
      }
      steps.append(item)
    }
    const facts = el('div','wo-facts')
    facts.append(fields([['负责人',order.assignee || '未指派'],['创建时间',date(order.createdAt,true)]]))
    if (deviceRows().has(order.device)) facts.append(deviceLink(order.device))
    else facts.append(fields([['设备',order.device]]))
    if (order.alarmId) {
      const alarm = events().find(a => a.id===order.alarmId)
      if (alarm) facts.append(relation('orderAlarm','关联告警 · '+alarm.message,()=> openSheet('alarm',alarm.id)))
      else facts.append(fields([['来源','告警工单']]))
    } else if (order.inspectionRecordId) facts.append(fields([['巡检记录',order.inspectionRecordId]]))
    node.append(lead,steps,facts,el('p','wo-description',order.description))
    if (order.completedAt) {
      const end = el('div','wo-result')
      end.append(el('strong','','已完工'),stamp(order.completedAt),el('p','',order.completion))
      node.append(end)
    }
  }

  function mount(panel,selection,result=null) {
    if (panel.syncOrder) return panel.syncOrder()
    const token = epoch
    const creating = selection.kind==='newOrder'
    const alarmId = creating && selection.id
    const alarm = alarmId && events().find(a=>a.id===alarmId)
    const visible = () => token===epoch && selected===selection && panel.isConnected
    const root = block('orderDetail')
    panel.replaceChildren(root)
    const header = el('div','wo-header')
    const number = el('strong','',creating ? (alarm ? '告警转单':'设备报修') : selection.id)
    const reload = control('orderRefresh','刷新详情',()=>load(true),'link')
    reload.append(icon('refresh'))
    header.append(number,reload)
    const summary = el('div','wo-summary-panel')
    const actions = el('div','wo-actions')
    const feedback = el('p','wo-feedback')
    feedback.id = 'orderFeedback'
    feedback.setAttribute('role','status')
    const editor = el('div')
    const log = el('div','wo-records')
    root.append(header,summary,feedback,editor,actions,log)
    let busy = false, blocked = false, denied = false, order, form, mode, savedAt = 0
    let dirty = false
    let pendingNote = ''
    const conflicts = new Set()
    root.guard = next => {
      const dialog = root.querySelector('dialog[open]')
      if (dialog) {
        dialog.close()
        return true
      }
      if (busy && form) return true
      if (!form || !dirty) return false
      const prompt = el('dialog','wo-discard')
      prompt.setAttribute('aria-label','工单有未保存的修改')
      const footer = el('div','wo-footer')
      const keep = button('wo-primary','继续编辑',()=>prompt.close())
      const discard = button('','放弃修改',()=>{
        prompt.close()
        if (!visible()) return
        dirty = false
        next()
      })
      prompt.onclose = () => prompt.remove()
      footer.append(keep,discard)
      prompt.append(el('h3','','工单有未保存的修改'),footer)
      root.append(prompt)
      prompt.showModal()
      return true
    }
    function notify(message,ok=false) {
      feedback.textContent = message
      feedback.classList.toggle('ok',ok)
      feedback.hidden = !message
    }
    function permitted() {
      if (!orders.canWrite() || denied || orders.offline()) return false
      if (!creating) return !!order
      if (alarmId) return alarm && !alarmFeed.error && events().some(a=>a.id===alarmId && !a.workOrderId)
      return orders.canCreate
    }
    function formReady() {
      if (!form || conflicts.size) return false
      if ([...form.elements].some(c=>c.required && !c.value.trim())) return false
      if (mode==='assignment') return form.elements.assignee.value.trim()!==order.assignee ||
        form.elements.priority.value!==order.priority
      return true
    }
    function sync() {
      const locked = busy || orders.busy
      reload.disabled = locked
      reload.hidden = creating && !blocked
      actions.hidden = !!form || !order || denied || !orders.canWrite()
      for (const b of actions.children) b.disabled = locked || blocked || !permitted()
      if (form) {
        for (const input of form.querySelectorAll('input,textarea,select')) input.disabled = busy
        $('orderCancel').disabled = busy
        $('orderSave').disabled = locked || blocked || !permitted() || !formReady()
      }
      if (orders.offline() && !busy && !blocked && !denied) {
        notify('连接中断'+(savedAt?' · 缓存于 '+date(savedAt,true):''))
        feedback.dataset.offline = 'true'
      } else if (feedback.dataset.offline && !orders.offline()) {
        delete feedback.dataset.offline
        if (feedback.textContent.startsWith('连接中断')) notify('')
      }
    }
    panel.syncOrder = sync
    function cancel() {
      if (busy) return
      if (creating) return detailBack()
      form = mode = null
      pendingNote = ''
      conflicts.clear()
      editor.replaceChildren()
      if (!blocked) notify('')
      sync()
    }
    function begin(kind) {
      if (!orders.canWrite() || busy || denied || form) return
      mode = kind
      dirty = false
      form = el('form','wo-form')
      form.id = 'orderForm'
      if (kind!=='create') form.append(el('h3','',labels[kind]))
      if (kind==='create') {
        if (alarm) {
          const context = el('div','wo-origin')
          context.append(el('strong','',alarm.device || '站点'),el('small','',levels[alarm.level]+' · '+states[stateOf(alarm)]),
            el('p','',alarmNumber(alarm.id)+' · '+date(alarm.start,true)))
          form.append(context)
        } else {
          const choices = [['','选择设备'],...orders.devices.map(name=>[name,name])]
          choose(form,'设备','device',choices,orders.devices.length===1 ? orders.devices[0] : '')
        }
        field(form,'工单标题','title',alarm ? alarm.message.slice(0,100) : '',100)
        field(form,'任务说明','description','',1000).placeholder = '填写检查要求或处理事项'
      }
      if (kind==='create' || kind==='assignment') {
        const group = el('div','wo-assignment')
        const required = order?.status==='in_progress'
        const owner = field(group,'负责人','assignee',order?.assignee,60,required)
        owner.placeholder = required?'填写负责人':'可稍后指派'
        const initial = alarm && alarm.level>=2 ? (alarm.level===3?'urgent':'high') : 'normal'
        choose(group,'优先级','priority',Object.entries(orders.priorities),order?.priority || initial)
        form.append(group)
      }
      if (kind==='notes') field(form,'处理记录','message','',1000)
      if (kind==='complete') field(form,'完工说明','completion','',1000)
      if (kind==='start') form.append(el('p','',order.device+' · '+order.assignee))
      const footer = el('div','wo-footer')
      const submit = control('orderSave',{create:'创建工单',start:'确认开始',complete:'确认完工'}[kind] || '保存',null,'wo-primary')
      submit.type = 'submit'
      footer.append(control('orderCancel','取消',cancel),submit)
      form.append(footer)
      form.oninput = form.onchange = event => {
        if (event.target.name==='device') window.tablet.highlightSelection()
        dirty = true
        sync()
      }
      form.onsubmit = e => { e.preventDefault(); submitOrder() }
      editor.replaceChildren(form)
      notify('')
      sync()
      if (!creating) form.scrollIntoView({block:'nearest'})
    }
    function show(orderData) {
      order = orderData
      savedAt = Date.now()
      number.textContent = order.id
      drawSummary(summary,order)
      drawRecords(log,order)
      actions.replaceChildren()
      const add = (id,action,caption,style) => actions.append(control(id,caption,()=>begin(action),style))
      if (order.status!=='completed') {
        const needsOwner = !order.assignee
        add('orderAssign','assignment',needsOwner?'指派负责人':'调整指派',needsOwner?'wo-primary':'')
        if (!needsOwner && order.status==='pending') add('orderStart','start','开始处理','wo-primary')
        if (order.status==='in_progress') add('orderComplete','complete','提交完工','wo-primary')
      }
      add('orderNote','notes','添加记录')
    }
    function validDetail(data) {
      return orders.valid(data) && Array.isArray(data.records) && data.records.every(r=>r && typeof r.message==='string')
    }
    function deny(message) {
      denied = true
      summary.replaceChildren()
      log.replaceChildren()
      editor.replaceChildren()
      form = order = null
      notify(message)
      sync()
    }
    function expired() {
      clear()
      entry('credentials','会话已过期，请重新登录。')
    }
    // Rebase only fields the operator did not touch. If two people changed
    // the same value, require an explicit choice before using the new revision.
    function reconcileAssignment(previous) {
      const controls = form.elements
      controls.assignee.required = order.status==='in_progress'
      for (const field of ['assignee','priority']) {
        const local = controls[field].value.trim()
        const remote = order[field]
        if (local===previous[field] || local===remote) {
          controls[field].value = remote
          conflicts.delete(field)
        } else if (remote!==previous[field]) conflicts.add(field)
      }
      form.querySelectorAll('.wo-conflict').forEach(item=>item.remove())
      for (const field of conflicts) {
        const choice = el('div','wo-conflict')
        const current = field==='priority' ? '当前优先级 · '+orders.priorities[order.priority] :
          '当前负责人 · '+(order.assignee || '未指派')
        choice.append(el('strong','',current))
        for (const local of [false,true]) {
          const resolve = button('',local?'保留我的修改':'使用当前值',()=>{
            if (!local) controls[field].value = order[field]
            conflicts.delete(field)
            choice.remove()
            sync()
          })
          resolve.type = 'button'
          choice.append(resolve)
        }
        form.querySelector('.wo-footer').before(choice)
      }
    }
    async function load(manual=false) {
      if (!visible() || busy || !orders.canRead()) return
      if (creating) {
        if (blocked) { closeSheet(); orders.open() }
        return
      }
      busy = true
      notify('正在读取工单…')
      sync()
      const {status,data} = await station.request(origin,'workorders?id='+encodeURIComponent(selection.id))
      if (token!==epoch) return
      if (status===401) return expired()
      if (!visible()) return
      busy = false
      if (status===403 || status===404) return deny(status===403?'无工单查看权限':'工单不存在')
      if (status!==200 || !validDetail(data) || data.id!==selection.id || (order && data.revision<order.revision)) {
        blocked = true
        notify((status===200 ? '工单回读不一致' : data.error || '未能读取工单')+(savedAt?' · 缓存于 '+date(savedAt,true):''))
        sync()
        return
      }
      const previous = order
      const changed = previous && previous.revision!==data.revision
      const noteCount = item=>item.records.filter(r=>r.kind==='note' && r.message===pendingNote).length
      const found = changed && pendingNote && noteCount(data)>noteCount(previous)
      const verify = blocked || changed
      blocked = denied = false
      show(data)
      if (manual) orders.committed(data)
      if (form && changed) {
        if ((mode==='start' && (order.status!=='pending' || !order.assignee)) ||
            (mode==='complete' && order.status!=='in_progress') ||
            (mode==='assignment' && order.status==='completed')) {
          cancel()
        } else if (mode==='assignment') reconcileAssignment(previous)
        else if (mode==='notes' && found && form.elements.message.value.trim()===pendingNote) cancel()
        else if (mode==='start') form.querySelector('p').textContent = order.device+' · '+order.assignee
      }
      pendingNote = ''
      notify(found ? '已查到相同的新增记录，请核对。' : verify ? '已回读最新工单，请核对处理记录。' : '')
      sync()
    }
    async function submitOrder() {
      if (!visible() || busy || orders.busy || blocked || !permitted() || !formReady()) return
      const values = Object.fromEntries([...new FormData(form)].map(([key,value])=>[key,value.trim()]))
      const body = creating ? values : {id:order.id,revision:order.revision,...values}
      if (alarmId) body.alarmId = alarmId
      if (mode==='start' || mode==='complete') body.status = mode==='start' ? 'in_progress' : 'completed'
      const suffix = {create:'',assignment:'/assignment',notes:'/notes',start:'/status',complete:'/status'}[mode]
      busy = true
      orders.lock(true)
      notify('正在提交…')
      sync()
      const {status,data} = await station.request(origin,'workorders'+suffix,body)
      if (token!==epoch) return
      busy = false
      orders.lock(false)
      if (status===401) return expired()
      const ok = validDetail(data) && (creating ?
        (alarmId ? [200,201].includes(status) && data.alarmId===alarmId :
          status===201 && data.device===body.device && data.title===body.title) :
        status===200 && data.id===body.id && data.revision===body.revision+1 &&
          (!body.status || data.status===body.status) &&
          (mode!=='assignment' || data.assignee===body.assignee && data.priority===body.priority))
      if (ok) {
        orders.committed(data)
        if (visible()) {
          selection.kind = 'order'
          selection.id = data.id
          // Replace the creation form in the existing history slot.
          if (creating) {
            panel.syncOrder = null
            $('detailTitle').textContent = '工单详情'
            mount(panel,selection,{data,reused:status===200})
            window.tablet.layoutSheet()
          } else {
            cancel()
            show(data)
            notify('已保存',true)
            sync()
          }
          $('sheet').scrollTop = 0
        }
        return
      }
      const uncertain = !status || status>=500 || status>=200 && status<300
      if (uncertain && creating) orders.checkCreation()
      if (uncertain && mode==='notes') pendingNote = body.message
      if (!visible()) return
      if (status===403 || status===404) return deny(data.error || '本站未开放此操作')
      blocked = uncertain || status===409
      if (creating && blocked) reload.textContent = '查看工单列表'
      notify(uncertain ? (creating?'建单结果未确认，请先查看工单列表。':'提交结果未确认，请刷新详情核对。') :
        status===409 && !creating ? '工单已更新，请刷新详情核对。' : data.error || '提交失败')
      sync()
      feedback.scrollIntoView({block:'nearest'})
    }

    if (!orders.canRead() || (creating && (!orders.canWrite() || (alarmId && !alarm)))) return deny('当前无法访问此工单')
    if (creating) begin('create')
    else if (result) {
      show(result.data)
      notify(result.reused?'该告警已有工单，已打开原工单。':'工单已创建',true)
      sync()
    } else load()
  }
  // Intercept user navigation only. Logout, permission loss and session expiry
  // must always clear sensitive form data without waiting for confirmation.
  function guard(next) {
    return document.getElementById('orderDetail')?.guard?.(next)
  }
  document.addEventListener('click',event=>{
    if (!document.getElementById('orderForm')) return
    const target = event.target
    const action = target.id==='overlay' ? target : target.closest(
      'nav button,#stationInfo,#close,#detailBack,#eventsTab,#newOrder,#orderList .wo-repair,[data-order],.alarm-row,#orderDetail .relation')
    if (action && guard(()=>{ if (action.isConnected) action.click() })) {
      event.preventDefault()
      event.stopPropagation()
    }
  },true)
  return { mount, guard }
})()
