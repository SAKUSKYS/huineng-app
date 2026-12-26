// Offline layout regression checks. The real WebGL renderer is tested in test-tablet.mjs.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const output = new URL('../.qa/android-ui/',import.meta.url)
const capture = process.argv.includes('--capture')
const live3D = process.argv.includes('--webgl')
if (live3D) await import('./build-twin.mjs')
if (capture) await mkdir(output,{recursive:true})
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge',args:live3D ? ['--enable-unsafe-swiftshader'] : []})
const errors = []
try {
  for (const [width,height] of [[320,568],[390,844],[600,864],[720,1024],[813,1150],[960,600],[1219,764]]) {
    const page = await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
    const tablet = width >= 600
    page.setDefaultTimeout(4500)
    page.on('pageerror',error => errors.push(width+' '+error.message))
    await page.addInitScript(webgl => {
      window.HuinengNative = {isDebugBuild:()=>true}
      if (!webgl) window.HuinengTwin = {create(){ return {update(){},select(){},dispose(){}} }}
    },live3D)
    await page.route('**/*',route => {
      const url = route.request().url()
      const file = url.slice(base.length)
      assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|webp|svg)$/.test(file))
      const asset = file==='tablet-twin.js' ? '../.qa/android-tools/'+file : 'www/'+file
      return route.fulfill({path:fileURLToPath(new URL(asset,import.meta.url))})
    })
    const rect = selector => page.locator(selector).first().boundingBox()
    const tap = selector => page.locator(selector).first().tap()
    const check = async name => {
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
      const wide = await page.evaluate(()=>Array.from(document.querySelectorAll(
        '#monitor,#content,nav,#overview,#powerHero,#branchPower,#analysis,#powerPanel,.lp-picker,.lp-plot,#alarms,#alarmStats,#alarmList,.pm-board,#modelInspector,.tw-picker'
      )).filter(node=>node.clientWidth && node.scrollWidth>node.clientWidth+1).map(node=>node.id || node.className))
      if (wide.length) errors.push([width,name,wide])
      if (capture) await page.screenshot({path:fileURLToPath(new URL('layout-'+width+'-'+name+'.png',output))})
    }
    const expect = (condition,reason) => { if (!condition) errors.push(width+' '+reason) }
    await page.goto(base+'index.html')
    await tap('#example')
    await page.locator('#showDevices').waitFor()
    if (tablet && live3D) await page.locator('#twinStage canvas').first().waitFor()
    await check('overview')
    const navEnd = await rect('nav [data-tab="profile"]')
    expect(navEnd.y+navEnd.height<=height+1,'last navigation button clipped')
    if (tablet) {
      const rail = await rect('#twinDeck')
      if (width < 960) expect(rail.width >= (await rect('#overview')).width-1,'portrait 3D canvas cramped')
      const strip = await rect('#twDevices')
      const badge = await rect('.tw-device')
      expect(Math.abs(strip.width-Math.round(strip.width/badge.width)*badge.width)<1,'partial device in strip')
      await tap('.tw-picker [aria-label="下一组设备"]')
      expect(await page.locator('#twDevices').evaluate(n=>n.scrollLeft>0),'device paging')
      await tap('.tw-picker [aria-label="上一组设备"]')
    }
    await tap('#flowToggle')
    const heading = await rect('#flowPanel')
    const rank = await rect('#ranking')
    expect(rank.x===heading.x && Math.abs(rank.y-heading.y-heading.height)<2,'detached ranking')
    await check('ranking')
    if (width>=960) {
      await tap('[data-tab=spatial]')
      await page.locator('#modelInspector').evaluate(el=>{el.scrollTop=90})
      const before = await page.locator('#modelInspector').evaluate(el=>el.scrollTop)
      await page.evaluate(()=>window.tablet.update())
      expect(await page.locator('#modelInspector').evaluate(el=>el.scrollTop)===before,'refresh lost 3D reading position')
    }
    await tap('[data-tab=devices]')
    await tap('#deviceDiagramView')
    await check('diagram')
    if (width<600) {
      const bus = await rect('.pm-bus:last-child')
      expect(bus.y+bus.height <= (await rect('nav')).y+1,'low-voltage bus clipped')
    }
    if (width>=960) {
      const lower = await rect('.pm-bus:last-child')
      expect(lower.y+lower.height<=height,'tablet low-voltage bus clipped')
      await tap('.pm-main')
      await check('diagram-dock')
      const after = await rect('.pm-bus:last-child')
      expect(after.y+after.height<=height,'docked tablet low-voltage bus clipped')
      const active = await rect('.pm-main')
      const caption = await rect('.pm-main+.pm-title')
      expect(active.y+active.height<=caption.y+1,'low-voltage title inside highlight')
      await tap('#close')
    }
    await tap('[data-tab=analysis]')
    await check('load')
    expect((await rect('.lp-select')).width>=180,'power point label clipped')
    const stats = await rect('.lp-summary')
    const plot = await rect('.lp-plot')
    expect(stats.y>=plot.y+plot.height-1,'chart overlaps stats')
    if (width >= 960 && height < 680) expect(stats.y+stats.height<=height,'short tablet hides peak values')
    await tap('[data-mode=compare]')
    await check('comparison')
    if (width>=960) {
      const chart = await rect('.hc-plot')
      const legend = await rect('.hc-legend')
      expect(legend.x > chart.x + chart.width-1,'comparison selectors not beside plot')
    }
    await tap('[data-tab=alarms]')
    await tap('#alarmStatsToggle')
    await check('alarms')
    if (width>=811) {
      const summary = await rect('#alarmStats')
      const list = await rect('#alarmList')
      expect(list.x>=summary.x+summary.width && list.y<summary.y+170,'alarm filters displaced the list')
    }
    if (width >= 960) {
      await tap('#alarmList .row')
      await check('alarm-dock')
      const active = await rect('#alarmList .row.current')
      const content = await rect('#content')
      expect(active && active.y>=content.y-1 && active.y+active.height<=content.y+content.height+1,'active alarm outside dock')
      const dock = await rect('#sheet')
      const list = await rect('#alarmList')
      expect(list.x+list.width<=dock.x,'alarm list covered by dock')
    }
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('Phone and tablet layouts passed for overview, diagram, ranking, load and alarms.')
} finally {
  await browser.close()
}
