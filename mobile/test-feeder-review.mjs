// A bridge fixture covers unavailable channels and intentionally delayed reads.
// --live also validates unmodified API replies from the local power room.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'

const base = 'https://appassets.androidplatform.net/www/'
const host = 'https://room.example.com'
const assets = new URL('www/',import.meta.url)
const output = new URL('../.qa/android-ui/',import.meta.url)
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const now = Date.parse('2026-12-01T10:30:00+08:00')
const day = 86400000
const calls = [], errors = []
let delay, release, mode = '', limited = false, live = false
const scope = days=>({days,start:now-days*day,end:now,generatedAt:now,template:true,partial:false})
const channel = {source:'ingest',gatewayId:'gateway-01',lastReceivedAt:now-1000,stale:false}
const event = (device,kind,reason,point,ago,to=null)=>({
  device,kind,reason,point,start:now-ago,end:to===null?null:now-to,
  durationMs:to==null?0:ago-to,backfill:kind==='outage',
})
function report(days) {
  const incoming = {...channel,id:'in1',name:'进线柜',voltagePoint:'in1.u',unit:'V',voltage:399.7,voltageTime:now,
    switchPoint:'in1.s',switchTime:now,switchState:1,opens:0,closes:0,outages:1,outageMs:5000,
    coverage:96,reliability:99.993,observedMs:82944000,backfillCount:3}
  const branch = {...incoming,id:'out1',name:'动力出线柜',switchPoint:'out1.s',switchState:0,opens:1,
    voltagePoint:null,voltage:null,voltageTime:null,coverage:null,reliability:null,observedMs:0,outageMs:0,outages:0}
  const events = [event('out1','open','switch','out1.s',3000,3000),
    event('in1','outage','voltage','in1.u',20000,15000),event('in1','uncertain','gap','in1.u',35000)]
  if (days===7) for(let i=1;i<=14;i++) events.push(event('out1','close','switch','out1.s',day*i/3,day*i/3))
  if (mode==='wrong') events[0].point='in1.s'
  return {...scope(days),devices:mode==='empty'?[]:[incoming,branch],events:mode==='empty'?[]:events,truncated:days===7}
}
function diagnosis(device,days) {
  const series = {observedMs:78000000,coverage:82.5,samples:10000,backfillCount:2,current:1,sampleAt:now,stale:false}
  return {...scope(days),...channel,device,gatewayId:mode==='mismatch'?'wrong':channel.gatewayId,
    switching:{...series,point:device+'.s',opens:2,closes:3,cycles:2},
    metrics:device==='in1'?[{...series,point:'in1.i',label:'电流',unit:'A',minimum:8,maximum:15,
      peakAt:now-4000,mean:11.25,rms:11.78,current:12}]:[]}
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  timezoneId:'America/New_York',reducedMotion:'reduce'})
page.setDefaultTimeout(6000)
page.on('pageerror',err=>errors.push(err.message))
await page.route('**/*',route=>{
  const url = route.request().url(), file = url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  return route.fulfill({path:fileURLToPath(new URL(file,assets))})
})
await page.exposeFunction('mockStation',async ({path,method,origin})=>{
  if (method!=='GET' || host!==origin) { errors.push('Unexpected request'); return [0,{}] }
  if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'viewer',
    permissions:limited?['analysis.view']:['analysis.view','alarms.view','devices.view']}}]
  if (path==='/api/alarms') return [200,{events:[]}]
  if (path==='/api/telemetry') return [200,telemetry]
  const overview = /^\/api\/feeder-review\?days=([17])$/.exec(path)
  const circuit = /^\/api\/circuit-diagnostics\?device=(in1|out1)&days=([17])$/.exec(path)
  if (!overview && !circuit) return [404,{}]
  calls.push(path)
  if (live) {
    const resp = await fetch('http://127.0.0.1:18741'+path,{redirect:'error',signal:AbortSignal.timeout(12000)})
    return [resp.status,await resp.json()]
  }
  if (mode==='offline') return [0,{}]
  if (mode==='denied' || mode==='expired') return [mode==='denied'?403:401,{}]
  const result = overview?report(+overview[1]):diagnosis(circuit[1],+circuit[2])
  if (delay===path) {
    delay = null
    await new Promise(resolve=>{ release=resolve })
  }
  return [200,result]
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
const summary = $('.fr-overview'), rows = $('.fr-event'), info = $('.fr-info')
const back = ()=>page.evaluate(()=>window.onHuinengBack())
async function open() {
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  await $('#feederReviewOpen').tap()
  await summary.waitFor()
}
async function refresh(value) {
  mode = value
  await $('.fr-tools .link').tap()
  if (mode!=='expired') await page.waitForFunction(()=>!document.querySelector('.fr-tools .link')?.disabled)
}
async function screen(width,height,view) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  if (process.argv.includes('--capture')) {
    await mkdir(output,{recursive:true})
    await page.screenshot({path:fileURLToPath(new URL('feeder-'+view+'-'+width+'.png',output))})
  }
  assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
    '#workbenchBody,.fr-overview,.fr-info,.fr-tabs,.fr-time,.fr-panel,.fr-event,.fr-channel,.fr-counts,.fr-tools'))
    .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
}
try {
  await open()
  assert.deepEqual(calls,['/api/feeder-review?days=1'])
  assert.equal(await rows.count(),3)
  assert.match(await info.innerText(),/12-01 10:30:00/)
  assert.match(await summary.textContent(),/1 \/ 2.*1 次.*1 \/ 0/)
  assert.match(await rows.nth(1).textContent(),/失压后恢复.*10:29:40.*复电.*10:29:45.*5 秒.*含补传/)
  assert.match(await rows.last().textContent(),/待核实.*采样间断/)
  await screen(320,640,'events')
  await screen(390,844,'events')
  await $('[data-filter=switch]').tap()
  assert.equal(await rows.count(),1)
  await $('.fr-drill').tap()
  await $('.fr-channels').waitFor({state:'attached'})
  assert.match(await summary.innerText(),/无电压测点/)
  assert.doesNotMatch(await summary.innerText(),/100%/)
  assert.equal(await back(),true)
  await $('[data-filter=outage]').tap()
  await $('.fr-drill').tap()
  await $('.fr-channel').waitFor()
  assert.match(await summary.innerText(),/>99.99%/)
  assert.match(await $('.fr-body').textContent(),/完整合分循环2 次.*11.25/)
  await $('.fr-channel summary').tap()
  assert.match(await $('.fr-channel').innerText(),/11.78/)
  await screen(320,640,'metrics')
  await screen(1219,800,'metrics')
  await $('.fr-point[data-point="in1.i"]').tap()
  await $('#overlay').waitFor()
  assert.equal(await $('#detailTitle').textContent(),'测点详情')
  assert.equal(await $('#workbench').isVisible(),false)
  await back()
  await open()
  delay = '/api/circuit-diagnostics?device=in1&days=1'
  await $('.fr-modes button').last().tap()
  await $('.fr-circuit').last().tap()
  await $('.fr-channels').waitFor({state:'attached'})
  release()
  await page.waitForTimeout(80)
  assert.match(await summary.innerText(),/动力出线柜/)
  assert.equal(await $('.fr-channel').count(),0)
  mode = 'mismatch'
  await $('.fr-circuit').nth(1).tap()
  await $('.fr-body .warn').first().waitFor()
  assert.match(await $('.fr-body').innerText(),/不符/)
  await back()
  mode = ''
  await $('.fr-circuit').first().tap()
  await $('[data-days="7"]').tap()
  await rows.first().waitFor()
  assert.match(await $('.fr-body').textContent(),/最近 17 条/)
  assert.equal(await rows.count(),12)
  await $('.fr-pages button').last().tap()
  assert.equal(await rows.count(),5)
  await $('.fr-drill').first().tap()
  await $('.fr-channels').waitFor({state:'attached'})
  await back()
  assert.equal(await rows.count(),5)
  await refresh('offline')
  assert.match(await info.innerText(),/已失效/)
  assert.equal(await rows.count(),5)
  for (const state of ['wrong','empty','denied']) {
    await refresh(state)
    assert.equal(await rows.count(),0)
    assert.match(await info.textContent(),state==='empty'?/暂无配电回路/:state==='denied'?/没有查看权限/:/不符/)
  }
  await refresh('expired')
  await $('#credentials').waitFor()
  assert.equal(await $('#workbench').isVisible(),false)
  limited = true
  await page.reload()
  await $('nav [data-tab=analysis]').tap()
  await $('#demandDeskOpen').waitFor()
  assert.equal(await $('#feederReviewOpen').isVisible(),false)
  if (process.argv.includes('--live')) {
    live = true
    limited = false
    mode = ''
    await open()
    await screen(390,844,'live')
    await $('.fr-modes button').last().tap()
    await $('.fr-channel').first().waitFor()
    await screen(1219,800,'live')
  }
  assert.deepEqual(errors,[])
  console.log('Feeder events, diagnostic isolation, drill-down, state, access scope and responsive layouts passed.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
