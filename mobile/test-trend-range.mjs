// Local fixtures, independent of gateway availability. Run with node mobile/test-trend-range.mjs.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'

const path = name => fileURLToPath(new URL('www/'+name,import.meta.url))
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const errors = []
try {
  for (const [width,height] of [[320,568],[412,915],[820,1100],[1220,768]]) {
    const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,
      reducedMotion:width===320 ? 'reduce' : 'no-preference',timezoneId:'Asia/Shanghai'})
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.setContent('<meta name="viewport" content="width=device-width">'+
      '<div id="overview"></div><div id="overlay"><section id="sheet"><header>测点详情</header>'+
      '<div id="detailTrend"></div></section></div>')
    for (const name of ['mobile','dashboard','trend','tablet','motion'])
      await page.addStyleTag({path:path(name+'.css')})
    await page.addScriptTag({path:path('trend.js')})
    await page.evaluate(width=>{
      if (width>=600) document.body.classList.add('tablet')
      if (width>=960) document.body.classList.add('wide','docked')
      const first = Date.parse('2026-01-01T23:59:30+08:00')
      const sample = (i,value)=>({time:first+i*10000,value,backfilled:i===2})
      const series = [20,-5,0,null,3,7].map((v,i)=>sample(i,v))
      series.push(sample(12,1))
      window.reads = 0
      window.station = {async request(origin,url) {
        reads++
        const query = new URLSearchParams(url.split('?')[1])
        const point = query.get('point')
        const hours = +query.get('hours')
        if (hours===24) return {status:403}
        const samples = hours===6 ? [sample(1,10)] : series
        return {status:200,data:{point,stepMs:10000,unit:'kW',samples}}
      }}
      window.mount = (key,id='in1.p')=>monitorTrend.mount(
        document.querySelector(key==='overview' ? '#overview' : '#detailTrend'),
        {point:{id,name:'有功功率',unit:'kW'},manual:true,origin:'https://fixture.invalid',
          key,sample:null,epoch:1})
      mount('overview')
      mount(width>=600 ? 'device' : 'detail')
      let now = first
      Date.now = ()=>now
      window.roll = loss=>{
        now += 60000
        if (loss) series.splice(0,3)
        else series.shift()
        series.push(sample(series.length+15,101))
        monitorTrend.refresh()
      }
    },width)
    const scope = page.locator('#detailTrend')
    const slider = scope.locator('input[type=range]')
    const start = slider.first(), end = slider.last()
    const toggle = scope.locator('.ht-range-toggle')
    const footer = scope.locator('.ht-range-footer')
    const stats = ()=>scope.locator('.ht-range-stats dd').allTextContents()
    const tap = name=>scope.getByRole('button',{name,exact:true}).tap()
    const chart = scope.locator('canvas')
    await toggle.waitFor()
    assert.equal(await page.locator('#overview .ht-range').count(),0)
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    await toggle.tap()
    assert.deepEqual(await stats(),['-19','25','4.333'])
    assert.match(await footer.innerText(),/有效 6 条 · 含补传 1 条 · 有缺测/)
    assert.deepEqual(await toggle.locator('small').allTextContents(),['kW','2分'])
    assert.match(await start.getAttribute('aria-valuetext'),/01\/01 23:59:30/)
    assert.match(await end.getAttribute('aria-valuetext'),/01\/02 00:01:30/)
    await start.tap()
    assert.ok(Number(await start.inputValue())>0)
    await tap('全时段')
    await start.press('ArrowRight')
    await end.press('ArrowLeft')
    assert.deepEqual(await stats(),['+12','12','1.25'])
    assert.match(await scope.locator('.ht-readout').innerText(),/7 kW/)
    await scope.locator('.ht-list summary').tap()
    const active = scope.locator('.ht-rows [aria-pressed=true]')
    assert.equal(await active.getAttribute('data-index'),'5')
    await scope.locator('.ht-list summary').tap()
    await chart.press('ArrowLeft')
    await chart.press('ArrowLeft')
    assert.equal(await scope.getByRole('button',{name:'设为终点'}).isDisabled(),true)
    assert.equal(await scope.getByRole('button',{name:'设为起点'}).isDisabled(),true)
    await chart.press('ArrowLeft')
    await tap('设为终点')
    assert.deepEqual(await stats(),['+5','5','-2.5'])
    assert.doesNotMatch(await footer.innerText(),/有缺测/)
    await start.press('End')
    assert.equal(await start.inputValue(),'1')
    await end.press('Home')
    assert.equal(await end.inputValue(),'2')
    await tap('全时段')
    await chart.press('Home')
    await chart.press('ArrowRight')
    await tap('设为起点')
    await end.press('ArrowLeft')
    assert.deepEqual(await stats(),['+12','12','1.25'])
    assert.equal(await page.evaluate(()=>reads),1)
    await page.evaluate(()=>roll(false))
    await footer.getByText(/有效 4 条/).waitFor()
    assert.equal(await start.inputValue(),'0')
    assert.equal(await end.inputValue(),'3')
    assert.deepEqual(await stats(),['+12','12','1.25'])
    await toggle.tap()
    await toggle.tap()
    assert.deepEqual(await stats(),['+12','12','1.25'])
    assert.deepEqual(await page.locator('#sheet,.ht-range,.ht-range-row,.ht-range-footer').evaluateAll(
      els=>els.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
    await page.evaluate(()=>roll(true))
    await footer.getByText(/原选点已失效/).waitFor()
    await tap('6小时')
    assert.equal(await toggle.isVisible(),false)
    await tap('1小时')
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    await tap('24小时')
    await scope.getByText('没有历史数据查看权限').waitFor()
    assert.equal(await toggle.isVisible(),false)
    await page.evaluate(()=>{monitorTrend.reset();mount('detail','in1.s')})
    await chart.waitFor()
    assert.equal(await toggle.isVisible(),false)
    await page.close()
    console.log('Interval statistics passed',width)
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
