// Test the local parent summary without ever contacting a substation.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile,mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const assets=new URL('www/',import.meta.url)
const base='https://appassets.androidplatform.net/www/'
const origin='http://127.0.0.1:18731'
const {telemetry}=JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const timestamp=Date.parse('2026-12-27T14:10:00+08:00')
const step=900000
function site(id,name,profile,kw,state='online') {
  const trend=Array.from({length:672},(_,i)=>({time:timestamp-600000-(671-i)*step,powerKw:
      profile==='storage'&&i%2?-kw:kw}))
  return {id,name,profile,trend,status:state,updatedAt:timestamp-2000}
}
const sites=[site('a','东区配电房','distribution',40),site('b','西区配电房','distribution',400),
  site('c','厂区光伏','solar',30),site('d','储能站','storage',20),site('e','备用子站','distribution',60,'protected')]
sites[1].trend[630].powerKw=null
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER||'msedge'})
const p=await browser.newPage({viewport:{width:1219,height:810},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
const errors=[]
let admin=true, state='ok', calls=0
p.setDefaultTimeout(5000)
p.on('pageerror',e=>errors.push(e.message))
await p.route('**/*',r=>{
  const url=r.request().url(),name=url.slice(base.length)
  if(!url.startsWith(base)||!/^[a-z0-9-]+\.[a-z0-9]+$/.test(name))return r.abort()
  if(name==='tablet-twin.js')return r.fulfill({contentType:'text/javascript',body:''})
  return r.fulfill({path:fileURLToPath(name==='energy-core.js'?
    new URL('../.qa/android-tools/energy-core.js',import.meta.url):new URL(name,assets))})
})
await p.exposeFunction('respond',req=>{
  if(req.origin!==origin||req.method!=='GET'||req.body) errors.push('unexpected request')
  if(req.path==='/api/session')return [200,{mode:'authenticated',user:{username:'operator',administrator:admin,
    siteScope:'all',permissions:['monitor.view','analysis.view','devices.view']}}]
  if(req.path==='/api/telemetry')return [200,{...telemetry,timestamp}]
  if(req.path==='/api/project-directory') {
    if (!admin) errors.push('directory requested without permission')
    return [200,{sites:sites.map(({id})=>({id}))}]
  }
  if(req.path==='/api/enterprise-operations'){
    calls++
    if(state==='offline')return [0,{}]
    if(state==='denied')return [403,{}]
    if(state==='expired')return [401,{}]
    return [200,{timestamp,sites:state==='bad'?[sites[0],sites[0]]:sites}]
  }
  if(req.path==='/api/alarms')return [200,{events:[]}]
  return [404,{}]
})
await p.addInitScript(origin=>window.HuinengNative={savedStation:()=>JSON.stringify({name:'综合能源站',origin}),
  clearSession(){},isDebugBuild:()=>true,async request(raw){
    const req=JSON.parse(raw),[status,data]=await window.respond(req)
    window.onHuinengResponse(req.id,status,data)
  }},origin)
const $=s=>p.locator(s)
const press=text=>$('.fd-filters').getByText(text,{exact:true}).click()
const metric=()=>$('.fd-metrics strong').first().textContent()
async function refresh(value){
  state=value
  await $('.fd-tools button').tap()
  if(value!=='expired')await $('.fd-tools button:enabled').waitFor()
}
try{
  await p.goto(base+'index.html')
  await $('nav [data-tab=analysis]').tap()
  await $('#fleetDeskOpen').tap()
  await $('.fd-metrics').waitFor()
  assert.match(await $('.fd-site').first().innerText(),/东区配电房/)
  assert.match(await $('.fd-site').first().innerText(),/第 1 名/)
  assert.match(await $('.fd-site').nth(1).innerText(),/未排名/)
  assert.equal(await metric(),'6,320')
  await $('.fd-site').last().tap()
  assert.match(await $('.fd-detail').innerText(),/未开放数据/)
  assert.equal(await $('.fd-plot').count(),0)
  await press('光伏发电')
  assert.equal(await metric(),'4,740')
  await $('.fd-tools select').first().selectOption('0')
  await press('储能充电')
  assert.equal(await metric(),'240')
  await press('储能放电')
  assert.equal(await metric(),'240')
  await $('.fd-plan summary').click()
  for (const f of await $('.fd-editor [data-key=discharge]').all())await f.fill('2')
  await $('.fd-plan button').last().click()
  assert.equal(await $('.fd-metric strong').nth(1).textContent(),'480')
  await $('.fd-tools select').last().selectOption('12')
  assert.equal(await metric(),'120')
  for (const width of [1219,840,390,320]) {
    await p.setViewportSize({width,height:810})
    await p.waitForTimeout(230)
    const overflow=await $('.fd-workspace,.fd-workspace *').evaluateAll(nodes=>nodes.filter(n=>n.clientWidth>0 &&
      !['INPUT','SELECT'].includes(n.tagName) && n.scrollWidth>n.clientWidth+1).map(n=>n.className))
    assert.deepEqual(overflow,[],width+'px '+overflow.join())
    if(process.argv.includes('--capture')){
      const dir=new URL('../.qa/android-ui/',import.meta.url)
      await mkdir(dir,{recursive:true})
      await p.screenshot({path:fileURLToPath(new URL('fleet-'+width+'.png',dir))})
    }
  }
  assert.equal(calls,1)
  await refresh('offline')
  assert.match(await $('.fd-workspace').innerText(),/已失效/)
  assert.equal(await metric(),'120')
  for (const state of ['bad','denied']){
    await refresh(state)
    assert.equal(await $('.fd-site').count(),0)
  }
  await refresh('expired')
  await $('#credentials').waitFor()
  admin=false
  await p.reload()
  await $('nav [data-tab=analysis]').tap()
  assert.equal(await $('#fleetDeskOpen').isVisible(),false)
  assert.deepEqual(errors,[])
  console.log('Multi-site: permission, ranking, daily power, tariff override, charge/discharge separation, missing data, four layouts passed.')
}finally{
  if(errors.length)console.log(errors)
  await browser.close()
}
