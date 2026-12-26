// Local fixture only. Run with node mobile/test-history-list.mjs.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const asset = name => fileURLToPath(new URL('www/'+name,import.meta.url))
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const errors = []
try {
  for (const width of [320,412]) {
    const page = await browser.newPage({viewport:{width,height:660},isMobile:true,hasTouch:true,
      reducedMotion:width === 320 ? 'reduce' : 'no-preference',timezoneId:'Asia/Shanghai'})
    page.setDefaultTimeout(4000)
    page.on('pageerror',e => errors.push(e.message))
    await page.setContent('<meta name="viewport" content="width=device-width"><div id="overview"></div>'+
      '<div id="overlay"><section id="sheet"><header>测点详情</header><div id="host"></div></section></div>')
    for (const style of ['mobile','trend','dashboard','motion']) await page.addStyleTag({path:asset(style+'.css')})
    await page.addScriptTag({path:asset('trend.js')})
    await page.evaluate(() => {
      const time = Date.parse('2026-01-01T23:58:30+08:00')
      const samples = Array.from({length:14},(_,i) => ({
        time:time+(i<8 ? i : i+4)*10000,value:i===5 ? null : i===2 ? -7 : i===3 ? 50 : i,
      }))
      samples[13].backfilled = true
      samples[12].backfilled = 'true'
      samples[11].receivedAt = time+200000
      samples.unshift({...samples[12],value:500,backfilled:true})
      window.advance = () => {
        samples.splice(0,7)
        monitorTrend.refresh()
      }
      window.calls = []
      window.station = {async request(origin,path) {
        calls.push(path)
        const params = new URLSearchParams(path.split('?')[1])
        const point = params.get('point'), hours = Number(params.get('hours'))
        if (hours === 24) return {status:403}
        if (point==='bounds.p' || point==='timeout.p') {
          const points = Array.from({length:360},(_,i)=>({time:time+5000+i*10000,value:i}))
          if (point==='timeout.p') points[359].value = null
          return {status:200,data:{point,unit:'kW',transport:'push',
            samples:[{time,value:null},...points,{time:time+3600000,value:null}]}}
        }
        const rows = point === 'test.p' && hours === 1 ? samples : [{time,value:0}]
        return {status:200,data:{point,unit:'kW',samples:rows,stepMs:10000,transport:'push'}}
      }}
      window.mount = (key,id='test.p') => monitorTrend.mount(document.querySelector(key === 'overview' ? '#overview' : '#host'),
        {key,point:{id,name:'有功功率',unit:'kW'},epoch:1,sample:null,origin:'https://fixture.invalid',manual:true})
      mount('overview')
      mount('detail')
    })
    const host = page.locator('#host'), chart = host.locator('canvas'), panel = host.locator('.ht-list')
    const rows = panel.locator('.ht-rows button')
    const tools = panel.locator('.ht-tools button')
    const pages = panel.locator('select')
    const selected = rows.and(page.locator('[aria-pressed=true]'))
    const tap = name => host.getByRole('button',{name,exact:true}).tap()
    const calls = () => page.evaluate(() => calls.length)
    const checkIndex = async i => {
      assert.equal(await chart.getAttribute('aria-valuenow'),String(i))
      assert.equal(await selected.getAttribute('data-index'),String(i))
    }
    await panel.waitFor()
    assert.equal(await page.locator('#overview .ht-list').count(),0)
    assert.equal(await calls(),1)
    await panel.locator('summary').tap()
    await rows.first().waitFor()
    assert.equal(await rows.count(),6)
    assert.equal(await panel.locator('.ht-fill').count(),1)
    assert.equal(await panel.locator('summary small').innerText(),'有效 13 条')
    assert.equal(await rows.first().getAttribute('data-index'),'14')
    await rows.first().tap()
    await checkIndex(14)
    assert.match(await host.locator('.ht-readout').innerText(),/13 kW · 补传/)
    await tap('峰值')
    await checkIndex(3)
    await tap('谷值')
    await checkIndex(2)
    await tap('缺测 2')
    await checkIndex(8)
    assert.match(await selected.innerText(),/01\/01 23:59:40.*01\/02 00:00:30[\s\S]*缺测区间/s)
    await tap('缺测 2')
    await checkIndex(5)
    await tools.last().tap()
    await checkIndex(5)
    assert.equal(await rows.first().getAttribute('data-index'),'0')
    await tap('下一页')
    assert.equal(await selected.count(),0)
    assert.equal(await rows.first().getAttribute('data-index'),'6')
    await pages.selectOption({index:2})
    assert.equal(await rows.count(),3)
    assert.equal(await panel.getByText('下一页').isDisabled(),true)
    await chart.press('Home')
    await checkIndex(0)
    await chart.press('End')
    await checkIndex(14)
    await tap('上一个读数')
    await checkIndex(13)
    await page.evaluate(() => mount('detail'))
    await checkIndex(13)
    assert.equal(await calls(),1)
    assert.ok(await page.locator('#sheet').evaluate(s => s.scrollWidth <= s.clientWidth))
    await tap('6小时')
    assert.equal(await panel.evaluate(p => p.open),false)
    await panel.locator('summary').tap()
    await rows.first().waitFor()
    assert.equal(await rows.count(),1)
    assert.equal(await panel.getByText('无缺测').isDisabled(),true)
    assert.equal(await pages.isVisible(),false)
    await tap('1小时')
    await panel.locator('summary').tap()
    await rows.first().waitFor()
    assert.equal(await rows.first().getAttribute('data-index'),'14')
    await page.evaluate(() => mount('detail','other.p'))
    assert.equal(await panel.evaluate(p => p.open),false)
    await tap('24小时')
    await host.getByText('没有历史数据查看权限').waitFor()
    assert.equal(await panel.isVisible(),false)
    await page.evaluate(() => {
      document.querySelector('#host').outerHTML = '<div id="host"></div>'
      mount('device')
    })
    await panel.locator('summary').tap()
    await rows.first().tap()
    await checkIndex(14)
    const original = await selected.innerText()
    await page.evaluate(() => advance())
    await panel.getByText('有效 8 条').waitFor()
    await checkIndex(8)
    assert.equal(await selected.innerText(),original)
    await page.evaluate(() => {
      document.querySelector('#host').outerHTML = '<div id="host"></div>'
      mount('device')
    })
    assert.equal(await panel.evaluate(p => p.open),false)
    assert.equal(await host.locator('.ht-inspector').isVisible(),false)
    await page.evaluate(() => {monitorTrend.reset(); mount('detail','bounds.p')})
    await panel.locator('summary').tap()
    await panel.getByText('有效 360 条').waitFor()
    assert.equal(await panel.getByText('无缺测').isDisabled(),true)
    await page.evaluate(() => mount('detail','timeout.p'))
    await panel.locator('summary').tap()
    await panel.getByText('有效 359 条').waitFor()
    await panel.getByRole('button',{name:'缺测 1',exact:true}).tap()
    await checkIndex(359)
    await page.evaluate(() => monitorTrend.reset())
    assert.equal(await page.locator('.hn-trend').count(),0)
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('History list passed at 320px and 412px')
} finally {
  await browser.close()
}
