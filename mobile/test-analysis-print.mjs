// Run mobile/build-energy.mjs first. Only local WebView assets and synthetic data.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const assets=new URL('www/',import.meta.url)
const base='https://appassets.androidplatform.net/www/'
const origin='https://private.example.com'
const core=fileURLToPath(new URL('../.qa/android-tools/energy-core.js',import.meta.url))
const {telemetry}=JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const at=Date.parse('2026-10-20T00:00:00+08:00')
const points=telemetry.points.filter(p=>p.id==='in1.p').map(p=>({...p,time:at}))
const bill={
  mode:'contract',capacity:'200',capacityPrice:'19.8',peak:'110',demandPrice:'30',
  contract:'100',allowance:'5',multiplier:'2',loss:'0.005',transmission:'0.11',
  system:'0.028',fund:'0.015',adjustBase:'5000',adjustPercent:'-0.50',other:'-12.12',invoice:'5251.40',
  bands:Array.from({length:6},(_,i)=>({kwh:i===1?'1000':i===3?'2000':'',price:i===1?'1.03451':i===3?'0.240005':''})),
}
const sheets=Array.from({length:11},(_,i)=>({date:'2026-'+String(i+1).padStart(2,'0'),revision:i+1,
  value:{...bill,invoice:i===2?'5251.39':i===0?'':bill.invoice}}))
const record=value=>({siteId:'@current-station',revision:8,value})
function profile(hours,empty) {
  const samples=[]
  for (let day=hours/24;day>0;day--) {
    for (const [start,kw] of [[0,10],[7,20],[10,30],[13,-5]]) {
      for (let m=0;m<=120;m+=5) samples.push({time:at-day*86400000+(start*60+m)*60000,
        backfilled:m===5,value:empty?null:kw})
    }
  }
  samples.push({time:at,value:null})
  return {point:'in1.p',unit:'kW',source:'simulation',stepMs:300000,gatewayId:telemetry.delivery.gatewayId,samples}
}
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page=await browser.newPage({viewport:{width:320,height:710},isMobile:true,hasTouch:true,
  reducedMotion:'reduce',timezoneId:'America/Los_Angeles',serviceWorkers:'block'})
const errors=[]
const $=selector=>page.locator(selector)
const actions=$('.ap-export')
let mode=''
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
await page.exposeFunction('readAnalysis',req=>{
  if (req.method!=='GET' || req.origin!==origin || req.body!==null) errors.push(req.path)
  if (req.path==='/api/session') return [200,{mode:'authenticated',user:{id:'private-user',username:'private-user',
    permissions:['analysis.view'],siteScope:['@current-station']}}]
  if (req.path==='/api/telemetry') return [200,{...telemetry,timestamp:at,points,
    delivery:{...telemetry.delivery,sentAt:at,lastReceivedAt:at,staleMs:180000}}]
  if (req.path==='/api/alarms') return [200,{events:[]}]
  if (req.path==='/api/history?point=in1.p&hours=1') return [403,{}]
  if (req.path==='/api/analysis/electricity-year?point=in1.p&year=2026') return [200,record(mode==='empty'?[]:sheets)]
  if (req.path==='/api/analysis/tariffs') return [200,record(null)]
  if (/^\/api\/history\?point=in1\.p&hours=(24|168(?:&resolution=5m)?)$/.test(req.path))
    return mode==='offline'?[0,{}]:[200,profile(Number(new URL(req.path,origin).searchParams.get('hours')),mode==='empty')]
  errors.push(req.path)
  return [404,{}]
})
await page.addInitScript(origin=>{
  window.HuinengTools={printAnalysis(kind){window.job=kind},printReport(){throw Error('wrong job')}}
  window.HuinengNative={savedStation:()=>JSON.stringify({origin,name:'测试站'}),clearSession(){},
    async request(raw) {
      const req=JSON.parse(raw),[status,data]=await window.readAnalysis(req)
      window.onHuinengResponse(req.id,status,data)
    }}
},origin)
async function pdf(kind,pattern,multi=false) {
  const trigger=actions.nth(kind==='year'?1:0)
  assert.ok((await trigger.boundingBox()).height>=44)
  await trigger.tap()
  assert.equal(await page.evaluate(()=>window.job),kind)
  await page.emulateMedia({media:'print'})
  assert.equal(await $('#workbench').isVisible(),false)
  assert.equal(await $('#monitor').isVisible(),false)
  const paper=$('#analysisPrint')
  const text=await paper.innerText()
  assert.match(text,pattern)
  assert.ok(text.includes(telemetry.site.name))
  assert.match(text,/in1\.p[\s\S]*V8[\s\S]*北京时间/)
  assert.doesNotMatch(text,/private-user|private\.example|@current-station/)
  assert.equal(await paper.locator('input,button,select').count(),0)
  const bytes=await page.pdf({format:'A4',preferCSSPageSize:true})
  assert.equal(bytes.subarray(0,4).toString(),'%PDF')
  const pages=bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length || 0
  assert.ok(pages>=(multi?2:1),kind+' pages '+pages)
  await page.emulateMedia({media:'screen'})
  assert.equal(await paper.count(),0)
  console.log(kind,pages,'A4 pages')
}
try {
  await page.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  await $('#billBookOpen').tap()
  await $('.bb-diff').tap()
  await actions.first().tap()
  await page.evaluate(()=>window.analysisPrint.printFailed())
  assert.equal(await $('#analysisPrint').count(),0)
  assert.match(await $('.ap-error').innerText(),/重试/)
  await pdf('month',/2026-03 月度[\s\S]*\+0\.01[\s\S]*超限费用[\s\S]*2026-02 V2/)
  await pdf('year',/已录 11[\s\S]*12月\s*未录[\s\S]*基本费比选/)
  await page.evaluate(()=>window.billBook.update({stationOnline:false}))
  assert.equal(await $('.ap-export:enabled').count(),0)
  mode='empty'
  await $('.bb-refresh').tap()
  await $('.bb-output .empty').waitFor()
  assert.equal(await $('.ap-export:enabled').count(),0)
  await $('#workbenchBack').tap()
  mode=''
  await page.setViewportSize({width:1219,height:764})
  await $('#tariffDeskOpen').tap()
  await $('#tdPurchase').waitFor()
  await $('#tdHours').selectOption('168')
  await $('#tdReload:enabled').waitFor()
  await $('#tdSale').fill('1.234567891')
  assert.equal(await actions.isDisabled(),true)
  await $('#tdSale').fill('0.30')
  await pdf('exchange',/含补传[\s\S]*缺测[\s\S]*840\.00[\s\S]*546\.00[\s\S]*2026-10-19/,true)
  await $('[data-td-mode=shift]').tap()
  await $('#tdSaving').waitFor()
  await $('#tdRatio').fill('101')
  assert.equal(await actions.isDisabled(),true)
  await $('#tdRatio').fill('20')
  await pdf('shift',/缺测[\s\S]*20%[\s\S]*61\.32[\s\S]*配对明细/,true)
  for (mode of ['offline','empty']) {
    await $('#tdReload').tap()
    await $('#tdReload:enabled').waitFor()
    assert.equal(await actions.isDisabled(),true)
  }
  assert.deepEqual(errors,[])
} finally { await browser.close() }
