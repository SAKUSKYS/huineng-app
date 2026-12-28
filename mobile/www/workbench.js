'use strict'

// Each report owns just its contents. Keep the station session, Android back,
// origin checks and late module loads in one place for every window size.
window.workbench = (() => {
  const modules = {
    demandDesk:'demand-desk', tariffDesk:'tariff-desk', billBook:'bill-book', stockBook:'stock-book',
    feederReview:'feeder-review', careDesk:'care-desk', meterBook:'meter-book',
    renewableDesk:'renewable-desk', fleetDesk:'fleet-desk',
  }
  let active, scanOwner
  const loading = new Map()
  function load(file) {
    if (loading.has(file)) return loading.get(file)
    const task = new Promise((resolve,reject)=>{
      const css = file.endsWith('.css')
      const entry = document.createElement(css ? 'link' : 'script')
      if (css) { entry.rel='stylesheet'; entry.href=file }
      else entry.src=file
      entry.onload=resolve
      entry.onerror=()=>{ entry.remove(); loading.delete(file); reject(new Error(file)) }
      document.head.append(entry)
    })
    loading.set(file,task)
    return task
  }
  function reset() {
    const view = active
    if (!view) return
    active = null
    window.choicePicker.reset()
    window[view.key]?.reset()
    $('workbench').close()
    $('workbenchBody').replaceChildren()
    $('workbenchSite').textContent = ''
    $('workbenchTitle').textContent = ''
  }
  function back() {
    if (!active) return false
    if (!window[active.key]?.back?.()) reset()
    return true
  }
  function allowed(key,points) {
    if (!feed || sample || !session) return false
    const account = session.mode==='authenticated'
    if (key==='meterBook') return account && sitePermission('analysis.view')
    if (key==='careDesk') return account && sitePermission('devices.view') && points.length>0
    if (key==='renewableDesk') return sitePermission('analysis.view') &&
      points.some(p=>p.unit==='kW' && /^(pv|ess)\d+\.p$/.test(p.id))
    if (key==='fleetDesk') return fleetAvailable() && directory?.epoch===epoch && directory.hasSites
    if (key==='stockBook') return account && sitePermission('devices.view')
    if (key==='feederReview') return sitePermission('alarms.view') && sitePermission('analysis.view') &&
      points.some(p=>/^(?:(?:hv-(?:in|pt|t1|spare)|in1|out[1-4])\.s|hv-pt\.uab|in1\.u|out[1-4]\.vab)$/.test(p.id))
    if (key==='demandDesk') return sitePermission('analysis.view','monitor.view','devices.view') &&
      points.some(p=>p.unit==='kW' && p.id.length<=64 && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(p.id))
    return (account || key==='tariffDesk') && sitePermission('analysis.view') &&
      points.some(p=>p.unit==='kW' && /^(?:in1|out[0-9]+)\.p$/.test(p.id))
  }
  function connection() {
    return {timestamp:frame().timestamp, stationOnline:!feed.error, connected:!feed.error && gateway().connected!==false}
  }
  // This endpoint is local-only on the parent server. Never call child URLs.
  let directory
  function fleetAvailable() {
    return feed && !sample && station.debug && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) &&
      session?.mode==='authenticated' && session.user?.administrator===true &&
      !session.user.sso && sitePermission('analysis.view')
  }
  async function discoverFleet() {
    if (!modules.fleetDesk || tab!=='analysis' || !fleetAvailable() || feed.error) return
    if (directory?.epoch===epoch && (directory.busy || directory.next>Date.now())) return
    const entry=directory={epoch,busy:true,hasSites:directory?.epoch===epoch && directory.hasSites}
    const {status,data}=await station.request(origin,'project-directory')
    if (directory!==entry || entry.epoch!==epoch || !fleetAvailable()) return
    entry.busy=false
    entry.next=Date.now()+(status===200 ? 300000 : 60000)
    if (status===200 || (status>=400 && status<500)) entry.hasSites=status===200 &&
      Array.isArray(data?.sites) && data.sites.length>0
    sync()
  }
  function sync() {
    const points = allPoints()
    if (points.length) discoverFleet()
    for (const key of Object.keys(modules)) {
      const visible = allowed(key,points)
      const trigger = $(key+'Open')
      trigger.hidden = !visible || ((key==='stockBook'||key==='careDesk') && deviceDiagram)
      if (visible && key==='renewableDesk') {
        const solar=points.some(p=>/^pv\d+\.p$/.test(p.id)), ess=points.some(p=>/^ess\d+\.p$/.test(p.id))
        trigger.lastChild.textContent = solar && ess ? '光储分析' : solar ? '光伏分析' : '储能分析'
      }
      if (active?.key === key) {
        if (!visible || active.scope !== scope(points,key)) reset()
        else window[key]?.update?.(connection())
      }
    }
    $('shiftReport').hidden=$('dailyReportOpen').hidden=$('demandDeskOpen').hidden
    $('reportsNav').hidden=analysisMode==='coverage' ||
      !Array.from($('reportsNav').children).some(b=>!b.hidden)
  }
  function scope(points,key) {
    if (key==='fleetDesk') return ''
    if (key==='careDesk') return [...new Set(points.map(p=>p.id.split('.')[0]))].sort().join('|')
    return key==='stockBook' ? '' : points.filter(p=>key==='feederReview' || p.unit==='kW').map(p=>p.id).sort().join('|')
  }
  async function open(key) {
    const points = allPoints()
    if (active || !allowed(key,points)) return
    const dialog = $('workbench'), root = $('workbenchBody')
    const view = active = {key,scope:scope(points,key)}
    $('workbenchTitle').textContent = $(key+'Open').textContent
    $('workbenchSite').textContent = chosen?.name || ''
    root.replaceChildren(el('p','empty','正在打开…'))
    root.scrollTop = 0
    dialog.showModal()
    try {
      const file = modules[key]
      const assets = [load(file+'.css'),load(file+'.js')]
      if (['billBook','tariffDesk','meterBook','fleetDesk'].includes(key)) assets.push(load('energy-core.js'))
      await Promise.all(assets)
      if (active !== view) return
      root.replaceChildren()
      await window[key].mount(root,{origin,points,primary:primaryPoint(points),epoch,...connection(),
        account:session.mode==='authenticated',
        scanMeter() {
          if (active!==view || key!=='meterBook' || scanOwner) return false
          scanOwner=view
          try { station.scan(false); return true }
          catch { scanOwner=null; return false }
        },
        openPoint(id) {
          if (active!==view || !pointById(id)) return
          reset()
          openSheet('point',id,$(key+'Open'))
        },
        onUnauthorized() {
          if (active !== view) return
          clear()
          entry('credentials','会话已过期，请重新登录。')
        },
      })
    } catch {
      if (active !== view) return
      window[key]?.reset()
      root.replaceChildren(el('p','empty','页面载入失败'),button('plain','重新打开',()=>{ reset(); open(key) }))
    }
  }
  function scanned(text,error,manual) {
    if (!scanOwner) return false
    const owner=scanOwner
    scanOwner=null
    if (active===owner) window.meterBook?.scanned(text,error,manual)
    return true
  }
  function start() {
    for (const key of Object.keys(modules)) if (!$(key+'Open')) delete modules[key]
    for (const key of Object.keys(modules)) $(key+'Open').onclick = ()=>open(key)
    $('workbenchBack').onclick = back
    $('workbench').oncancel = event=>{ event.preventDefault(); back() }
  }
  return {start,sync,back,reset,scanned}
})()
