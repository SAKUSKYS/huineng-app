// Local browser assets and a read-only bridge. No station, credentials or controls.
import './build-twin.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const host = 'http://127.0.0.1:18741'
const {telemetry} = JSON.parse(await readFile(new URL('www/example.json',import.meta.url),'utf8'))
const now = telemetry.timestamp
telemetry.delivery.staleMs = telemetry.delivery.freshMs = 600000
const channel = {gatewayId:telemetry.delivery.gatewayId,source:telemetry.source,lastReceivedAt:now,stale:false}
const period = days=>({days,start:now-days*86400000,end:now,template:true,generatedAt:now})
const series = {samples:420,observedMs:21000,backfillCount:1,stale:false,coverage:67.6}
let delay, release, offline = false, state = '', limited = false, live = false
const calls = [], errors = []
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge',args:['--enable-unsafe-swiftshader']})
const page = await browser.newPage({viewport:{width:1219,height:764},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
page.setDefaultTimeout(7500)
page.on('pageerror',err=>errors.push(err.message))
await page.route('**/*',route=>{
  const url = route.request().url(), file = url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  const asset = file==='tablet-twin.js'?'../.qa/android-tools/'+file:'www/'+file
  return route.fulfill({path:fileURLToPath(new URL(asset,import.meta.url))})
})
await page.exposeFunction('readFixture',async ({origin,method,path,body})=>{
  if (origin!==host || method!=='GET' || body!==null || /station-control|operation-security/.test(path)) {
    errors.push('Unexpected bridge call '+method+' '+path)
    return [403,{}]
  }
  calls.push(path)
  if (live && /^\/api\/(telemetry|circuit-diagnostics\?device=out1&days=1|feeder-review\?days=1|history\?point=out1\.i&hours=1(&end=\d{13})?)$/.test(path)) {
    const response = await fetch(host+path,{redirect:'error',signal:AbortSignal.timeout(7000)})
    return [response.status,await response.json()]
  }
  if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'reader',
    permissions:limited?['devices.view']:['analysis.view','devices.view','alarms.view','devices.control']}}]
  if (path==='/api/telemetry') return offline?[0,{}]:[200,telemetry]
  if (path==='/api/alarms') return [200,{events:[]}]
  const history = /^\/api\/history\?point=([a-z0-9.-]+)&hours=(1|6|24)(?:&end=(\d{13}))?$/.exec(path)
  if (history) {
    const p = telemetry.points.find(p=>p.id===history[1])
    return [200,{point:p.id,unit:p.unit,stepMs:10000,samples:[1,2,null,3,4,5].map((value,i)=>({
      value:p.id.endsWith('.s')?i%2:value,time:(+history[3] || now)-(5-i)*10000,
    }))}]
  }
  const match = /^\/api\/circuit-diagnostics\?device=(in1|out1)&days=([17])$/.exec(path)
  if (match) {
    if (delay===path) {
      delay = null
      await new Promise(resolve=>{release=resolve})
    }
    if (state==='denied' || state==='expired') return [state==='denied'?403:401,{}]
    const id = match[1]
    return [200,{...channel,...period(+match[2]),device:id,gatewayId:state==='wrong'?'unknown':channel.gatewayId,
      switching:{...series,point:id+'.s',opens:2,closes:3,cycles:2},
      metrics:[{...series,point:id+'.i',label:'电流',unit:'A',mean:3,minimum:1,maximum:5,peakAt:now}]}]
  }
  const report = /^\/api\/feeder-review\?days=([17])$/.exec(path)
  if (report) return [200,{...period(+report[1]),truncated:true,
    devices:[{...channel,id:'out1',voltagePoint:'out1.vab',switchPoint:'out1.s',reliability:99.998,
      opens:1,closes:0,outages:0}],
    events:[{device:'in1',kind:'close'},{device:'out1',point:state==='wrong'?'in1.s':'out1.s',
      kind:'open',reason:'switch',start:now,end:now,durationMs:0,backfill:true}]}]
  return [404,{}]
})
await page.addInitScript(origin=>{
  window.HuinengNative={isDebugBuild:()=>true,savedStation:()=>JSON.stringify({origin,name:'测试站'}),clearSession(){},
    async request(raw) {
      const q = JSON.parse(raw)
      const [status,data] = await window.readFixture(q)
      window.onHuinengResponse(q.id,status,data)
    }}
},host)
const $ = selector=>page.locator(selector)
const mode = key=>$('.td-modes [data-mode='+key+']').tap()
const choose = id=>$('.tw-device[data-id='+id+']').tap()
const chart = $('.td-trend canvas')
async function open() {
  await page.goto(base+'index.html')
  await $('[data-tab=spatial]').tap()
  await $('#twinStage canvas').first().waitFor()
  await page.evaluate(()=>{document.getElementById('interval').value='0'; schedule()})
  await choose('out1')
}
async function layout(width,height,view) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
    '#content,#spatial,#modelInspector,.td-period,.td-body,.td-reading,.td-trend,.ht-inspector,.td-modes'))
    .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.id || n.className)),[])
  if (process.argv.includes('--capture')) await page.screenshot({
    path:fileURLToPath(new URL('../.qa/android-tools/twin-'+view+'.png',import.meta.url))})
}
try {
  await open()
  await $('#switchOpen').getByText('开关操作').waitFor()
  assert.match(await $('.tw-meter').textContent(),/开关位置分闸/)
  assert.ok(!calls.some(path=>path.includes('diagnostics') || path.includes('feeder-review')))
  await layout(1219,764,'status')
  await mode('diagnosis')
  await $('.td-item[data-point="out1.i"]').waitFor()
  assert.match(await $('.td-body').textContent(),/2 \/ 3.+67.6%/)
  await $('.td-period [data-days="7"]').tap()
  await $('.td-item[data-point="out1.i"]').tap()
  await chart.waitFor()
  assert.ok(calls.includes('/api/history?point=out1.i&hours=1&end='+now))
  assert.match(await $('.td-marker').textContent(),/峰值/)
  await chart.tap()
  await $('.td-trend .ht-inspector').waitFor()
  const saved = await chart.getAttribute('aria-valuetext')
  await page.evaluate(()=>{window.savedChart=document.querySelector('.td-trend canvas');return refresh()})
  assert.equal(await page.evaluate(()=>document.querySelector('.td-trend canvas')===window.savedChart),true)
  assert.equal(await chart.getAttribute('aria-valuetext'),saved)
  assert.equal(await $('.td-trend select').first().inputValue(),'out1.i')
  await layout(1024,650,'trend')
  await mode('events')
  await $('.td-item[data-kind=open]').waitFor()
  assert.ok(calls.includes('/api/feeder-review?days=7'))
  assert.equal(await $('.td-item').count(),1)
  assert.match(await $('.td-body').textContent(),/含补传/)
  await layout(960,620,'events')
  await $('.td-item[data-kind=open]').tap()
  await chart.waitFor()
  assert.equal(await $('.td-trend select').first().inputValue(),'out1.s')
  await $('.td-marker .link').tap()
  await chart.waitFor()
  assert.ok(calls.includes('/api/history?point=out1.s&hours=1'))
  await mode('events')
  await $('.td-item[data-kind=open]').waitFor()
  state='wrong'
  await $('.td-period .link').tap()
  await $('.td-body').getByText(/不符/).waitFor()
  await mode('diagnosis')
  await $('.td-body').getByText(/不符/).waitFor()
  state=''
  await $('.td-period .link').tap()
  await $('.td-item').first().waitFor()
  await layout(1280,800,'diagnosis')
  await choose('in1')
  delay='/api/circuit-diagnostics?device=in1&days=1'
  await mode('diagnosis')
  await choose('out1')
  await mode('diagnosis')
  await $('.td-item[data-point="out1.i"]').waitFor()
  release()
  await page.waitForTimeout(80)
  assert.equal(await $('.td-item[data-point="in1.i"]').count(),0)
  offline=true
  await page.evaluate(()=>refresh())
  assert.match(await $('.td-meta').innerText(),/网关上报.*最后接收.*数据失效/s)
  assert.ok(await $('#switchOpen').isDisabled())
  assert.equal(await $('.td-item').count(),0)
  offline=false
  await page.evaluate(()=>refresh())
  await mode('diagnosis')
  await $('.td-item').first().waitFor()
  state='denied'
  await $('.td-period .link').tap()
  await $('.td-body').getByText('没有查看权限').waitFor()
  assert.equal(await $('.td-item').count(),0)
  state='expired'
  await $('.td-period .link').tap()
  await $('#credentials').waitFor()
  assert.equal(await $('.td-modes').count(),0)
  limited=true
  await open()
  await $('#switchOpen').getByText('开关记录').waitFor()
  assert.equal(await $('.td-modes button').count(),2)
  if (process.argv.includes('--live')) {
    live = true
    limited = false
    state = ''
    await open()
    await mode('diagnosis')
    await $('.td-item[data-point="out1.i"]').waitFor()
    await layout(1219,764,'local-diagnosis')
    await $('.td-item[data-point="out1.i"]').tap()
    await chart.waitFor()
    await layout(1219,764,'local-trend')
    await mode('events')
    await $('.td-body>.td-stats').waitFor()
    await layout(1219,764,'local-events')
  }
  assert.deepEqual(errors,[])
  console.log('Tablet WebGL selection, interactive history, diagnostic scope, events, disconnect and revocation passed.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
