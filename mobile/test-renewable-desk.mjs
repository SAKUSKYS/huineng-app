// WebView with an isolated station bridge. No writes and no device connection.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'

const assets = new URL('www/',import.meta.url)
const output = new URL('../.qa/android-ui/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const host = 'https://station.example.com'

const live=process.argv.includes('--live')
const errors=[]
const start=Date.parse('2026-12-12T08:00:00+08:00'), step=300000
const timestamp=start+step*3
function sampleStation(pv) {
  const devices=pv?['pv1','pv2']:['ess1']
  const units=pv?{p:'kW',irr:'W/m²',pdc:'kW'}:{p:'kW',soc:'%',soh:'%',tmin:'℃',tmax:'℃',vmin:'V',vmax:'V'}
  return {site:{name:'测试站',bindings:devices.map(deviceId=>({deviceId,dcKwp:100}))},timestamp,
    delivery:{mode:'simulation',connected:true,sentAt:timestamp,lastReceivedAt:timestamp,staleMs:180000},
    points:devices.flatMap(device=>Object.entries(units).map(([k,unit])=>({id:device+'.'+k,device,unit,
      name:k,quality:'good',time:timestamp,value:1})))}
}
function history(station,id,mode) {
  const {unit}=station.points.find(p=>p.id===id)
  const [d,k]=id.split('.')
  const values={p:d==='pv1'?80:d==='pv2'?60:-60,irr:1000,pdc:90,soc:50,soh:98,tmin:19,tmax:28,vmin:3.3,vmax:3.35}
  return {point:id,unit,source:'simulation',transport:'push',stepMs:step,
    samples:mode==='empty'?[]:[0,1,2,3].map(i=>({time:start+i*step,
      value:k==='p' && d==='ess1' && i>0?30:values[k],backfilled:i===1,
      breakBefore:i===2 && (d==='pv2'||mode==='break')}))}
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
async function run(pv) {
let mode='normal'
const api='http://127.0.0.1:'+(pv?18751:18761)
const telemetry=live?await (await fetch(api+'/api/telemetry')).json():sampleStation(pv)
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
await page.exposeFunction('mockStation',async ({path,method,origin})=>{
  if (method!=='GET' || host!==origin) errors.push('Unexpected request '+method+' '+path)
  if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'viewer',administrator:true,
    permissions:['analysis.view','monitor.view','devices.view']}}]
  if (path==='/api/alarms') return [200,{events:[]}]

  if (path==='/api/telemetry') return [200,telemetry]
  if (path.includes('resolution=5m')) {
    const id=new URL(path,host).searchParams.get('point')
    if (!telemetry.points.some(p=>p.id===id) || path!=='/api/history?point='+id+'&hours=168&resolution=5m') {
      errors.push(path)
      return [404,{}]
    }
    if (mode==='denied') return [403,{}]
    if (mode==='offline') return [0,{}]
    if (live) return [200,await (await fetch(api+path)).json()]
    return [200,history(telemetry,id,mode)]
  }
  return [404,{}]
})
await page.addInitScript(({origin,name})=>{
  window.HuinengNative={
    savedStation:()=>JSON.stringify({origin,name}),
    clearSession(){},
    async request(raw) {
      const query = JSON.parse(raw)
      const [status,data] = await window.mockStation(query)
      window.onHuinengResponse(query.id,status,data)
    }
  }
},{origin:host,name:telemetry.site?.name || (pv?'光伏站':'储能站')})

const $ = selector=>page.locator(selector)

const refresh=async scenario=>{
  mode=scenario
  await $('.rd-tools .link').tap()
  await $('.rd-tools .link:enabled').waitFor()
}
await page.goto(base+'index.html')
await $('nav [data-tab=analysis]').tap()
await $('#renewableDeskOpen').tap()
await $('.rd-item').first().waitFor()
const stats=()=>$('.rd-overview b').allTextContents()
console.log(pv?'PV':'ESS',await $('.rd-overview').innerText(),await $('.rd-info').innerText())
assert.equal(await $('.rd-info .warn').count(),0)
assert.ok((await stats()).every(x=>x!=='—'))
if (!live) {
  assert.deepEqual(await stats(),pv?['20','0.2','80','88.9']:['5','5','50','50'])
  if (pv) assert.match(await $('.rd-peer').nth(1).innerText(),/13.3/)
  else assert.match(await $('.rd-aside').innerText(),/最大压差/)
  assert.match(await $('.rd-overview').innerText(),/含补传/)
}
await $('.rd-limit input').fill(pv?'90':'5')
await $('.rd-limit button').tap()
for (const [width,height] of [[320,640],[390,844],[840,650],[1200,800]]) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>{document.querySelector('#workbenchBody').scrollTop=0})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  if (process.argv.includes('--capture')) {
    await mkdir(output,{recursive:true})
    await page.screenshot({path:fileURLToPath(new URL('renewable-'+(pv?'pv':'ess')+'-'+width+'.png',output))})
  }
  assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
    '#workbenchBody,.rd-panel,.rd-grid,.rd-stats,.rd-item,.rd-tools,.rd-plot,.rd-peer'))
    .filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
}
await $('.rd-bar').nth(1).tap()
assert.equal(await $('.rd-item').nth(4).getAttribute('aria-pressed'),'true')
await $('.rd-table button.link').first().tap()
assert.equal(await $('.rd-item').first().getAttribute('data-index'),'11')
await $('.rd-tab').last().tap()
assert.equal(await $('.rd-bar').count(),7)
await $('.rd-item').nth(1).tap()
assert.equal(await $('.rd-bar').nth(5).getAttribute('aria-pressed'),'true')
if (pv) await $('button.rd-peer').last().tap()
if (!live) {
  await refresh('offline')
  assert.match(await $('.rd-info').innerText(),/失效/)
  await refresh('empty')
  assert.equal((await stats())[0],'—')
  await refresh('denied')
  assert.equal(await $('.rd-overview').count(),0)
}
await page.close()
}
try {
  await run(true)
  await run(false)
  assert.deepEqual(errors,[])
} finally {
  if(errors.length) console.error(errors)
  await browser.close()
}
