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
    }
    function set(key,value) {
      state[key] = value
      window.onHuinengAlerts()
    }
    window.HuinengAlerts = {
      status:()=>JSON.stringify(state), configure:v=>set('level',v), configureTask:set,
      duty:v=>set('duty',v), showWidget:v=>set('widget',v), pinWidget:()=>window.onHuinengPinUnavailable(),
    }
  })
  await page.goto(base+'index.html')
  await page.locator('nav button[data-tab=profile]').click()
  for (const id of ['alertLevel','orderAlerts','planAlerts','onDutyAlerts','widgetDisplay']) {
    await page.locator('#'+id).selectOption('1')
    assert.equal(await page.locator('#'+id).inputValue(),'1')
  }
  assert.deepEqual(await page.evaluate(()=>['level','orders','plans','duty','widget'].map(k=>alertState[k])),
    [1,true,true,true,true])
  await page.locator('#pinWidget').click()
  assert.match(await page.locator('#alertOptions').innerText(),/长按桌面/)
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
  assert.ok(await page.locator('#alertSettings').isVisible())
  await page.evaluate(()=>{ sample = true; window.onHuinengAlerts() })
  assert.ok(await page.locator('#alertOptions').isHidden())
  assert.deepEqual(await page.evaluate(()=>window.unexpected),[])
  assert.deepEqual(errors,[])
  await page.close()
}

try {
  for (const width of [320,393,940]) await exercise(width)
  console.log('Notification settings, permission states, widget fallback and five destinations passed.')
} finally { await browser.close() }
