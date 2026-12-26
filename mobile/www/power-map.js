'use strict'

window.powerMap = (() => {
  // Cabinet order follows DistributionDiagram.vue. Only the power-room profile
  // defines these panel numbers and the transformer between its two buses.
  const panels = {
    'hv-in':['AH01','高压进线'], 'hv-pt':['AH02','PT 柜'],
    'hv-t1':['AH03','主变馈线'], 'hv-spare':['AH04','高压备用'],
    in1:['AA01','低压进线'], out1:['AA02','动力出线'], out2:['AA03','照明出线'],
    out3:['AA04','空调出线'], out4:['AA05','低压备用'],
  }
  const units = { p:'kW', i:'A', temp:'℃', uab:'kV', s:'', u:'V', udc:'V', pdc:'kW', soc:'%', eff:'%' }
  let root, layout, active, metric = 'p'
  let points = new Map()
  const updates = []

  function reset() {
    if (root) root.textContent = ''
    root = layout = active = null
    metric = 'p'
    points.clear()
    updates.length = 0
  }
  function read(id,key) {
    const p = points.get(id+'.'+key)
    if (p && p.unit === units[key] && !reason(p)) return p
  }
  function status(id) {
    const s = read(id,'s')
    return s && s.value === 1 ? '合闸' : s && s.value === 0 ? '分闸' : '未知'
  }
  function measure(id,key,label = '') {
    const field = el('span','pm-reading')
    const digits = el('b')
    const unit = el('small')
    field.append(digits,unit)
    updates.push(() => {
      const k = key || (id === 'hv-pt' && metric !== 'temp' ? 'uab' : metric)
      const p = read(id,k)
      field.classList.toggle('warn',!!p && p.quality === 'alarm')
      field.classList.toggle('pm-invalid',!p)
      digits.textContent = label + (p ? String(p.value) : '—')
      unit.textContent = p ? p.unit : ''
    })
    return field
  }
  function contact(id) {
    const state = el('span','pm-state')
    updates.push(() => {
      const p = read(id,'s')
      state.textContent = status(id)
      state.classList.toggle('warn',!!p && p.quality === 'alarm')
    })
    return state
  }
  function device(id,cls) {
    const name = points.get(id+'.p')?.device || points.get(id+'.uab')?.device
    const item = button(cls,'',() => {
      if (active) active.removeAttribute('aria-current')
      active = item
      item.setAttribute('aria-current','true')
      openSheet('device',name,item)
    })
    item.type = 'button'
    item.dataset.device = name
    item.setAttribute('aria-haspopup','dialog')
    if (id !== 'hv-pt') updates.push(() => { item.dataset.state = status(id) })
    return item
  }

  function symbol(type) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('aria-hidden','true')
    svg.setAttribute('viewBox','0 0 40 60')
    svg.setAttribute('class','pm-symbol')
    function path(d,cls = '') {
      const node = document.createElementNS(svg.namespaceURI,'path')
      node.setAttribute('d',d)
      if (cls) node.setAttribute('class',cls)
      svg.append(node)
    }
    if (type === 'transformer') {
      path('M20 0V10 M20 10a12 12 0 1 0 .01 0','pm-high')
      path('M20 50V60 M20 50a12 12 0 1 1 .01 0')
    } else if (type === 'converter') {
      path('M2 12H38V48H2Z M2 48L38 12 M8 20H19 M8 24H19 M20 39q3 -6 6 0t6 0')
    } else {
      path('M20 0V16')
      if (type === 'hv-pt') {
        path('M15 16h10v11H15zM20 16v14 M20 30a7 7 0 1 0 .01 0 M20 37a7 7 0 1 0 .01 0 M20 51v4m-8 0h16m-13 4h10')
      } else {
        path('M12 16h16v22H12Z M20 38V60')
        path('M16 20h8v14h-8Z','pm-closed')
        path('M20 38l-5 -15','pm-open')
        path('M17 24c0-6 8-5 6 0l-3 4v1 M20 33v.2','pm-unknown')
      }
      if (type !== 'in1') path('M20 0a3 3 0 1 0 .01 0','pm-dot')
      else path('M20 57a3 3 0 1 0 .01 0','pm-dot')
    }
    return svg
  }

  function branch(id,room) {
    const item = device(id,'pm-branch')
    const panel = room && panels[id]
    const label = el('strong','',panel ? panel[1] : item.dataset.device)
    const code = el('small','pm-code',panel ? panel[0] : id.toUpperCase())
    item.append(symbol(id),code,label,measure(id),id === 'hv-pt' ? el('span','pm-pt','PT') : contact(id))
    if (id === 'hv-pt') updates.push(() => { item.lastChild.textContent = metric === 'temp' ? '柜温' : 'AB 电压' })
    return item
  }
  function distribution(board,ids,room) {
    const high = ids.filter(id=>id.startsWith('hv-'))
    const low = ids.filter(id=>id.startsWith('out'))
    const tools = el('div','pm-tools')
    for (const [key,name] of [['p','有功'],['i','电流'],['temp','温度']]) {
      if (!ids.some(id=>points.has(id+'.'+key))) continue
      const toggle = button('',name,() => {
        if (metric === key) return
        metric = key
        render(root)
      })
      updates.push(() => toggle.setAttribute('aria-pressed',String(metric === key)))
      tools.append(toggle)
    }
    board.append(tools)
    if (high.length) {
      const bus = el('div','pm-bus pm-high')
      bus.append(...high.map(id=>branch(id,room)))
      board.append(el('strong','pm-title pm-high','高压母线'),bus)
    }
    const main = device('in1','pm-main')
    const label = el('span','pm-heading')
    if (room) label.append(el('small','pm-code',panels.in1[0]))
    label.append(el('strong','',room ? panels.in1[1] : main.dataset.device),contact('in1'))
    const values = el('span','pm-values')
    values.append(measure('in1'))
    if (points.has('in1.u')) values.append(measure('in1','u'))
    // With all four HV taps T1 is at 62.5% of the span. Never bridge
    // incomplete or unrecognised layouts with a guessed connection.
    if (high.length === 4) {
      board.classList.add('pm-linked')
      const bridge = el('div','pm-transformer')
      bridge.append(el('strong','','T1 主变'),symbol('transformer'))
      board.append(bridge)
    }
    main.append(label,symbol('in1'),values)
    board.append(main)
    if (low.length) {
      const bus = el('div','pm-bus')
      bus.append(...low.map(id=>branch(id,room)))
      board.append(el('strong','pm-title',room ? '低压母线' : '出线回路'),bus)
    }
  }
  function converter(id) {
    const storage = id.startsWith('ess')
    const item = device(id,'pm-converter')
    const head = el('span','pm-head')
    const mode = el('span','pm-mode')
    head.append(icon(storage ? 'battery' : 'sun'),el('strong','',item.dataset.device),mode,icon('next'))
    const path = el('span','pm-path')
    const dc = el('span')
    const ac = el('span')
    dc.append(el('small','','直流侧'),measure(id,'pdc'),measure(id,'udc'))
    ac.append(el('small','','交流侧'),measure(id,'p'),measure(id,'u'))
    path.append(dc,el('i'),symbol('converter'),el('i'),ac)
    const foot = el('span','pm-foot')
    foot.append(contact(id))
    const key = storage ? 'soc' : 'eff'
    if (points.has(id+'.'+key)) foot.append(measure(id,key,storage ? 'SOC ' : '效率 '))
    if (points.has(id+'.temp')) foot.append(measure(id,'temp','温度 '))
    item.append(head,path,foot)
    updates.push(() => {
      const p = read(id,'p')
      const dcPower = read(id,'pdc')
      const flow = status(id) === '合闸' && p && dcPower &&
        Math.sign(p.value) === Math.sign(dcPower.value) && (storage || p.value >= 0)
      path.dataset.flow = !flow || !p.value ? '' : p.value > 0 ? 'forward' : 'reverse'
      mode.textContent = !flow ? '' : p.value === 0 ? '零功率' : storage ? p.value > 0 ? '放电' : '充电' : '发电'
    })
    return item
  }
  function render(host) {
    if (root !== host) reset()
    root = host
    points = new Map(allPoints().map(p=>[p.id,p]))
    const dist = points.has('in1.p')
    const room = dist && frame().site?.projectId === 'power-room'
    const filter = dist ? /^(?:in1|out\d+)\.p$/ : points.has('pv1.p') ? /^pv\d+\.p$/ : /^ess\d+\.p$/
    const ids = room ? Object.keys(panels).filter(id=>points.get(id+(id === 'hv-pt' ? '.uab' : '.p'))?.device) :
      [...points.values()].filter(p=>filter.test(p.id) && p.device).map(p=>p.id.split('.')[0])
    const signature = JSON.stringify([room,ids.map(id=>[id,points.get(id+'.p')?.device,points.get(id+'.uab')?.device,
      Object.keys(units).filter(k=>points.has(id+'.'+k))])])
    if (signature !== layout) {
      active = null
      updates.length = 0
      layout = signature
      host.textContent = ''
      const board = el('div',dist ? 'pm-board' : 'pm-grid')
      if (!ids.length || (dist && !ids.includes('in1'))) board.append(el('p','empty','暂无接线数据'))
      else if (dist) {
        if (!ids.some(id=>points.has(id+'.'+metric))) metric = 'p'
        distribution(board,ids,room)
      } else board.append(...ids.map(converter))
      const info = el('p','pm-info')
      const included = new Set(ids)
      updates.push(() => {
        const rows = [...points.values()].filter(p=>included.has(p.id.split('.')[0]))
        const invalid = rows.filter(p=>reason(p)).length
        const warning = invalid ? invalid === rows.length ? ' · 数据失效' : ' · 部分失效' : ''
        const time = sample ? frame().timestamp : gateway().lastReceivedAt || feed.at
        info.textContent = source() + warning + (sample ? ' · 采样 ' : ' · 上次接收 ') + date(time,!!invalid)
        info.classList.toggle('warn',!!invalid)
      })
      host.append(board,info)
    }
    for (const update of updates) update()
  }
  return {render,reset}
})()
