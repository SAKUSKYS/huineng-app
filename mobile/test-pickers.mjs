// Touch and keyboard regression against the packaged app. The station bridge
// returns the bundled fixture, and no request can leave the browser.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const base = 'https://appassets.androidplatform.net/www/'
const assets = new URL('www/',import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const capture = process.argv.includes('--capture')
const output = new URL('../.qa/android-ui/',import.meta.url)
if (capture) await mkdir(output,{recursive:true})

async function exercise(browser,width,height) {
  const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  const errors = []
  page.setDefaultTimeout(4800)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',msg=>{ if (msg.type()==='error') errors.push(msg.text().slice(0,180)) })
  await page.route('**/*',route=>{
    const url = route.request().url()
    const file = url.slice(base.length)
    assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(?:js|css|html|json|webp|svg)$/.test(file))
    return route.fulfill({path:fileURLToPath(new URL(file,assets))})
  })
  await page.addInitScript(data=>{
    const origin = 'https://monitor.example.com'
    const mock = window.pickerTest = {calls:[],changes:[],unexpected:[],expired:false}
    for (const type of ['input','change']) document.addEventListener(type,e=>{
      if (e.target instanceof HTMLSelectElement) mock.changes.push([type,e.target.value])
    },true)
    // The tablet renderer itself is exercised by test-tablet.mjs.
    window.HuinengTwin = {create:()=>({update(){},select(){},dispose(){}})}
    window.HuinengNative = {
      savedStation:()=>JSON.stringify({origin,name:'配电房'}), clearSession(){},
      request(raw) {
        const req = JSON.parse(raw)
        const {id,path,method} = req
        if (req.origin!==origin || method!=='GET') mock.unexpected.push([method,path])
        mock.calls.push(path)
        const reply = (status,body)=>setTimeout(()=>window.onHuinengResponse(id,status,structuredClone(body)),0)
        if (path==='/api/session') return reply(200,{mode:'authenticated',user:{
          username:'viewer',permissions:['monitor.view','devices.view','analysis.view','alarms.view']}})
        if (mock.expired) return reply(401,{})
        if (path==='/api/telemetry') {
          data.telemetry.delivery.staleMs = 180000
          return reply(200,data.telemetry)
        }
        if (path==='/api/alarms') return reply(200,data.alarms)
        if (path.startsWith('/api/history?')) {
          const params = new URL(path,origin).searchParams
          const point = params.get('point')
          if (params.get('resolution')==='5m') return reply(200,{point,unit:'kW',stepMs:300000,samples:[]})
          const history = data.history[point]?.[params.get('hours')]
          if (history) return reply(200,history)
        }
        return reply(404,{})
      },
    }
  },fixture)

  const $ = selector=>page.locator(selector)
  const panel = $('dialog#choicePanel')
  const options = panel.locator('button[role=option]')
  const search = panel.locator('input[type=search]')
  const closed = ()=>panel.waitFor({state:'hidden'})
  const nav = tab=>$('nav [data-tab="'+tab+'"]').tap()
  const option = name=>options.filter({hasText:name})
  const back = async()=>{
    assert.equal(await page.evaluate(()=>window.onHuinengBack()),true)
    await closed()
  }
  const logged = ()=>page.evaluate(()=>window.pickerTest.changes)
  const changed = async (selector,value)=>{
    await closed()
    assert.equal(await $(selector).inputValue(),value,selector)
    assert.deepEqual(await logged(),[['input',value],['change',value]],selector+' change events')
  }
  async function layout(name) {
    const issues = await panel.evaluate(el=>{
      const result = []
      const frame = el.getBoundingClientRect()
      if (frame.x< -1 || frame.y< -1 || frame.right>innerWidth+1 || frame.bottom>innerHeight+1)
        result.push('outside viewport')
      if (!el.open || !el.contains(document.activeElement)) result.push('focus outside picker')
      for (const item of [el,...el.querySelectorAll('button,input,[role=listbox]')]) {
        if (item.clientWidth && item.scrollWidth>item.clientWidth+1 && item.type!=='search')
          result.push(item.id || item.className || item.tagName)
      }
      return result
    })
    assert.deepEqual(issues,[],width+' '+name)
    if (capture) await page.screenshot({path:fileURLToPath(new URL('picker-'+width+'-'+name+'.png',output))})
  }
  async function open(selector,action='tap') {
    const control = $(selector)
    const source = await control.evaluate(el=>{
      window.pickerTest.changes = []
      return {name:el.tagName,count:el.options.length,current:el.selectedOptions[0]?.textContent}
    })
    assert.equal(source.name,'SELECT')
    if (action==='tap') await control.tap()
    else if (action==='click') await control.click()
    else await control.press(action)
    await panel.waitFor()
    assert.equal(await options.count(),source.count,selector)
    assert.equal(await search.isVisible(),source.count>=9,selector+' search threshold')
    const selected = panel.locator('button[role=option][aria-selected=true]')
    assert.equal(await selected.count(),1,selector)
    assert.equal(await panel.locator('button[role=option][aria-selected=false]').count(),source.count-1)
    assert.ok((await selected.textContent()).includes(source.current),selector+' current choice')
    assert.deepEqual(await logged(),[],selector+' opening changed selection')
  }

  try {
    await page.goto(base+'index.html')
    await page.waitForFunction(()=>feed?.data && alarmFeed?.data && !loading)
    await nav('profile')
    // Simulate one unavailable choice on the real refresh-frequency setting.
    await $('#interval').evaluate(el=>{ el.options[1].disabled = true })
    await open('#interval')
    await layout('interval')
    const blocked = option('15 秒')
    assert.equal(await blocked.isDisabled(),true)
    const target = await blocked.boundingBox()
    await page.touchscreen.tap(target.x+target.width/2,target.y+target.height/2)
    assert.equal(await panel.isVisible(),true)
    assert.deepEqual(await logged(),[])
    await option('手动').tap()
    await changed('#interval','0')
    await open('#interval','Enter')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    assert.equal(await panel.locator('button[role=option]:focus').textContent(),'30 秒','skip disabled choice')
    await page.keyboard.press('Space')
    await changed('#interval','30')
    await open('#interval','Space')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await changed('#interval','0')

    await nav('points')
    await open('#quality')
    await option('越限告警').tap()
    await changed('#quality','alarm')
    assert.equal(await $('#pointList .point-row').count(),0)
    // Existing callers still use selectOption on the original element.
    await $('#quality').selectOption('valid')
    assert.ok(await $('#pointList .point-row').count()>0)
    await open('#quality')
    await page.keyboard.press('Escape')
    await closed()
    assert.equal(await $('#points').isVisible(),true)
    assert.deepEqual(await logged(),[])
    await open('#quality')
    await $('#quality').evaluate(s=>{ s.disabled=true })
    await closed()
    assert.deepEqual(await logged(),[])
    await $('#quality').evaluate(s=>{ s.disabled=false })
    await open('#device')
    await layout('devices')
    await search.fill('不存在的设备')
    assert.equal(await panel.locator('button[role=option]:visible').count(),0)
    await search.press('Enter')
    assert.equal(await panel.isVisible(),true)
    await search.fill('空调')
    // A foreground polling cycle must not discard a partially typed query.
    await page.evaluate(()=>refresh())
    assert.equal(await search.inputValue(),'空调')
    assert.equal(await panel.locator('button[role=option]:visible').count(),1)
    await search.press('Enter')
    await changed('#device','空调回路')
    assert.ok(await $('#pointList .point-row[data-point^="out3."]').count()>0)
    assert.equal(await $('#pointList .point-row:not([data-point^="out3."])').count(),0)
    await open('#device')
    assert.equal(await search.inputValue(),'')
    await back()
    assert.equal(await $('#points').isVisible(),true)
    assert.equal(await $('#device').inputValue(),'空调回路')
    assert.deepEqual(await logged(),[])

    await nav('devices')
    await $('#deviceList [data-device="1号进线"]').tap()
    await $('#sheet [data-pane=trend]').tap()
    const historyPoint = '#deviceHistory select[aria-label="设备历史测点"]'
    await open(historyPoint)
    await layout('device-history')
    await back()
    assert.equal(await $('#sheet').isVisible(),true)
    await open(historyPoint)
    await search.fill('功率因数')
    await option('功率因数').tap()
    await changed(historyPoint,'in1.pf')
    await open(historyPoint)
    assert.ok(await panel.locator('[role=listbox]').evaluate(list=>{
      const frame = list.getBoundingClientRect()
      const row = list.querySelector('[aria-selected=true]').getBoundingClientRect()
      return row.top>=frame.top-1 && row.bottom<=frame.bottom+1
    }),'the last selection should scroll into view on reopen')
    await back()
    await $('#close').tap()

    // Compare reconstructs all its transparent selects when a choice changes.
    await nav('analysis')
    await open('#powerPanel .lp-select','click')
    await option('动力回路').click()
    await changed('#powerPanel .lp-select','out1.p')
    await $('[data-mode=compare]').tap()
    await open('.hc-unit')
    await option(/^A$/).tap()
    await changed('.hc-unit','A')
    const firstMetric = '.hc-picker select[aria-label="对比测点 1"]'
    await open(firstMetric)
    await search.fill('out2.ia')
    await layout('measure')
    await option('out2.ia').tap()
    await changed(firstMetric,'out2.ia')
    assert.match(await $('.hc-picker').first().innerText(),/照明回路/)
    await open(firstMetric)
    await page.evaluate(()=>window.choicePicker.back())
    await closed()
    assert.equal(await $('#comparePanel').isVisible(),true)
    assert.deepEqual(await logged(),[])

    // A nested picker must consume just one Android Back or Escape, leaving
    // the enclosing modal open for further edits.
    await $('#shiftReport').tap()
    const circuit = '#shiftEnergy select[aria-label="班次功率测点"]'
    await open(circuit)
    await layout('nested')
    await back()
    assert.equal(await $('#shiftEnergy').isVisible(),true)
    await open(circuit)
    await option('out1.p').tap()
    await changed(circuit,'out1.p')
    await page.waitForFunction(()=>window.pickerTest.calls.some(s=>s.includes('point=out1.p&hours=168')))
    const productionDay = '#shiftEnergy select[aria-label="生产日"]'
    await $(productionDay+':enabled').waitFor()
    await open(productionDay)
    await page.keyboard.press('Escape')
    await closed()
    assert.equal(await $('#shiftEnergy').isVisible(),true)
    await back()
    assert.equal(await $('#shiftEnergy').count(),0)
    assert.equal(await $('#analysis').isVisible(),true)

    if (width>=960) {
      await $('#watchTools [data-watch=edit]').tap()
      const device = '#watchDesk select[aria-label="选择设备"]'
      assert.equal(await $(device+' option').count(),9)
      await open(device)
      await search.fill('out2')
      await option('out2').tap()
      await changed(device,'out2')
      await open('#watchDesk select[aria-label="选择测点"]')
      await back()
      assert.equal(await $('#watchDesk').isVisible(),true)
      await back()
      assert.equal(await $('#watchDesk').count(),0)
    }

    await nav('points')
    await open('#device')
    await search.fill('空调')
    await page.evaluate(async()=>{ window.pickerTest.expired = true; await refresh() })
    await $('#credentials').waitFor()
    await closed()
    assert.deepEqual(await logged(),[])
    assert.deepEqual(await page.evaluate(()=>window.pickerTest.unexpected),[])
    assert.deepEqual(errors,[])
  } finally {
    if (errors.length) console.error(errors)
    await page.close()
  }
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await exercise(browser,320,568)
  await exercise(browser,1219,764)
  console.log('Touch, keyboard, long-list search, dynamic controls, nested Back, expiry and picker layouts passed.')
} finally {
  await browser.close()
}
