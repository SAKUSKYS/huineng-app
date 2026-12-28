// Run node mobile/build-energy.mjs first. Exercise the package and bridge with
// private annual records, synthetic invoice values and no external requests.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const assets = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://book.example.com'
const core = fileURLToPath(new URL('../.qa/android-tools/energy-core.js',import.meta.url))
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const at = Date.parse('2027-01-01T08:00:00+08:00')
const bill = {
  mode:'contract', capacity:'200', capacityPrice:'19.8', peak:'110', demandPrice:'30',
  contract:'100', allowance:'5', multiplier:'2', loss:'0.005', transmission:'0.11',
  system:'0.028', fund:'0.015', adjustBase:'5000', adjustPercent:'-0.50', other:'-12.12', invoice:'5251.40',
  bands:Array.from({length:6},(_,i)=>({kwh:i===1?'1000':i===3?'2000':'',price:i===1?'1.03451':i===3?'0.240005':''})),
}
const record = (date,fields={})=>({date,revision:2,value:{...bill,...fields}})
const account = values=>({siteId:'@current-station',revision:0,value:values})
const sheets = account([record('2026-01',{invoice:''}),record('2026-07',{capacityPrice:'',invoice:'5251.41'}),
  record('2026-08',{invoice:'5251.39'}),record('2026-09')])
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  reducedMotion:'reduce',timezoneId:'America/Los_Angeles',serviceWorkers:'block'})
const errors=[], calls=[]
const $=selector=>page.locator(selector)
const title=$('.bb-detail .bb-caption h3'), summary=$('.bb-annual strong'), amounts=$('.bb-amounts strong')
let reply=[200,sheets], pending, grants=['analysis.view']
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
await page.exposeFunction('readBook',req=>{
  if (req.method!=='GET' || req.origin!==origin || req.body!==null) errors.push(req.path)
  if (req.path==='/api/session') return [200,{mode:'authenticated',user:{id:'reader',username:'reader',
    permissions:grants,siteScope:['@current-station']}}]
  if (req.path==='/api/telemetry') return [200,{...telemetry,timestamp:at}]
  if (req.path==='/api/alarms') return [200,{events:[]}]
  if (req.path.startsWith('/api/history?')) return [403,{}]
  if (/^\/api\/analysis\/electricity-year\?point=(in1|out1)\.p&year=202[56]$/.test(req.path)) {
    calls.push(req.path)
    if (reply) return reply
    return new Promise(resolve=>{pending=async()=>{
      resolve([200,sheets])
      await page.waitForFunction(id=>window.bookReplies.includes(id),req.id)
    }})
  }
  errors.push('Unexpected request '+req.path)
  return [404,{}]
})
await page.addInitScript(origin=>{
  window.bookReplies=[]
  window.HuinengNative={savedStation:()=>JSON.stringify({origin,name:'配电站'}),clearSession(){},
    async request(raw) {
      const req=JSON.parse(raw), [status,data]=await window.readBook(req)
      window.onHuinengResponse(req.id,status,data)
      window.bookReplies.push(req.id)
    }}
},origin)
const ready = ()=>$('.bb-refresh:enabled').waitFor()
async function refresh(result) {
  reply=result
  await $('.bb-refresh').tap()
  if (result && result[0]!==401) await ready()
}
async function layout(width,height) {
  await page.setViewportSize({width,height})
  await $('.bb-choices').evaluate((node,open)=>node.open=open,width>=760)
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  const clipped=await $('#workbenchBody, #workbenchBody *').evaluateAll(nodes=>nodes.filter(n=>
    n.tagName!=='SELECT' && n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.className || n.id || n.tagName))
  assert.deepEqual(clipped,[],width+'px '+JSON.stringify(clipped))
  if (process.env.HUINENG_TEST_SCREENSHOTS) {
    await mkdir(process.env.HUINENG_TEST_SCREENSHOTS,{recursive:true})
    await $('#workbenchBody').evaluate(n=>n.scrollTop=0)
    await page.screenshot({path:process.env.HUINENG_TEST_SCREENSHOTS+'/bill-book-'+width+'.png'})
  }
}
try {
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  assert.equal(calls.length,0)
  await $('#billBookOpen').tap()
  await title.waitFor()
  assert.deepEqual(calls,['/api/analysis/electricity-year?point=in1.p&year=2026'])
  assert.deepEqual(await summary.allTextContents(),['21,005.60','12,000.000','1.7505','0.02'])
  assert.equal(await $('.bb-month:enabled').count(),4)
  assert.match(await title.textContent(),/2026-09/)
  assert.deepEqual(await amounts.allTextContents(),['5,251.40','5,251.40','0.00'])
  assert.match(await $('.bb-lines').last().textContent(),/超限费用.*300\.00/)
  await $('.bb-change summary').tap()
  assert.match(await $('.bb-change').textContent(),/分时单价0\.00/)
  await $('.bb-choices summary').tap()
  assert.match(await $('.bb-choices').textContent(),/可比 3 \/ 4 月/)
  assert.match(await $('.bb-choices').textContent(),/9,900\.00/)
  await $('.bb-diff').tap()
  assert.equal(await $('.bb-month:enabled').count(),2)
  assert.equal(await $('.bb-month:visible').count(),2)
  assert.match(await title.textContent(),/2026-08/)
  assert.equal(await amounts.last().textContent(),'+0.01')
  await $('.bb-month').nth(6).tap()
  assert.equal(await amounts.last().textContent(),'-0.01')
  await $('.bb-diff').tap()
  await $('.bb-month').first().tap()
  assert.deepEqual(await amounts.allTextContents(),['5,251.40','—','—'])
  assert.equal(calls.length,1)
  await $('.bb-month').nth(8).tap()
  for (const [w,h] of [[390,844],[320,660],[800,1130],[1219,764]]) await layout(w,h)
  await page.evaluate(()=>window.billBook.update({stationOnline:false}))
  assert.match(await $('.bb-status').textContent(),/站点离线.*失效.*接收/)
  await refresh([200,sheets])
  assert.doesNotMatch(await $('.bb-status').textContent(),/失效/)
  await refresh([0,{}])
  assert.match(await $('.bb-status').textContent(),/失效.*接收/)
  assert.equal(await title.count(),1)
  for (const failure of [[403,{}],[404,{}],[200,{...sheets,siteId:'elsewhere'}],[200,account([record('2025-07')])],
    [200,account([record('2026-04',{contract:''})])],[200,account([record('2026-03'),record('2026-03')])]]) {
    await refresh(failure)
    assert.equal(await title.count(),0)
    assert.equal(await summary.count(),0)
    assert.equal(await $('.bb-status.bb-warn').count(),1)
  }
  await refresh([200,account([record('2026-10',{mode:'none',other:'0',invoice:'',adjustPercent:'',adjustBase:'',
    bands:bill.bands.map((_,i)=>({kwh:i===5?'0':'',price:i===5?'0':''}))})])])
  assert.deepEqual(await summary.allTextContents(),['0.00','0.000','—','—'])
  await refresh(null)
  await page.waitForFunction(()=>document.querySelector('.bb-refresh').disabled)
  reply=[200,account([])]
  await page.getByLabel('电费回路').selectOption('out1.p')
  await ready()
  assert.match(calls.at(-1),/point=out1\.p&year=2026$/)
  await pending()
  assert.match(await $('.bb-output').textContent(),/本年度暂无/)
  await page.getByLabel('电费年度').selectOption('2025')
  await ready()
  assert.match(calls.at(-1),/point=out1\.p&year=2025$/)
  await refresh(null)
  await page.waitForFunction(()=>document.querySelector('.bb-refresh').disabled)
  await page.evaluate(()=>window.onHuinengBack())
  await pending()
  assert.equal(await $('.bb-output').count(),0)
  reply=[200,sheets]
  await $('#billBookOpen').tap()
  await title.waitFor()
  await refresh([401,{}])
  await $('#credentials').waitFor()
  assert.equal(await $('.bb-output').count(),0)
  grants=['monitor.view']
  await page.reload()
  await $('nav [data-tab=analysis]').tap()
  assert.equal(await $('#billBookOpen').isVisible(),false)
  assert.deepEqual(errors,[])
  console.log('Electricity book passed: worksheet totals, reconciliation, month details, filters, scope, races and four layouts')
} finally { await browser.close() }
