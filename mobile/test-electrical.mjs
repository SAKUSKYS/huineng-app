import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'

const web = new URL('www/',import.meta.url)
const base = 'https://appassets.androidplatform.net/www/'
const output = new URL('../.qa/android-ui/',import.meta.url)
await mkdir(output,{recursive:true})
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  for (const [width,height] of [[320,568],[390,844],[813,1110],[1219,764]]) {
    const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true})
    page.setDefaultTimeout(4800)
    const faults = []
    page.on('pageerror',error=>faults.push(error.message))
    await page.route('**/*',route=>{
      const url = route.request().url()
      if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
      const file = url.slice(base.length)
      assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(?:js|css|html|json|webp|svg)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    })
    await page.addInitScript(()=>{ window.HuinengNative={isDebugBuild:()=>true} })
    const $ = q => page.locator(q)
    const tap = q => $(q).first().tap()
    const shot = async name => {
      await page.waitForTimeout(520)
      const size = await page.evaluate(()=>{
        const bad = Array.from(document.querySelectorAll('#content,#sheet,.pq-grid,.pm-board,.pm-converter'))
          .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2)
        return bad.map(e=>[e.className,e.id,e.scrollWidth,e.clientWidth])
      })
      assert.deepEqual(size,[],name+' '+width+': '+JSON.stringify(size))
      await page.screenshot({path:fileURLToPath(new URL(width+'-'+name+'.png',output))})
    }
    await page.goto(base+'index.html')
    await tap('#example')
    await tap('[data-tab=devices]')
    await $('#deviceSearch').fill('out1')
    assert.equal(await $('#deviceList .device-row').count(),1)
    assert.equal(await $('#deviceList mark').innerText(),'out1')
    await tap('#deviceDiagramView')
    assert.equal(await $('#powerMapPanel [data-device]').count(),9)
    await shot('diagram')
    await tap('.pm-tools button:last-child')
    assert.match(await $('#powerMapPanel').innerText(),/℃/)
    await tap('.pm-main')
    await tap('[data-pane=trend]')
    await tap('#deviceTrend summary')
    await shot('map-trend')
    await tap('#close')
    await page.evaluate(()=>{feed.error='连接失败';render()})
    assert.equal(await $('#powerMapPanel [data-state="合闸"]').count(),0)
    assert.match(await $('.pm-info').innerText(),/失效/)
    await page.evaluate(()=>{ feed.error='';render();window.onHuinengBack() })
    await $('#deviceList').waitFor()
    await tap('[data-tab=analysis]')
    await tap('[data-mode=quality]')
    await $('.pq-trend canvas').waitFor()
    await shot('quality')
    await tap('.pq-cell[data-point="in1.thdi"]')
    await tap('.pq-row[data-point="out1.thdi"]')
    assert.equal(await $('.pq-device').inputValue(),'out1')
    await tap('.pq-toolbar .link')
    assert.match(await $('#pointFields').innerText(),/out1.thdi/)
    await tap('#close')
    await page.evaluate(()=>{feed.error='连接失败';render()})
    assert.equal(await $('.pq-cell:not(.pq-stale)').count(),0)
    await tap('[data-tab=profile]')
    await tap('#switch')
    assert.equal(await $('#powerMapPanel').textContent(),'')
    assert.equal(await $('#qualityPanel').textContent(),'')
    assert.deepEqual(faults,[])
    await page.close()
    console.log('Electrical panels passed',width)
  }
} finally {
  await browser.close()
}
