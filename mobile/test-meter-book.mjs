// Run node mobile/build-energy.mjs first. All writes go to this isolated WebView fixture.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const assets = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://meter.example.com'
const core = fileURLToPath(new URL('../.qa/android-tools/energy-core.js',import.meta.url))
const {telemetry} = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const at = Date.parse('2026-10-20T00:00:00+08:00'), minute=60000, day=1440*minute
const points = telemetry.points.filter(p=>['in1.p','out1.p'].includes(p.id)).map(p=>({...p,time:at}))

const book={siteId:'@current-station',version:1,revision:3,bills:[],
  meters:[{id:'E-1',code:'E-1',medium:'electricity',name:'配电总表',serial:'A-110',role:'supply',multiplier:2000,dailyLimit:150},
    {id:'W-1',code:'W-1',medium:'water',name:'进水总表',serial:'W-09',role:'supply',multiplier:1000,dailyLimit:50}],
  readings:[{meterId:'E-1',at:at-day,bottom:100000,note:'上次抄表',flagged:false,actorName:'甲'}]}
let grants=['analysis.view','analysis.readings'], scans=0, mode='', posts=[]
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
  reducedMotion:'reduce',timezoneId:'America/Los_Angeles',serviceWorkers:'block'})
const errors=[], calls=[]
const $=selector=>page.locator(selector)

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
await page.exposeFunction('readMeter',req=>{
  const {path}=req
  if (req.origin!==origin) errors.push(path)
  if (path==='/api/session') return [200,{mode:'authenticated',user:{id:'reader',username:'reader',
    permissions:grants,siteScope:['@current-station']}}]
  if (path==='/api/telemetry') return [200,{...telemetry,timestamp:at,points,
    delivery:{...telemetry.delivery,sentAt:at,lastReceivedAt:at,staleMs:180000}}]
  if (path==='/api/alarms') return [200,{events:[]}]

  if (path==='/api/metering/readings' && req.method==='POST') {
    const p=req.body
    posts.push(p)
    if (mode==='conflict') {book.revision++;return [409,{}]}
    if (mode==='deny') return [403,{}]
    if (p.revision!==book.revision || p.siteId!==book.siteId) return [400,{}]
    book.revision++
    const {confirmed,siteId,revision,...row}=p
    book.readings.push({...row,actorName:'乙',flagged:confirmed})
    if (mode==='lost') return [0,{}]
    return [201,{meterId:p.meterId,revision:book.revision}]
  }
  if (req.method!=='GET') errors.push(path)
  if (path.startsWith('/api/history?')) return [403,{}]
  if (path==='/api/metering') {
    calls.push(path)
    if (mode==='lost' || mode==='offline') return [0,{}]
    if (mode==='expired') return [401,{}]
    return [200,book]
  }
  errors.push(path)
  return [404,{}]
})
await page.exposeFunction('scanStarted',()=>scans++)
await page.addInitScript(origin=>{
  window.HuinengNative={savedStation:()=>JSON.stringify({origin,name:'配电站'}),clearSession(){},
    scanSite:()=>window.scanStarted(),
    async request(raw) {
      const req=JSON.parse(raw), [status,data]=await window.readMeter(req)
      window.onHuinengResponse(req.id,status,data)
    }}
},origin)
const pick=page.getByLabel('在用表计')
const tap=name=>page.getByRole('button',{name,exact:true}).tap()
const fill=(name,text)=>$('.mb-edit [name='+name+']').fill(text)
const show=async()=>{
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  await $('#meterBookOpen').tap()
  await $('.mb-card').waitFor()
}
const scan=async raw=>{
  await tap('扫码')
  await page.evaluate(code=>window.onHuinengScan(code,''),raw)
}
const notice=text=>$('.mb-notice').filter({hasText:text}).waitFor()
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
      await page.screenshot({path:process.env.HUINENG_TEST_SCREENSHOTS+'/meter-'+name+'-'+width+'.png'})
    }
  }
}

try {
  await show()
  assert.equal(await pick.inputValue(),'E-1')
  await scan('W-09')
  assert.equal(await pick.inputValue(),'W-1')
  await scan(JSON.stringify({type:'huineng-meter',version:1,origin:origin+'/wrong',serial:'A-110'}))
  await notice('未匹配')
  assert.equal(await pick.inputValue(),'W-1')
  await scan(JSON.stringify({type:'huineng-meter',version:1,origin,serial:'A-110'}))
  assert.equal(await pick.inputValue(),'E-1')
  assert.equal(scans,3)
  await tap('登记换表')
  await fill('closing','120.375')
  await fill('bottom','10.002')
  await fill('serial','A-110')
  await fill('multiplier','2.005')
  await fill('note','现场换表')
  await tap('核对记录')
  assert.match(await $('.mb-edit [role=alert]').innerText(),/新表编号/)
  await fill('serial','A-210')
  await layout('replace')
  await tap('核对记录')
  assert.match(await $('.mb-edit').innerText(),/40.75 kWh/)
  assert.equal(posts.length,0)
  await tap('确认提交')
  await notice('站点记录已核对')
  assert.deepEqual(posts[0],{siteId:book.siteId,revision:3,meterId:'E-1',at,bottom:10002,note:'现场换表',confirmed:false,
    replacement:{closing:120375,serial:'A-210',multiplier:2005}})
  assert.match(await $('.mb-card').textContent(),/A-210/)
  await scan('A-110')
  await notice('未匹配')
  await page.clock.setFixedTime(at+day)
  await tap('录入抄表')
  await fill('bottom','9')
  await tap('核对记录')
  assert.match(await $('.mb-edit [role=alert]').innerText(),/倒退/)
  await fill('bottom','110.002')
  await tap('核对记录')
  assert.match(await $('.mb-edit [role=alert]').innerText(),/超限/)
  await fill('note','已核对现场表底')
  await tap('核对记录')
  await layout('review')
  mode='conflict'
  await tap('确认超限提交')
  await notice('版本已更新')
  assert.equal(posts.length,2)
  assert.equal(await $('.mb-edit [name=bottom]').inputValue(),'110.002')
  await tap('核对记录')
  mode='lost'
  await tap('确认超限提交')
  await notice('提交结果待核对')
  assert.equal(posts.length,3)
  assert.equal(posts[2].confirmed,true)
  assert.equal(posts[2].revision,5)
  mode=''
  await tap('刷新台账')
  await notice('站点记录已核对')
  assert.equal(posts.length,3)
  assert.match(await $('.mb-history').textContent(),/200.5 kWh/)
  await tap('录入抄表')
  await fill('bottom','112')
  await tap('核对记录')
  assert.match(await $('.mb-edit [role=alert]').innerText(),/已有记录/)
  await tap('取消')
  mode='offline'
  await tap('刷新台账')
  await notice('失效')
  assert.equal(await page.getByRole('button',{name:'录入抄表'}).isDisabled(),true)
  mode=''
  grants=['analysis.view']
  await show()
  assert.equal(await page.getByRole('button',{name:'录入抄表'}).count(),0)
  mode='expired'
  await tap('刷新台账')
  await $('#credentials').waitFor()
  assert.equal(await $('.mb-card').count(),0)
  assert.deepEqual(errors,[])
  console.log('Meter ledger passed: scan scope, replacement, review, conflict, lost receipt, permissions and four layouts')
} finally { await browser.close() }
