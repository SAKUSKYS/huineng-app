// Browser-only regression. No requests leave the local app asset and native bridge mocks.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const origin = 'https://monitor.example.com'
const web = new URL('www/',import.meta.url)
const {telemetry} = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const at = Date.UTC(2026,9,9,4)
const minute = 60000
const time = ago=>at-ago*minute
const frame = (ago,p,extra={})=>({timestamp:time(ago),solarKw:4,loadKw:20,batteryKw:p,gridKw:16-p,soc:68,...extra})
const samples = [frame(120,80),frame(75,80),frame(60,8,{breakBefore:true}),frame(45,25),
  frame(30,-4,{gapBefore:true,backfilled:true,soc:60}),frame(15,8),frame(0,2)]
const path24 = '/api/energy-history?hours=24'
const path168 = '/api/energy-history?hours=168'

async function exercise(browser,width,height,devices) {
  const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  const errors = [], queries = []
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url = route.request().url()
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected request '+url)
    return route.abort()
  })
  const inverter = telemetry.points.find(r=>r.id==='in1.p')
  const points = devices ? [1,2].map(i=>({...inverter,id:'pv'+i+'.p',device:'逆变器 '+i,gatewayId:'pv-'+i})) : telemetry.points
  let mode = '', release
  await page.exposeFunction('dispatchStation',({origin:site,method,path})=>{
    if (site!==origin || method!=='GET') errors.push('Unexpected '+method+' '+path)
    if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'operator',permissions:['analysis.view']}}]
    if (path==='/api/telemetry') return [200,{...telemetry,timestamp:at,points}]
    if (path==='/api/alarms') return [200,{events:[]}]
    if (path===path24 || path===path168) {
      queries.push(path)
      if (devices) return [404,{error:'多网关站请按设备功率测点查询历史。'}]
      if (mode==='delay') return new Promise(resolve=>{ release = ()=>resolve([200,{samples}]) })
      if (mode==='offline') return [0,{}]
      if (mode==='denied') return [403,{}]
      return [200,{samples:mode==='empty'?[]:samples,source:'ingest'}]
    }
    if (path.startsWith('/api/history?')) {
      const params = new URL(path,origin).searchParams
      const point = params.get('point')
      const hours = Number(params.get('hours'))
      if (hours===1) return [200,{point,unit:'kW',stepMs:10000,samples:[
        {time:at-40000,value:36},{time:at-30000,value:36},
        {time:at-20000,value:999,gapBefore:true},{time:at-10000,value:8,breakBefore:true},
        {time:at-10000,value:72},{time:at,value:72}
      ]}]
      if (!devices || ![24,168].includes(hours)) return [403,{}]
      queries.push(path)
      const device = points.find(p=>p.id===point)
      if (!device) { errors.push('Unexpected point '+point); return [404,{}] }
      return [200,{point,unit:'kW',transport:'push',gatewayId:device.gatewayId,samples:[
        {time:time(20),value:60},{time:time(16),value:60,breakBefore:true},{time:time(16),value:60},
        {time:time(12),value:50,gapBefore:true},{time:time(8),value:null},{time:time(4),value:10},{time:at,value:20}
      ]}]
    }
    errors.push('Unexpected bridge call '+path)
    return [404,{}]
  })
  await page.addInitScript(site=>{
    window.HuinengNative = {
      isDebugBuild:()=>false, clearSession(){},
      savedStation:()=>JSON.stringify({origin:site,name:'综合能源站'}),
      async request(raw) {
        const req = JSON.parse(raw)
        const [status,data] = await window.dispatchStation(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
  },origin)

  const $ = selector=>page.locator(selector)
  const amounts = $('.eb-amounts b')
  const check = async ()=>{
    const bad = await page.evaluate(()=>Array.from(document.querySelectorAll(
      '#content,#analysis,#energyPanel,.eb-tools,.eb-card,.eb-chart,.eb-times,.eb-table'
    )).filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.id || n.className))
    assert.deepEqual(bad,[])
    assert.ok(await $('.eb-table tbody tr').count()>0)
    assert.ok(await $('.eb-scroll').evaluate(n=>n.clientHeight>100))
  }
  try {
    await page.goto(base+'index.html')
    await $('nav [data-tab="analysis"]').tap()
    // Only two 10 s runs survive. Duplicate timestamps keep the last value
    // without removing an earlier discontinuity at that timestamp.
    await $('.lp-head').waitFor()
    assert.deepEqual(await $('.lp-head b').allTextContents(),['0.3','54'])
    assert.match(await $('.lp-range').textContent(),/覆盖 0\.5%/)
    await $('[data-mode="energy"]').tap()
    await $('.eb-info').waitFor()
    await check()
    if (devices) {
      assert.deepEqual(queries,[path24,'/api/history?point=pv1.p&hours=24'])
      assert.deepEqual(await amounts.allTextContents(),['1','15'])
      await $('.eb-tools select').selectOption('pv2.p')
      await $('.eb-foot').filter({hasText:'pv-2'}).waitFor()
      assert.equal(queries.at(-1),'/api/history?point=pv2.p&hours=24')
      await $('.eb-period [data-hours="168"]').tap()
      await $('.eb-table').waitFor()
      assert.equal(queries.at(-1),'/api/history?point=pv2.p&hours=168')
      await check()
      return
    }
    assert.deepEqual(queries,[path24])
    assert.deepEqual(await amounts.allTextContents(),['3','4'])
    await $('.eb-tools select').selectOption('batteryKw')
    assert.deepEqual(await amounts.allTextContents(),['4','1'])
    assert.match(await $('.eb-foot').textContent(),/离线补传/)
    assert.match(await $('.eb-info').textContent(),/SOC 68%/)
    assert.match(await $('.eb-net').textContent(),/净放出 3 kWhSOC 60 – 68%/)
    await $('.eb-slider').press('ArrowLeft')
    assert.equal(await $('.eb-info time').textContent(),'10/09 11:45')
    await $('.eb-slider').press('Home')
    assert.equal(await $('.eb-info strong').textContent(),'缺测')
    await $('.eb-slider').press('End')
    assert.equal(await $('.eb-info time').textContent(),'10/09 12:00')
    await $('.eb-line select').selectOption('peak')
    assert.match(await $('.eb-table tbody tr').first().textContent(),/8 kW/)
    await check()
    await page.evaluate(async()=>{ await refresh(); await refresh() })
    assert.deepEqual(queries,[path24],'polling repeated the history query')
    await $('.eb-period [data-hours="168"]').tap()
    await $('.eb-table').waitFor()
    assert.deepEqual(queries,[path24,path168])
    assert.equal(await $('.eb-table tbody tr').count(),8,'Beijing calendar boundaries, including both partial dates')
    assert.deepEqual(await amounts.allTextContents(),['4','1'])
    await $('.eb-tools select').selectOption('gridKw')
    assert.deepEqual(await amounts.allTextContents(),['9','0'])
    await $('.eb-tools select').selectOption('loadKw')
    assert.deepEqual(await amounts.allTextContents(),['15','20'])
    await check()
    mode = 'offline'
    await $('#refresh').tap()
    await $('.eb-notice').filter({hasText:'上次读取'}).waitFor()
    assert.deepEqual(await amounts.allTextContents(),['15','20'])
    mode = 'denied'
    await $('#refresh').tap()
    await $('.eb-notice').filter({hasText:'权限'}).waitFor()
    assert.equal(await amounts.count(),0)
    mode = 'empty'
    await $('#refresh').tap()
    await $('.eb-body').filter({hasText:'暂无有效功率采样'}).waitFor()
    mode = 'delay'
    await $('.eb-period [data-hours="24"]').tap()
    await $('.eb-body').filter({hasText:'正在读取'}).waitFor()
    await $('[data-mode="power"]').tap()
    release()
    await page.evaluate(()=>refresh())
    assert.equal(await $('#energyPanel').textContent(),'')
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await exercise(browser,320,568,false)
  await exercise(browser,1158,772,false)
  await exercise(browser,390,844,true)
  console.log('Mobile energy balance passed: signed integration, gaps, device fallback, periods, polling and access')
} finally {
  await browser.close()
}
