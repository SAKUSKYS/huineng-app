'use strict'

// Station ledger only. Meter readings never create or replace gateway samples.
window.meterBook = (() => {
  let active
  const core=()=>window.HuinengEnergy
  const stamp=t=>new Date(t+8*3600000).toISOString().slice(0,16).replace('T',' ')
  const number=(n,d=3)=>core().fixedText(n,d)
  const fold=s=>s.normalize('NFKC').trim().toLowerCase()
  const serialOK=s=>typeof s==='string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,31}$/u.test(s)
  const writable=v=>!v.denied && sitePermission('analysis.readings') && !session.user?.sso
  function box(cls,...items) {
    const node=el('div','mb-'+cls)
    node.append(...items)
    return node
  }
  const hint=text=>el('small','',text)
  const pair=(title,value,cls='')=>box('pair',hint(title),el('strong',cls,value))
  function field(caption,control) {
    control.setAttribute('aria-label',caption)
    const node=el('label')
    node.append(hint(caption),control)
    return node
  }
  function entry(name,kind='decimal',length=14) {
    const input=el('input')
    input.name=name
    input.inputMode=kind
    input.maxLength=length
    input.autocomplete='off'
    input.spellcheck=false
    return input
  }
  function timeField(name,count,value) {
    const select=el('select')
    select.name=name
    for (let i=0;i<count;i++) select.add(new Option(String(i).padStart(2,'0')))
    select.value=value
    return select
  }

  function decode(data) {
    const {meterMedia,decodeMeterBook,activeMeter}=core()
    if (data?.siteId!=='@current-station' || !Number.isSafeInteger(data.revision) || data.revision<0 ||
        !Array.isArray(data.meters) || !data.meters.every(m=>m && typeof m.name==='string' && m.name &&
          serialOK(m.serial) && m.id===m.code && Object.hasOwn(meterMedia,m.medium) &&
          /^[A-Z]-[1-9]\d*$/.test(m.id) && m.id[0]===meterMedia[m.medium].sku &&
          m.role===(m.id.endsWith('-1')?'supply':'branch') &&
          Number.isSafeInteger(m.multiplier) && m.multiplier>0 && m.multiplier<=1e7 &&
          Number.isSafeInteger(m.dailyLimit) && m.dailyLimit>0) ||
        new Set(data.meters.map(m=>m.id)).size!==data.meters.length || !decodeMeterBook(data,data.meters)) return null
    const catalog=new Map(data.meters.map(m=>[m.id,{...m,rows:[],media:meterMedia[m.medium]}]))
    const serials=new Set(data.meters.map(m=>fold(m.serial)))
    for (const row of data.readings) {
      if (row.at%60000 || row.replacement && !serialOK(row.replacement.serial)) return null
      if (row.replacement) serials.add(fold(row.replacement.serial))
      catalog.get(row.meterId).rows.push(row)
    }
    for (const meter of catalog.values()) {
      meter.rows.sort((a,b)=>a.at-b.at)
      meter.current=activeMeter(meter,meter.rows)
    }
    return {revision:data.revision,catalog,serials,bills:data.bills}
  }
  function scanned(raw,error,manual) {
    const v=active
    if (!v?.scanning) return false
    v.scanning=false
    if (error || !raw) {
      notice(v,error || '',!!error)
      if (manual) v.picker.focus()
      return true
    }
    try {
      if (typeof raw!=='string' || raw.length>1024) throw Error()
      const structured=raw.trim().startsWith('{')
      if (structured) {
        const code=JSON.parse(raw)
        if (code.type!=='huineng-meter' || code.version!==1 || code.origin!==v.origin ||
            Object.keys(code).sort().join(',')!=='origin,serial,type,version') throw Error()
        raw=code.serial
      }
      const key=fold(raw)
      if (!serialOK(key)) throw Error()
      const matches=[...v.book.catalog.values()].filter(m=>fold(m.current.serial)===key || !structured && fold(m.id)===key)
      if (matches.length!==1) throw Error()
      v.id=matches[0].id
      render(v)
      notice(v,v.stale?'台账已失效，请刷新':'扫码定位 · '+matches[0].current.serial,v.stale)
    } catch { notice(v,'未匹配本站在用表计，请核对编号',true) }
    return true
  }
  function scan(v) {
    if (!v.book || v.scanning || v.draft || v.busy) return
    v.scanning=true
    try { if (v.scanMeter()) { if (v.scanning) notice(v); return } } catch {}
    scanned('','扫码暂不可用，请手动选择表计')
  }
  function notice(v,text='',warn=false) {
    v.notice.textContent=text
    v.notice.classList.toggle('warn',warn)
    v.notice.hidden=!text
    v.received.textContent=v.at?'站点台账 · V'+v.book.revision+' · '+stamp(v.at)+' 接收（北京）':''
    v.reload.disabled=v.busy || v.scanning
    v.camera.disabled=!v.book?.catalog.size || v.busy || !!v.draft || v.scanning
    v.picker.disabled=!v.book?.catalog.size || v.busy || !!v.draft || v.scanning
  }
  function match(row,p) {
    const r=row?.replacement,s=p.replacement
    return row?.bottom===p.bottom && row.note===p.note && r?.serial===s?.serial &&
      r?.closing===s?.closing && r?.multiplier===s?.multiplier
  }
  function rejected(v,status) {
    if (status===401) { v.onUnauthorized(); return }
    v.busy=false
    v.stale=true
    v.book=v.draft=v.pending=null
    v.at=0
    render(v)
    notice(v,status===403?'没有本站计量权限':status===404?'本站未开放用能计量':'站点台账校验失败',true)
  }
  async function refresh(v) {
    if (v!==active || v.busy || v.scanning) return
    v.busy=true
    notice(v,v.pending?'正在核对站点记录…':'正在读取台账…')
    v.body.inert=true
    const {status,data}=await station.request(v.origin,'metering')
    if (v!==active) return
    v.busy=false
    v.body.inert=false
    if (!status || status>=500) {
      v.stale=true
      render(v)
      notice(v,v.pending?'提交结果待核对，请刷新台账，勿重复录入':v.book?'台账刷新失败 · 上次结果已失效':'台账读取失败，请刷新',true)
      return
    }
    if (status!==200) return rejected(v,status)
    let book
    try { book=decode(data) } catch {}
    if (!book) return rejected(v,200)
    const old=v.book?.catalog.get(v.id), current=book.catalog.get(v.id)
    let msg='', warning=false
    if (v.pending) {
      const p=v.pending
      const row=current?.rows.find(r=>r.at===p.at)
      if (row && match(row,p) && book.revision>p.revision) {
        msg='站点记录已核对 · '+stamp(row.at)+' · '+number(row.bottom)+' '+current.media.unit
        v.draft=null
      } else {
        warning=true
        msg=row?'同一时刻已有其他记录，请核对台账':v.conflict?'台账版本已更新，请重新核对':'未查到一致记录，请核对后再操作'
      }
      v.pending=null
    }
    if (v.draft) {
      v.draft.review=false
      if (!current || old?.current.serial!==current.current.serial) {
        msg='在用表计已更换，请重新核对表号'
        warning=true
        v.draft=null
      }
    }
    v.book=book
    v.at=Date.now()
    v.stale=false
    if (!current) v.id=book.catalog.keys().next().value
    render(v)
    notice(v,msg,warning)
  }

  // Mirror the server's two adjacent intervals. A replacement closes the old
  // counter; only subsequent intervals use the new opening value and factor.
  function prepare(v,m,d) {
    const {parseFixed,monthWindow,meterIntervals,activeMeter}=core()
    const at=Date.parse(d.date+'T'+d.hour+':'+d.minute+':00+08:00')
    if (!Number.isSafeInteger(at) || at<=0 || at>Date.now()) throw Error('请核对抄表日期和时间')
    if (m.rows.some(r=>r.at===at)) throw Error('该时刻已有记录')
    const closed=v.book.bills.some(b=>{
      if (b.meterId!==m.id) return false
      const span=monthWindow(b.period)
      return !span || at<=span.end && (at>=span.start || d.change)
    })
    if (closed) throw Error('该操作会影响已归档账期')
    const bottom=parseFixed(d.bottom,3)
    if (bottom==null) throw Error('请填写非负表底，最多三位小数')
    const body={siteId:'@current-station',meterId:m.id,revision:v.book.revision,at,bottom,note:d.note.trim(),confirmed:false}
    const prior=m.rows.filter(r=>r.at<at)
    const old=activeMeter(m,prior)
    if (d.change) {
      if (!prior.length) throw Error('请先录入旧表读数')
      const serial=d.serial.normalize('NFKC').trim()
      const closing=parseFixed(d.closing,3), multiplier=parseFixed(d.multiplier,3)
      if (!serialOK(serial) || v.book.serials.has(fold(serial))) throw Error('请填写本站未使用的新表编号')
      if (closing==null || !multiplier || multiplier>1e7) throw Error('请核对旧表终值和新表倍率')
      if (!body.note) throw Error('请填写换表说明')
      body.replacement={serial,closing,multiplier}
    }
    const sorted=[...m.rows,body].sort((a,b)=>a.at-b.at)
    const affected=meterIntervals(m,sorted).filter(r=>r.end===at || r.start===at)
    for (const row of affected) {
      if (row.used<0n) throw Error('表底不能倒退，请核对前后读数或登记换表')
      if (row.used*86400000n>BigInt(m.dailyLimit)*1000000n*BigInt(row.end-row.start)) body.confirmed=true
    }
    if (body.confirmed && !body.note) throw Error('折算日用量超限，请填写复核说明')
    return {body,old,affected}
  }

  async function send(v,body) {
    if (active!==v || !v.draft?.review || !writable(v) || v.busy || v.pending || v.stale) return
    v.busy=true
    v.pending=body
    v.conflict=false
    render(v)
    notice(v,'提交中…')
    const {status,data}=await station.request(v.origin,'metering/readings',body)
    if (active!==v) return
    v.busy=false
    if (status===401 || status===403) {
      v.denied=true
      return rejected(v,status)
    }
    // A lost response can follow a committed write. Read once by meter/time
    // and compare the whole record. Never POST automatically on retry.
    if (status===409 || !status || status>=500 || status>=200 && status<300) {
      v.conflict=status===409
      return refresh(v)
    }
    v.pending=null
    v.draft.review=false
    render(v)
    notice(v,typeof data?.error==='string'?data.error:'提交未通过，请核对记录',true)
  }

  function start(v,change) {
    const now=stamp(Date.now())
    v.draft={change,date:now.slice(0,10),hour:now.slice(11,13),minute:now.slice(-2),
      bottom:'',closing:'',multiplier:'',serial:'',note:''}
    render(v)
    notice(v)
  }
  function cancel(v) {
    if (v.busy || v.pending) return
    if (v.draft.review) v.draft.review=false
    else v.draft=null
    render(v)
    notice(v,v.stale?'台账已失效，请刷新':'',v.stale)
  }
  function editor(v,m) {
    const d=v.draft
    const form=box('edit')
    const day=entry('date')
    day.type='date'
    day.max=stamp(Date.now()).slice(0,10)
    const title=el('h3','',d.change?'登记换表':'录入抄表')
    const line=box('date',field('日期（北京）',day),field('时',timeField('hour',24,d.hour)),field('分',timeField('minute',60,d.minute)))
    const amount=field((d.change?'新表初值':'本次表底')+' / '+m.media.unit,entry('bottom'))
    form.append(title,line)
    if (d.change) form.append(box('grid',field('旧表终值',entry('closing')),amount,
      field('新表编号',entry('serial','text',32)),field('新表倍率',entry('multiplier'))))
    else form.append(amount)
    form.append(field(d.change?'换表说明':'备注',entry('note','text',200)))
    for (const input of form.querySelectorAll('[name]')) {
      input.value=d[input.name]
      input.oninput=input.onchange=()=>{d[input.name]=input.value;error.textContent=''}
    }
    const error=el('p','warn')
    error.setAttribute('role','alert')
    const review=button('mb-primary','核对记录',()=>{
      if (v.busy || v.pending || v.stale || !writable(v)) return
      try {
        d.review=prepare(v,m,d)
        render(v)
        notice(v)
      } catch (e) { error.textContent=e.message }
    })
    review.disabled=v.busy || v.stale
    form.append(error,box('grid',button('mb-plain','取消',()=>cancel(v)),review))
    return form
  }
  function confirm(v,m) {
    const {body:p,old,affected}=v.draft.review
    const r=p.replacement, unit=m.media.unit
    const panel=box('edit',el('h3','',r?'换表核对':'抄表核对'),pair('抄表时刻（北京）',stamp(p.at)),
      pair('原表编号',old.serial+' · ×'+number(old.multiplier)))
    if (r) panel.append(pair('旧表终值',number(r.closing)+' '+unit),pair('新表编号',r.serial+' · ×'+number(r.multiplier)))
    panel.append(pair(r?'新表初值':'本次表底',number(p.bottom)+' '+unit))
    for (const i of affected) panel.append(pair(i.end===p.at?'上段用量':'下段用量',number(i.used,6)+' '+unit))
    if (p.note) panel.append(pair('说明',p.note))
    if (p.confirmed) panel.append(el('p','warn','折算日用量超过 '+m.dailyLimit+' '+unit))
    panel.append(box('grid',button('mb-plain','返回修改',()=>cancel(v)),
      button('mb-primary',p.confirmed?'确认超限提交':'确认提交',()=>send(v,p))))
    return panel
  }
  function history(m) {
    const list=box('history',box('head',el('h3','','抄表记录'),hint(m.rows.length+' 条 · 北京时间')))
    const intervals=core().meterIntervals(m,m.rows)
    let index=m.rows.length
    if (!index) list.append(el('p','empty','尚无抄表记录'))
    function more() {
      const end=Math.max(0,index-24)
      while (index>end) {
        const row=m.rows[--index], r=row.replacement, i=intervals[index-1]
        const record=el('details')
        const head=el('summary')
        head.append(box('when',stamp(row.at),hint((r?'换表':'抄表')+(row.flagged?' · 超限复核':''))),
          box('value',number(row.bottom)+' '+m.media.unit,hint(i?'用量 '+number(i.used,6)+' '+m.media.unit:'首次读数')))
        record.append(head,pair('表号',r?.serial ?? i?.serial ?? m.serial),
          pair('倍率',number(r?.multiplier ?? i?.multiplier ?? m.multiplier)))
        if (r) record.append(pair('旧表终值',i?.serial+' · '+number(r.closing)))
        if (row.note) record.append(pair('说明',row.note))
        record.append(pair('登记人',row.actorName || '—'))
        list.append(record)
      }
      if (index) {
        const b=button('mb-plain','更多记录',()=>{b.remove();more()})
        list.append(b)
      }
    }
    more()
    return list
  }
  function render(v) {
    const m=v.book?.catalog.get(v.id)
    v.picker.replaceChildren()
    for (const item of v.book?.catalog.values() || [])
      v.picker.add(new Option(item.name+' · '+item.current.serial+' · '+item.id,item.id))
    if (!m) {
      v.picker.add(new Option('选择表计',''))
      v.body.replaceChildren(el('p','empty',v.book?'本站未登记表计':''))
      return
    }
    v.picker.value=m.id
    const last=m.rows.at(-1)
    const card=box('card',box('head',el('h3','',m.name),hint(m.media.label+' · '+(m.role==='supply'?'总表':'分表')+' · '+m.id)),
      hint('最新表底 · '+(last?stamp(last.at):'未抄表')),box('bottom',last?number(last.bottom):'—',hint(m.media.unit)),
      pair('在用编号',m.current.serial),pair('倍率','×'+number(m.current.multiplier)),
      pair('日用量上限',m.dailyLimit+' '+m.media.unit))
    const side=box('side',card)
    if (v.pending) side.append(el('p','warn','等待站点核对 · '+stamp(v.pending.at)))
    else if (!writable(v)) side.append(hint('当前账号仅可查看'))
    else if (v.draft) side.append(v.draft.review?confirm(v,m):editor(v,m))
    else {
      const read=button('mb-primary','录入抄表',()=>start(v,false))
      const replace=button('mb-plain','登记换表',()=>start(v,true))
      replace.disabled=v.stale || !last
      read.disabled=v.stale
      side.append(box('grid',read,replace))
    }
    v.body.classList.toggle('mb-writing',!!side.querySelector('.mb-edit'))
    v.body.replaceChildren(side,history(m))
  }
  function update({stationOnline}) {
    const v=active
    if (!v || stationOnline!==false || v.stale || v.busy) return
    v.stale=true
    if (v.draft) v.draft.review=false
    render(v)
    notice(v,'站点离线 · 上次结果已失效，请刷新后核对',true)
  }
  function back() {
    const v=active
    if (!v) return false
    if (v.busy && v.pending) return true
    if (!v.draft || v.pending || v.busy) return false
    cancel(v)
    return true
  }
  function reset() { active=null }
  function mount(root,opts) {
    const picker=el('select')
    picker.setAttribute('aria-label','在用表计')
    const camera=button('mb-plain','扫码',()=>scan(v))
    camera.prepend(icon('scan'))
    const reload=button('mb-reload','',()=>refresh(v))
    reload.setAttribute('aria-label','刷新台账')
    reload.append(icon('refresh'))
    const v=active={...opts,picker,camera,reload,body:box('body'),notice:el('p','mb-notice'),received:hint('')}
    v.notice.setAttribute('role','status')
    picker.onchange=()=>{v.id=picker.value;render(v);notice(v,v.stale?'台账已失效，请刷新':'',v.stale)}
    root.replaceChildren(box('page',box('tools',picker,camera,reload),v.received,v.notice,v.body))
    return refresh(v)
  }
  return {mount,reset,update,back,scanned}
})()
