'use strict'

// Device care is an append-only, device-scoped ledger. No background task
// retries writes. A lost acknowledgement is reconciled by reading the log.
window.careDesk = (() => {
  const pageSize=16
  const route=id=>'device-care?device='+id
  const modes=[['全部',()=>true],['已到期',p=>p.dueNow],['未到期',p=>!p.closed&&!p.dueNow],['已完成',p=>p.closed]]
  const label=p=>p.kind==='test'?'定期试验':'保养'
  const unit=p=>p.basis==='hours'?'小时':'次'
  const status=p=>p.closed ? p.history[0]?.result==='pass'?'复核通过':p.history[0]?.result==='fail'?'未通过':'已归档' :
    p.daysLeft<0?'逾期 '+(-p.daysLeft)+' 天':p.daysLeft===0?'今日到期':p.dueNow?'读数到限':'剩余 '+p.daysLeft+' 天'
  const tone=p=>p.closed ? p.history[0]?.result==='fail'?'urgent':'ok' : p.daysLeft<0?'urgent':p.dueNow?'warn':''
  const validCount=n=>Number.isSafeInteger(n) && n>=0 && n<=1e12
  const clock=at=>at.slice(0,19).replace('T',' ')
  let active

  function valid(data,key) {
    if (data?.device!==key || !Number.isInteger(data.revision) || data.revision<0 || data.revision>2000 ||
        !Array.isArray(data.items) || typeof data.canManage!=='boolean') return false
    const ids=new Set()
    function entry(r) {
      if (!Number.isInteger(r?.id) || r.id<1 || r.id>data.revision || ids.has(r.id) ||
          typeof r.actor!=='string' || typeof r.at!=='string' || typeof r.note!=='string') return false
      ids.add(r.id)
      return true
    }
    for (const p of data.items) {
      if (!entry(p) || !['service','test','contract','document'].includes(p.kind) ||
          typeof p.title!=='string' || !Array.isArray(p.history) || typeof p.closed!=='boolean') return false
      for (const r of p.history) {
        if (!entry(r) || r.parent!==p.id || !['reading','complete','retire'].includes(r.kind) ||
            (r.kind==='complete' && !['pass','fail'].includes(r.result)) ||
            (r.kind==='reading' && !validCount(r.current))) return false
      }
      if (p.kind==='service' || p.kind==='test') {
        if (typeof p.due!=='string' || !Number.isInteger(p.daysLeft) || typeof p.dueNow!=='boolean' ||
            !['date','hours','starts'].includes(p.basis) ||
            (p.basis!=='date' && (!validCount(p.current) || !validCount(p.limit) || !p.limit))) return false
      }
    }
    return ids.size===data.revision
  }
  function current(v) { return active===v && v.opts.epoch===epoch }
  function writable(v,d) {
    return current(v) && !v.loading && !v.saving && !v.offline && !d.error && d.data?.canManage===true &&
      session?.mode==='authenticated' && session.user?.administrator===true && !session.user.sso &&
      sitePermission('devices.view') && d.data.revision<2000
  }
  function controls(v) {
    for (const node of v.list.querySelectorAll('input,button,select')) node.disabled=!!v.edit || !!v.saving || !!v.loading
    v.more.disabled=v.refresh.disabled=!!(v.loading || v.saving || v.edit)
    for (const node of v.info.querySelectorAll('.cd-action'))
      node.disabled=!writable(v,v.focus.d) || (!!v.edit && node.parentElement.classList.contains('cd-modes'))
    const count=v.devices.filter(d=>d.data && !d.error).length
    const failed=v.devices.filter(d=>d.error).length
    v.state.textContent=[v.offline?'站点失联':v.loading?'读取中':'设备',count+' / '+v.devices.length,
      failed?failed+' 台未更新':''].filter(Boolean).join(' · ')
    v.state.className=failed || v.offline?'warn':''
    v.more.hidden=!v.devices.some(d=>!d.data && !d.error)
    v.list.hidden=!v.wide.matches && v.detail
    v.info.hidden=!v.focus || (!v.wide.matches && !v.detail)
  }
  function report(v,d,data) {
    d.data=data
    d.error=''
    d.at=date(Date.now(),true)
    d.rows=data.items.filter(p=>p.kind==='service' || p.kind==='test').map(p=>({d,p,key:d.id+'#'+p.id}))
  }
  function denied(v) {
    v.root.replaceChildren(el('p','empty','无权访问本站设备维保'))
    reset()
  }
  async function read(v,d) {
    const {status,data}=await station.request(v.opts.origin,route(d.id))
    if (!current(v)) return
    if (status===401) return v.opts.onUnauthorized()
    if (status===403) return denied(v)
    if (status===200 && valid(data,d.id)) return report(v,d,data)
    if (status && status<500) {
      d.data=null
      d.rows=[]
    }
    d.error=status===404?'未开放':status===200?'档案不匹配':'读取失败'
  }
  async function load(v,devices) {
    if (!current(v) || v.loading || v.edit || v.saving || !devices.length) return
    v.loading=true
    controls(v)
    const queue=devices.slice()
    async function worker() {
      while (current(v) && queue.length) {
        await read(v,queue.shift())
        if (current(v)) controls(v)
      }
    }
    await Promise.all([worker(),worker()])
    if (!current(v)) return
    v.loading=false
    draw(v)
  }
  function listPage(root,entries,size,render) {
    let n=0
    const more=button('link','查看更多',add)
    function add() {
      more.remove()
      for (const item of entries.slice(n,n+size)) root.append(render(item))
      n+=size
      if (n<entries.length) root.append(more)
    }
    add()
  }
  function history(p) {
    const section=el('section','cd-history')
    const header=el('div','cd-line')
    header.append(el('h3','','执行履历'),el('small','',p.history.length+1+' 条'))
    section.append(header)
    listPage(section,[...p.history,p],8,r=>{
      const block=el('div','cd-record')
      const caption=r.kind==='reading'?'累计 '+r.current+' '+unit(p):r.kind==='complete'?
        r.result==='pass'?'复核通过':'复核未通过':r.kind==='retire'?'已归档':'计划登记'
      block.append(el('strong',r.result==='pass'?'ok':r.result==='fail'?'urgent':'',caption))
      if (Number.isFinite(r.before) && Number.isFinite(r.after))
        block.append(el('p','',r.measure+' · '+r.before+' → '+r.after+' '+r.unit))
      if (r.note) block.append(el('p','',r.note))
      block.append(el('small','',r.actor+' · '+clock(r.at)))
      return block
    })
    return section
  }
  function detail(v) {
    const host=v.info
    host.replaceChildren()
    if (!v.focus) return
    const {d,p}=v.focus
    const spec=el('section','cd-spec')
    const heading=el('div','cd-line')
    heading.append(el('h3','',p.title),el('strong',tone(p),status(p)))
    spec.append(heading,el('p','',d.name+' · '+d.id+' · '+label(p)),el('small','','到期 '+p.due+'　接收 '+d.at))
    if (p.limit) {
      const meter=el('progress')
      meter.max=p.limit
      meter.value=Math.min(p.current,p.limit)
      meter.setAttribute('aria-label','累计读数')
      spec.append(el('p','cd-meter','累计 '+p.current+' / '+p.limit+' '+unit(p)),meter)
    }
    if (d.error || v.offline) spec.append(el('p','warn','档案失效 · 请刷新核对'))
    else if (!p.closed && !v.loading && !writable(v,d)) spec.append(el('small','','只读'))
    host.append(spec)
    if (v.message) host.append(el('p',v.problem?'cd-note warn':'cd-note ok',v.message))
    const grid=el('div','cd-panel')
    if (!p.closed && writable(v,d)) {
      const edit=el('section','cd-edit')
      const actions=el('div','cd-modes')
      for (const [kind,name] of [['complete','执行复核'],['reading','登记读数']]) {
        if (kind==='reading' && !p.limit) continue
        const b=button('cd-action',name,()=>start(v,kind))
        b.setAttribute('aria-pressed',String(kind===v.kind))
        actions.append(b)
      }
      if (p.limit) edit.append(actions)
      else edit.append(el('h3','','执行复核'))
      edit.append(form(v,d,p))
      grid.append(edit)
    }
    grid.append(history(p))
    host.append(grid)
  }
  function start(v,kind) {
    if (v.edit && v.edit.dirty) return
    v.kind=kind
    v.edit=null
    v.message=''
    detail(v)
    controls(v)
  }
  function select(v,item) {
    if (v.edit || v.saving) return
    if (!v.wide.matches) {
      v.top=v.root.scrollTop
      v.root.scrollTop=0
    }
    v.detail=true
    v.focus=item
    start(v,'complete')
    v.info.scrollTop=0
    for (const node of v.rows.querySelectorAll('button[data-key]'))
      node.setAttribute('aria-pressed',String(node.dataset.key===item.key))
  }
  function draw(v,key=v.focus?.key) {
    const q=v.search.value.trim().toLowerCase()
    const devices=v.devices.filter(d=>!v.device.value || v.device.value===d.id)
    const items=devices.flatMap(d=>d.rows).filter(({p,d})=>!q ||
      [d.id,d.name,p.title,p.note].join(' ').toLowerCase().includes(q))
    v.tabs.replaceChildren()
    for (const [i,[name,match]] of modes.entries()) {
      const b=button('',name,()=>{v.mode=i;v.message='';draw(v)})
      b.append(el('b','',items.filter(x=>match(x.p)).length))
      b.setAttribute('aria-pressed',String(v.mode===i))
      v.tabs.append(b)
    }
    const filtered=items.filter(x=>modes[v.mode][1](x.p)).sort((a,b)=>
      Number(a.p.closed)-Number(b.p.closed) || Number(b.p.dueNow)-Number(a.p.dueNow) || a.p.daysLeft-b.p.daysLeft)
    const selected=filtered.find(x=>x.key===key)
    if (!selected) {v.detail=false;v.message='';v.kind='complete'}
    v.focus=selected || filtered[0]
    v.rows.replaceChildren()
    for (const d of devices.filter(d=>d.error))
      v.rows.append(el('small','cd-warning',d.name+' · '+d.error+(d.data?' · 上次接收 '+d.at:'')))
    if (!filtered.length) v.rows.append(el('p','empty',v.loading?'正在读取维保计划…':'暂无匹配的维保计划'))
    listPage(v.rows,filtered,Math.max(30,filtered.indexOf(v.focus)+1),item=>{
      const {d,p}=item
      const b=button('cd-row','',()=>select(v,item))
      b.dataset.key=item.key
      b.setAttribute('aria-pressed',String(item===v.focus))
      const title=el('div','cd-line')
      title.append(el('strong','',p.title),el('span',tone(p),d.error || status(p)))
      b.append(title,el('small','',d.name+' · '+d.id),
        el('small','',label(p)+' · '+p.due+(p.limit?' · '+p.current+'/'+p.limit+' '+unit(p):'')))
      return b
    })
    detail(v)
    controls(v)
  }
  function cancel(v) {
    if (v.saving) return
    if (v.edit?.dirty && !v.edit.warn && !v.edit.waiting) {
      v.edit.warn=true
      v.edit.feedback.textContent='再次返回或取消将放弃填写内容'
      return
    }
    v.edit=null
    start(v,'complete')
  }
  function form(v,d,p) {
    const root=el('form','cd-form')
    const f={}
    const feedback=el('p','warn')
    feedback.setAttribute('role','status')
    const reading=v.kind==='reading'
    const draft={feedback}
    function field(key,name,max,tag='input') {
      const input=f[key]=el(tag)
      input.name=key
      input.autocomplete='off'
      if (max) input.maxLength=max
      const wrap=el('label','',name)
      wrap.append(input)
      root.append(wrap)
      return input
    }
    if (reading) field('current','累计读数 · '+unit(p),13).inputMode='numeric'
    else {
      const result=field('result','复核结果',0,'select')
      result.append(new Option('请选择',''),new Option('通过','pass'),new Option('未通过','fail'))
      const inputs=el('div','cd-pair')
      root.append(inputs)
      for (const [key,name,max] of [['measure','项目',40],['unit','单位',16],['before','执行前',30],['after','执行后',30]]) {
        const input=field(key,name,max)
        if (max===30) input.inputMode='decimal'
        input.placeholder='选填'
        inputs.append(input.parentElement)
      }
    }
    field('note',reading?'登记说明':'执行记录',600,'textarea')
    const actions=el('div','cd-buttons')
    const discard=button('','取消',()=>cancel(v))
    discard.type='button'
    const submit=el('button','cd-action','核对记录')
    submit.type='submit'
    actions.append(discard,submit)
    root.append(feedback,actions)
    root.oninput=()=>{
      v.edit=draft
      draft.dirty=true
      draft.warn=draft.confirm=false
      feedback.textContent=''
      submit.textContent='核对记录'
      controls(v)
    }
    function fail(message) {feedback.textContent=message}
    root.onsubmit=async e=>{
      e.preventDefault()
      if (!writable(v,d)) return
      const body={kind:v.kind,parent:p.id,revision:d.data.revision,note:f.note.value.trim()}
      if (!body.note) return fail('请填写记录')
      if (reading) {
        body.current=Number(f.current.value)
        if (!/^\d+$/.test(f.current.value.trim()) || !validCount(body.current) || body.current<p.current)
          return fail('累计读数须为不小于 '+p.current+' 的整数')
      } else {
        body.result=f.result.value
        if (!body.result) return fail('请选择复核结果')
        if (['measure','unit','before','after'].some(k=>f[k].value.trim())) {
          body.measure=f.measure.value.trim()
          body.unit=f.unit.value.trim()
          if (!body.measure || !body.unit) return fail('请填写项目、单位和前后读数')
          for (const key of ['before','after']) {
            body[key]=Number(f[key].value)
            if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(f[key].value.trim()) || Math.abs(body[key])>1e12)
              return fail('请同时填写有效的前后读数')
          }
        }
      }
      if (!draft.confirm) {
        draft.confirm=true
        submit.textContent='确认提交'
        return fail(d.name+' · '+p.title+' · '+(reading?'累计 '+body.current+' '+unit(p):
          (body.result==='pass'?'通过':'未通过')+'，提交后关闭计划'))
      }
      if (v.edit!==draft) return
      v.saving=true
      controls(v)
      discard.disabled=true
      for (const node of Object.values(f)) node.disabled=true
      fail('正在提交…')
      const {status,data}=await station.request(v.opts.origin,route(d.id),body)
      if (!current(v)) return
      if (status===401) return v.opts.onUnauthorized()
      if (status===403) return denied(v)
      if (status===200 && valid(data,d.id) && matched(data,body)) {
        report(v,d,data)
        finish(v,d,body,true)
        return
      }
      if (status===400) {
        v.saving=false
        discard.disabled=false
        for (const node of Object.values(f)) node.disabled=false
        root.oninput()
        fail(data.error || '请检查填写内容')
        return
      }
      // The server may have committed before the connection failed.
      v.saving=false
      draft.waiting=true
      d.error='待核对'
      submit.remove()
      discard.disabled=false
      const check=button('','重新读取',async()=>{
        if (v.saving) return
        v.saving=true
        check.disabled=discard.disabled=true
        await read(v,d)
        if (!current(v)) return
        v.saving=false
        if (!d.error || !d.data) return finish(v,d,body,d.data && matched(d.data,body))
        check.disabled=discard.disabled=false
        fail('读取失败，数据失效 · 上次接收 '+d.at)
      })
      check.type='button'
      actions.append(check)
      fail(status===409?'计划已更新，请重新核对':'提交结果待核对，请重新读取')
    }
    return root
  }
  function matched(data,body) {
    const task=data.items.find(p=>p.id===body.parent)
    const record=task?.history.find(r=>r.id===body.revision+1)
    return record && record.actor===session.user.username &&
      Object.keys(body).every(k=>k==='revision' || record[k]===body[k]) &&
      (body.kind==='reading' || task.closed)
  }
  function finish(v,d,body,ok) {
    v.saving=false
    v.edit=null
    v.kind='complete'
    v.mode=0
    v.problem=!ok
    v.message=ok?'已核对记录 #'+(body.revision+1):'未确认本次提交，请核对最新履历'
    draw(v,d.id+'#'+body.parent)
    v.info.scrollTop=v.root.scrollTop=0
  }
  function back() {
    const v=active
    if (!v) return false
    if (v.edit) { cancel(v);return true }
    if (!v.detail || v.wide.matches) return false
    v.detail=false
    controls(v)
    v.root.scrollTop=v.top || 0
    return true
  }
  function reset() {
    if (!active) return
    active.wide.removeEventListener('change',active.resize)
    active=null
  }
  function update({stationOnline}) {
    const v=active
    if (!v || v.offline===!stationOnline) return
    v.offline=!stationOnline
    if (v.offline) for (const d of v.devices) if (d.data) d.error='失效'
    if (!v.edit) draw(v)
    else {
      controls(v)
      if (!v.saving && !v.edit.waiting) v.edit.feedback.textContent='档案失效，请取消并刷新'
    }
  }
  function mount(root,opts) {
    reset()
    const unique=new Map()
    for (const point of opts.points) {
      const id=point.id.split('.')[0]
      if (/^[\w-]{1,64}$/.test(id) && point.id.includes('.') && !unique.has(id))
        unique.set(id,{id,name:point.device || id,rows:[]})
    }
    const v=active={root,opts,devices:[...unique.values()],mode:0,kind:'complete',wide:matchMedia('(min-width:800px)'),
      state:el('small'),offline:!opts.stationOnline,list:el('div','cd-list'),info:el('div','cd-info'),
      rows:el('div','cd-rows'),tabs:el('div','cd-modes'),search:el('input'),device:el('select')}
    v.resize=()=>controls(v)
    v.wide.addEventListener('change',v.resize)
    const head=el('div','cd-line cd-head')
    v.refresh=button('link','刷新',()=>load(v,v.devices.filter(d=>d.data || d.error)))
    head.append(v.state,v.refresh)
    v.more=button('link','加载更多设备',()=>load(v,v.devices.filter(d=>!d.data && !d.error).slice(0,pageSize)))
    v.device.append(new Option('全部设备',''))
    v.device.setAttribute('aria-label','维保设备')
    for (const d of v.devices) v.device.append(new Option(d.name+' · '+d.id,d.id))
    v.search.type='search'
    v.search.placeholder='设备或计划'
    v.search.setAttribute('aria-label','搜索设备或计划')
    v.search.oninput=()=>draw(v)
    v.device.onchange=()=>{
      v.search.value=''
      v.mode=0
      const d=unique.get(v.device.value)
      draw(v)
      if (d && !d.data) load(v,[d])
    }
    const tools=el('div','cd-tools')
    tools.append(v.device,v.search)
    v.list.append(tools,v.tabs,v.rows,v.more)
    const grid=el('div','cd-grid')
    grid.append(v.list,v.info)
    root.replaceChildren(head,grid)
    load(v,v.devices.slice(0,pageSize))
    draw(v)
  }
  return {mount,back,reset,update}
})()
