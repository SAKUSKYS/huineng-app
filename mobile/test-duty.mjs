// The native transport and all station responses stay inside this test.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/',import.meta.url)
const origin = 'https://monitor.example.com'
const device = '1号进线'
const hour = 3600000
const now = Date.now()
const start = now-5*hour
const point = 'in1.u'
const permissions = ['alarms.view','monitor.view','analysis.view','workorders.view','inspections.view']
const fixture = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const actor = 'inspector'
const alarm = {id:'simulation-11',device,pointId:point,level:3,message:'母线电压越限',start,end:null,
  acknowledgedAt:start+60000,workOrderId:'WO-000001'}
const capture = {alarmId:alarm.id,point,unit:'V',source:'ingest',gatewayId:'meter-01',triggerAt:start,
  start:start-120000,end:start+300000,generatedAt:now,lastReceivedAt:now-1000,stale:false,
  state:'closed',pointTableVersion:7,truncated:false,
  samples:Array.from({length:211},(_,i)=>({time:start+(i-60)*2000,
    value:i===60?442:i===63?451:i===88?0:395+Math.round(Math.sin(i/4)*9),breakBefore:i===100}))}
const events = [alarm,
  {...alarm,id:'simulation-2',message:'同柜过流',pointId:'in1.i',level:2,start:start-100000,end:start+50000,workOrderId:null},
  {...alarm,id:'simulation-3',message:'时间窗外告警',level:2,start:start-2*hour,end:start-hour,workOrderId:null},
  {...alarm,id:'simulation-4',message:'其他设备告警',device:'动力回路',pointId:'out1.i',level:1,workOrderId:null},
  {...alarm,id:'simulation-5',message:'刚发生',start:now-10000,level:1,acknowledgedAt:null,workOrderId:null},
  {...alarm,id:'simulation-6',message:'历史已过期',start:now-180*hour,level:2,acknowledgedAt:null,workOrderId:null},
  {...alarm,id:'simulation-7',message:'站点通信',level:2,pointId:null,device:'配电房',workOrderId:null}]
const plan = {id:'IP-000001',name:'进线巡查',device,checklist:'柜门\n风扇',intervalDays:1,
  active:true,nextDue:now,revision:1}
const plans = [plan,{...plan,id:'IP-000002',name:'逾期巡查',nextDue:now-72*hour},
  {...plan,id:'IP-000003',active:false},{...plan,id:'IP-000004',nextDue:now+48*hour}]
const record = {id:'IR-000002',planId:plan.id,device,planName:plan.name,checklist:plan.checklist,
  actor,dueAt:start,executedAt:start+60000,note:'风扇异响',result:'abnormal',workOrderId:'WO-000003'}
const records = [record,
  {...record,id:'IR-000001',executedAt:start-hour,note:'柜门卡涩',workOrderId:null},
  {...record,id:'IR-000003',executedAt:now-10000,note:'复查正常',result:'normal',workOrderId:null},
  {...record,id:'IR-000004',device:'动力回路',executedAt:now-20000,note:'另一设备',workOrderId:null}]
const order = {id:'WO-000001',alarmId:alarm.id,device,assignee:actor,status:'pending',title:'核查电压',
  description:'复核趋势',priority:'urgent',createdAt:start+120000,updatedAt:start+120000,revision:1,
  records:[{kind:'create',actor,time:start+120000,message:'由告警创建工单'}]}
const orders = [order,
  {...order,id:'WO-000002',alarmId:null,assignee:'巡检员',priority:'normal',title:'记录仪校验'},
  {...order,id:'WO-000003',alarmId:null,inspectionRecordId:record.id,status:'completed',
    title:'风扇维修',completedAt:now-60000,completion:'更换风扇'},
  {...order,id:'WO-000004',alarmId:null,assignee:'他人',priority:'low',title:'非本人任务'}]

async function run(browser,width,height,scope) {
  const page = await browser.newPage({viewport:{width,height},timezoneId:'Asia/Shanghai',
    isMobile:true,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  let offline = false, historyStatus = 200, denyOrders = false
  let captureReply = [200,capture]
  const archived = {...alarm,id:'simulation-8',start:start-9*24*hour,unit:'V',value:442,gatewayId:'meter-01'}
  const oldRecord = {...capture,alarmId:archived.id,triggerAt:archived.start,start:archived.start-120000,
    end:archived.start+300000,samples:[{time:archived.start,value:442,breakBefore:false}]}
  let archiveStatus = 200
  const calls = [], errors = []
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
  await page.exposeFunction('readStation',request=>{
    const {method,path} = request
    if (method!=='GET' || request.origin!==origin) errors.push(method+' '+path)
    calls.push(path)
    if (path==='/api/session') return [200,{mode:'authenticated',user:{username:actor,name:'巡检员',permissions:scope}}]
    if (offline) return [0,{error:'连接中断'}]
    if (path==='/api/telemetry') return [200,{...fixture.telemetry,timestamp:Date.now()}]
    if (path==='/api/alarms') return [200,{events}]
    if (path==='/api/alarm-capture?id='+alarm.id) return captureReply
    if (path==='/api/alarm-capture?id='+archived.id) return [archiveStatus,oldRecord]
    if (path.startsWith('/api/alarm-captures?days=')) {
      const query = new URL(path,origin).searchParams
      const days = +query.get('days')
      const item = {...archived,id:alarm.id,start}
      if (days===30 && query.get('before')===alarm.id) return [200,{days,items:[archived],generatedAt:now,nextBefore:null}]
      return [200,{days,items:[item],generatedAt:now,nextBefore:days===30?alarm.id:null}]
    }
    if (path==='/api/workorders') return denyOrders?[403,{}]:[200,{orders,devices:[device]}]
    if (path==='/api/inspections') return [200,{plans,devices:[device]}]
    if (path==='/api/inspection-records') return [200,{records,devices:[device]}]
    if (path.startsWith('/api/alarm?id=')) {
      const a = events.find(r=>r.id===path.split('=')[1])
      return [200,{...a,records:a!==alarm ? [] : [
        {kind:'note',time:start+90000,message:'现场复核',actor},
        {kind:'acknowledge',time:start+60000,message:'已读',actor}]}]
    }
    if (path.startsWith('/api/workorders?id=')) return [200,orders.find(o=>path.endsWith(o.id))]
    if (path.startsWith('/api/history?point='+point)) {
      const center = path.includes('&end=')?start:now-10000
      const rows = [[-4,20],[-3,21],[-2,null],[-1,30],[0,31],[1,32],[4000,9999]]
      return [historyStatus,{point,source:'ingest',unit:'V',samples:rows.map(([t,value])=>({time:center+t*10000,value}))}]
    }
    if (path.startsWith('/api/history?')) return [403,{}]
    errors.push('Unexpected path '+path)
    return [404,{}]
  })
  await page.addInitScript(origin=>{
    window.HuinengNative = {
      isDebugBuild:()=>false,clearSession(){},
      savedStation:()=>JSON.stringify({origin,name:'配电房'}),
      async request(raw) {
        const req = JSON.parse(raw)
        const [status,data] = await window.readStation(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
  },origin)
  const $ = selector=>page.locator(selector)
  const tap = selector=>$(selector).tap()
  const text = selector=>$(selector).innerText()
  const back = ()=>page.evaluate(()=>window.onHuinengBack())
  const wait = () => $('#duty header button:last-child:enabled').waitFor()
  async function open(kind,id) {
    await page.evaluate(([kind,id])=>window.duty.open(kind,id),[kind,id])
    await wait()
  }
  async function layout(label) {
    const overflow = await page.evaluate(()=>[...document.querySelectorAll('#duty, #duty *')].filter(el=>
      el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className || el.tagName))
    assert.deepEqual(overflow,[],label+' '+width+'px '+JSON.stringify(overflow))
  }
  try {
    await page.goto(base+'index.html')
    await page.waitForFunction(()=>feed?.at && alarmFeed?.at)
    await page.evaluate(()=>{ $('interval').value='0'; schedule() })
    calls.length = 0
    await tap('#dutyHome')
    await wait()
    if (!scope.includes('analysis.view')) {
      assert.equal(await $('#duty [data-key]').count(),1)
      assert.doesNotMatch(await text('#duty'),/现场留档/)
      await open('replay',alarm.id)
      assert.equal(await $('#duty [data-key="capture"]').count(),0)
      assert.equal(calls.some(p=>p.startsWith('/api/alarm-capture')),false)
      if (scope.length===1) {
        assert.match(await text('#duty'),/无历史查看权限/)
        assert.equal(calls.some(p=>/^\/api\/(history|workorders|inspection)/.test(p)),false)
      }
      return
    }
    assert.deepEqual(await $('.duty-tabs strong').allTextContents(),['2','2','1','1'])
    assert.doesNotMatch(await text('.duty-right'),/风扇维修|非本人任务/)
    await layout('queue')
    await tap('#duty [data-key="today"]')
    assert.match(await text('.duty-right'),/进线巡查/)
    await tap('#duty [data-key="late"]')
    assert.match(await text('.duty-right'),/逾期巡查/)
    await tap('#duty [data-key="urgent"]')
    await $('.duty-list .row').first().tap()
    await wait()
    assert(calls.includes('/api/history?point='+point+'&hours=1&end='+(start+hour/2)))
    assert.equal(await $('#duty .duty-trace').evaluate(el=>el.getAttribute('d').split('M').length-1),2)
    assert.match(await text('.duty-reading'),/31 V/)
    await tap('#duty [aria-label="下一个读数"]')
    assert.match(await text('.duty-reading'),/32 V/)
    assert.match(await text('.duty-right'),/确认已读[\s\S]*现场复核[\s\S]*创建工单[\s\S]*同柜过流/)
    assert.doesNotMatch(await text('#duty'),/时间窗外告警|其他设备告警|9999/)
    await layout('replay')
    assert.equal(calls.some(p=>p.startsWith('/api/alarm-capture')),false)
    await tap('#duty [data-key="capture"]')
    await wait()
    assert.equal(calls.filter(p=>p.startsWith('/api/alarm-capture')).length,1)
    assert.equal(await $('.duty-trace').evaluate(el=>el.getAttribute('d').split('M').length-1),2)
    assert.match(await text('.duty-reading'),/442 V/)
    assert.match(await text('.duty-chart'),/211 条原始读数[\s\S]*已结束[\s\S]*meter-01[\s\S]*点表 v7[\s\S]*最近收帧/)
    assert.equal(await $('.capture-rows button').count(),5)
    for (const section of ['.duty-chart','.capture-log']) {
      assert(await $(section).evaluate(el=>el.scrollHeight<=el.clientHeight+1),section+' clipped on '+width)
    }
    await layout('现场留档')
    await $('.capture-metrics button').nth(1).tap()
    assert.match(await text('.duty-reading'),/451 V/)
    await $('.capture-metrics button').nth(2).tap()
    assert.match(await text('.duty-reading'),/^0 V/)
    await tap('[aria-label="定位下一处间断"]')
    assert.match(await text('.capture-rows [aria-pressed=true]'),/间断/)
    await tap('.capture-pages button:last-child')
    assert.match(await text('.capture-pages'),/106–110/)
    await $('.capture-rows button').nth(3).tap()
    assert.equal(await $('.duty-chart svg[role=slider]').getAttribute('aria-valuenow'),'109')
    const reload = async ()=>{ await tap('#duty header button:last-child'); await wait() }
    offline = true
    await reload()
    assert.match(await text('.duty-chart'),/缓存 · 已失效[\s\S]*meter-01[\s\S]*最近收帧/)
    offline = false
    captureReply = [403,{}]
    await reload()
    assert.equal(await $('.capture-rows').count(),0)
    assert.match(await text('.duty-chart'),/无查看权限/)
    captureReply = [200,{...capture,point:'in1.i'}]
    await reload()
    assert.match(await text('.duty-chart'),/数据格式异常/)
    assert.equal(await $('.capture-rows').count(),0)
    captureReply = [404,{}]
    await reload()
    assert.match(await text('.duty-chart'),/本站未提供现场留档/)
    captureReply = [200,{...capture,state:'unavailable',samples:[]}]
    await reload()
    assert.match(await text('.duty-chart'),/暂无留档/)
    captureReply = [200,{...capture,state:'recording',samples:capture.samples.slice(0,61),
      stale:true,truncated:true,generatedAt:start+2000,lastReceivedAt:start+1000}]
    await reload()
    assert.match(await text('.duty-chart'),/采集中[\s\S]*已失效[\s\S]*已截断/)
    await layout('采集中')
    await tap('#duty [data-key="6"]')
    await wait()
    assert(calls.includes('/api/history?point='+point+'&hours=6&end='+(start+3*hour)))
    assert.match(await text('#duty'),/时间窗外告警/)
    offline = true
    await tap('#duty header button:last-child')
    await wait()
    assert.match(await text('.duty-info'),/缓存于[\s\S]*已失效/)
    assert.match(await text('.duty-chart'),/现场采集/)
    offline = false
    historyStatus = 403
    await tap('#duty header button:last-child')
    await wait()
    assert.equal(await $('.duty-trace').count(),0)
    assert.match(await text('.duty-info'),/无查看权限/)
    historyStatus = 200
    await back()
    assert.equal(await $('#duty').getAttribute('data-kind'),'queue')
    await $('.duty-left').getByText('现场留档',{exact:true}).tap()
    await wait()
    await layout('目录')
    await tap('[data-key="1"]')
    await wait()
    assert(calls.includes('/api/alarm-captures?days=1'))
    await tap('[data-key="30"]')
    await wait()
    await tap('.capture-pages button:last-child')
    await wait()
    assert(calls.includes('/api/alarm-captures?days=30&before='+alarm.id))
    assert.match(await text('.capture-pages'),/第 2 页/)
    await tap('#duty .duty-list .row')
    await wait()
    assert.equal(calls.includes('/api/alarm?id='+archived.id),false)
    assert.match(await text('.duty-reading'),/442 V/)
    assert.equal(await $('.capture-rows button').count(),1)
    await layout('历史留档')
    archiveStatus = 403
    await reload()
    assert.equal(await $('.capture-rows button').count(),0)
    await back()
    assert.equal(await $('.duty-list .row').count(),0)
    await back()
    await back()
    await tap('nav [data-tab="devices"]')
    await tap('#deviceList [data-device="'+device+'"]')
    await tap('#deviceJournal')
    await wait()
    const times = await $('#duty [data-time]').evaluateAll(nodes=>nodes.map(el=>+el.dataset.time))
    assert.deepEqual(times,[...times].sort((a,b)=>b-a))
    assert.doesNotMatch(await text('.duty-right'),/其他设备告警|另一设备/)
    await tap('#duty [data-key="repair"]')
    assert.match(await text('.duty-right'),/更换风扇/)
    await layout('journal')
    await tap('#duty .row')
    await $('#orderDetail .wo-result').waitFor()
    assert.equal(await $('#duty').count(),0)
    await back()
    await back()
    await open('review')
    await tap('#duty [data-key="repeat"]')
    assert.equal(await $('#duty .row').count(),2)
    await $('#duty .row').first().tap()
    await wait()
    assert.match(await text('.duty-left'),/已完工[\s\S]*更换风扇[\s\S]*完工后巡检[\s\S]*正常/)
    assert.match(await text('.duty-compare'),/柜门卡涩[\s\S]*风扇异响[\s\S]*复查正常/)
    await layout('review')
    await $('.duty-compare .group').nth(1).getByText('查看原记录').tap()
    await tap('#visitReview')
    await wait()
    assert.match(await text('.duty-compare'),/风扇异响/)
    await back()
    await back()
    await tap('nav [data-tab="alarms"]')
    await tap('#alarmList [data-alarm="simulation-11"]')
    await tap('#alarmCapture')
    await wait()
    assert.match(await text('.duty-chart'),/61 条原始读数/)
    await back()
    await back()
    await tap('#alarmList [data-alarm="simulation-5"]')
    await tap('#alarmReplay')
    await wait()
    assert(calls.includes('/api/history?point='+point+'&hours=1'))
    assert.match(await text('#duty'),/仅显示已采样时段/)
    await back()
    await back()
    await open('replay','simulation-6')
    assert.match(await text('#duty'),/超出 7 天/)
    await back()
    await open('replay','simulation-7')
    assert.match(await text('#duty'),/无关联测点/)
    assert.equal(await $('#duty [data-key="capture"]').count(),0)
    await back()
    denyOrders = true
    await open('queue')
    assert.doesNotMatch(await text('#duty'),/核查电压|记录仪校验/)
    await back()
    historyStatus = 401
    await page.evaluate(id=>window.duty.open('replay',id),alarm.id)
    await $('#credentials').waitFor()
    assert.equal(await $('#duty').count(),0)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await run(browser,320,568,permissions)
  await run(browser,1158,772,permissions)
  await run(browser,390,844,['alarms.view'])
  await run(browser,390,844,['alarms.view','monitor.view'])
  console.log('Duty workspace passed: queue, replay windows, capture, history gaps, device journal, inspection review and permissions')
} finally {
  await browser.close()
}
