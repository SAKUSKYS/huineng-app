// Coverage dates are station-local, even when the phone is in another time zone.
// Only test fixtures supply the data below. No requests leave the mock bridge.
import assert from 'node:assert/strict'
import {checkCollection} from './check-collection.mjs'
import {checkPatrol} from './check-patrol.mjs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
const base='https://appassets.androidplatform.net/www/'
const web=new URL('www/',import.meta.url)
const origin='https://monitor.example.com'
async function open(browser,width,height,dispatch) {
  const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce',timezoneId:'America/New_York'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4800)
  await page.route('**/*',route=>{
    const url=route.request().url(), file=url.slice(base.length)
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file)) return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected '+url)
    return route.abort()
  })
  await page.exposeFunction('dispatch',req=>{
    if (req.origin!==origin || req.method!=='GET' || !req.path.startsWith('/api/')) {
      errors.push('Unexpected request '+req.method+' '+req.path)
      return [403,{}]
    }
    return dispatch(req.path)
  })
  await page.addInitScript(site=>{
    window.HuinengNative={
      isDebugBuild:()=>false,clearSession(){},
      savedStation:()=>JSON.stringify({origin:site,name:'园区配电站'}),
      async request(raw) {
        const req=JSON.parse(raw)
        const [status,data]=await window.dispatch(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
  },origin)
  const $=selector=>page.locator(selector)
  const start=async()=>{
    await page.goto(base+'index.html')
    await $('nav [data-tab=analysis]').tap()
    await $('[data-mode=coverage]').tap()
  }
  const issues=()=>page.evaluate(()=>Array.from(document.querySelectorAll(
    'body,#content,#analysis,#analysisModes,#coveragePanel,#coveragePanel div,#coveragePanel button:not(.aq-point),#coveragePanel strong,#coveragePanel small'
  )).filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>[n.id||n.className,n.scrollWidth,n.clientWidth]).slice(0,7))
  return {page,errors,$,start,issues}
}

const minute=60000, hour=60*minute, day=24*hour
const start=Date.UTC(2026,8,19,16), end=start+135*minute, at=end+30100
const points=[
  {id:'in1.p',name:'有功功率',unit:'kW',device:'进线柜',gatewayId:'east'},
  {id:'in2.u',name:'线电压',unit:'V',device:'母线柜',gatewayId:'east'},
  {id:'pv2.p',name:'有功功率',unit:'kW',device:'西区逆变器',gatewayId:'west'}
].map(p=>({...p,time:at,value:0,quality:'good'}))
const telemetry={site:{name:'园区配电站'},points,timestamp:at,source:'ingest',delivery:{
  gatewayId:'east',connected:true,channels:['east','west'].map(gatewayId=>({gatewayId,connected:true}))
}}
const info=gatewayId=>({gatewayId,source:'ingest',lastReceivedAt:at})
const empty={count:0,backfillCount:0,avg:null,min:null,max:null,firstAt:null,lastAt:null,minAt:null,maxAt:null}
const observed=t=>({count:1,backfillCount:0,avg:0,min:0,max:0,minAt:t,maxAt:t,firstAt:t,lastAt:t})

function quality(previous=false) {
  const channels=['east','west'].map(id=>{
    const rows=points.filter(p=>p.gatewayId===id).map(p=>{
      let minutes='1'.repeat(135)
      if (p.id==='in1.p') minutes='1'.repeat(59)+'000'+'1'.repeat(23)+'22'+'1'.repeat(48)
      if (p.id==='in2.u') minutes='1'.repeat(60)+'00'+'1'.repeat(73)
      if (previous) minutes=''
      return {point:p.id,minutes,count:minutes.replaceAll('0','').length,backfillCount:minutes.split('2').length-1,
        stale:p.id==='in2.u'}
    })
    const peak=[start+minute*12+1000,start+minute*12+33529]
    const second=[start+minute*100+100,start+minute*100+30100]
    const intervals=previous ? null : {thresholdMs:30000,incomplete:[],byPoint:id==='east'
      ? {'in1.p':{count:2,longest:peak,latest:[second,peak]}} : {}}
    return {...info(id),observedFrom:previous?null:start,connected:true,points:rows,intervals}
  })
  return {start:previous?start-day:start,end:previous?start:end,generatedAt:at,channels}
}
function stats(path) {
  const params=new URL(path,origin).searchParams
  const id=params.get('point'), meta=points.find(p=>p.id===id)
  const days=Number(params.get('days')), h=Number(params.get('hour'))
  const last=Date.parse(params.get('date')+'T00:00:00+08:00')
  const from=last-(days-1)*day+h*hour
  const until=Math.min(at+1,params.has('hour')?from+hour:last+day)
  const step=days===1 ? minute : days<=30 ? hour : day
  const buckets=[]
  const present=until>start
  for (let t=from;t<until;t+=step) buckets.push({time:t,...(t===from && present ? observed(t) : empty)})
  return {...info(meta.gatewayId),point:id,unit:meta.unit,days,stepMs:step,stale:false,
    start:from,end:until,generatedAt:at,summary:present?observed(from):empty,buckets}
}

async function exercise(browser,w,h) {
  let mode,release
  const requests=[]
  const {page,errors,$,start:enter,issues}=await open(browser,w,h,async path=>{
    requests.push(path)
    if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'staff',permissions:['monitor.view']}}]
    if (path==='/api/telemetry') return [200,telemetry]
    if (path==='/api/alarms') return [200,{events:[]}]
    if (path==='/api/history-quality' || path==='/api/history-quality?date=2026-09-19') {
      const data=quality(path.includes('date'))
      if (mode==='cache') return [0,{}]
      if (mode==='forbidden') return [403,{}]
      if (mode==='old') return [404,{}]
      if (mode==='expired') return [401,{}]
      if (mode==='invalid') data.channels[0].points[0].minutes='2'
      if (mode==='invalid-interval') data.channels[0].intervals.byPoint['in1.p'].longest[1]=end
      if (mode==='late') return new Promise(resolve=>{release=()=>resolve([200,data])})
      return [200,data]
    }
    if (path.startsWith('/api/history-statistics?')) {
      const data=stats(path)
      if (mode==='stats-denied') return [403,{}]
      if (mode==='wrong') data.gatewayId='somewhere-else'
      if (mode==='slow') return new Promise(resolve=>{release=()=>resolve([200,data])})
      return [200,data]
    }
    if (path.startsWith('/api/history?')) return [200,{point:'in1.p',unit:'kW',samples:[]}]
    errors.push('Unexpected '+path)
    return [403,{}]
  })
  const expectText=async (sel,part)=>$(sel).filter({hasText:part}).first().waitFor()
  const clickRefresh=async()=>{ await $('#refresh:enabled').tap() }
  const see=async id=>{
    if (w<960 || (await $('.aq-row[aria-pressed=true]').getAttribute('data-id'))!==id) {
      await $('.aq-row[data-id="'+id+'"]').tap()
    }
    await expectText('.aq-title',id)
    await $('.as-inspect').waitFor()
    assert.deepEqual(await issues(),[])
  }
  const back=async()=>{ if (w<960) { await page.keyboard.press('Escape'); await $('.aq-index').waitFor() } }
  try {
    await enter()
    await $('.aq-row').first().waitFor()
    assert.equal(await $('.aq-date input').inputValue(),'2026-09-20')
    assert.equal(await $('.aq-total strong').innerText(),'98.1%')
    assert.equal(await $('.aq-rows .aq-row').count(),2)
    assert.deepEqual(await issues(),[])
    await $('.aq-tabs [data-filter=interval]').tap()
    assert.equal(await $('.aq-row').count(),1)
    await see('in1.p')
    assert.equal(await $('.aq-interval-list button').count(),2)
    await expectText('.aq-intervals','32.529 秒')
    await $('.aq-interval-list button').last().tap()
    await expectText('.as-inspect','01:40 · 无有效记录')
    assert.equal(await $('.aq-track i[data-interval=true].selected').count(),1)
    assert.equal(await $('.aq-interval-list [aria-pressed=true]').count(),1)
    await $('.aq-interval-list button').first().tap()
    await expectText('.as-inspect','00:12 · 无有效记录')
    assert.equal(await $('.aq-track i.selected:nth-child(13)').count(),1)
    assert.deepEqual(await issues(),[])
    if (process.argv.includes('--capture')) {
      await page.screenshot({path:'.qa/history-statistics/app-clock-'+w+'.png'})
    }
    await back()
    await $('.aq-tabs [data-filter=all]').tap()
    await $('.aq-tools input').fill('IN1')
    assert.equal(await $('.aq-rows mark').innerText(),'in1')
    await see('in1.p')
    assert.deepEqual(await $('.aq-metrics b').allTextContents(),['97.8%','3','3','2'])
    assert.deepEqual(await $('.aq-issues button span:nth-child(1)').allTextContents(),['含补传','同网关全部缺测','部分测点缺测'])
    await $('.aq-issues button').last().tap()
    await expectText('.as-info','00:00 – 01:00')
    assert.equal(await $('.aq-track i').count(),60)
    assert.equal(await $('.aq-track [data-state="0"]').count(),1)
    assert.equal(await $('.as-metrics b').first().textContent(),'0 kW')
    await expectText('.as-inspect','00:59 · 无有效记录')
    assert.equal(await $('.aq-track i:nth-child(60)').getAttribute('class'),'selected')
    await $('.as-inspect button').first().tap()
    await expectText('.as-inspect','00:58 · 无有效记录')
    await $('.as-metrics button').first().tap()
    await expectText('.as-inspect','均值 0 kW')
    assert.equal(await $('.aq-track i:first-child').getAttribute('class'),'selected')
    await $('.aq-track').tap()
    await expectText('.as-inspect','无有效记录')
    await $('.as-period').tap()
    await $('#choicePanel [role=option]').filter({hasText:'365天'}).tap()
    await expectText('.as-chart','每日')
    assert.equal(await $('.as-info small').first().textContent(),'2025-09-21 – 2026-09-20')
    assert.deepEqual(await issues(),[])
    await back()
    await $('.aq-tools input').fill('')
    await $('.aq-tabs [data-filter=stale]').tap()
    assert.equal(await $('.aq-row').count(),1)
    await see('in2.u')
    await back()
    await $('.aq-head select').selectOption('west')
    await see('pv2.p')
    assert.equal(await $('.aq-metrics b').first().textContent(),'100%')
    assert.equal(await $('.aq-issues button').count(),0)
    await back()
    await $('.aq-date input').tap()
    await $('#calendarDialog [data-date="2026-09-19"]').tap()
    await $('#calendarDialog').getByRole('button',{name:'确定'}).tap()
    await expectText('.aq-range','暂无已统计分钟')
    assert.equal(await $('.aq-total strong').textContent(),'—')
    await $('.aq-today').tap()
    await expectText('.aq-total','100%')
    await $('.aq-head select').selectOption('east')
    await see('in1.p')
    mode='slow'
    await $('.as-period').selectOption('7')
    await expectText('.as-notice','正在读取')
    mode=''
    await $('.as-period').selectOption('30')
    await expectText('.as-chart','每小时')
    assert.ok(requests.some(r=>r.includes('days=7&')))
    release()
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    assert.equal(await $('.as-period').inputValue(),'30')
    assert.match(await $('.as-info').innerText(),/2026-08-22/)
    mode='wrong'
    await $('.as-period').selectOption('1')
    await expectText('.as-notice','不匹配')
    assert.equal(await $('.as-chart').count(),0)
    mode='cache'
    await clickRefresh()
    await expectText('.aq-alert','保留')
    assert.match(await $('.aq-caption').innerText(),/缓存/)
    assert.ok(await $('.aq-title').isVisible())
    for (const [type,label] of [['invalid','不匹配'],['invalid-interval','不匹配'],['old','暂未提供'],['forbidden','无本站']]) {
      mode=type
      await clickRefresh()
      await expectText('.aq-alert',label)
      assert.equal(await $('.aq-row').count(),0)
    }
    mode=''
    await clickRefresh()
    await see('in1.p')
    mode='stats-denied'
    await $('.as-period').selectOption('7')
    await expectText('.aq-alert','无本站')
    assert.equal(await $('.aq-row').count(),0)
    assert.equal(await $('.aq-summary').textContent(),'')
    assert.equal(await $('.aq-head select').inputValue(),'')
    mode='late'
    release=null
    await clickRefresh()
    await expectText('.aq-alert','正在读取')
    await $('nav [data-tab=overview]').tap()
    mode=''
    release()
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    assert.equal(await $('#coveragePanel').innerText(),'')
    await $('nav [data-tab=analysis]').tap()
    await $('.aq-row').first().waitFor()
    mode='expired'
    await clickRefresh()
    await $('#credentials').waitFor()
    assert.equal(await $('#coveragePanel').innerText(),'')
    console.log('Coverage and statistics passed',w)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}

const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await checkPatrol(browser,open,{base,telemetry,at})
  await checkCollection(browser,open,{base,telemetry,quality,stats,at})
  for (const [w,h] of [[320,568],[390,844],[768,1024],[1152,720]]) await exercise(browser,w,h)
} finally {
  await browser.close()
}
