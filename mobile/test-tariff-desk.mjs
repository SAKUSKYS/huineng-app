// Run node mobile/build-energy.mjs first. All traffic stays on this WebView fixture.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const assets = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://tariff.example.com'
const core = fileURLToPath(new URL('../.qa/android-tools/energy-core.js',import.meta.url))
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const at = Date.parse('2026-10-20T00:00:00+08:00'), minute=60000, day=1440*minute
const points = telemetry.points.filter(p=>['in1.p','out1.p'].includes(p.id)).map(p=>({...p,time:at}))
const rates = '/api/analysis/tariffs'
const history = (point,hours,shift=false)=>'/api/history?point='+point+'&hours='+hours+(shift?'&resolution=5m':'')
const defaults = {siteId:'@current-station',revision:0,value:null}

// Four complete two-hour segments every Beijing day. Leave all other intervals
// missing. Import 20 / 40 / 60 kWh at 0.31 / 0.58 / 0.86, export 10 kWh.
// With 20% transferable, 12 peak and 8 standard kWh fit in the valley.
function profile(path,scenario) {
  const params = new URL(path,origin).searchParams
  const point=params.get('point'), hours=Number(params.get('hours')), shift=params.has('resolution')
  const step = shift ? 5 : hours===24 ? 4 : 24
  const samples = []
  for (let d=hours/24;d>0;d--) {
    for (const [start,kw] of [[0,10],[7,20],[10,30],[13,-5]]) {
      for (let m=0;m<=120;m+=step) {
        const time=at-d*day+(start*60+m)*minute
        samples.push({time,value:point==='out1.p'?kw*2:kw})
      }
    }
  }
  samples.push({time:at,value:null})
  return {point,unit:'kW',source:'simulation',transport:'push',gatewayId:telemetry.delivery.gatewayId,samples,
    ...(shift && {stepMs:scenario==='coarse'?1440000:300000})}
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  reducedMotion:'reduce',timezoneId:'America/Los_Angeles',serviceWorkers:'block'})
const errors=[], calls=[]
const $=selector=>page.locator(selector)
let mode='', pending, grants=['analysis.view']
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(5500)
await page.clock.setFixedTime(at)
await page.route('**/*',route=>{
  const url=route.request().url(), file=url.slice(base.length)
  if (!url.startsWith(base) || !/^[a-z0-9-]+\.(js|css|html|svg|json|webp)$/.test(file)) {
    errors.push('Unexpected network request')
    return route.abort()
  }
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  if (file==='energy-core.js') return route.fulfill({path:core})
  return route.fulfill({path:fileURLToPath(new URL(file,assets))})
})
await page.exposeFunction('readTariff',req=>{
  const {path}=req
  if (req.method!=='GET' || req.origin!==origin || req.body!==null) errors.push(path)
  if (path==='/api/session') return [200,{mode:'authenticated',user:{id:'reader',username:'reader',
    permissions:grants,siteScope:['@current-station']}}]
  if (path==='/api/telemetry') return [200,{...telemetry,timestamp:at,points,
    delivery:{...telemetry.delivery,sentAt:at,lastReceivedAt:at,staleMs:180000}}]
  if (path==='/api/alarms') return [200,{events:[]}]
  if (path===history('in1.p',1)) return [403,{}] // Background power profile in the analysis tab.
  calls.push(path)
  if (path===rates) {
    if (mode==='denied') return [403,{}]
    if (mode==='invalid') return [200,{...defaults,revision:1,value:{plan:{},book:null}}]
    if (mode==='saved') return [200,{...defaults,revision:1,value:{plan:{rates:{峰:1,平:.5,谷:.2},
      bands:[{start:'00:00',end:'24:00',kind:'平'}]},book:null}}]
    return [200,defaults]
  }
  if (/^\/api\/history\?point=(in1|out1)\.p&hours=(24|168(?:&resolution=5m)?)$/.test(path)) {
    if (mode==='offline') return [0,{}]
    if (mode==='expired') return [401,{}]
    if (mode==='held') return new Promise(resolve=>{pending=async()=>{
      resolve([200,profile(path,'')])
      await page.waitForFunction(id=>window.tariffReplies.includes(id),req.id)
    }})
    return [200,profile(path,mode)]
  }
  errors.push('Unexpected request '+path)
  return [404,{}]
})
await page.addInitScript(origin=>{
  window.tariffReplies=[]
  window.HuinengNative={savedStation:()=>JSON.stringify({origin,name:'配电站'}),clearSession(){},
    async request(raw) {
      const req=JSON.parse(raw), [status,data]=await window.readTariff(req)
      window.onHuinengResponse(req.id,status,data)
      window.tariffReplies.push(req.id)
    }}
},origin)
const ready=()=>$('#tdReload:enabled').waitFor()
async function reload(scenario='') {
  mode=scenario
  await $('#tdReload').tap()
  if (mode!=='expired' && mode!=='held') await ready()
}
async function check(id,expected) {
  const text = (await $('#td'+id).innerText()).replaceAll(',','').trim()
  assert.match(text,/^[+-]?\d+(?:\.\d+)?/,id+' = '+text)
  assert.equal(parseFloat(text),expected,id)
}
async function layout(name) {
  for (const [width,height] of [[390,844],[320,660],[800,1130],[1219,764]]) {
    await page.setViewportSize({width,height})
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    const clipped=await $('#workbenchBody, #workbenchBody *').evaluateAll(nodes=>nodes.filter(n=>
      !['SELECT','INPUT'].includes(n.tagName) && n.clientWidth && n.scrollWidth>n.clientWidth+1 &&
      !['auto','scroll'].includes(getComputedStyle(n).overflowX)).map(n=>n.className || n.id || n.tagName))
    assert.deepEqual(clipped,[],width+'px '+JSON.stringify(clipped))
    if (process.env.HUINENG_TEST_SCREENSHOTS) {
      await mkdir(process.env.HUINENG_TEST_SCREENSHOTS,{recursive:true})
      await $('#workbenchBody').evaluate(n=>n.scrollTop=0)
      await page.screenshot({path:process.env.HUINENG_TEST_SCREENSHOTS+'/tariff-'+name+'-'+width+'.png'})
    }
  }
}
const lastHistory=()=>calls.filter(p=>p!==rates).at(-1)
try {
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  assert.equal(calls.length,0)
  await $('#tariffDeskOpen').tap()
  await $('#tdPurchase').waitFor()
  assert.deepEqual(calls.slice().sort(),[rates,history('in1.p',24)])
  await check('Purchase',120)
  await check('Export',10)
  await check('Expense',81)
  assert.match(await $('#tdNet').innerText(),/—|待算/)
  await $('#tdSale').fill('0.30')
  await check('Net',78)
  assert.ok(await $('.td-card').filter({hasText:/69\.6/}).count())
  const split=await $('.td-band').evaluateAll(nodes=>nodes.map(n=>[n.firstChild.textContent,
    n.children[2].textContent,n.lastChild.textContent]))
  assert.deepEqual(split,[['峰','60.00','51.60'],['平','40.00','23.20'],['谷','20.00','6.20']])
  await $('#tdDirection').selectOption('-1')
  await check('Purchase',10)
  await check('Export',120)
  await check('Net',-30.2)
  await $('#tdDirection').selectOption('1')
  await $('#tdSale').fill('1.234567891')
  assert.match(await $('#tdNet').innerText(),/—/)
  await $('#tdSale').fill('0.30')
  assert.equal(calls.length,2)
  await layout('exchange')
  await $('[data-td-mode=shift]').tap()
  await $('#tdSaving').waitFor()
  assert.equal(lastHistory(),history('in1.p',24))
  assert.equal(await $('#tdRatio').inputValue(),'20')
  await check('Saving',8.76)
  const cursor=$('.td-plot input')
  await cursor.fill('10')
  assert.match(await $('.td-readout').innerText(),/未纳入/)
  await cursor.fill('40')
  assert.match(await $('.td-readout').innerText(),/30\.00 → 24\.00 kW/)
  const before=calls.length
  await $('#tdSide').selectOption('alternative')
  await check('Saving',0)
  await $('#tdSide').selectOption('current')
  await $('.td-settings summary').tap()
  await page.getByLabel('星期一').tap()
  await check('Saving',0)
  await page.getByLabel('星期一').tap()
  await $('#td-out0').selectOption('40')
  await check('Saving',6.6)
  await $('#td-out0').selectOption('0')
  await $('#tdPower').fill('2')
  await check('Saving',2.2)
  await $('#tdPower').fill('')
  await $('.td-settings summary').tap()
  await $('#tdRange').selectOption('peak-valley')
  await check('Saving',6.60)
  await $('#tdRange').selectOption('spread')
  await $('#tdRatio').fill('10')
  await check('Saving',4.38)
  await $('#tdCost').fill('0.10')
  await check('Saving',3.38)
  await $('#tdCost').fill('0.55')
  await check('Saving',0)
  await $('#tdRatio').fill('20')
  await $('#tdCost').fill('0')
  assert.equal(calls.length,before)
  await $('#tdHours').selectOption('168')
  await ready()
  assert.equal(lastHistory(),history('in1.p',168,true))
  await check('Saving',61.32)
  await layout('shift')
  await reload('coarse')
  assert.equal(await $('#tdSaving').isVisible(),false)
  await reload()
  await check('Saving',61.32)
  await $('[data-td-mode=exchange]').tap()
  await ready()
  assert.equal(lastHistory(),history('in1.p',168))
  await check('Purchase',840)
  await check('Export',70)
  await check('Expense',567)
  await reload('saved')
  await check('Expense',420)
  assert.match(await $('#tdStatus').innerText(),/本人电价 V1/)
  await reload('offline')
  assert.match(await $('#tdStatus').innerText(),/失效|离线|上次/)
  await check('Expense',420)
  for (const failure of ['denied','invalid']) {
    await reload(failure)
    assert.equal(await $('#tdExpense').isVisible(),false)
    assert.ok((await $('#tdStatus').innerText()).trim())
  }
  await reload()
  await reload('held')
  await $('#tdReload:disabled').waitFor()
  mode=''
  await $('#tdPoint').selectOption('out1.p')
  await ready()
  assert.equal(lastHistory(),history('out1.p',168))
  await check('Purchase',1680)
  await pending()
  await check('Purchase',1680)
  await reload('held')
  await $('#tdReload:disabled').waitFor()
  await page.evaluate(()=>window.onHuinengBack())
  await pending()
  assert.equal(await $('#tdResult').count(),0)
  mode=''
  await $('#tariffDeskOpen').tap()
  await $('#tdPurchase').waitFor()
  await reload('expired')
  await $('#credentials').waitFor()
  assert.equal(await $('#tdResult').count(),0)
  grants=['monitor.view']
  await page.reload()
  await $('nav [data-tab=analysis]').tap()
  assert.equal(await $('#tariffDeskOpen').isVisible(),false)
  assert.deepEqual(errors,[])
  console.log('Tariff desk passed: signed power, prices, shift cost, resolution, permissions, stale responses and four layouts')
} finally { await browser.close() }
