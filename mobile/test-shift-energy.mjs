// Local WebView bridge only. Exercise the production-day boundary, missing
// intervals, disjoint coverage and a delayed response after a circuit change.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'

const assets = new URL('www/',import.meta.url)
const output = new URL('../.qa/android-ui/',import.meta.url)
await mkdir(output,{recursive:true})
const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://energy.example.com'
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const minute = 60000, hour = 60*minute, day = 24*hour
const begin = Date.parse('2026-10-10T06:00:00+08:00')
const at = begin+23.5*hour
const points = telemetry.points.filter(p=>['in1.p','out1.p'].includes(p.id)).map(p=>({...p,time:at}))
const events = []
const address = id=>'/api/history?point='+id+'&hours=168&resolution=5m'

function response(point,mode) {
  const samples = []
  const add = (t,value)=>samples.push({time:begin+t*minute,value})
  // 06:00–07:00 grows 20%. 07:00–08:00 starts with a null, leaving
  // 50 minutes of exactly 5% growth. Half of yesterday's 08:00 is absent.
  for (let t=-1440;t<=1410;t+=5) {
    let value = t<0 ? 10 : t<60 ? 12 : t===60 ? null : t<120 ? 10.5 : 10
    const local = t+1440
    if (local>=120 && local<150) value = null
    if (t>=120 && t<=145) value = 90
    if (local>=180 && local<=240) value = null
    if (local>=245 && local<=300) value = 0
    if (t>=300 && t<=360) value = null
    if (mode==='empty') value = null
    add(t,value)
  }
  // Duplicate and out-of-order entries follow the station's last value.
  if (mode==='breaks') {
    samples.find(row=>row.time===begin-day+10*minute).gapBefore=true
    samples.find(row=>row.time===begin+30*minute).breakBefore=true
  }
  add(30,500)
  add(30,12)
  // An out-of-query reading cannot complete a future hour.
  add(24*60,9999)
  if (mode==='edge') {
    samples.length = 0
    for (let t=0;t<=60;t+=5) {
      add(t,15)
      if (t<=45) add(t-1440,10)
    }
    add(48-1440,10)
  }
  return {point,unit:mode==='wrong'?'W':'kW',stepMs:mode==='coarse'?1440000:300000,
    source:'simulation',gatewayId:mode==='gateway'?'other':telemetry.delivery.gatewayId,samples}
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  timezoneId:'America/Los_Angeles',reducedMotion:'reduce'})
const errors = [], calls = []
let mode = '', release
page.setDefaultTimeout(5500)
page.on('pageerror',err=>errors.push(err.message))
await page.route('**/*',route=>{
  const url = route.request().url()
  const file = url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  return route.fulfill({path:fileURLToPath(new URL(file,assets))})
})
await page.exposeFunction('mockStation',({path,method,origin:host})=>{
  if (method!=='GET' || host!==origin) errors.push('Unexpected request')
  if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'viewer',permissions:['analysis.view']}}]
  if (path==='/api/alarms') return [200,{events}]
  if (path==='/api/telemetry') return mode==='offline'?[0,{error:'连接中断'}]:[200,{...telemetry,points,timestamp:at,
    delivery:{...telemetry.delivery,sentAt:at,lastReceivedAt:at,staleMs:180000}}]
  if (path.includes('resolution=5m')) {
    calls.push(path)
    const id = new URL(path,origin).searchParams.get('point')
    if (!points.some(p=>p.id===id) || path!==address(id)) errors.push('Unexpected history '+path)
    if (mode==='held') return new Promise(resolve=>{ release=()=>resolve([200,response(id,'wrong')]) })
    if (mode==='offline') return [0,{}]
    if (mode==='denied') return [403,{}]
    if (mode==='expired') return [401,{}]
    return [200,response(id,mode)]
  }
  return [404,{}]
})
await page.addInitScript(host=>{
  window.HuinengNative={
    savedStation:()=>JSON.stringify({origin:host,name:'配电房'}),
    clearSession(){},
    async request(raw) {
      const query = JSON.parse(raw)
      const [status,data] = await window.mockStation(query)
      window.onHuinengResponse(query.id,status,data)
    }
  }
},origin)
const $ = selector=>page.locator(selector)
const rows = $('.se-rows .se-hour')
const states = ()=>rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.state))
const refresh = async next=>{
  mode = next
  await $('.se-header').getByText('刷新').tap()
  if (next!=='expired' && next!=='held') await page.waitForFunction(()=>!document.querySelector('.se-header button')?.disabled)
}
async function screen(width,height) {
  await page.setViewportSize({width,height})
  await page.waitForTimeout(150)
  await page.screenshot({path:fileURLToPath(new URL('shift-'+width+'.png',output))})
  assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
    '#shiftEnergy,.se-shift,.se-filters,.se-hour,.se-tools')).filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
}
try {
  await page.goto(base+'index.html')
  await page.locator('nav [data-tab=analysis]').tap()
  await page.locator('#shiftReport').tap()
  await rows.first().waitFor()
  assert.deepEqual(calls,[address('in1.p')])
  assert.equal(await page.getByLabel('生产日').inputValue(),String(begin))
  assert.equal(await rows.count(),24)
  const status = await states()
  assert.deepEqual(status.slice(0,6),['超耗','未超阈值','覆盖不足','缺基准','基准非正','缺测'])
  assert.equal(status.at(-1),'进行中')
  assert.match(await rows.first().textContent(),/\+20%/)
  assert.match(await rows.nth(1).textContent(),/\+5%/)
  assert.equal(await rows.nth(2).locator('span').nth(1).textContent(),'4.17')
  assert.equal(await rows.nth(2).locator('span').nth(2).textContent(),'4.17')
  assert.match(await rows.last().textContent(),/次日/)
  await screen(390,844)
  await screen(320,640)
  await screen(1219,764)
  await $('.se-shift').first().tap()
  assert.equal(await rows.count(),8)
  await $('.se-filters button').nth(1).tap()
  assert.deepEqual(await states(),['超耗'])
  await $('.se-filters button').nth(2).tap()
  assert.deepEqual(await states(),['覆盖不足','缺基准','缺测'])
  await $('.se-filters button').first().tap()
  await page.getByLabel('生产日').selectOption(String(begin-day))
  assert.equal((await states())[0],'缺基准')
  await page.getByLabel('生产日').selectOption(String(begin))
  assert.equal(calls.length,1)

  await refresh('breaks')
  // Two distinct five-minute gaps across the current and reference traces.
  const firstHour = await rows.first().locator('span').allTextContents()
  assert.deepEqual([firstHour[1],firstHour[2],firstHour[4]],['9','7.5','75%'])
  assert.equal((await states())[0],'覆盖不足')
  await refresh('held')
  mode=''
  await page.getByLabel('班次功率测点').selectOption('out1.p')
  await rows.first().waitFor()
  assert.equal(calls.at(-1),address('out1.p'))
  release()
  await page.waitForTimeout(100)
  assert.equal((await states())[0],'超耗')
  await refresh('offline')
  await page.evaluate(()=>refresh())
  const text = await $('.se-source').innerText()
  assert.match(text,/网关上报.*最后接收 2026-10-11 05:30:00/)
  assert.match(text,/连接中断.*历史读取失败.*缓存于/)
  assert.equal(await rows.count(),24)
  mode=''
  await page.evaluate(()=>refresh())
  await refresh('edge')
  assert.equal((await states())[0],'超耗')
  assert.equal(await rows.first().locator('span').nth(1).textContent(),'12')
  assert.equal(await rows.first().locator('span').nth(2).textContent(),'8')
  assert.equal(await rows.first().locator('span').nth(4).textContent(),'80%')
  for (const next of ['coarse','wrong','gateway','denied']) {
    await refresh(next)
    assert.equal(await rows.count(),0)
    assert.match(await $('.se-source').innerText(),next==='denied'?/无历史查看权限/:/采样间隔不符/)
  }
  await refresh('empty')
  assert.match(await $('.se-note').innerText(),/没有连续有效采样/)
  assert.equal((await states())[0],'缺测')
  assert.equal(await page.evaluate(()=>window.onHuinengBack()),true)
  assert.equal(await $('#shiftEnergy').count(),0)
  mode = ''
  await $('#shiftReport').tap()
  await rows.first().waitFor()
  await refresh('expired')
  await $('#credentials').waitFor()
  assert.equal(await $('#shiftEnergy').count(),0)
  assert.deepEqual(errors,[])
  console.log('Shift energy, site clock, previous-day overlap, gaps, read-only bridge and expiry passed.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
