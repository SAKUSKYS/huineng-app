// Exercise the dynamic inspection form without a station or a native picker.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/',import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const site = 'https://monitor.example.com'
const device = '1号进线'
async function exercise(browser,width,height,timezoneId) {
  const page = await browser.newPage({viewport:{width,height},timezoneId,hasTouch:true,isMobile:true,
    reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(4500)
  const errors = []
  let offline = false
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url = route.request().url(), file = url.slice(base.length)
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    errors.push('Unexpected URL '+url)
    return route.abort()
  })
  await page.exposeFunction('readStation',({method,path,origin})=>{
    if (origin!==site || method!=='GET') errors.push(method+' '+path)
    if (offline) return [0,{error:'连接中断'}]
    switch (path) {
      case '/api/session': return [200,{mode:'authenticated',user:{username:'operator',
        permissions:['monitor.view','alarms.view','inspections.view','inspections.manage']}}]
      case '/api/telemetry': return [200,{...fixture.telemetry,timestamp:Date.now()}]
      case '/api/alarms': return [200,fixture.alarms]
      case '/api/inspections': return [200,{plans:[],devices:[device]}]
      case '/api/inspection-records': return [200,{records:[],devices:[device]}]
    }
    if (!path.startsWith('/api/history?')) errors.push('Unexpected path '+path)
    return [403,{}]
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
  },site)
  const $ = key=>page.locator(key)
  const due = $('#ipForm [name=nextDue]')
  const dialog = $('#calendarDialog')
  const day = value=>dialog.locator('[data-date="'+value+'"]')
  const tap = text=>dialog.getByRole('button',{name:text,exact:true}).tap()
  const back = ()=>page.evaluate(()=>window.onHuinengBack())
  const closed = async()=>{
    await dialog.waitFor({state:'detached'})
    assert.equal(await due.getAttribute('aria-expanded'),'false')
  }
  async function layout() {
    const result = await dialog.evaluate(root=>{
      const bounds = root.getBoundingClientRect()
      return {top:bounds.top,bottom:innerHeight-bounds.bottom,clipped:root.scrollHeight>root.clientHeight+1,
        overflow:[root,...root.querySelectorAll('*'),...document.querySelectorAll('.ip-schedule,.cal-field,.cal-face')]
          .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.className || el.tagName)}
    })
    assert.deepEqual(result.overflow,[],width+'px '+JSON.stringify(result))
    assert.equal(result.clipped,false)
    assert(result.top>=-1 && result.bottom>=-1)
    if (width<600) assert(Math.abs(result.bottom)<1)
    else assert(Math.abs(result.top-result.bottom)<2)
  }
  try {
    await page.goto(base+'index.html')
    await page.waitForFunction(()=>feed?.at && alarmFeed?.at)
    await page.evaluate(()=>{ $('interval').value='0'; schedule() })
    await $('nav [data-tab=alarms]').tap()
    await $('#inspectionsTab').tap()
    await $('#newPlan:enabled').tap()
    const deviceField = $('#ipForm [name=device]')
    const picker = $('#choicePanel')
    await deviceField.tap()
    await picker.waitFor()
    assert.equal(await dialog.count(),0)
    await back()
    await picker.waitFor({state:'detached'})
    await deviceField.tap()
    await picker.getByRole('option',{name:device,exact:true}).tap()
    assert.equal(await deviceField.inputValue(),device)
    await $('#ipForm [name=name]').fill('进线巡检')
    await $('#ipForm [name=checklist]').fill('柜门闭锁')
    assert.equal(await due.getAttribute('type'),'date')
    assert.equal(await due.isEditable(),true)
    await due.fill('2024-02-28')
    assert.equal(await $('.cal-value').innerText(),'2024-02-28')
    assert(await $('#ipSave').isEnabled())
    await due.evaluate(input=>{
      window.calendarChanges = []
      for (const key of ['input','change']) input.addEventListener(key,e=>window.calendarChanges.push(e.type))
      input.addEventListener('click',e=>{ window.preventedDate=e.defaultPrevented })
    })
    await due.tap()
    await dialog.waitFor()
    assert.equal(await page.evaluate(()=>window.preventedDate),true)
    assert.equal(await dialog.locator('.cal-days small').allTextContents().then(x=>x.join('')),'一二三四五六日')
    assert.equal(await day('2024-02-01').evaluate(el=>[...el.parentElement.children].indexOf(el)%7),3)
    await layout()
    await day('2024-02-29').tap()
    assert.equal(await day('2024-02-29').getAttribute('aria-pressed'),'true')
    assert.equal(await due.inputValue(),'2024-02-28')
    await back()
    await closed()
    assert.equal(await due.inputValue(),'2024-02-28')
    assert.deepEqual(await page.evaluate(()=>window.calendarChanges),[])
    await due.click()
    await day('2024-02-29').click()
    await tap('确定')
    await closed()
    assert.deepEqual(await page.evaluate(()=>window.calendarChanges),['input','change'])
    assert.equal(await due.evaluate(input=>new FormData(input.form).get(input.name)),'2024-02-29')
    await deviceField.press('Enter')
    await picker.waitFor()
    assert.equal(await dialog.count(),0)
    await page.keyboard.press('Escape')
    await picker.waitFor({state:'detached'})
    await due.press('Alt+ArrowDown')
    assert.equal(await picker.count(),0)
    await page.keyboard.press('ArrowRight')
    assert.equal(await day('2024-03-01').getAttribute('aria-pressed'),'true')
    await page.keyboard.press('Escape')
    await closed()
    assert.equal(await due.inputValue(),'2024-02-29')
    await due.press('Enter')
    await tap('2024 年')
    await layout()
    await tap('2025')
    await tap('12 月')
    await day('2025-12-31').tap()
    await page.keyboard.press('ArrowRight')
    await tap('确定')
    assert.equal(await due.inputValue(),'2026-01-01')
    await due.tap()
    await tap('1 月')
    await back()
    await day('2026-01-01').waitFor()
    await tap('今天')
    const local = await page.evaluate(()=>date(Date.now(),true).slice(0,10))
    assert.equal(await day(local).getAttribute('aria-current'),'date')
    await tap('取消')
    assert.equal(await due.inputValue(),'2026-01-01')
    await due.evaluate(input=>{ input.min='2024-02-10'; input.max='2024-03-02'; input.step='2' })
    await due.fill('2024-02-10')
    await due.tap()
    assert(await dialog.getByRole('button',{name:'上一月'}).isDisabled())
    assert(await day('2024-02-09').isDisabled())
    assert(await day('2024-02-10').isEnabled())
    assert(await day('2024-02-11').isDisabled())
    await page.keyboard.press('ArrowRight')
    assert.equal(await day('2024-02-12').getAttribute('aria-pressed'),'true')
    await tap('下一月')
    assert(await dialog.getByRole('button',{name:'下一月'}).isDisabled())
    assert(await day('2024-03-01').isEnabled())
    assert(await day('2024-03-02').isDisabled())
    await day('2024-03-01').tap()
    await tap('确定')
    assert(await due.evaluate(input=>input.validity.valid))
    await due.tap()
    await page.evaluate(()=>refresh())
    await dialog.waitFor()
    offline = true
    await page.evaluate(()=>refresh())
    await closed()
    assert.equal(await due.inputValue(),'2024-03-01')
    offline = false
    await page.evaluate(()=>refresh())
    await due.tap()
    await dialog.waitFor()
    await due.evaluate(input=>{ input.disabled=true })
    await closed()
    await due.evaluate(input=>{ input.disabled=false;input.readOnly=true })
    await due.tap()
    assert.equal(await dialog.count(),0)
    await due.evaluate(input=>{ input.readOnly=false })
    await due.tap()
    await dialog.waitFor()
    await page.evaluate(()=>closeSheet())
    await dialog.waitFor({state:'detached'})
    await $('#newPlan').tap()
    await deviceField.tap()
    await picker.waitFor()
    await page.evaluate(()=>closeSheet())
    await picker.waitFor({state:'detached'})
    await $('#newPlan').tap()
    await due.tap()
    await dialog.waitFor()
    await page.evaluate(()=>clear())
    assert.equal(await dialog.count(),0)
    assert.equal(await page.evaluate(()=>window.calendar.back()),false)
  } finally {
    await page.close()
    assert.deepEqual(errors,[])
  }
}
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await exercise(browser,320,568,'Asia/Shanghai')
  await exercise(browser,1158,772,'America/Los_Angeles')
  await exercise(browser,740,360,'Pacific/Auckland')
  await exercise(browser,568,320,'Asia/Shanghai')
  console.log('Calendar passed: touch, mouse, keyboard, leap day, date constraints, form events and cleanup')
} finally {
  await browser.close()
}
