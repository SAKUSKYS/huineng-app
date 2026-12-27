// Offline UI only. The page may load bundled assets and talk to the in-memory bridge.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/', import.meta.url)
const station = 'https://monitor.example.com'
const fixture = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const endpoint = '/api/workorders'
const devices = ['1号进线','动力回路','照明回路']

function makeOrder(index,title,device,priority,status='pending',assignee='') {
  const time = fixture.alarms.events[0].start + index * 1000
  const completed = status === 'completed'
  return {
    id:'WO-'+String(index).padStart(6,'0'), title, device, description:'核查设备运行情况',
    priority, status, assignee, createdAt:time, updatedAt:time, revision:1,
    alarmId:null, alarmLevel:null, inspectionRecordId:null,
    completedAt:completed ? time : null, completion:completed ? '巡查已完成' : null,
    records:[{kind:'create',time,actor:'值班员',message:'手动创建工单'}]
  }
}

function stationMock(role) {
  const event = {...fixture.alarms.events[0],end:null,acknowledgedAt:null,workOrderId:null}
  const orders = [
    makeOrder(1,'核查进线柜温升',devices[0],'high'),
    makeOrder(2,'巡查动力回路',devices[1],'normal','in_progress','运维班'),
    makeOrder(3,'复核照明回路',devices[2],'urgent','completed','夜班')
  ]
  const permissions = ['alarms.view']
  if (role==='manager' || role==='viewer') permissions.push('workorders.view')
  if (role==='manager') permissions.push('workorders.manage')
  const mock = {reads:[],writes:[],errors:[],orders,event,failure:''}

  function record(order,kind,message) {
    const time = ++order.updatedAt
    order.revision++
    order.records.unshift({kind,time,actor:'值班员',message})
  }
  mock.dispatch = ({origin,method,path,body}) => {
    if (origin!==station || role==='sample') mock.errors.push('Unexpected station request '+path)
    if (method==='GET') {
      mock.reads.push(path)
      if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'operator',permissions}}]
      if (['/api/alarms','/api/telemetry'].includes(path)) {
        if (mock.failure==='offline') return [0,{error:'连接中断'}]
        if (mock.failure==='noReadings') return [403,{error:'无查看权限'}]
      }
      if (path==='/api/telemetry') return [200,fixture.telemetry]
      if (path.startsWith('/api/history?')) return [403,{}]
      if (path==='/api/alarms') return [200,{events:[event]}]
      if (path==='/api/alarm?id='+event.id) return [200,{...event,records:[]}]
      if (path===endpoint) return [200,{orders:orders.map(({records,...summary})=>summary),devices}]
      const detail = orders.find(o=>path===endpoint+'?id='+o.id)
      if (detail) return [200,detail]
    } else if (method==='POST' && role==='manager') {
      mock.writes.push({path,body})
      if (path===endpoint) {
        const linked = body.alarmId===event.id
        const order = makeOrder(orders.length+1,body.title,linked ? event.device : body.device,
          body.priority,'pending',body.assignee || '')
        order.description = body.description
        if (linked) {
          order.alarmId = event.id
          order.alarmLevel = event.level
          event.workOrderId = order.id
          order.records[0].message = '由告警创建工单'
        }
        orders.push(order)
        return [201,order]
      }
      const order = orders.find(o=>o.id===body.id)
      if (!order || body.revision!==order.revision) {
        mock.errors.push('Missing or stale revision '+JSON.stringify(body))
        return [409,{error:'工单已更新'}]
      }
      if (mock.failure==='conflict') {
        record(order,'note','其他人已记录巡查结果')
        return [409,{error:'工单已更新，请核对最新记录后重试。'}]
      }
      if (path===endpoint+'/assignment') {
        order.assignee = body.assignee
        order.priority = body.priority
        record(order,'assignment','指派给 '+order.assignee)
      } else if (path===endpoint+'/notes') {
        record(order,'note',body.message)
        // The station persisted the note before the response was lost.
        if (mock.failure==='timeout') return [0,{error:'连接超时'}]
      } else if (path===endpoint+'/status') {
        order.status = body.status
        record(order,'status',body.status==='completed' ? '提交完工：'+body.completion : '开始处理')
        if (body.status==='completed') {
          order.completion = body.completion
          order.completedAt = order.updatedAt
        }
      } else {
        mock.errors.push('Unexpected write '+path)
        return [404,{}]
      }
      return [200,order]
    }
    mock.errors.push('Unexpected '+method+' '+path)
    return [404,{}]
  }
  return mock
}

async function exercise(browser,role,width,height) {
  const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const costMode=role==='costs'||role==='costView'
  const mock = stationMock(costMode?'manager':role)
  const {reads,writes,orders,event,errors} = mock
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
  const entryId = '1'.repeat(32)
  const partId = 'a'.repeat(32)
  const costOrder=orders[1]
  const ledger={id:costOrder.id,status:'in_progress',revision:1,canPost:true,canMove:true,
    parts:[{id:partId,code:'A-1',name:'熔芯',model:'10 A',unit:'只',balance:8,revision:1}],
    totals:{materialsFen:1000,laborFen:0,minutes:0,otherFen:0,totalFen:1000},
    entries:[{entryId,kind:'issue',amountFen:1000,time:costOrder.updatedAt,actor:'维修班',partId,code:'A-1',
      name:'熔芯',model:'10 A',unit:'只',quantity:2,remaining:2,unitPriceFen:500,balance:8}]}
  await page.exposeFunction('dispatchStation',request=>{
    if(!costMode) return mock.dispatch(request)
    if (request.path==='/api/session') return [200,{mode:'authenticated',user:{username:'operator',
      administrator:role==='costs',permissions:['alarms.view','workorders.view','devices.view',
        ...(role==='costs'?['workorders.manage']:[])]}}]
    if (request.path===endpoint+'/costs?id='+costOrder.id) {
      if (mock.failure==='offline') return [0,{}]
      if (mock.failure==='denied') return [403,{}]
      return [200,ledger]
    }
    if (request.path===endpoint+'/costs' && request.method==='POST') {
      const {body}=request
      writes.push(body)
      costOrder.revision++
      ledger.revision++
      ledger.entries.unshift({...body,time:costOrder.updatedAt,amountFen:2501,actor:'维修班'})
      if (body.kind==='labor') {
        ledger.totals.minutes=30
        ledger.totals.laborFen=2501
        ledger.totals.totalFen=3501
        return [0,{}]
      }
      return [200,ledger]
    }
    return mock.dispatch(request)
  })
  await page.addInitScript(({origin,sample})=>{
    window.HuinengNative = {
      isDebugBuild:()=>sample, clearSession(){},
      savedStation:()=>sample ? '' : JSON.stringify({origin,name:'配电房'}),
      async request(raw) {
        const request = JSON.parse(raw)
        const [status,data] = await window.dispatchStation(request)
        window.onHuinengResponse(request.id,status,data)
      }
    }
  },{origin:station,sample:role==='sample'})

  const $ = selector=>page.locator(selector)
  const tap = selector=>$(selector).first().tap()
  const input = name=>$('#orderForm [name="'+name+'"]')
  const poll = ()=>page.evaluate(()=>refresh())
  const form = $('#orderForm')
  const save = $('#orderSave')
  const rows = $('#orderList [data-order]')
  const detail = $('#orderDetail')
  const primary = orders[0]
  const first = '#orderList [data-order="'+primary.id+'"]'
  const check = async label=>{
    const overflow = await page.evaluate(()=>Array.from(document.querySelectorAll(
      '#content,#alarms,#opsHeader,#orderBoard,#orderFilters,#orderStats,.wo-tools,#orderSync,#orderList,#orderList [data-order],#sheet,#orderDetail,#orderForm'
    )).filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className))
    assert.deepEqual(overflow,[],width+' '+label+' '+JSON.stringify(overflow))
  }
  const submit = async ()=>{
    const count = writes.length
    await save.tap()
    await form.waitFor({state:'hidden'})
    await detail.waitFor()
    assert.equal(writes.length,count+1,'one submission per operation')
    return writes.at(-1)
  }
  const edit = async (selector,field,text)=>{
    await tap(selector)
    if (field) {
      await input(field).fill(text)
      await poll()
      assert.equal(await input(field).inputValue(),text,'poll discarded '+field)
    }
    await check(selector)
  }
  try {
    await page.goto(base+'index.html')
    if (role==='sample') await tap('#example')
    if (role==='manager') {
      const saved = orders.splice(0)
      await tap('#alarmPreview .wo-entry')
      await $('.wo-repair').first().waitFor()
      await check('first')
      await $('#orderSearch').fill(devices[1])
      assert.equal(await $('.wo-repair').count(),1)
      await tap('.wo-repair')
      assert.equal(await input('device').inputValue(),devices[1])
      if (width>=960) assert.equal(await $('.wo-repair.current').getAttribute('data-repair'),devices[1])
      await tap('#orderCancel')
      assert.equal(writes.length,0)
      orders.push(...saved)
      await $('#orderSearch').clear()
      await tap('#eventsTab')
    }
    await tap('nav [data-tab="alarms"]')
    await $('#alarmList .alarm-row').first().waitFor()
    if (role==='denied' || role==='sample') {
      assert.ok(!await $('#ordersTab').isVisible())
      await tap('#alarmList .alarm-row')
      await $('#alarmFacts').waitFor()
      if (role==='denied') await $('#alarmLog .log-history').waitFor({state:'attached'})
      assert.ok(!await $('#alarmLog #alarmOrder').isVisible())
      assert.ok(!reads.some(path=>path.startsWith(endpoint)))
      if (role==='sample') assert.deepEqual(reads,[])
      assert.deepEqual(writes,[])
      return
    }
    await tap('#ordersTab')
    await $(first).waitFor()
    await check('list')
    if (costMode) {
      await tap('[data-order="'+costOrder.id+'"]')
      await tap('#orderCosts')
      await $('.cost-total').waitFor()
      await check('cost ledger')
      if (role==='costView') {
        assert.equal(await $('[data-cost]').count(),0)
        return
      }
      await tap('[data-cost=labor]')
      await $('#costForm [name=minutes]').fill('30')
      await $('#costForm [name=amount]').fill('50.01')
      await poll()
      await tap('#costForm [type=submit]')
      await detail.getByText('已核对本次登记').waitFor()
      assert.equal(writes.length,1)
      assert.equal(writes[0].hourlyFen,5001)
      assert.equal(writes[0].minutes,30)
      assert.match(writes[0].entryId,/^[0-9a-f]{32}$/)
      assert.match(await $('.cost-total').innerText(),/35\.01/)
      await tap('[data-cost=return]')
      await tap('#costForm [type=submit]')
      await $('#costForm').waitFor({state:'hidden'})
      assert.equal(writes[1].originalId,entryId)
      assert.equal(writes[1].quantity,1)
      await tap('[data-cost=issue]')
      await $('#costForm [name=partId]').selectOption(partId)
      await $('#costForm [name=amount]').fill('3.20')
      await check('issue editor')
      await tap('#costForm [type=submit]')
      await $('#costForm').waitFor({state:'hidden'})
      assert.equal(writes[2].partId,partId)
      assert.equal(writes[2].unitPriceFen,320)
      assert.equal(writes[2].revision,3)
      mock.failure='offline'
      await tap('#costRefresh')
      await detail.getByText(/数据失效/).waitFor()
      assert.ok(await $('[data-cost=labor]').isDisabled())
      mock.failure='denied'
      await tap('#costRefresh')
      await detail.getByText('无权访问费用台账').waitFor()
      assert.equal(await $('.cost-total').count(),0)
      return
    }
    assert.equal(await rows.count(),3)
    await $('#orderSearch').fill('温升')
    assert.equal(await rows.count(),1)
    assert.equal(await $(first+' mark').first().innerText(),'温升')
    await $('#orderSearch').clear()
    if (await $('#orderFilterToggle').isVisible()) {
      assert.ok(!await $('#orderDevice').isVisible())
      await tap('#orderFilterToggle')
      await $('#orderDevice').waitFor()
    }
    await $('#orderPriority').selectOption('normal')
    assert.equal(await rows.first().getAttribute('data-order'),orders[1].id)
    await tap('#orderClear')
    await tap('#orderStats [data-status="pending"]')
    assert.equal(await rows.count(),1)
    await tap('#orderClear')
    await tap('#orderUnassigned')
    assert.equal(await rows.count(),1)
    await tap('#orderClear')
    await tap(first)
    await detail.getByText(primary.title,{exact:false}).first().waitFor()
    await check('details')
    assert.ok(reads.includes(endpoint+'?id='+primary.id))
    if (role==='viewer') {
      assert.equal(await $('#newOrder:visible,#orderAssign:visible,#orderNote:visible,#orderStart:visible,#orderComplete:visible').count(),0)
      assert.deepEqual(writes,[])
      return
    }

    // Only touched fields survive concurrent assignment. A simultaneous
    // change of the same field must be resolved before the form can submit.
    await edit('#orderAssign')
    await input('priority').selectOption('urgent')
    primary.assignee = '早班'
    primary.revision++
    await tap('#orderRefresh')
    await page.waitForFunction(()=>document.querySelector('[name=assignee]').value==='早班')
    assert.equal(await input('priority').inputValue(),'urgent')
    await input('assignee').fill('晚班')
    primary.assignee = '夜班'
    primary.revision++
    await tap('#orderRefresh')
    await $('.wo-conflict').waitFor()
    assert.ok(await save.isDisabled())
    await tap('.wo-conflict button')
    assert.equal(await input('assignee').inputValue(),'夜班')
    assert.equal(writes.length,0)
    await input('assignee').fill('设备班')
    mock.failure = 'offline'
    await poll()
    assert.ok(await save.isDisabled())
    mock.failure = 'noReadings'
    await poll()
    assert.ok(await save.isEnabled(),'other API permission errors cannot imply offline')
    mock.failure = ''
    await poll()
    await input('priority').selectOption('urgent')
    const assigned = await submit()
    assert.equal(assigned.path,endpoint+'/assignment')
    assert.equal(assigned.body.assignee,'设备班')
    assert.equal(assigned.body.priority,'urgent')
    await edit('#orderStart')
    const start = await submit()
    assert.equal(start.path,endpoint+'/status')
    assert.equal(start.body.status,'in_progress')

    for (const failure of ['conflict','timeout']) {
      const note = failure==='conflict' ? '检查进线柜' : '完成第一轮巡查'
      await edit('#orderNote','message',note)
      const count = writes.length
      mock.failure = failure
      await save.tap()
      await $('#orderFeedback').filter({hasText:/更新|冲突|超时|刷新|核对|确认/}).waitFor()
      assert.equal(writes.at(-1).path,endpoint+'/notes')
      assert.equal(writes.at(-1).body.message,note)
      assert.ok(!await save.isVisible() || await save.isDisabled(),'save remained active after '+failure)
      await poll()
      assert.ok(!await save.isVisible() || await save.isDisabled(),'poll reopened an uncertain write')
      const before = reads.length
      mock.failure = ''
      await tap('#orderRefresh')
      const result = failure==='conflict' ? '其他人已记录巡查结果' : note
      await detail.getByText(result,{exact:false}).first().waitFor()
      assert.ok(reads.slice(before).includes(endpoint+'?id='+primary.id))
      assert.equal(writes.length,count+1,'refresh replayed '+failure)
      if (failure==='conflict') {
        assert.equal(await input('message').inputValue(),note)
        await tap('#orderCancel')
      } else {
        assert.ok(!await form.isVisible(),'a note found in the history must not be resubmitted')
      }
    }

    const completion = '已复核进线温度和历史曲线'
    await edit('#orderComplete','completion',completion)
    const completed = await submit()
    assert.equal(completed.path,endpoint+'/status')
    assert.equal(completed.body.status,'completed')
    assert.equal(completed.body.completion,completion)
    await detail.getByText(completion,{exact:false}).first().waitFor()
    await tap('#close')

    await edit('#newOrder','title','暂存巡查')
    await tap('#close')
    await tap('.wo-discard button:first-child')
    assert.equal(await input('title').inputValue(),'暂存巡查')
    await page.evaluate(()=>window.onHuinengBack())
    await tap('.wo-discard button:last-child')
    await form.waitFor({state:'hidden'})
    await edit('#newOrder','title','复查照明柜')
    await input('device').selectOption({label:devices[2]})
    await input('description').fill('核查配电回路状态')
    await input('assignee').fill('日班')
    await input('priority').selectOption('high')
    const created = await submit()
    assert.equal(created.path,endpoint)
    assert.equal(created.body.device,devices[2])
    assert.equal(created.body.title,'复查照明柜')
    await detail.getByText('复查照明柜',{exact:false}).first().waitFor()
    await tap('#close')

    await tap('#eventsTab')
    await tap('#alarmList .alarm-row')
    await tap('#alarmLog #alarmOrder')
    assert.equal(await input('description').inputValue(),'')
    assert.ok(await save.isDisabled())
    await input('title').fill('通信链路复查')
    await input('description').fill('核查网关通信记录')
    await input('assignee').fill('设备班')
    const linked = await submit()
    assert.equal(linked.path,endpoint)
    assert.equal(linked.body.alarmId,event.id)
    await detail.getByText('通信链路复查',{exact:false}).first().waitFor()
    assert.equal(writes.length,7)
    await check('linked order')
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await exercise(browser,'costs',320,568)
  await exercise(browser,'costs',1158,772)
  await exercise(browser,'costView',390,844)
  await exercise(browser,'manager',320,568)
  await exercise(browser,'manager',1158,772)
  await exercise(browser,'viewer',1158,772)
  await exercise(browser,'denied',390,844)
  await exercise(browser,'sample',320,568)
  console.log('Mobile work orders passed: filters, permissions, assignment, costs, drafts, conflicts, lost responses and alarm links')
} finally {
  await browser.close()
}
