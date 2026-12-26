'use strict'

window.powerQuality = (() => {
  const metrics = new Map([
    ['thdu',['电压 THD','%']], ['thdi',['电流 THD','%']], ['f',['频率','Hz']],
    ['unbu',['电压不平衡度','%']], ['unbi',['电流不平衡度','%']], ['pf',['功率因数','']],
  ])
  const deviceId = p => p.id.slice(0,p.id.lastIndexOf('.'))
  const label = p => metrics.get(pointKey(p))?.[0] || p.name || pointKey(p)
  function supported(p) {
    if (p.id.indexOf('.') < 1) return false
    const metric = metrics.get(pointKey(p))
    if (metric) return (p.unit || '') === metric[1]
    // Extended meters supply their own labels and units. THD alone gives no harmonic orders.
    return /谐波|负序|闪变|不平衡度|频率偏差|\b(?:THD[UI]?|Pst|Plt)\b/i.test(p.name || '')
  }
  const available = points => points.some(supported)
  const name = p => p.device || deviceId(p)
  let view

  function choices(control, options, fallback) {
    const signature = JSON.stringify(Array.from(options))
    if (signature === control.dataset.choices) return
    const previous = control.value
    control.dataset.choices = signature
    control.textContent = ''
    options.forEach((text,id) => control.add(new Option(text,id)))
    if (options.has(previous)) control.value = previous
    else if (options.has(fallback)) control.value = fallback
  }

  function create(root) {
    const grid = el('div','pq-grid')
    const main = el('div','pq-main')
    const toolbar = el('div','pq-toolbar')
    const device = el('select','pq-device')
    device.setAttribute('aria-label','电能质量设备')
    device.onchange = () => render(root)
    const detail = button('link','测点详情',() => openSheet('point',detail.dataset.point,detail))
    detail.append(icon('next'))
    toolbar.append(device,detail)
    const cells = el('div','pq-cells')
    const extra = el('select','pq-extra')
    extra.setAttribute('aria-label','扩展电能质量指标')
    extra.onchange = () => {
      if (extra.value) selectMetric(extra.value)
    }
    const sampleInfo = el('div','pq-time')
    const trend = el('div','pq-trend')
    main.append(toolbar,cells,extra,sampleInfo,trend)

    const compare = el('section','pq-compare')
    const head = el('div','pq-toolbar')
    const title = el('h3')
    const metric = el('select','pq-compare-metric')
    metric.setAttribute('aria-label','对比指标')
    metric.onchange = () => render(root)
    head.append(title,metric)
    const bars = el('div','pq-bars')
    compare.append(head,bars)
    grid.append(main,compare)
    root.replaceChildren(grid)
    return {root,grid,device,detail,cells,extra,sampleInfo,trend,compare,title,metric,bars}
  }

  function selectMetric(key) {
    view.key = key
    if (Array.from(view.metric.options).some(o => o.value === key)) view.metric.value = key
    render(view.root)
  }

  function value(p) {
    const number = reading(p).value
    if (!Number.isFinite(number)) return '—'
    const digits = ['pf','f'].includes(pointKey(p)) ? 3 : p.unit === '%' ? 2 : 0
    const fixed = number.toFixed(digits)
    return Number(fixed) === number ? fixed : String(number)
  }

  function updateCells(points, selected) {
    const {cells,extra} = view
    const byKey = new Map(points.map(p => [pointKey(p),p]))
    const primary = Array.from(metrics.keys(),key => byKey.get(key)).filter(Boolean)
    const more = points.filter(p => !metrics.has(pointKey(p)))
    const signature = JSON.stringify(primary.map(p => p.id))
    if (signature !== cells.dataset.layout) {
      cells.dataset.layout = signature
      cells.textContent = ''
      for (const p of primary) {
        const key = pointKey(p)
        const cell = button('pq-cell','',() => selectMetric(key))
        cell.dataset.point = p.id
        cell.append(el('span','',label(p)),el('b'),el('small','',p.unit),el('em'))
        cells.append(cell)
      }
    }
    primary.forEach((p,i) => {
      const cell = cells.children[i]
      const stale = reason(p)
      const status = stale ? Number.isFinite(reading(p).value) ? '上次值' : stale : p.quality === 'alarm' ? '告警' : ''
      cell.setAttribute('aria-pressed',String(selected === p))
      cell.classList.toggle('pq-stale',!!stale)
      cell.classList.toggle('pq-alarm',!stale && p.quality === 'alarm')
      cell.querySelector('b').textContent = value(p)
      cell.querySelector('em').textContent = status
    })
    cells.hidden = !primary.length
    extra.hidden = !more.length
    if (more.length) {
      const options = new Map([['','扩展指标 · '+more.length+' 项']])
      for (const p of more) options.set(pointKey(p),label(p))
      choices(extra,options)
      extra.options[0].disabled = true
      extra.value = options.has(view.key) ? view.key : ''
    }
  }

  function sampleStatus(p) {
    const root = gateway()
    const channel = channelFor(p,root)
    const id = p.gatewayId || channel.gatewayId
    const stale = reason(p)
    const info = [source(),id]
    const last = reading(p)
    if (!metrics.has(view.key) && Number.isFinite(last.value))
      info.unshift((stale ? '上次值 ' : '')+value(p)+' '+(p.unit || ''))
    if (stale) info.push(stale,'最后接收 '+date(channel.lastReceivedAt,true))
    else if (p.quality === 'alarm') info.push('告警')
    if (last.time) info.push((stale ? '上次采样 ' : '采样 ')+date(last.time,!!stale))
    view.sampleInfo.classList.toggle('warn',!!stale || p.quality === 'alarm')
    view.sampleInfo.textContent = info.filter(Boolean).join(' · ')
  }

  function barRow(p) {
    const row = button('pq-row','',() => {
      view.device.value = deviceId(p)
      selectMetric(pointKey(p))
      view.trend.scrollIntoView({block:'nearest'})
    })
    row.dataset.point = p.id
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('aria-hidden','true')
    const bar = document.createElementNS(svg.namespaceURI,'rect')
    bar.setAttribute('height','100%')
    bar.setAttribute('rx','3')
    svg.append(bar)
    row.append(el('span'),svg,el('strong'),icon('next'))
    return row
  }

  function updateComparison(points) {
    const {compare,metric,bars,title,grid} = view
    // Keep branch circuits distinct from upstream meters, even when a channel is stale.
    const families = [[/^out\d+\./,'支路对比'],[/^pv\d+\./,'逆变器对比'],[/^ess\d+\./,'储能设备对比']]
    const family = families.find(([pattern]) => points.some(p => pattern.test(p.id)))
    const rows = points.filter(p => (!family || family[0].test(p.id)) && metrics.has(pointKey(p)))
    const options = new Map()
    for (const [key,[text]] of metrics) {
      if (rows.filter(p => pointKey(p) === key).length > 1) options.set(key,text)
    }
    compare.hidden = !options.size
    grid.classList.toggle('pq-split',!!options.size)
    if (!options.size) return
    title.textContent = family ? family[1] : '设备对比'
    choices(metric,options,options.has('thdi') ? 'thdi' : view.key)
    const group = rows.filter(p => pointKey(p) === metric.value)
    const signature = JSON.stringify(group.map(p => p.id))
    if (signature !== bars.dataset.layout) {
      bars.dataset.layout = signature
      bars.replaceChildren(...group.map(barRow))
    }
    const valid = group.filter(p => !reason(p)).map(p => p.value)
    const min = Math.min(0,...valid)
    const span = Math.max(0,...valid) - min || 1
    group.forEach((p,i) => {
      const row = bars.children[i]
      const stale = reason(p)
      const alarm = !stale && p.quality === 'alarm'
      row.setAttribute('aria-pressed',String(view.detail.dataset.point === p.id))
      row.classList.toggle('pq-alarm',alarm)
      row.classList.toggle('pq-stale',!!stale)
      row.firstChild.textContent = name(p)
      row.querySelector('strong').textContent = stale || (alarm ? '告警 ' : '')+value(p)+' '+(p.unit || '')
      const rect = row.querySelector('rect')
      rect.setAttribute('x',stale ? '0' : (Math.min(0,p.value)-min)/span*100+'%')
      rect.setAttribute('width',stale ? '0' : Math.abs(p.value)/span*100+'%')
    })
  }

  function render(root) {
    const points = allPoints().filter(supported)
    if (!points.length) {
      reset()
      root.replaceChildren(el('p','empty','暂无电能质量测点'))
      return
    }
    if (!view || view.root !== root || !root.contains(view.grid)) view = create(root)
    const devices = new Map(points.map(p => [deviceId(p),name(p)]))
    choices(view.device,devices,'in1')
    const rows = points.filter(p => deviceId(p) === view.device.value)
    const key = view.key || (sample ? 'f' : 'thdi')
    const selected = rows.find(p => pointKey(p) === key) || rows[0]
    view.key = pointKey(selected)
    view.detail.dataset.point = selected.id
    updateCells(rows,selected)
    sampleStatus(selected)
    updateComparison(points)
    mountTrend(view.trend,selected,'quality')
  }

  function reset() {
    if (view) view.root.textContent = ''
    view = null
  }
  return {available,render,reset}
})()
