// Browser-only station and native print bridge. The generated PDF stays in memory.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/',import.meta.url)
const site = 'https://monitor.example.com'
const {telemetry} = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const start = Date.UTC(2026,6,14,16) // 15 July, midnight in Beijing
const hour = 3600000, step = 300000
const now = start+36*hour
const device = '1号进线'
const points = [telemetry.points.find(p=>p.id==='in1.p'),
  {id:'ess1.p',name:'储能有功功率',device:'储能柜',unit:'kW',time:now,value:6,quality:'good'}]
const alarm = {device,pointId:'in1.u',level:3,message:'电压越限',start:start+hour,end:start+2*hour}
const events = [
  {...alarm,id:'simulation-1',start:start-hour,end:null,message:'进线跨日告警'},
  {...alarm,id:'simulation-2',start:start+24*hour,end:null,message:'次日开始'},
  {...alarm,id:'simulation-3',device:'其他设备',pointId:'out2.i',message:'其他设备告警'},
  ...Array.from({length:32},(_,i)=>({...alarm,id:'simulation-'+(i+10),start:alarm.start+i*10000})),
]
const order = {id:'WO-000001',device,title:'更换风扇',description:'处理柜内异响',assignee:'巡检员',
  status:'completed',createdAt:start-hour,completedAt:start+10*hour,updatedAt:start+10*hour,
  completion:'已恢复',priority:'normal',revision:1}
const record = {id:'IR-000001',planId:'IP-000001',planName:'进线巡查',device,checklist:'风扇',
  actor:'巡检员',dueAt:start,executedAt:start+6*hour,result:'normal',note:'未见异常'}
const api = id=>'/api/history?point='+id+'&hours=168&resolution=5m'
function history(point,breaks) {
  const storage = point==='ess1.p'
  const samples = Array.from({length:289},(_,i)=>({
    time:start+i*step,
    value:storage ? i<144?-6:6 : i===12?20:i===24?0:i===60?null:10,
    backfilled:i===2,
  }))
  // Missing intervals must not contribute, including across a day boundary.
  samples.push({time:start-step*3,value:9999},{time:start+25*hour,value:9999})
  if (breaks) samples.push({...samples[3],gapBefore:true},{...samples[4],breakBefore:true})
  return {point,unit:'kW',stepMs:step,source:'ingest',samples:samples.reverse()}
}

async function run(browser,width,height,limited=false) {
  const page = await browser.newPage({viewport:{width,height},timezoneId:'America/Los_Angeles',
    isMobile:true,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const calls = [], errors = []
  let offline = false, status = 200, mismatch = false, breaks = false
  const permissions = limited?['analysis.view']:['analysis.view','alarms.view','workorders.view','inspections.view']
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url = route.request().url()
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected network request '+url)
    return route.abort()
  })
  await page.exposeFunction('readStation',({method,path,origin})=>{
    if (method!=='GET' || origin!==site) errors.push(method+' '+path)
    calls.push(path)
    if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'reader',permissions}}]
    if (offline) return [0,{error:'连接中断'}]
    if (path==='/api/telemetry') return [200,{...telemetry,points,timestamp:now,delivery:{connected:true}}]
    if (path==='/api/alarms') return limited?[403,{}]:[200,{events}]
    if (path==='/api/inspections') return [200,{plans:[],devices:[device]}]
    if (path==='/api/inspection-records') return [200,{records:[record],devices:[device]}]
    if (path==='/api/workorders') return [200,{orders:[order],devices:[device]}]
    for (const p of points) {
      if (path===api(p.id)) return [status,history(mismatch?'out1.p':p.id,breaks)]
    }
    if (path.startsWith('/api/history?')) return [403,{}]
    errors.push('Unexpected path '+path)
    return [404,{}]
  })
  await page.addInitScript(origin=>{
    window.printJobs = 0
    window.HuinengTools = {printReport(){ window.printJobs++ }}
    window.HuinengNative = {
      isDebugBuild:()=>false,clearSession(){},
      savedStation:()=>JSON.stringify({origin,name:'配电房'}),
      async request(raw) {
        const req = JSON.parse(raw)
        const [status,data] = await window.readStation(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
  },site)
  const $ = selector=>page.locator(selector)
  const load = async()=>{ await $('#dailyRefresh:enabled').waitFor() }
  const reload = async()=>{ await $('#dailyRefresh').tap(); await load() }
  const report = $('#dailyReport .dr-page')
  const values = ()=>report.locator('.dr-grid strong').allTextContents()
  const days = page.getByLabel('日报日期')
  const devices = page.getByLabel('日报设备')
  async function layout() {
    const overflow = await page.evaluate(()=>[...document.querySelectorAll('#dailyReport,#dailyReport *')].filter(el=>
      el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className || el.tagName))
    assert.deepEqual(overflow,[],width+'px '+JSON.stringify(overflow))
  }
  try {
    await page.goto(base+'index.html')
    await page.waitForFunction(()=>feed?.at && (alarmFeed?.at || alarmFeed?.error))
    await page.evaluate(()=>{ $('interval').value='0'; schedule() })
    await $('nav [data-tab="analysis"]').tap()
    await $('#dailyReportOpen').tap()
    await load()
    assert.equal(await days.locator('option').count(),7)
    assert.equal(await days.inputValue(),String(start))
    assert(calls.includes(api('in1.p')))
    assert.match(await report.innerText(),/2026-07-15[\s\S]*北京时间[\s\S]*现场采集[\s\S]*含离线补传/)
    assert.deepEqual(await values(),['238.333','10','20','0','20','99.3%'])
    assert.equal(await report.locator('.dr-hours tbody tr').count(),24)
    await layout()
    if (limited) {
      assert.equal(await report.locator('.dr-ops').count(),0)
      assert.equal(calls.some(p=>p.includes('inspection') || p.includes('workorders')),false)
      breaks = true
      await reload()
      assert.deepEqual(await values(),['236.667','10','20','0','20','98.6%'])
      return
    }
    const summary = await report.locator('.dr-ops').innerText()
    assert.match(summary,/新增告警 32 · 紧急 32 · 期末未恢复 1/)
    assert.match(summary,/巡检 1 次 · 异常 0/)
    assert.match(summary,/新建工单 0 · 完工 1/)
    assert.doesNotMatch(await report.innerText(),/次日开始|其他设备告警|9999/)
    await $('#dailyExport').tap()
    assert.equal(await page.evaluate(()=>window.printJobs),1)
    await page.evaluate(()=>window.dailyReport.printFailed())
    assert.equal(await $('#dailyPrint').count(),0)
    assert.equal(await $('#dailyReport .dr-print-error').isVisible(),true)
    await $('#dailyExport').tap()
    assert.equal(await page.evaluate(()=>window.printJobs),2)
    assert.equal(await $('.dr-print-error').count(),0)
    await page.emulateMedia({media:'print'})
    assert.equal(await $('#monitor').isVisible(),false)
    assert.equal(await $('#dailyReport').isVisible(),false)
    assert.equal(await $('#dailyPrint .dr-events tbody tr').count(),35)
    assert.match(await $('#dailyPrint').innerText(),/进线跨日告警[\s\S]*更换风扇/)
    const pdf = await page.pdf({format:'A4',preferCSSPageSize:true})
    assert(pdf.subarray(0,4).equals(Buffer.from('%PDF')))
    assert((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length>=2)
    await page.emulateMedia({media:'screen'})
    await days.selectOption({index:2})
    assert.deepEqual(await values(),['—','—','9999','9999','0','0%'])
    await days.selectOption({index:3})
    assert.equal(await $('#dailyExport').isDisabled(),true)
    await days.selectOption({index:0})
    assert.match(await report.innerText(),/次日开始/)
    await days.selectOption({index:1})
    assert.equal(calls.filter(p=>p===api('in1.p')).length,1)
    await devices.selectOption('ess1.p')
    await load()
    assert.deepEqual(await values(),['0','0','6','-6','72','72','12','100%'])
    assert.doesNotMatch(await report.innerText(),/电压越限|更换风扇/)
    await layout()
    offline = true
    await reload()
    assert.match(await report.innerText(),/历史接收于[\s\S]*缓存已失效/)
    assert.deepEqual(await values(),['0','0','6','-6','72','72','12','100%'])
    offline = false
    // Two five-minute breaks in the charging period remove exactly 1 kWh.
    breaks = true
    await reload()
    assert.deepEqual(await values(),['1','0.042','6','-6','71','72','12','99.3%'])
    mismatch = true
    await reload()
    assert.deepEqual(await values(),[])
    assert.equal(await $('#dailyExport').isDisabled(),true)
    mismatch = false
    status = 403
    await reload()
    assert.match(await report.innerText(),/无历史查看权限/)
    await page.evaluate(()=>window.onHuinengBack())
    assert.equal(await $('#dailyReport,#dailyPrint').count(),0)
    status = 401
    await $('#dailyReportOpen').tap()
    await $('#credentials').waitFor()
    assert.equal(await $('#dailyReport,#dailyPrint').count(),0)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await run(browser,320,568)
  await run(browser,1158,772)
  await run(browser,390,844,true)
  console.log('Daily reports passed: Beijing calendar, gaps, storage, device events, access, offline and multi-page print')
} finally {
  await browser.close()
}
