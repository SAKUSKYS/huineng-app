// Offline inspection workflow. Serve only bundled assets, with all site traffic
// confined to one in-memory native bridge per browser context.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/',import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const station = 'https://monitor.example.com'
const plans = '/api/inspections'
const visits = '/api/inspection-records'
const orders = '/api/workorders'
const devices = ['1号进线','动力回路']
const title = '动力柜日常巡查'
const checklist = '检查柜门闭锁\n检查散热风扇'
const note = '散热风扇异响'
const actor = 'inspector'
const day = 86400000

function stationMock(role) {
  const permissions = ['alarms.view','workorders.view']
  if (role!=='denied') permissions.push('inspections.view')
  if (role==='manager') permissions.push('inspections.manage','workorders.manage')
  const mock = {reads:[],writes:[],errors:[],offline:false}
  const plan = {id:'IP-000001',name:title,device:devices[1],checklist,intervalDays:7,
    active:true,nextDue:Date.now()-2*day,lastRun:null,revision:1}
  const record = {id:'IR-000001',planId:plan.id,planName:title,device:plan.device,checklist,
    dueAt:plan.nextDue,executedAt:Date.now(),actor,result:'abnormal',note,workOrderId:null}
  if (role==='viewer') Object.assign(mock,{plan,record})
  mock.dispatch = ({origin,method,path,body})=>{
    if (origin!==station) mock.errors.push('Wrong site '+origin)
    const {plan,record,order} = mock
    if (method==='GET') {
      mock.reads.push(path)
      if (path==='/api/session') return [200,{mode:'authenticated',user:{username:actor,permissions}}]
      if (mock.offline) return [0,{error:'连接中断'}]
      if (path==='/api/telemetry') return [200,fixture.telemetry]
      if (path==='/api/alarms') return [200,fixture.alarms]
      if (path.startsWith('/api/history?')) return [403,{}]
      if (path===plans) return [200,{plans:plan?[plan]:[],devices}]
      if (path===visits) return [200,{records:record?[record]:[],devices}]
      if (path===orders) return [200,{orders:order?[order]:[],devices}]
      for (const [api,item] of [[plans,plan],[visits,record],[orders,order]]) {
        if (item && path===api+'?id='+item.id) return [200,item]
      }
    } else if (method==='POST' && role==='manager') {
      mock.writes.push({path,body})
      if ('actor' in body) mock.errors.push('Client supplied an actor')
      if (path===orders && record && body.inspectionRecordId===record.id) {
        if (order) return [200,order]
        const now = Date.now()
        record.workOrderId = 'WO-000001'
        mock.order = {...body,id:record.workOrderId,device:record.device,assignee:body.assignee||'',
          alarmId:null,alarmLevel:null,createdAt:now,updatedAt:now,revision:1,status:'pending',
          completion:null,completedAt:null,records:[{kind:'create',time:now,actor,message:'巡检异常转工单'}]}
        return [201,mock.order]
      }
      if (path===plans && !plan && !body.id) {
        mock.plan = {...body,id:'IP-000001',active:true,lastRun:null,revision:1}
        return [201,mock.plan]
      }
      if (plan && body.id===plan.id) {
        if (body.revision!==plan.revision) return [409,{error:'巡检计划已更新，请核对最新计划后重试。'}]
        if (path===plans || path===plans+'/status') {
          Object.assign(plan,body,{revision:plan.revision+1})
          return [200,plan]
        }
        if (path===plans+'/execute' && plan.active && !record) {
          const now = Date.now()
          mock.record = {id:'IR-000001',planId:plan.id,planName:plan.name,checklist:plan.checklist,
            device:plan.device,dueAt:plan.nextDue,executedAt:now,actor,result:body.result,note:body.note,workOrderId:null}
          plan.revision++
          plan.lastRun = now
          plan.nextDue += plan.intervalDays*day
          return [201,{plan,record:mock.record}]
        }
      }
    }
    mock.errors.push('Unexpected '+method+' '+path)
    return [404,{}]
  }
  return mock
}

async function exercise(browser,role,width,height) {
  const page = await browser.newPage({viewport:{width,height},timezoneId:'Asia/Shanghai',
    isMobile:true,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const mock = stationMock(role)
  const {reads,writes,errors} = mock
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url = route.request().url()
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected network request '+url)
    return route.abort()
  })
  await page.exposeFunction('dispatchStation',mock.dispatch)
  await page.addInitScript(origin=>{
    window.HuinengNative = {
      isDebugBuild:()=>false,clearSession(){},
      savedStation:()=>JSON.stringify({origin,name:'配电房'}),
      async request(raw) {
        const request = JSON.parse(raw)
        const [status,data] = await window.dispatchStation(request)
        window.onHuinengResponse(request.id,status,data)
      }
    }
  },station)

  const $ = selector=>page.locator(selector)
  const tap = selector=>$(selector).tap()
  const form = $('#ipForm')
  const detail = $('#inspectionDetail')
  const save = $('#ipSave')
  const input = name=>form.locator('[name="'+name+'"]')
  const poll = ()=>page.evaluate(()=>refresh())
  const planRow = '#ipList [data-plan]'
  const recordRow = '#ipList [data-visit]'
  const recordsMode = '#ipModes [data-view="records"]'
  const check = async label=>{
    const overflow = await page.evaluate(()=>Array.from(document.querySelectorAll(
      '#content,#alarms,#opsHeader,#opsTabs,#inspectionBoard,.ip-head,#ipStats,#ipFilters,#ipList,.ip-week,.ip-row,#sheet,#inspectionDetail,#ipForm,.ip-check,#orderForm'
    )).filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className))
    assert.deepEqual(overflow,[],width+' '+label+' '+JSON.stringify(overflow))
  }
  async function submit(path) {
    const before = writes.length
    await save.tap()
    await form.waitFor({state:'hidden'})
    await detail.waitFor()
    assert.equal(writes.length,before+1,'expected one submission')
    assert.equal(writes.at(-1).path,path)
    return writes.at(-1).body
  }
  try {
    await page.goto(base+'index.html')
    await tap('nav [data-tab="alarms"]')
    await $('#alarmList .alarm-row').first().waitFor()
    if (role==='denied') {
      assert.ok(!await $('#inspectionsTab').isVisible())
      assert.ok(!reads.some(path=>path.startsWith('/api/inspection')))
      assert.deepEqual(writes,[])
      return
    }
    await tap('#inspectionsTab')
    await $('#ipCount').filter({hasText:'更新'}).waitFor()
    assert.ok(reads.includes(plans) && reads.includes(visits))
    await check('plans')
    if (role==='viewer') {
      await tap(planRow)
      await detail.getByText(title,{exact:false}).first().waitFor()
      assert.equal(await $('#newPlan:visible,#ipRun:visible,#ipEdit:visible,#ipToggle:visible').count(),0)
      await tap('#close')
      await tap(recordsMode)
      await tap(recordRow)
      await detail.getByText(note,{exact:false}).first().waitFor()
      assert.ok(!await $('#visitOrder').isVisible())
      assert.deepEqual(writes,[])
      return
    }

    // Start with an empty plan list. Device shortcuts and the header must
    // both start a plan without reaching a real site.
    await tap('[data-create-plan="'+devices[1]+'"]')
    assert.equal(await input('device').inputValue(),devices[1])
    if (width>=960) assert.equal(await $('#ipList .wo-repair.current').getAttribute('data-create-plan'),devices[1])
    await tap('#ipCancel')
    await tap('#newPlan')
    assert.ok(await save.isDisabled())
    await input('device').selectOption(devices[1])
    await input('name').fill(title)
    await input('checklist').fill(checklist)
    const today = await page.evaluate(()=>date(Date.now(),true).slice(0,10))
    await input('nextDue').fill(today)
    await input('intervalDays').fill('366')
    assert.ok(await save.isDisabled(),'invalid inspection interval')
    await input('intervalDays').fill('7')
    await poll()
    assert.equal(await input('checklist').inputValue(),checklist)
    await check('new plan')
    const draft = await submit(plans)
    assert.equal(draft.device,devices[1])
    assert.equal(draft.name,title)
    assert.equal(draft.intervalDays,7)
    assert.ok(Number.isSafeInteger(draft.nextDue))
    assert.equal(await page.evaluate(ms=>date(ms,true).slice(0,10),draft.nextDue),today)
    await detail.getByText(title,{exact:false}).first().waitFor()
    await check('detail')
    for (const active of [false,true]) {
      await tap('#ipToggle')
      const change = await submit(plans+'/status')
      assert.equal(change.active,active)
      if (!active) assert.ok(!await $('#ipRun').isVisible() || await $('#ipRun').isDisabled())
    }
    await tap('#close')
    await $('#ipSearch').fill('动力柜')
    assert.equal(await $(planRow+' mark').first().innerText(),'动力柜')
    await tap('#ipClear')
    await check('schedule')
    mock.offline = true
    await tap('#ipReload')
    await $('#ipCount').filter({hasText:'缓存于'}).waitFor()
    assert.ok(await $('#newPlan').isDisabled())
    assert.ok(await $(planRow).isVisible(),'last plan was lost on disconnect')
    mock.offline = false
    await tap('#ipReload')
    await $('#ipCount').filter({hasText:'更新'}).waitFor()
    await tap(planRow)

    await tap('#ipRun')
    const checks = form.locator('.ip-check')
    assert.equal(await checks.count(),2)
    await checks.first().locator('[data-answer=normal]').tap()
    assert.ok(await save.isDisabled(),'unanswered checklist item')
    await checks.last().locator('[data-answer=abnormal]').tap()
    assert.ok(await save.isDisabled(),'missing abnormal note')
    await input('note').fill(note)
    await check('checklist')
    assert.ok(!await $('#ipReview').isVisible(),'refresh action would discard unfinished checks')
    await tap('#close')
    await $('.wo-discard .wo-primary').tap()
    assert.equal(await input('note').inputValue(),note)
    mock.offline = true
    await poll()
    assert.ok(await save.isDisabled(),'offline inspection submission')
    mock.offline = false
    await poll()
    assert.equal(await input('note').inputValue(),note)
    const run = await submit(plans+'/execute')
    assert.equal(run.result,'abnormal')
    assert.equal(run.note,'异常项 2\n'+note)
    assert.equal(run.revision,3)
    await detail.getByText(actor,{exact:false}).first().waitFor()
    await check('visit')

    await tap('#visitOrder')
    assert.equal(await $('#orderForm [name=title]').inputValue(),title)
    assert.equal(await $('#orderForm [name=description]').inputValue(),run.note)
    await check('conversion')
    await tap('#orderSave')
    await $('#orderVisit').waitFor()
    assert.equal(writes.at(-1).path,orders)
    assert.equal(writes.at(-1).body.inspectionRecordId,mock.record.id)
    await tap('#detailBack')
    await $('#visitOrder').waitFor()
    await tap('#close')
    await tap(recordsMode)
    await tap('#ipStats [data-filter=pending]')
    assert.equal(await $(recordRow).count(),0,'linked visit remained in pending filter')
    await tap('#ipClear')
    await $(recordRow).filter({hasText:mock.order.id}).waitFor()
    await tap(recordRow)
    await tap('#visitOrder')
    await $('#orderVisit').waitFor()
    assert.ok(!await $('#orderForm').isVisible())
    await tap('#close')

    // Another operator saved this plan while the editor was open.
    await tap('#ipModes [data-view=plans]')
    await tap(planRow)
    await tap('#ipEdit')
    await input('name').fill('复查散热风扇')
    mock.plan.revision++
    mock.plan.name = '动力柜周检'
    await save.tap()
    await $('#ipFeedback').filter({hasText:/核对|冲突|已更新/}).waitFor()
    assert.equal(writes.at(-1).body.revision,mock.plan.revision-1)
    await poll()
    assert.ok(!await save.isVisible() || await save.isDisabled(),'poll reopened a conflicting submission')
    await tap('#ipReview')
    await detail.getByText(mock.plan.name).waitFor()
    assert.ok(reads.includes(plans+'?id='+mock.plan.id))
    await tap('#recent'+mock.record.id)
    await detail.getByText(title).waitFor()
    assert.equal(await $('.ip-note').textContent(),run.note,'plan edit changed a historical visit')
    // Follow the link from a different workspace in a fresh session.
    await page.reload()
    await tap('nav [data-tab="alarms"]')
    await tap('#ordersTab')
    await tap('#orderList [data-order]')
    const previous = reads.filter(path=>path===plans).length
    await tap('#orderVisit')
    await tap('#visitPlan')
    await tap('#ipEdit')
    assert.equal(await input('device').inputValue(),devices[1])
    assert.equal(reads.filter(path=>path===plans).length,previous+1)
    assert.deepEqual(writes.map(w=>w.path),[plans,plans+'/status',plans+'/status',plans+'/execute',orders,plans])
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await exercise(browser,'manager',320,568)
  await exercise(browser,'manager',1158,772)
  await exercise(browser,'viewer',1158,772)
  await exercise(browser,'denied',320,568)
  console.log('Mobile inspections passed: access, scheduling, execution, work order links, offline and conflict guards')
} finally {
  await browser.close()
}
