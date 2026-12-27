'use strict'

window.inspectionEditor = (() => {
  const api = ()=>window.inspections
  function action(id,text,fn,style='') {
    const btn=button(style,text,fn)
    btn.id=id
    btn.type='button'
    return btn
  }
  function field(parent,caption,name,value,type='text',max=100) {
    const label=el('label','wo-label',caption)
    const input=el(type==='select'?'select':type==='textarea'?'textarea':'input')
    if (type==='select') {
      input.add(new Option('选择设备',''))
      for (const name of api().data.devices) input.add(new Option(name,name))
    } else {
      if (type==='textarea') input.rows=4
      else input.type=type
      input.maxLength=max
    }
    input.name=name
    input.autocomplete='off'
    input.required=true
    input.value=value ?? ''
    label.append(input)
    parent.append(label)
    return input
  }
  function renderPlan(form,plan,device) {
    field(form,'设备','device',plan?.device || device,'select')
    field(form,'计划名称','name',plan?.name)
    const group=el('div','ip-schedule')
    const due=field(group,'下次巡检','nextDue',api().iso(plan?.nextDue || Date.now()),'date')
    due.min='1970-01-02'
    due.max='9998-12-31'
    const interval=field(group,'周期（天）','intervalDays',plan?.intervalDays || 7,'number')
    interval.inputMode='numeric'
    interval.min='1'
    interval.max='365'
    form.append(group)
    const checklist=field(form,'检查项目','checklist',plan?.checklist,'textarea',1000)
    checklist.placeholder='每行一项'
  }
  function checklist(text) {
    return text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  }
  function review(form,p,changed,savedLocally) {
    const items=checklist(p.checklist)
    const kit=window.fieldKit
    const saved=kit.getDraft(p)
    const answers=saved?.answers.length===items.length ? saved.answers.slice() : new Array(items.length).fill('')
    let offlineAt=saved?.offlineAt || 0
    const status=el('div','ip-review-status')
    status.setAttribute('role','status')
    form.append(status)
    const list=el('div','ip-checks')
    form.append(list)
    const note=field(form,'巡检说明','note','','textarea',1000)
    const pen=api().data.supportsSignature?window.inspectionSignature.mount(form,saved?.signature,changed):null
    if (pen) {
      form.pen=pen
      note.oninput=()=>pen.invalidate()
    }
    const last=el('small','',saved?'草稿 · '+date(saved.at,true):'')
    function saveLocal(body) {
      if (window.workOrders.offline() || api().data.problem) offlineAt ||= Date.now()
      const pending=body && {result:body.result,note:body.note,dueAt:p.nextDue,actor:session?.user?.username}
      const ok=kit.saveDraft(p,answers,note.value,offlineAt,pending,pen?.data)
      last.textContent=ok?(pending?'等待回执':'已存本机')+' · '+date(Date.now(),true):'保存失败，请检查存储或清理旧草稿。'
      last.classList.toggle('warn',!ok)
      if (ok) savedLocally()
      return ok
    }
    if (kit.canDraft()) {
      note.value=saved?.note || ''
      form.saveLocal=saveLocal
      form.resetStamp=pending=>{last.textContent=pending?'提交结果待核对':'已存本机 · '+date(Date.now(),true)}
      const save=action('saveDraft','保存到本机',()=>saveLocal(),'link')
      const tools=el('div','fk-line')
      last.setAttribute('role','status')
      tools.append(save,last)
      form.append(tools)
    }
    function answer(index,value) {
      if (answers[index]===value) return
      pen?.invalidate()
      answers[index]=value
      for (const b of list.children[index].querySelectorAll('button')) b.setAttribute('aria-pressed',String(value===b.dataset.answer))
      sync()
      changed()
    }
    items.forEach((text,index)=>{
      const line=el('div','ip-check')
      line.append(el('span','',index+1+'. '+text))
      for (const [key,label] of [['normal','正常'],['abnormal','异常']]) {
        const option=button('',label,()=>answer(index,key))
        option.type='button'
        option.dataset.answer=key
        option.setAttribute('aria-pressed',String(answers[index]===key))
        line.append(option)
      }
      list.append(line)
    })
    function sync() {
      const done=answers.filter(Boolean).length
      const faults=answers.filter(s=>s==='abnormal').length
      status.textContent='已检查 '+done+' / '+items.length+' 项 · 异常 '+faults+' 项'
      status.classList.toggle('warn',!!faults)
      note.required=!!faults
      note.placeholder=faults ? '填写异常情况（必填）' : '填写巡检说明（选填）'
    }
    sync()
    return ()=>{
      if (!items.length || answers.includes('')) return null
      const bad=answers.flatMap((s,i)=>s==='abnormal'?[i+1]:[])
      const input=note.value.trim()
      if (bad.length && !input) return null
      const record=bad.length && items.length>1 ? '异常项 '+bad.join('、')+'\n'+input : input
      const message=offlineAt?('离线巡检 · 本机记录 '+date(offlineAt,true)+'\n'+record).trim():record
      if (message.length>1000) {
        status.textContent='异常项编号和说明合计超出 '+(message.length-1000)+' 字'
        return null
      }
      sync()
      return {result:bad.length?'abnormal':'normal',note:message,...(pen?.data ? {signature:pen.data} : {})}
    }
  }
  function mount(panel,selection) {
    if (panel.syncInspection) return panel.syncInspection()
    const service=api()
    const token=epoch
    const current=()=>epoch===token && selected===selection && panel.isConnected
    const root=block('inspectionDetail')
    panel.replaceChildren(root)
    const header=el('div','wo-header')
    const number=el('strong')
    const reload=action('ipReview','刷新详情',()=>read(true),'link')
    reload.append(icon('refresh'))
    header.append(number,reload)
    const summary=el('div','ip-summary')
    const feedback=el('p','wo-feedback')
    feedback.id='ipFeedback'
    feedback.setAttribute('role','status')
    const controls=el('div','wo-actions')
    const editor=el('div')
    const history=el('div','wo-records')
    root.append(header,summary,feedback,editor,controls,history)
    let form,mode,item,readAnswers,dirty=false,busy=false,blocked=false,denied=false,saveTimer
    let status='',success=false,at=0
    window.fieldOps.protect(root,'巡检有未保存的修改',()=>({busy:busy && !!form,dirty:dirty && !!form}),()=>{dirty=false})
    const isNew=()=>selection.kind==='newPlan'
    const isVisit=()=>selection.kind==='visit'
    const cached=()=>isVisit()?service.record(selection.id):service.plan(selection.id)
    const needsInk=()=>isVisit() && cached()?.signed && !cached().signature
    function needsDraft() {
      return form?.saveLocal && dirty && !busy && !blocked && !denied && current() &&
        window.fieldKit.canDraft() && (window.workOrders.offline() || service.data.problem)
    }
    function flushDraft() {
      clearTimeout(saveTimer)
      saveTimer=null
      if (needsDraft()) form.saveLocal()
    }
    function payload() {
      if (!form) return null
      const revision=isNew()?{}:{id:item.id,revision:item.revision}
      if (mode==='toggle') return {...revision,active:!item.active}
      if (mode==='run') {
        const review=readAnswers()
        return review && {...revision,...review}
      }
      const c=form.elements
      const due=c.nextDue.value
      const interval=Number(c.intervalDays.value)
      const name=c.namedItem('name').value.trim(),device=c.device.value,checks=c.checklist.value.trim()
      if (!name || !checks || !device || !service.data.devices.includes(device) ||
          !c.nextDue.validity.valid || !Number.isInteger(interval) || interval<1 || interval>365) return null
      const nextDue=item && service.iso(item.nextDue)===due ? item.nextDue : new Date(due+'T00:00:00').getTime()
      if (!Number.isSafeInteger(nextDue) || nextDue<=0 || nextDue>253370764800000) return null
      return {...revision,name,device,checklist:checks,intervalDays:interval,nextDue}
    }
    function sync() {
      const stale=!isNew() && !isVisit() && item && cached() && cached().revision!==item.revision
      const offline=window.workOrders.offline() || !!service.data.problem
      const locked=busy || blocked || denied || service.blocked() || stale || !service.canWrite()
      controls.hidden=!!form || !item || denied || isVisit() || !service.canWrite()
      const local=offline && !busy && !blocked && !denied && !stale && !service.busy && window.fieldKit.canDraft()
      for (const control of controls.children) control.disabled=locked && !(control.id==='ipRun' && local)
      reload.hidden=!!(isNew() || form) && !blocked && !stale
      reload.disabled=busy || service.busy
      reload.firstChild.textContent=isNew()?'核对计划列表':blocked || stale?'重新核对':'刷新详情'
      if (form) {
        for (const input of form.elements) input.disabled=busy || (blocked && mode==='run' && input.id!=='ipCancel')
        form.pen?.lock(busy || blocked || denied || !service.canWrite())
        form.querySelector('#ipSave').disabled=locked || !payload()
        if (!saveTimer && needsDraft()) saveTimer=setTimeout(flushDraft,450)
      }
      const link=root.querySelector('#visitOrder')
      if (link && !item.workOrderId) link.disabled=!service.canConvert(item.id) || blocked
      const warning=stale?'计划已变更，请重新核对。':offline?'连接不可用'+(at?' · 缓存于 '+date(at,true):''):''
      feedback.textContent=busy || blocked || denied ? status : warning || status
      feedback.classList.toggle('ok',success && !warning)
      feedback.hidden=!feedback.textContent
    }
    panel.syncInspection=sync
    function finishForm() {
      clearTimeout(saveTimer)
      saveTimer=null
      editor.replaceChildren()
      form=mode=readAnswers=null
      dirty=false
    }
    function cancel() {
      if (busy) return
      if (isNew()) return detailBack()
      finishForm()
      if (!blocked) status=''
      draw()
    }
    function begin(next) {
      if (form || busy || !service.canWrite() || blocked ||
          (service.blocked() && (next!=='run' || !window.fieldKit.canDraft()))) return
      if (next==='run') {
        const draft=window.fieldKit.getDraft(item)
        if (draft?.pending || (draft?.signature && !service.data.supportsSignature)) {
          window.fieldKit.open('drafts')
          return
        }
      }
      mode=next
      dirty=false
      status=''
      success=false
      form=el('form','wo-form')
      form.id='ipForm'
      const caption={create:'创建计划',edit:'保存修改',toggle:item?.active?'确认暂停':'确认恢复',run:'提交巡检'}[mode]
      const change=()=>{ dirty=true; clearTimeout(saveTimer); saveTimer=null; sync() }
      if (mode==='run') {
        readAnswers=review(form,item,change,()=>{dirty=false;sync()})
        form.flushDraft=flushDraft
      }
      else if (mode==='toggle') form.append(el('p','','确认'+(item.active?'暂停':'恢复')+'「'+item.name+'」？'))
      else renderPlan(form,item,selection.id)
      const footer=el('div','wo-footer')
      const save=action('ipSave',caption,null,'wo-primary')
      save.type='submit'
      footer.append(action('ipCancel','取消',cancel),save)
      form.append(footer)
      form.oninput=change
      form.onchange=event=>{
        if (mode==='run') return // The note input already wrote on input, including before blur.
        if (event.target.name==='device') window.tablet.highlightSelection()
        change()
      }
      form.onsubmit=event=>{ event.preventDefault(); submit() }
      editor.replaceChildren(form)
      if (mode!=='toggle') {
        summary.replaceChildren()
        if (mode==='run') {
          summary.append(el('h3','',item.name),el('p','ip-meta',item.device+' · 应检 '+service.iso(item.nextDue)))
        }
      }
      history.replaceChildren()
      sync()
      $('sheet').scrollTop=0
    }
    function draw() {
      summary.replaceChildren()
      controls.replaceChildren()
      history.replaceChildren()
      number.textContent=isNew()?'设备巡检':selection.id
      if (!item) { sync();return }
      const head=el('div','wo-lead')
      head.append(el('h3','',item.name || item.planName))
      summary.append(head)
      const meta=el('div','wo-facts')
      summary.append(meta)
      if (deviceRows().has(item.device)) meta.append(deviceLink(item.device))
      else meta.append(fields([['设备',item.device]]))
      if (isVisit()) {
        head.prepend(el('span','wo-tag ip-'+item.result,item.result==='abnormal'?'异常':'正常'))
        meta.append(fields([['巡检人',item.actor],['计划日期',service.iso(item.dueAt)],['执行时间',date(item.executedAt,true)]]))
        if (item.note) summary.append(el('p','ip-note',item.note))
        if (item.signed) summary.append(el('h3','ip-prompt','现场签名'),window.inspectionSignature.preview(item.signature))
        summary.append(relation('visitPhotos','现场照片',()=>window.fieldKit.open('photos',item.id)))
        summary.append(relation('visitReview','复查记录',()=>window.duty.open('review',item.id)))
        if (item.workOrderId && window.workOrders.canRead()) {
          summary.append(relation('visitOrder','关联工单 · '+item.workOrderId,()=>openSheet('order',item.workOrderId)))
        } else if (!item.workOrderId && item.result==='abnormal' && window.workOrders.canWrite()) {
          summary.append(relation('visitOrder','创建异常工单',()=>openSheet('newOrder',item.id)))
        }
        summary.append(relation('visitPlan','巡检计划 · '+item.planId,()=>openSheet('plan',item.planId)))
      } else {
        head.prepend(el('span','wo-tag ip-'+service.status(item),item.active?'执行中':'已暂停'))
        meta.append(fields([['下次巡检',service.iso(item.nextDue)],['周期','每 '+item.intervalDays+' 天'],['上次执行',item.lastRun?date(item.lastRun,true):'尚未执行']]))
        if (item.active) controls.append(action('ipRun','登记巡检',()=>begin('run'),'wo-primary'))
        controls.append(action('ipEdit','编辑计划',()=>begin('edit')),
          action('ipToggle',item.active?'暂停':'恢复',()=>begin('toggle')))
        const records=service.data.records.filter(v=>v.planId===item.id)
        if (records.length) {
          history.append(el('h3','ip-prompt','最近执行'))
          for (const r of records.slice(0,5)) {
            const text=(r.result==='normal'?'正常':'异常')+' · '+date(r.executedAt,true)+' · '+r.actor
            history.append(relation('recent'+r.id,text,()=>openSheet('visit',r.id)))
          }
        }
      }
      const items=el('ol','ip-items')
      for (const text of checklist(item.checklist)) items.append(el('li','',text))
      summary.append(el('h3','ip-prompt','检查项目'),items)
      sync()
    }
    function show(data,message='') {
      finishForm()
      item=data
      at=Date.now()
      status=message
      success=!!message
      denied=blocked=busy=false
      draw()
      $('sheet').scrollTop=0
    }
    function checkSession(code) {
      if (token!==epoch) return false
      if (code===401) { clear(); entry('credentials','会话已过期，请重新登录。'); return false }
      return true
    }
    function fail(code,message) {
      busy=false
      success=false
      blocked=true
      status=message
      if (code===403 || code===404) {
        denied=true
        item=null
        finishForm()
        draw()
      } else sync()
      feedback.scrollIntoView({block:'nearest'})
    }
    async function read(manual=false) {
      if (!current() || busy || service.busy || !service.canRead()) return
      if (isNew()) {
        closeSheet()
        service.open()
        return
      }
      busy=true
      success=false
      status='读取中…'
      sync()
      // A work order can open a visit before the inspection workspace has
      // loaded. An uncertain write also clears the bridge's device permissions.
      if (!service.data.received || blocked || service.data.problem) {
        await service.reload()
        if (!current()) return
        if (service.data.problem) return fail(0,service.data.problem)
        if (!manual && cached() && !needsInk()) return show(cached())
      }
      const path=isVisit()?'inspection-records':'inspections'
      const {status:code,data}=await station.request(origin,path+'?id='+encodeURIComponent(selection.id))
      if (!checkSession(code) || !current()) return
      const valid=isVisit()?service.validRecord:service.validPlan
      if (code!==200 || !valid(data) || data.id!==selection.id ||
          (!isVisit() && data.revision<(cached()?.revision || 0))) {
        return fail(code,(data.error || '巡检详情读取失败')+(at?' · 缓存于 '+date(at,true):''))
      }
      if (isVisit()) service.storeItem(null,data)
      else service.storeItem(data)
      show(data,manual?'已回读最新记录':'')
    }
    async function submit() {
      if (!current() || busy || blocked || !service.canWrite() || service.blocked()) return
      const body=payload()
      if (!body || (!isNew() && cached() && cached().revision!==item.revision)) return
      const created=isNew(),ran=mode==='run',toggle=mode==='toggle'
      const path=ran?'inspections/execute':toggle?'inspections/status':'inspections'
      // Save the original answers before sending. A timeout does not imply rejection.
      const tracking=ran && !!form.saveLocal
      if (tracking && !form.saveLocal(body)) {
        status='本机巡检记录未保存，尚未提交。'
        sync()
        return
      }
      busy=true
      service.lock(true)
      status='正在提交…'
      sync()
      const {status:code,data}=await station.request(origin,path,body)
      if (!checkSession(code)) return
      service.lock(false)
      busy=false
      const p=ran?data.plan:data
      const r=ran?data.record:null
      const correct=code===(created || ran ? 201 : 200) && service.validPlan(p) &&
        (created || (p.id===body.id && p.revision===body.revision+1)) &&
        (ran ? service.validRecord(r) && r.planId===p.id && r.result===body.result &&
          r.executedAt===p.lastRun && r.device===p.device && r.note===body.note &&
          (!body.signature || (r.signed===true && JSON.stringify(r.signature)===JSON.stringify(body.signature))) &&
          r.dueAt===item.nextDue && r.checklist===item.checklist && r.planName===item.name :
          toggle ? p.active===body.active : p.device===body.device && p.name===body.name &&
          p.checklist===body.checklist && p.nextDue===body.nextDue && p.intervalDays===body.intervalDays)
      if (correct) {
        if (ran) window.fieldKit.removeDraft(body.id,body.revision)
        service.storeItem(p,r)
        if (!current()) return
        selection.kind=ran?'visit':'plan'
        selection.id=ran?r.id:p.id
        $('detailTitle').textContent=ran?'巡检记录':'巡检计划'
        show(r || p,ran?'已登记 · 下次巡检 '+service.iso(p.nextDue):'已保存')
        window.tablet.layoutSheet()
        return
      }
      if (!current()) return
      if (tracking && [400,403,404,409].includes(code)) {
        if (window.fieldKit.releaseDraft(item)) form.resetStamp()
        else return fail(code,'本机回执状态未更新，请先核对巡检草稿。')
      } else if (tracking) form.resetStamp(true)
      if (code===400) {
        status=data.error || '请核对填写内容'
        sync()
        feedback.scrollIntoView({block:'nearest'})
        return
      }
      fail(code,code===409?'计划已变更，请重新核对。':
        code===403 || code===404?data.error || '暂无操作权限':'未确认提交结果，请先核对计划和执行记录。')
    }
    if (!service.canRead()) return fail(403,'无巡检查看权限')
    number.textContent=isNew()?'设备巡检':selection.id
    if (isNew()) begin('create')
    else if (service.data.received && cached() && !needsInk()) show(cached())
    else read()
  }
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) $('ipForm')?.flushDraft?.()
  })
  return {mount}
})()
