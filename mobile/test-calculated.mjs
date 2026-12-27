// Exercise WebView assets without starting an emulator or hitting a live customer.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const assets='https://appassets.androidplatform.net/www/'
const source=new URL('www/',import.meta.url)
const origin='https://monitor.example.com'
const path='/api/calculated-points'
const fixture=JSON.parse(await readFile(new URL('example.json',source),'utf8'))
const now=Date.now()
const power=(id,name,value)=>({id:'calc-'+id.repeat(32),name,unit:'kW',value,
  sampleTime:now-500,lastReceivedAt:now-250,updatedAt:now-5000,updatedBy:'staff',source:'ingest',
  stale:false,reason:'',gatewayId:'feeder-01',formula:'[in1.p]-([out1.p]+[out2.p])',version:2,
  inputs:['in1.p','out1.p','out2.p'].map((pointId,i)=>({pointId,unit:'kW',value:[80,30,24][i],sampleTime:now-500,stale:false}))})
const first=power('a','动力与照明回路差额',26)
const second=power('b','动力损耗',0)
const missing={...power('c','缺测支路',null),stale:true,reason:'输入测点失效'}
missing.inputs[0].stale=true
const data={generatedAt:now,items:[first,second,missing],canManage:true}
const profile=item=>({generatedAt:now,item,samples:[{time:now-290000,value:16,breakBefore:false},
  {time:now-5000,value:0,breakBefore:true},{time:now-500,value:item.value,breakBefore:false}]})

async function inspect(browser,width,height) {
  const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai',
    reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const errors=[], calls=[]
  let list=[200,data], detail=[200,profile(first)], resolve
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=route.request().url()
    if (url===assets+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file=url.slice(assets.length)
    if (url.startsWith(assets) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,source))})
    errors.push('Unexpected network request '+url)
    return route.abort()
  })
  await page.exposeFunction('readStation',async req=>{
    if (req.method!=='GET' || req.origin!==origin || req.body!==null) errors.push(req.path)
    if (req.path==='/api/session') return [200,{mode:'authenticated',user:{username:'reader',name:'值班员',
      permissions:['devices.view','analysis.view','monitor.view'],siteScope:['@current-station']}}]
    if (req.path==='/api/telemetry') return [200,{...fixture.telemetry,timestamp:Date.now()}]
    if (req.path==='/api/alarms') return [200,{events:[]}]
    if (req.path===path) { calls.push(req.path); return list }
    if (req.path===path+'?id='+first.id) {
      calls.push(req.path)
      if (!detail) return new Promise(done=>{ resolve=done })
      return detail
    }
    if (req.path===path+'?id='+second.id) { calls.push(req.path); return [200,profile(second)] }
    if (req.path===path+'?id='+missing.id) return [200,{generatedAt:now,item:missing,samples:[]}]
    if (req.path.startsWith('/api/history?point=')) return [403,{}]
    errors.push('Unexpected bridge request '+req.path)
    return [404,{}]
  })
  await page.addInitScript(origin=>{
    window.HuinengNative={isDebugBuild:()=>false,clearSession(){},savedStation:()=>JSON.stringify({origin,name:'配电房'}),
      async request(raw) {
        const req=JSON.parse(raw)
        const [code,result]=await window.readStation(req)
        window.onHuinengResponse(req.id,code,result)
      }}
  },origin)
  const $=s=>page.locator(s), dialog=$('#calculated')
  const back=()=>page.evaluate(()=>window.onHuinengBack())
  const wait=()=>page.waitForFunction(()=>document.querySelector('#calculated>header button:last-child:enabled'))
  async function layout() {
    const overflow=await page.evaluate(()=>[...document.querySelectorAll('#calculated, #calculated *, #points .points-title')]
      .filter(node=>node.clientWidth && node.scrollWidth>node.clientWidth+1).map(node=>node.id || node.className || node.tagName))
    assert.deepEqual(overflow,[],width+'px '+JSON.stringify(overflow))
  }
  const search=$('.calc-list input')
  const row=name=>$('.calc-rows .row').filter({hasText:name})
  async function refresh() {
    const n=calls.length
    await $('button[aria-label="刷新虚拟测点"]').tap()
    await page.waitForFunction(()=>!document.querySelector('#calculated>header button:last-child').disabled)
    assert(calls.length>n)
  }
  try {
    await page.goto(assets+'index.html')
    await page.waitForFunction(()=>feed?.at && alarmFeed?.at)
    await page.evaluate(()=>{$('interval').value='0'; schedule()})
    await $('button[data-tab=points]').tap()
    assert.equal(calls.length,0)
    await $('#calculatedOpen').tap()
    await row(first.name).waitFor()
    await layout()
    await search.fill('照明')
    assert.equal(await $('.calc-rows .row').count(),1)
    assert.equal(await $('.calc-rows mark').textContent(),'照明')
    await search.fill('')
    await row(first.name).tap()
    const slider=$('#calculated svg[role=slider]')
    await slider.waitFor()
    assert.equal(await slider.getAttribute('aria-valuenow'),'3')
    assert.equal((await $('.duty-trace').getAttribute('d')).match(/M/g).length,2)
    assert.match(await dialog.innerText(),/26 kW/)
    await $('#calculated button[aria-label="上一个读数"]').tap()
    assert.match(await $('.duty-reading').innerText(),/^0 kW/)
    await layout()
    if (process.env.MOBILE_QA_SCREENSHOT) await page.screenshot({path:process.env.MOBILE_QA_SCREENSHOT+'-'+width+'.png'})
    if (width<760) await back()
    await row(missing.name).tap()
    await page.getByText('时段内无有效读数').waitFor()
    assert.match(await dialog.innerText(),/输入测点失效/)
    await layout()
    if (width<760) await back()
    detail=null
    await row(first.name).tap()
    await page.getByText('正在读取趋势…').waitFor()
    if (width<760) await back()
    await row(second.name).tap()
    await slider.waitFor()
    resolve([200,profile(first)])
    await page.waitForTimeout(30)
    assert.match(await $('.calc-current').innerText(),/动力损耗/)
    assert.equal(await $('.duty-reading strong').innerText(),'0 kW')
    list=[0,{}]
    await refresh()
    assert.match(await dialog.innerText(),/缓存于/)
    assert.match(await $('.calc-current').innerText(),/现场采集 · feeder-01/)
    assert.match(await $('.calc-current').innerText(),/最近收帧 20/)
    assert.match(await $('.calc-current').innerText(),/已失效/)
    await layout()
    list=[403,{}]
    await refresh()
    assert.doesNotMatch(await dialog.innerText(),/动力损耗|feeder-01/)
    assert.match(await dialog.innerText(),/无虚拟测点权限/)
    list=[404,{}]
    await refresh()
    assert.match(await dialog.innerText(),/本站未提供虚拟测点/)
    list=[200,{...data,items:[]}]
    await refresh()
    assert.match(await dialog.innerText(),/本站暂无虚拟测点/)
    list=[200,{...data,canHistory:false}]
    calls.length=0
    await refresh()
    await row(first.name).tap()
    assert.match(await dialog.innerText(),/本站未开放趋势或无分析权限/)
    assert.deepEqual(calls,[path])
    if (width<760) await back()
    list=[200,data]
    await page.evaluate(()=>{ session.user.permissions=['devices.view']; render() })
    calls.length=0
    await refresh()
    await row(first.name).tap()
    assert.match(await dialog.innerText(),/趋势需要分析查看权限/)
    assert.deepEqual(calls,[path])
    await page.evaluate(()=>{ session.user.permissions=['analysis.view']; render() })
    assert.equal(await dialog.count(),0)
    assert.equal(await $('#calculatedOpen').isVisible(),false)
    await page.evaluate(()=>{ session.user.permissions=['devices.view','analysis.view']; render() })
    detail=[403,{}]
    await $('#calculatedOpen').tap()
    await wait()
    if (width<760) await row(first.name).tap()
    await page.getByText('访问权限已变更，请刷新').last().waitFor()
    assert.doesNotMatch(await dialog.innerText(),/动力损耗|feeder-01/)
    await page.evaluate(()=>clear())
    assert.equal(await dialog.count(),0)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  for (const [width,height] of [[320,568],[390,844],[800,1100],[1158,772]]) await inspect(browser,width,height)
  console.log('Calculated points: query, gaps, failed refresh, role changes, stale requests, old servers and responsive layout passed')
} finally {
  await browser.close()
}
