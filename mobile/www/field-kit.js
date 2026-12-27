'use strict'

// Only a visible station can resolve a device label. Nothing in a QR code can initiate a connection.
window.fieldKit = (() => {
  const tools = window.HuinengTools
  const native = window.HuinengNative
  const nfc=!!(tools?.hasNfc?.() && tools.readTag)
  const titles = {scanner:nfc?'识别设备':'扫码查设备',assets:'设备档案',code:'设备二维码',drafts:'巡检草稿',handover:'交接班',photos:'现场照片',sites:'我的站点',sessions:'登录会话'}
  let active, sequence = 0
  function current(v) { return active===v && v.epoch===epoch }
  function reset() {
    if (!active) return
    active.cleanup?.()
    active.page.close()
    active.page.remove()
    active = null
  }
  function back() {
    const v=active
    if (!v) return false
    if (v.saving) return true
    if (v.cancel) { v.cancel(); return true }
    if (v.dirty && !v.leave) {
      v.leave=true
      v.exit.textContent='放弃并返回'
      v.hint('本次编辑尚未提交。再次返回将放弃修改。')
      return true
    }
    reset()
    return true
  }
  function link(caption,handler,cls='fk-button') {
    const b=button(cls,caption,handler)
    b.type='button'
    return b
  }
  function open(kind,id) {
    if (active?.dirty || active?.saving || !feed || !session || !titles[kind]) return
    if (kind==='handover' && !window.workOrders.canRead()) return
    if (kind==='drafts' && !canDraft()) return
    if (kind==='sessions' && !canManageSessions()) return
    reset()
    const page=el('dialog','fk-page')
    page.id='fieldPanel'
    page.dataset.kind=kind
    page.setAttribute('aria-label',titles[kind])
    const exit=link('返回',back,'link')
    const head=el('header')
    const label=el('div')
    label.append(el('h2','',titles[kind]),el('small','',[$('site').textContent,id].filter(Boolean).join(' · ')))
    head.append(label,exit)
    const info=el('p','fk-hint')
    info.setAttribute('role','status')
    info.hidden=true
    const body=el('div','fk-body')
    const v=active={kind,id,page,exit,body,epoch,hint(message,ok=false){
      info.hidden=!message
      info.textContent=message
      info.classList.toggle('ok',ok)
    }}
    page.oncancel=e=>{e.preventDefault();back()}
    page.append(head,info,body)
    page.oninput=()=>{ v.leave=false;exit.textContent='返回' }
    document.body.append(page)
    if (kind!=='scanner') page.showModal()
    ;({scanner,assets,code,drafts,handover,photos,sites,sessions})[kind](v)
  }
  function sync() {
    if (active?.epoch!==epoch) { if (active) reset(); return }
    if (active.kind==='drafts' && !canDraft()) return reset()
    active?.sync?.()
  }
  async function read(v,path,body) {
    const result=await station.request(origin,path,body)
    if (!current(v)) return null
    if (result.status===401) {
      clear()
      entry('credentials','会话已过期，请重新登录。')
      return null
    }
    if (![200,201].includes(result.status)) {
      v.hint(result.status===404?'本站未启用此功能，或关联记录已不存在。':
        body && (!result.status || result.status>=500)?'提交结果未确认，请先刷新核对。':
          result.data.error || '站点连接中断，请重试。')
      return null
    }
    return result.data
  }
  function sites(v) {
    const items=station.sites()
    const area=el('div','group')
    const draw=()=>{
      area.replaceChildren()
      for (const site of items) {
        const row=el('div','fk-siterow')
        const here=site.origin===origin
        const title=el('div','grow')
        title.append(el('strong','',site.name),el('small','',site.origin))
        row.append(title)
        if (here) row.append(el('small','ok','当前站点'))
        else {
          const remove=link('移除',()=>{
            if (remove.textContent!=='确认移除') { remove.textContent='确认移除';return }
            if (!native?.removeSite?.(site.origin)) return v.hint('未能移除站点。')
            items.splice(items.indexOf(site),1)
            draw()
          },'link')
          row.append(link('切换',()=>{
            reset()
            leave().then(()=>selectStation(site))
          },'link'),remove)
        }
        area.append(row)
      }
    }
    draw()
    v.body.append(area,link('添加站点',()=>{ reset();leave() }))
    v.body.append(el('small','','切换后需通过目标站点验证。移除仅删除列表入口，解绑全部站点可清除本机记录。'))
  }

  function canManageSessions() {
    const user=session?.user
    return !sample && session?.mode==='authenticated' && !!user && !user.sso &&
      !user.mustChangePassword && user.enabled!==false
  }
  function sessions(v) {
    const list=el('div','fk-stack')
    const bar=el('div','fk-line')
    const refresh=link('刷新',()=>load(),'link')
    bar.append(el('strong','grow',session.user.username),el('small','','本机时间'),refresh)
    v.body.append(bar,list)
    const timestamp=value=>Number.isSafeInteger(value) && value>0 && value<=8.64e15
    function validRow(row) {
      return typeof row?.id==='string' && /^[a-f0-9]{32}$/.test(row.id) && typeof row.current==='boolean' &&
        ['web','android','unknown'].includes(row.client) &&
        (row.version===null || typeof row.version==='string' && /^\d{1,9}(\.\d{1,9}){2}$/.test(row.version)) &&
        (row.createdAt===null || timestamp(row.createdAt)) && (row.lastSeenAt===null || timestamp(row.lastSeenAt)) &&
        timestamp(row.expiresAt)
    }
    function client(row) {
      if (row.client==='web') return '网页端'
      if (row.client!=='android') return '未知客户端'
      return '安卓客户端'+(row.version?' '+row.version:'')
    }
    function detail(row) {
      const card=el('div','group fk-session')
      const head=el('div','fk-line')
      head.append(el('strong','grow',client(row)))
      if (row.current) head.append(el('small','ok','当前会话'))
      else head.append(link('注销',()=>confirmRevoke(row),'urgent'))
      card.append(head,fields([['登录时间',date(row.createdAt,true)],['最近活动',date(row.lastSeenAt,true)],
        ['到期时间',date(row.expiresAt,true)]]))
      return card
    }
    function confirmRevoke(row) {
      if (v.cancel || v.saving || !current(v)) return
      const top=v.body.scrollTop
      const box=el('div','fk-block')
      const cancel=link('取消',back,'link')
      const actions=el('div','fk-line')
      actions.append(cancel,link('确认注销',()=>load(row?{id:row.id}:{others:true}),'urgent'))
      box.append(el('h3','',row?'注销这个会话？':'注销所有其他会话？'))
      if (row) box.append(el('p','',client(row)+' · 最近活动 '+date(row.lastSeenAt,true)))
      box.append(el('p','',row?'该会话将需要重新登录。':'除当前会话外，此账号在本站的所有会话都需要重新登录。'),actions)
      v.hint('')
      list.hidden=bar.hidden=true
      v.body.append(box)
      v.cancel=()=>{
        v.cancel=null
        box.remove()
        list.hidden=bar.hidden=false
        v.body.scrollTop=top
      }
      cancel.focus()
    }
    async function load(body) {
      if (!current(v) || refresh.disabled || !canManageSessions()) return
      v.cancel?.()
      refresh.disabled=true
      v.saving=!!body
      v.hint('')
      list.replaceChildren(el('p','fk-empty',body?'正在注销…':'正在读取…'))
      const {status,data}=await station.request(origin,'session/devices',body)
      if (!current(v)) return
      refresh.disabled=v.saving=false
      list.replaceChildren()
      if (status===404 && body?.id) return v.hint('该会话已失效，请刷新核对。')
      if (status===404 || status===405) return v.hint('本站暂不支持会话管理，请升级站点。')
      if (status===403) return v.hint('当前账号无权管理会话，请核对登录状态。')
      const rows=data.sessions
      if (status!==200 || !timestamp(data.serverTime) || !Array.isArray(rows) ||
          rows.some(r=>!validRow(r) || r.expiresAt<=data.serverTime) ||
          rows.filter(r=>r.current).length!==1 || new Set(rows.map(r=>r.id)).size!==rows.length ||
          (body && (!Number.isSafeInteger(data.revoked) || data.revoked<0)) ||
          (body?.id && (data.revoked!==1 || rows.some(r=>r.id===body.id))) ||
          (body?.others && rows.length!==1)) {
        return v.hint(body?'注销结果未确认，请刷新核对。':'无法读取登录会话，请刷新重试。')
      }
      if (body) v.hint(data.revoked?'已注销 '+data.revoked+' 个会话。':'没有需要注销的会话。',true)
      list.append(detail(rows.find(r=>r.current)))
      const others=rows.filter(r=>!r.current)
      if (!others.length) return list.append(el('p','fk-empty','没有其他登录会话'))
      const header=el('div','fk-line')
      header.append(el('h3','grow','其他会话 · '+others.length),link('注销所有其他会话',()=>confirmRevoke(),'urgent'))
      list.append(header)
      for (const row of others) list.append(detail(row))
    }
    load()
  }

  function deviceKey(points) {
    const ids=new Set(points.map(p=>p.id.split('.')[0]))
    return ids.size===1 ? [...ids][0] : ''
  }
  function careRecords(list,report) {
    const labels={service:'保养',test:'试验',contract:'合同',document:'技术资料'}
    const filters=el('div','fk-care-controls')
    const rows=report.items
    const count=rows.filter(row=>row.dueNow).length
    const due=link('已到期 '+count,()=>{
      due.setAttribute('aria-pressed',String(due.getAttribute('aria-pressed')!=='true'))
      filter()
    })
    due.setAttribute('aria-pressed','false')
    due.disabled=!count
    const search=el('input')
    search.placeholder='名称、单位或备注'
    search.type='search'
    search.setAttribute('aria-label','搜索维保档案')
    search.oninput=filter
    const content=el('div','fk-stack')
    filters.append(search,due)
    list.append(filters,el('small','','站点日期 '+report.today+' · '+rows.length+' 项'),content)
    const pdf=row=>row.bytes>0?' · PDF '+Math.ceil(row.bytes/1024)+' KB':''
    const stamp=row=>el('small','',row.actor+' · '+date(Date.parse(row.at),true)+pdf(row))
    function record(row) {
      const item=el('div','fk-item')
      if(row.kind==='reading') item.append(el('strong','','累计读数 '+row.current))
      else if(row.kind==='complete') {
        const passed=row.result==='pass'
        item.append(el('strong',passed?'ok':'warn',passed?'复核通过':'复核未通过'))
        if (Number.isFinite(row.before) && Number.isFinite(row.after))
          item.append(el('p','',row.measure+' · '+row.before+' → '+row.after+' '+row.unit))
      } else item.append(el('strong','','已归档'))
      if (row.note) item.append(el('p','',row.note))
      item.append(stamp(row))
      return item
    }
    function card(row) {
      const block=el('section','fk-block fk-care-card')
      const title=el('div','fk-line')
      const state=row.closed?'已关闭':row.dueNow?'已到期':row.kind==='document'?'在档':'有效'
      title.append(el('h3','grow',labels[row.kind]+' · '+row.title),el('strong',row.dueNow?'warn':'',state))
      block.append(title)
      if(row.vendor) block.append(el('p','',row.vendor+' · '+row.start+' 至 '+row.due))
      else if(row.due) block.append(el('p','','截止 '+row.due+(!row.closed && row.daysLeft>0?' · 剩余 '+row.daysLeft+' 天':'')))
      if (row.limit!=null) {
        const unit=row.basis==='starts'?'次':'小时'
        const distance=row.limit-row.current
        const gauge=el('progress')
        gauge.max=row.limit
        gauge.value=Math.min(row.current,row.limit)
        gauge.setAttribute('aria-label','累计读数')
        const status=distance>0?'剩余 '+distance:distance===0?'已达阈值':'超出 '+(-distance)
        block.append(el('p','',row.current+' / '+row.limit+' '+unit+' · '+status+(distance===0?'':' '+unit)),gauge)
      }
      if(row.note) block.append(el('p','',row.note))
      block.append(stamp(row))
      if(row.history.length) {
        const details=el('details')
        const summary=el('summary','','履历 · '+row.history.length)
        details.append(summary)
        const more=link('更多记录',append,'link')
        let shown=0
        function append() {
          more.remove()
          const end=Math.min(shown+10,row.history.length)
          while(shown<end) details.append(record(row.history[shown++]))
          if (end<row.history.length) details.append(more)
        }
        details.ontoggle=()=>{if (details.open && !shown) append()}
        block.append(details)
      }
      return block
    }
    function filter() {
      const query=search.value.trim().toLowerCase()
      const overdue=due.getAttribute('aria-pressed')==='true'
      const hits=rows.filter(row=>(!overdue || row.dueNow) &&
        [row.title,row.vendor,row.note,labels[row.kind]].join(' ').toLowerCase().includes(query))
      content.replaceChildren()
      if (hits.length===0) content.append(el('p','fk-empty',rows.length?'暂无匹配记录':'暂无维保档案'))
      const more=link('加载更多',append,'link')
      let index=0
      function append() {
        more.remove()
        for (const row of hits.slice(index,index+8)) content.append(card(row))
        index+=8
        if(index<hits.length) content.append(more)
      }
      append()
    }
    filter()
  }
  function assets(v) {
    const points=()=>deviceRows().get(v.id)||[]
    const key=deviceKey(points())
    const matches=()=>sitePermission('devices.view') && !!key && deviceKey(points())===key
    if (!matches()) return v.hint('暂无关联设备编码。')
    const status=el('section','fk-block')
    const list=el('div','fk-stack')
    const tabs=el('div','fk-care-tabs')
    let mode='assets', received=0
    const inventory=link('资产信息',()=>switchMode('assets'))
    const care=link('维保档案',()=>switchMode('care'))
    inventory.setAttribute('aria-pressed','true')
    care.setAttribute('aria-pressed','false')
    tabs.append(inventory,care)
    function switchMode(next) {
      if(next===mode || refresh.disabled) return
      mode=next
      received=0
      inventory.setAttribute('aria-pressed',String(mode==='assets'))
      care.setAttribute('aria-pressed',String(mode==='care'))
      load()
    }
    const actions=el('div','fk-line')
    const refresh=link('刷新档案',load,'link')
    actions.append(link('设备实况',reset))
    if (sitePermission('alarms.view','inspections.view','workorders.view')) {
      actions.append(link('运维履历',()=>{reset();window.duty.open('journal',v.id)},'link'))
    }
    actions.append(refresh)
    v.body.append(status,actions,tabs,list)
    v.sync=()=>{
      if (!matches()) return reset()
      const rows=points()
      const state=statusFor(rows)
      const gatewayIds=new Set(rows.map(p=>p.gatewayId || channelFor(p,gateway()).gatewayId).filter(Boolean))
      const time=rows.reduce((latest,p)=>Math.max(latest,reading(p).time || 0),0)
      status.replaceChildren(el('h3','',v.id+' · '+key),el('strong',state.cls,state.label+' · '+state.count+'/'+rows.length+' 有效'),
        fields([['采集网关',[...gatewayIds].join('、')],['最近采样',date(time,true)]]))
    }
    async function load() {
      if (!matches() || refresh.disabled) return
      v.hint('')
      refresh.disabled=inventory.disabled=care.disabled=true
      if(mode==='care') {
        if(!received) list.replaceChildren(el('small','','读取中…'))
        const result=await station.request(origin,'device-care?device='+encodeURIComponent(key))
        if(!current(v) || !matches()) return
        refresh.disabled=inventory.disabled=care.disabled=false
        if(result.status===401) {clear();entry('credentials','会话已过期，请重新登录。');return}
        if(received && (!result.status || result.status>=500))
          return v.hint('维保数据失效 · 最近接收 '+date(received,true))
        received=0
        list.replaceChildren()
        if(result.status!==200) return v.hint(result.status===404?'本站未开放维保档案':
          result.status===403?'无权读取维保档案':'暂时无法读取维保档案')
        const report=result.data
        if(report?.device!==key || !Array.isArray(report.items) || report.items.length>2000 ||
          report.items.some(row=>!['service','test','contract','document'].includes(row?.kind) ||
            !Array.isArray(row.history) || row.history.some(r=>r?.parent!==row.id)))
          return v.hint('维保档案与当前设备不符')
        received=Date.now()
        careRecords(list,report)
        return
      }
      list.replaceChildren(el('small','','读取中…'))
      const data=await read(v,'assets')
      if (!current(v) || !matches()) return
      refresh.disabled=inventory.disabled=care.disabled=false
      list.replaceChildren()
      if (!data) return
      const device=Array.isArray(data.devices) && data.devices.find(d=>d?.id===key)
      if (!Array.isArray(data.assets) || !Array.isArray(data.areas) || device?.name!==v.id)
        return v.hint('设备目录未匹配，请刷新档案。')
      v.hint('')
      const statuses={active:'在用',maintenance:'检修',spare:'备用',retired:'退役'}
      const rows=data.assets.filter(r=>r?.deviceId===key && r.siteId==='@current-station')
      if (!rows.length) list.append(el('p','fk-empty','暂无关联资产'))
      for (const r of rows) {
        const block=el('section','fk-block')
        const area=data.areas.find(area=>area?.id===(r.areaId || device.areaId))
        block.append(el('h3','',r.name),fields([['资产编号',r.code],['状态',statuses[r.status] || '—'],
          ['资产分类',r.category],['所在区域',area?.name],['责任人',r.owner],['投运日期',r.commissionedOn],
          ['质保截止',r.warrantyUntil],['档案更新',date(Date.parse(r.updatedAt),true)]]))
        if (r.notes) block.append(el('p','',r.notes))
        list.append(block)
      }
    }
    v.sync()
    load()
  }
  function code(v) {
    const key=deviceKey(deviceRows().get(v.id)||[])
    if (!key || !tools?.deviceCode) return v.hint('没有唯一的设备编码。')
    const text=JSON.stringify({type:'huineng-device',version:1,origin,code:key})
    const qr=tools.deviceCode(text)
    if (!qr) return v.hint('二维码生成失败。')
    const img=el('img','fk-qr')
    img.src='data:image/png;base64,'+qr
    img.alt=v.id+' · '+key
    v.body.append(img,el('h3','fk-center',v.id+' · '+key),el('small','fk-center',origin))
  }
  function locate(v,text,fromTag=false) {
    if (!current(v)) return
    let key=text.trim()
    if (key.startsWith('{')) {
      try {
        const item=JSON.parse(key)
        if (item.type!=='huineng-device' || item.version!==1 || typeof item.code!=='string' ||
            Object.keys(item).sort().join(',')!=='code,origin,type,version') throw Error()
        if (item.origin!==origin) return v.hint('该设备属于其他站点。')
        key=item.code
      } catch { return v.hint(fromTag?'设备标签格式无效。':'请扫描设备二维码。') }
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key)) return v.hint('设备编码无效。')
    const rows=[...deviceRows()].filter(([,list])=>deviceKey(list)===key)
    if (rows.length!==1) return v.hint('当前站点未找到唯一可见的设备。')
    reset()
    openSheet('device',rows[0][0])
    if (sitePermission('devices.view')) open('assets',rows[0][0])
  }
  function scanner(v) {
    const input=el('input')
    input.placeholder='设备编码'
    input.maxLength=64
    const scan=album=>{
      v.cleanup?.()
      try { v.reading=true;station.scan(album) }
      catch { scanned('','当前设备不支持扫码。') }
    }
    input.autocomplete='off'
    input.spellcheck=false
    input.enterKeyHint='search'
    input.setAttribute('aria-label','设备编码')
    input.onkeydown=e=>{
      if(e.key==='Enter' && !e.isComposing) { e.preventDefault(); locate(v,input.value) }
    }
    const methods=el('div','fk-methods')
    const camera=link('相机扫码',()=>scan(false))
    const album=link('从相册识别',()=>scan(true))
    camera.prepend(icon('scan'))
    album.prepend(icon('image'))
    methods.append(camera,album)
    if (nfc) {
      const reader=link('',()=>{
        if (v.tagToken) { v.cleanup();v.hint('');return }
        v.tagToken=++sequence
        v.hint('请靠近设备 NFC 标签',true)
        caption.textContent='取消读取'
        tools.readTag(v.tagToken)
      })
      const caption=el('span','','NFC 识别')
      const symbol=icon('network')
      reader.append(symbol,caption)
      methods.append(reader)
      v.cleanup=()=>{
        if (v.tagToken) tools.readTag(0)
        v.tagToken=null
        caption.textContent='NFC 识别'
      }
    }
    const manual=el('div','fk-manual')
    manual.append(input,link('按编码定位',()=>locate(v,input.value)))
    v.codeInput=input
    v.body.append(methods,manual)
    if (nfc) v.page.showModal()
    else scan(false)
  }
  function tag(token,text,error) {
    const v=active
    if (!v || !current(v) || !v.tagToken || token!==v.tagToken || v.kind!=='scanner') return
    v.cleanup()
    if (error) return v.hint(error)
    if (typeof text!=='string' || text.length>1024 || !text.trim().startsWith('{')) return v.hint('设备标签格式无效。')
    locate(v,text,true)
  }
  function scanned(text,error,manual) {
    const v=active
    if (!v?.reading || !current(v)) return false
    v.reading=false
    if (error) v.hint(error)
    else if (text) locate(v,text)
    else if (!manual && !v.page.open) reset()
    if (current(v)) {
      if (!v.page.open) v.page.showModal()
      if (manual) v.codeInput.focus()
    }
    return true
  }

  function photos(v) {
    const visit=/^IR-[0-9]+$/.test(v.id)
    const service=visit ? window.inspections : window.workOrders
    if (!service.canRead() || (!visit && !/^WO-[0-9]+$/.test(v.id))) return back()
    const path=(visit?'inspection-records':'workorders')+'/photos'
    const list=el('div','fk-pictures')
    const selected=el('div','fk-preview')
    const actions=el('div','fk-line')
    const reload=link('刷新',load,'link')
    const select=el('select')
    for (const key of visit?['巡检']:['现场','维修前','维修后']) select.add(new Option(key,key))
    select.setAttribute('aria-label','照片类型')
    const stamp=el('small')
    const pick=fromAlbum=>{
      if (v.dirty) return v.hint('请先完成当前照片上传或取消。')
      if (!tools?.photo) return v.hint('本机未提供拍照功能。')
      if (v.saving) return
      v.token=++sequence
      tools.photo(v.token,fromAlbum)
    }
    if (service.canWrite()) actions.append(select,link('拍照',()=>pick(false)),link('相册',()=>pick(true)))
    actions.append(reload)
    v.body.append(actions,stamp,selected,list)
    const image=(data,title)=>{
      const img=el('img')
      img.alt=title
      img.src='data:image/jpeg;base64,'+data
      selected.replaceChildren(img)
      return img
    }
    const render=data=>{
      if (data?.id!==v.id || !Array.isArray(data.photos)) return v.hint('照片列表无效。')
      stamp.textContent=source()+' · '+date(Date.now(),true)+' · '+data.photos.length+' 张'
      list.replaceChildren()
      if (!data.photos.length) list.append(el('p','fk-empty','暂无现场照片'))
      for (const row of data.photos) {
        const b=link('',async()=>{
          if (v.saving || v.dirty) return v.hint('请先完成当前照片上传或取消。')
          const token=++sequence
          const result=await read(v,path+'?id='+v.id+'&photo='+row.id)
          if (token!==sequence || v.dirty || !result) return
          if (result.id===v.id && result.photo===row.id && typeof result.image==='string') {
            image(result.image,row.stage)
            v.hint(row.stage+' · '+row.author,true)
          }
        },'fk-siterow')
        b.append(el('b','',row.stage),el('span','grow',row.author),el('small','',date(row.createdAt,true)),icon('next'))
        list.append(b)
      }
    }
    async function load() {
      if (v.saving) return
      const loadId=v.loadId=++sequence
      reload.disabled=true
      const data=await read(v,path+'?id='+v.id)
      if (v.loadId!==loadId) return
      reload.disabled=false
      if (data) { v.hint('');render(data) }
    }
    v.preview=data=>{
      if (!service.canWrite() || v.saving || v.dirty) return
      const markup=window.photoMarkup.mount(selected,image(data,'待上传'),data)
      v.hint('')
      v.dirty=true
      const submit=link('确认上传',async()=>{
        if (!current(v) || v.saving || !v.dirty || !service.canWrite()) return
        if (window.workOrders.offline()) return v.hint('请在联网后上传。')
        let jpeg
        try { jpeg=markup.encode() } catch { jpeg=null }
        if (!jpeg) return v.hint('照片尚未就绪或压缩失败，请重新选择。')
        v.saving=true
        v.loadId=++sequence
        reload.disabled=false
        selected.inert=actions.inert=true
        const result=await read(v,path,{id:v.id,stage:select.value,image:jpeg})
        v.saving=false
        selected.inert=actions.inert=false
        if (result && result.id===v.id) {
          render(result)
          cancel()
          v.hint('已上传',true)
        }
      })
      function cancel() { v.dirty=v.leave=false;v.exit.textContent='返回';selected.replaceChildren();v.hint('') }
      const footer=el('div','pm-footer')
      footer.append(link('取消',cancel,'link'),markup.toggle,submit)
      selected.append(footer)
    }
    load()
  }
  function photo(token,jpeg,error) {
    const v=active
    if (!v || !current(v) || token!==v.token || !v.preview) return
    v.token=null
    if (error) v.hint(error)
    else if (jpeg) v.preview(jpeg)
  }

  function canDraft() {
    return !!(native?.getPreference && native?.putPreference && !sample && window.inspections.canWrite())
  }
  function savedDrafts() {
    if (!canDraft()) return []
    try {
      const raw=native.getPreference('drafts')
      const rows=JSON.parse(raw===''?'[]':raw)
      return Array.isArray(rows) ? rows : null
    } catch { return null }
  }
  function match(row,p) {
    return p && row.id===p.id && row.revision===p.revision && row.checklist===p.checklist && row.device===p.device
  }
  function getDraft(p) { return savedDrafts()?.find(row=>match(row,p)) }
  function draftCount(rows=savedDrafts()) {
    const button=$('ipDrafts')
    const pending=rows?.filter(r=>r.pending).length
    button.hidden=!rows?.length
    button.classList.toggle('pending',!!pending)
    button.textContent=pending?'待核回执 '+pending:rows?.length?'巡检草稿 '+rows.length:''
  }
  function storeDrafts(rows) {
    if (!canDraft() || rows.length>40) return false
    const ok=native.putPreference('drafts',rows.length?JSON.stringify(rows):'')
    if (ok) draftCount(rows)
    return ok
  }
  function removeDraft(id,revision) {
    if (!canDraft()) return false
    const rows=savedDrafts()
    if (!rows) return false
    const keep=rows.filter(row=>row.id!==id || row.revision!==revision)
    return keep.length===rows.length || storeDrafts(keep)
  }
  function saveDraft(p,answers,note,offlineAt,pending,signature) {
    if (!canDraft()) return false
    const {id,revision,checklist,name,device}=p
    const before=savedDrafts()
    if (!before || before.some(row=>row.id===id && row.revision===revision && row.pending)) return false
    const rows=before.filter(row=>row.id!==id || row.revision!==revision)
    rows.unshift({id,revision,checklist,name,device,at:Date.now(),answers,note,offlineAt,pending,signature})
    return storeDrafts(rows)
  }
  function releaseDraft(p) {
    const rows=savedDrafts()
    const row=rows?.find(r=>match(r,p))
    if (!row?.pending) return false
    delete row.pending
    return storeDrafts(rows)
  }
  function checkReceipt(row,records) {
    // A lost reply has no request ID. Even a matching record requires human review.
    const req=row.pending
    return records.filter(r=>r.planId===row.id && r.device===row.device && r.planName===row.name &&
      r.checklist===row.checklist && r.dueAt===req.dueAt && r.result===req.result &&
      r.note===req.note && !!r.signed===!!row.signature && (!req.actor || req.actor===r.actor))
  }
  function drafts(v) {
    const api=window.inspections
    const rows=savedDrafts()
    v.body.replaceChildren()
    v.hint('')
    if (!rows) return v.hint('本机草稿暂时无法读取，已保留原文件。')
    rows.sort((a,b)=>Number(!!b.pending)-Number(!!a.pending))
    if (!rows.length) v.body.append(el('p','fk-empty',canDraft()?'暂无巡检草稿':'当前账号或设备无法保存草稿'))
    for (const row of rows) {
      const block=el('section','fk-block')
      const checks=row.checklist.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
      block.append(el('small','',row.id+' · '+row.device+' · '+date(row.at,true)+(row.offlineAt?' · 离线记录':'')),
        el('h3','',row.name),el('small','',row.answers.filter(Boolean).length+' / '+checks.length+' 项已检查'))
      const details=el('details')
      details.append(el('summary','','查看内容'))
      checks.forEach((c,i)=>{
        const a=row.answers[i]
        details.append(el('p',a==='abnormal'?'warn':'',(a==='normal'?'正常':a==='abnormal'?'异常':'未查')+' · '+c))
      })
      if (row.note) details.append(el('p','',row.note))
      if (row.signature) details.append(el('h4','','现场签名'),window.inspectionSignature.preview(row.signature))
      const line=el('div','fk-line')
      const receipt=el('div','fk-stack')
      if (row.pending) block.append(el('strong','warn','提交结果待核对'))
      const remove=link('删除',()=>{
        if (remove.textContent==='删除') { remove.textContent='确认删除';return }
        if (!removeDraft(row.id,row.revision)) return v.hint('无法删除本机草稿。')
        drafts(v)
      },'link')
      line.append(link(row.pending?'核对回执':'核对补交',async()=>{
        if (v.saving || !canDraft()) return
        if (api.busy) return v.hint('巡检数据正在更新，请稍后核对。')
        receipt.replaceChildren()
        v.hint('')
        v.body.inert=true
        try { await api.reload() } finally { v.body.inert=false }
        if (!current(v) || !canDraft()) return
        const plan=api.plan(row.id)
        if (api.blocked() || !api.data.received) return v.hint('请在恢复连接后核对计划。')
        if (row.pending) {
          const candidates=checkReceipt(row,api.data.records)
          if (candidates.length) {
            receipt.append(el('strong','ok','找到内容相符的巡检记录'))
            for (const r of candidates) {
              receipt.append(el('p','',r.id+' · '+r.actor+' · '+date(r.executedAt,true)),
                link('查看记录',()=>{reset();openSheet('visit',r.id)},'link'))
            }
            return
          }
        }
        if (!match(row,plan) || !plan.active) return v.hint('计划已变更或停用，已保留原记录供核对。')
        if (row.signature && !api.data.supportsSignature) return v.hint('本站暂不支持现场签名，已保留原草稿。')
        const resume=()=>{
          if (!current(v) || !canDraft() || api.blocked() || !match(row,api.plan(row.id)))
            return v.hint('请重新核对计划。')
          if (row.pending && !releaseDraft(plan)) return v.hint('本机草稿更新失败。')
          reset()
          openSheet('plan',row.id)
          $('ipRun')?.click()
        }
        if (!row.pending) return resume()
        receipt.append(el('p','','原计划未变，暂未查到相符记录。'),link('重新核对内容',resume))
      }),remove)
      block.append(details,line,receipt)
      v.body.append(block)
    }
  }

  function handover(v) {
    const service=window.workOrders
    const write=()=>session?.mode==='authenticated' && service.canWrite()
    const summary=el('div','fk-line')
    const board=el('div','fk-stack')
    const refresh=link('刷新',load,'link')
    const create=link('交班',compose)
    create.id='handoverNew'
    const count=el('strong','grow')
    summary.append(count,refresh)
    if (write()) summary.append(create)
    else v.body.append(el('small','','交接班需使用具备工单管理权限的个人账号。'))
    v.body.append(summary,board)
    async function load() {
      if (v.saving) return
      v.body.inert=true
      const data=await read(v,'handovers')
      v.body.inert=false
      if (!data) return
      if (!Array.isArray(data.handovers)) return v.hint('交班记录无效。')
      v.hint('')
      board.replaceChildren()
      let rows=data.handovers
      count.textContent='待签收 '+rows.filter(r=>!r.acceptedAt).length+' · 待我签收 '+rows.filter(r=>r.canAccept).length
      rows.sort((a,b)=>Number(b.canAccept)-Number(a.canAccept))
      for (const row of rows) {
        const card=el('section','fk-block')
        const state=el('div','fk-line')
        state.append(el('strong','grow',row.shift+' · '+row.author+' → '+row.recipient),
          el('span',row.acceptedAt?'ok':'warn',row.acceptedAt?'已签收':'待签收'))
        card.append(state,el('small','',row.id+' · '+date(row.createdAt,true)),el('p','',row.note))
        for (const item of row.items) card.append(el('p','fk-item',item.id+' · '+item.device+' · '+item.title))
        if (row.acceptedAt) card.append(el('small','ok','接班 · '+date(row.acceptedAt,true)),el('p','',row.receipt))
        if (row.canAccept && write()) card.append(link('签收',()=>editor(row)))
        board.append(card)
      }
      if (!rows.length) board.append(el('p','fk-empty','暂无交接记录'))
      v.body.scrollTop=0
    }
    async function compose() {
      v.body.inert=true
      const data=await read(v,'workorders')
      v.body.inert=false
      if (Array.isArray(data?.orders)) editor(null,data.orders.filter(item=>item.status!=='completed'))
    }

    function editor(row,orders) {
      summary.hidden=true
      board.hidden=true
      v.hint('')
      const box=el('div','fk-block')
      const receiver=el('input')
      receiver.placeholder='接班账号'
      receiver.maxLength=40
      receiver.autocomplete='off'
      const shift=el('select')
      for (const label of ['早班','中班','晚班','白班','夜班']) shift.add(new Option(label,label))
      const note=el('textarea')
      note.maxLength=row?300:1000
      note.placeholder=row?'接班意见':'交班纪要'
      for (const field of [receiver,note,shift]) field.setAttribute('aria-label',field.placeholder || '交班班次')
      if (row) box.append(el('strong','',row.author+' · '+row.shift+' · '+row.id),el('p','',row.note))
      else box.append(el('h3','','交班登记'),shift,receiver)
      box.append(note)
      if (orders?.length) {
        box.append(el('small','','关联未结工单 · 最多 40 条'))
        for (const item of orders) {
          const field=el('label','fk-check')
          const check=el('input')
          check.type='checkbox'
          check.value=item.id
          field.append(check,el('span','',item.id+' · '+item.device+' · '+item.title))
          box.append(field)
        }
      }
      const cancel=()=>{
        v.dirty=v.leave=false
        v.exit.textContent='返回'
        box.remove()
        board.hidden=summary.hidden=false
        v.hint('')
      }
      const actions=el('div','fk-line')
      const requestId=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('')
      const submit=link(row?'确认签收':'确认交班',async()=>{
        if (!write() || service.offline()) return v.hint('请恢复连接并核对操作权限。')
        if (v.saving) return
        const text=note.value.trim()
        const items=[...box.querySelectorAll('input:checked')].map(x=>x.value)
        if (!text || (!row && !receiver.value.trim())) return v.hint(row?'请填写接班意见。':'请填写接班账号和交班纪要。')
        if (items.length>40) return v.hint('最多关联 40 条未结工单。')
        const body=row?{id:row.id,receipt:text}:{requestId,recipient:receiver.value.trim(),shift:shift.value,note:text,items}
        v.saving=box.inert=true
        const result=await read(v,'handovers',body)
        v.saving=box.inert=false
        if (!result) return
        if (!result.id || (row && (row.id!==result.id || !result.acceptedAt))) return v.hint('请刷新核对提交结果。')
        cancel()
        await load()
      })
      actions.append(submit,link('取消',cancel,'link'))
      box.append(actions)
      box.oninput=()=>{ v.dirty=true }
      v.body.append(box)
      v.body.scrollTop=0
    }
    load()
  }
  return {open,reset,back,sync,photo,tag,scanned,nfc,canDraft,getDraft,removeDraft,saveDraft,releaseDraft,draftCount,canManageSessions,
    isBusy:()=>!!(active?.dirty || active?.saving)}
})()
