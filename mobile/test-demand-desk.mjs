// WebView with an isolated station bridge. No writes and no device connection.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'

const assets = new URL('www/',import.meta.url)
const output = new URL('../.qa/android-ui/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const host = 'https://station.example.com'
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const start = Date.parse('2026-11-17T00:00:00+08:00'), minute = 60000
const timestamp = start+727*minute
const points = telemetry.points.filter(p=>['in1.p','out1.p'].includes(p.id)).map(p=>({...p,time:timestamp}))
const address = id=>'/api/history?point='+id+'&hours=168&resolution=5m'
const calls = [], errors = []
let release, scenario = 'normal'

function history(point,mode) {
  const samples = []
  function add(t,value,extra={}) { samples.push({time:start+t*minute,value,...extra}) }
  add(727-7*1440,null)
  if (mode==='cross') {
    // -12..12 kW in 5 min then two constant 12 kW intervals.
    for (let t=0;t<=15;t+=5) add(t,t===0?-12:12)
  } else if (mode!=='empty') {
    // Two full consecutive quarters over midnight, followed by an explicit
    // break before minute 20 and a separate peak. All times use UTC+8.
    for (let t=-15;t<=45;t+=5) add(t,t>=30?96:60,
      {backfilled:t===-5,breakBefore:t===20})
    for (let t=60;t<=120;t+=5) add(t,t===80?null:70,{gapBefore:t===65})
    for (let t=125;t<=135;t+=10) add(t,999)
    // A partly covered quarter and the unfinished quarter must not rank.
    add(710,888); add(715,888); add(720,888); add(725,888)
  }
  if (mode==='duplicate') add(725,888)
  add(727,null)
  return {point,source:'simulation',unit:'kW',gatewayId:mode==='gateway'?'unknown':telemetry.delivery.gatewayId,
    stepMs:mode==='coarse'?1440000:300000,samples}
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  timezoneId:'America/Los_Angeles',reducedMotion:'reduce'})
page.setDefaultTimeout(6000)
page.on('pageerror',err=>errors.push(err.message))
await page.route('**/*',route=>{
  const url = route.request().url(), file = url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  return route.fulfill({path:fileURLToPath(new URL(file,assets))})
})
await page.exposeFunction('mockStation',({path,method,origin})=>{
  if (method!=='GET' || host!==origin) errors.push('Unexpected request '+method+' '+path)
  if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'viewer',administrator:true,
    permissions:['analysis.view','monitor.view','devices.view']}}]
  if (path==='/api/alarms') return [200,{events:[]}]
  if (path==='/api/telemetry') return [200,{...telemetry,points,timestamp,
    delivery:{...telemetry.delivery,sentAt:timestamp,lastReceivedAt:timestamp,staleMs:180000}}]
  if (path.includes('resolution=5m')) {
    calls.push(path)
    const point = new URL(path,host).searchParams.get('point')
    if (!points.some(p=>p.id===point) || path!==address(point)) errors.push('Unexpected history '+path)
    if (scenario==='held') return new Promise(resolve=>{ release=()=>resolve([200,history(point,'empty')]) })
    if (scenario==='offline') return [0,{}]
    if (scenario==='denied') return [403,{}]
    if (scenario==='expired') return [401,{}]
    return [200,history(point,scenario)]
  }
  return [404,{}]
})
await page.addInitScript(origin=>{
  window.HuinengNative={
    savedStation:()=>JSON.stringify({origin,name:'配电房'}),
    clearSession(){},
    async request(raw) {
      const query = JSON.parse(raw)
      const [status,data] = await window.mockStation(query)
      window.onHuinengResponse(query.id,status,data)
    }
  }
},host)

const $ = selector=>page.locator(selector)
const target = page.getByLabel('目标需量'), rows = $('.dd-list .dd-row')
const metrics = ()=>$('.dd-metrics b').allTextContents()
const refresh = async mode=>{
  scenario = mode
  await $('.dd-tools button').tap()
  if (mode!=='held' && mode!=='expired') await page.waitForFunction(()=>!document.querySelector('.dd-tools button')?.disabled)
}
async function screen(width,height) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  if (process.argv.includes('--capture')) {
    await mkdir(output,{recursive:true})
    await page.screenshot({path:fileURLToPath(new URL('demand-'+width+'.png',output))})
  }
  assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
    '#workbenchBody,.dd-desk,.dd-metrics,.dd-days,.dd-row,.dd-tools,.dd-plot,.dd-tabs,.dd-readout'))
    .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
}
try {
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  await $('#demandDeskOpen').tap()
  await rows.first().waitFor()
  assert.deepEqual(calls,[address('in1.p')])
  assert.deepEqual(await metrics(),['96','96','5/671'])
  assert.match(await $('.dd-source').innerText(),/网关上报.*含补传/)
  assert.equal(await $('.dd-day').count(),8)
  assert.match(await $('.dd-readout').innerText(),/00:30–00:45/)
  await target.fill('59')
  assert.match(await $('.dd-notice').textContent(),/3 段超限 · 累计 1 小时 15 分 · 最大超出 37 kW/)
  await $('.dd-tabs button').nth(1).tap()
  assert.equal(await rows.count(),3)
  assert.match(await rows.first().textContent(),/00:30–00:45.*15 分钟.*\+37 kW/)
  assert.match(await rows.last().textContent(),/11\/1623:45–11\/17 00:15.*30 分钟/)
  for (const [w,h] of [[390,844],[320,640],[778,990],[1219,764]]) await screen(w,h)
  await rows.last().tap()
  assert.match(await $('.dd-readout').textContent(),/23:45–24:00/)
  await $('.dd-tabs button').last().tap()
  assert.equal(await rows.count(),8)
  await $('.dd-list .plain').tap()
  assert.equal(await rows.count(),32)
  await $('.dd-day').first().tap()
  assert.match(await $('.dd-readout').textContent(),/覆盖不足/)
  await target.fill('10000001')
  assert.equal(await target.getAttribute('aria-invalid'),'true')
  await target.fill('60')
  assert.match(await $('.dd-notice').textContent(),/2 段超限/)
  assert.equal(calls.length,1)
  await $('.dd-tabs button').first().tap()
  await refresh('cross')
  assert.deepEqual(await metrics(),['8','8','1/671'])
  await page.getByLabel('需量口径').selectOption('forward')
  assert.deepEqual(await metrics(),['9','9','1/671'])
  await refresh('held')
  scenario = 'normal'
  await page.getByLabel('需量测点').selectOption('out1.p')
  await rows.first().waitFor()
  assert.equal(calls.at(-1),address('out1.p'))
  assert.equal(await target.inputValue(),'')
  release()
  await page.waitForTimeout(100)
  assert.deepEqual(await metrics(),['96','96','5/671'])
  await refresh('offline')
  assert.match(await $('.dd-source').textContent(),/接收 .*已失效/)
  assert.equal(await rows.count(),5)
  for (const mode of ['denied','duplicate','coarse','gateway']) {
    await refresh(mode)
    assert.equal(await rows.count(),0)
    assert.match(await $('.dd-source').innerText(),mode==='denied'?/无历史查看权限/:/不符/)
  }
  await refresh('empty')
  assert.deepEqual(await metrics(),['—','—','0/671'])
  assert.match(await $('.dd-list').innerText(),/暂无完整/)
  await refresh('held')
  assert.equal(await page.evaluate(()=>window.onHuinengBack()),true)
  release()
  await page.waitForTimeout(100)
  assert.equal(await $('.dd-desk').count(),0)
  scenario = 'normal'
  await $('#demandDeskOpen').tap()
  await rows.first().waitFor()
  await refresh('expired')
  await $('#credentials').waitFor()
  assert.equal(await $('.dd-desk').count(),0)
  assert.deepEqual(errors,[])
  console.log('Demand windows, zero crossings, missing hours, limits, permissions, refresh races and responsive layouts passed.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
