// node mobile/test-notifications.mjs — packaged UI with an in-memory Android bridge.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const web = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})

async function exercise(width) {
  const page = await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url = route.request().url()
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    const file = url.slice(base.length)
    if (url.startsWith(base) && /^[a-z0-9-]+[.](html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected network request '+url)
    return route.abort()
  })
  await page.addInitScript(()=>{
    window.HuinengNative = {
      isDebugBuild:()=>false,
      savedStation:()=>JSON.stringify({origin:'https://example.invalid',name:'验证站点'}),
      saveStation:()=>true, favorites:()=>'[]', clearSession(){},
      request(raw) {
        const {id,path,method} = JSON.parse(raw)
        const data = {
          '/api/session':{mode:'authenticated',user:{username:'worker',name:'验收',
            permissions:['alarms.view','workorders.view','inspections.view']}},
          '/api/telemetry':{source:'simulation',timestamp:Date.now(),points:[]},
          '/api/alarms':{events:[]},
          '/api/workorders':{orders:[],devices:[]},
          '/api/inspections':{plans:[],devices:[]},
          '/api/inspection-records':{records:[]},
        }[path]
        if (!data || method!=='GET') window.unexpected.push(method+' '+path)
        setTimeout(()=>window.onHuinengResponse(id,data ? 200 : 404,data),10)
      }
    }
    window.unexpected = []
    const state = window.alertState = {
      ready:true,canAlarm:true,canOrder:true,canPlan:true,level:2,orders:false,plans:false,
      enabled:true,allowed:true,scheduled:true,blocked:false,pending:false,offline:false,
      lastCheck:Date.now(),dutyAllowed:true,duty:false,widget:false,installed:false,dutyMessage:'',
      alarm:{enabled:false,start:1320,end:420,urgent:true,active:false,checked:Date.now(),
        filtered:3,silenced:5,blocked:1,submitted:11,lastSubmitted:Date.now()-60000},
    }
    function set(key,value) {
      state[key] = value
      window.onHuinengAlerts()
    }
    window.HuinengAlerts = {
      status:()=>JSON.stringify(state), configure:v=>set('level',v), configureTask:set,
      configureQuiet:(enabled,start,end,urgent) => set('alarm',{...state.alarm,enabled,start,end,urgent,active:enabled}),
      duty:v=>set('duty',v), showWidget:v=>set('widget',v), pinWidget:()=>window.onHuinengPinUnavailable(),
    }
  })
  await page.goto(base+'index.html')
  await page.locator('nav button[data-tab=profile]').click()
  const policy = page.locator('#alarmPolicy')
  const summary = policy.locator('summary')
  assert.ok(await page.locator('#quietStart').isHidden())
  await page.locator('#alarmQuiet').tap()
  const picker = page.locator('#choicePanel')
  await picker.getByRole('option',{name:'开启'}).tap()
  assert.match(await policy.innerText(),/次日/)
  assert.match(await summary.innerText(),/当前仅提醒紧急/)
  await page.locator('#quietStart').tap()
  assert.equal(await picker.getByRole('option').count(),96)
  assert.ok(await picker.getByRole('option',{name:'07:00'}).isDisabled())
  await picker.getByRole('searchbox').fill('02:15')
  await page.evaluate(()=>window.onHuinengAlerts())
  await picker.getByRole('option',{name:'02:15'}).tap()
  assert.doesNotMatch(await policy.innerText(),/次日/)
  await page.locator('#quietEnd').tap()
  assert.ok(await picker.getByRole('option',{name:'02:15'}).isDisabled())
  await picker.getByRole('option',{name:'08:45'}).tap()
  await page.locator('#quietUrgent').selectOption('0')
  assert.deepEqual(await page.evaluate(()=>['enabled','start','end','urgent'].map(k=>alertState.alarm[k])),
    [true,135,525,false])
  assert.match(await summary.innerText(),/当前静默/)
  await summary.tap()
  assert.deepEqual(await policy.locator('.diagnosis b').allTextContents(),['11','3','5','1'])
  assert.match(await policy.innerText(),/提交系统不代表已送达/)
  assert.ok(await policy.evaluate(el=>[el,...el.querySelectorAll('label,div,summary,p')].every(x=>x.scrollWidth<=x.clientWidth)))
  await page.evaluate(()=>{alertState.alarm.offline=true; window.onHuinengAlerts()})
  assert.match(await summary.innerText(),/告警读取失败/)
  await page.evaluate(()=>{alertState.allowed=false; window.onHuinengAlerts()})
  assert.match(await summary.innerText(),/系统通知已关闭/)
  await page.evaluate(()=>{alertState.allowed=true; alertState.alarm.offline=false; window.onHuinengAlerts()})
  await page.locator('#alarmQuiet').selectOption('0')
  assert.ok(await page.locator('#quietUrgent').isHidden())
  await page.locator('#alertLevel').selectOption('0')
  assert.ok(await policy.isHidden())
  for (const id of ['alertLevel','orderAlerts','planAlerts','onDutyAlerts','widgetDisplay']) {
    await page.locator('#'+id).selectOption('1')
    assert.equal(await page.locator('#'+id).inputValue(),'1')
  }
  assert.deepEqual(await page.evaluate(()=>['level','orders','plans','duty','widget'].map(k=>alertState[k])),
    [1,true,true,true,true])
  await page.locator('#pinWidget').click()
  assert.match(await page.locator('#alertOptions').innerText(),/长按桌面/)
  await page.evaluate(()=>{alertState.installed=true; window.onHuinengAlerts()})
  assert.match(await page.locator('#alertOptions').innerText(),/拉高小组件可查看负荷趋势/)
  assert.ok(await page.locator('#pinWidget').isHidden())
  assert.ok(await page.locator('#alertOptions').evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.evaluate(()=>{
    const original = window.fieldKit
    window.fieldKit = {isBusy:()=>true}
    try { window.onHuinengReminder('orders') }
    finally { window.fieldKit = original }
  })
  assert.ok(await page.locator('#profile').isVisible())
  await page.evaluate(()=>{ $('orderSearch').value = '上一次筛选' })
  for (const [target,selector] of [['orders','#orderBoard'],['plans','#inspectionBoard'],['alarms','#eventsBoard'],
    ['overview','#overview'],['profile','#profile']]) {
    await page.evaluate(t=>window.onHuinengReminder(t),target)
    await page.locator(selector).waitFor({state:'visible'})
    if (target==='orders') assert.equal(await page.locator('#orderSearch').inputValue(),'')
  }
  await page.evaluate(()=>{
    Object.assign(alertState,{canOrder:false,blocked:true,pending:true})
    window.onHuinengAlerts()
  })
  assert.ok(await page.locator('#orderAlerts').isHidden())
  assert.ok(await page.locator('#alertLevel').isDisabled())
  assert.ok(await page.locator('#alarmQuiet').isDisabled())
  assert.ok(await page.locator('#alertSettings').isVisible())
  await page.evaluate(()=>{ alertState.canAlarm = false; window.onHuinengAlerts() })
  assert.ok(await policy.isHidden())
  await page.evaluate(()=>{ sample = true; window.onHuinengAlerts() })
  assert.ok(await page.locator('#alertOptions').isHidden())
  assert.deepEqual(await page.evaluate(()=>window.unexpected),[])
  assert.deepEqual(errors,[])
  await page.close()
}

try {
  for (const width of [320,393,940,1280]) await exercise(width)
  console.log('Notification settings, quiet hours, custom pickers, diagnostics, permissions, widget and destinations passed.')
} finally { await browser.close() }
