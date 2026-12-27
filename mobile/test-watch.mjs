// Browser-only integration. All readings come from the bundled fixture and
// all native callbacks run inside the page, without contacting any station.
import './build-twin.mjs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'

const base = 'https://appassets.androidplatform.net/www/'
const fixture = JSON.parse(await readFile(new URL('www/example.json',import.meta.url),'utf8'))
const output = new URL('../.qa/android-ui/',import.meta.url)
await mkdir(output,{recursive:true})
const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge',
  args:['--enable-unsafe-swiftshader']})
const page = await browser.newPage({viewport:{width:1219,height:764},isMobile:true,hasTouch:true})
const errors = []
page.setDefaultTimeout(6500)
page.on('pageerror',error=>errors.push(error.message))
page.on('console',msg=>{ if (msg.type()==='error') errors.push(msg.text().slice(0,180)) })
await page.route('**/*',route=>{
  const url = route.request().url()
  const file = url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(?:js|css|html|json|webp|svg)$/.test(file))
  const asset = file==='tablet-twin.js' ? '../.qa/android-tools/'+file : 'www/'+file
  return route.fulfill({path:fileURLToPath(new URL(asset,import.meta.url))})
})
await page.addInitScript(data=>{
  window.mock = {
    site:'https://example.com', user:'one', prefs:{}, screens:[], writes:[], actions:[],
    key(name) { return [this.site,this.user,name].join('/') },
    telemetry: data.telemetry, events:[], offline:false
  }
  const mock = window.mock
  mock.telemetry.delivery.staleMs = 180000
  window.HuinengNative = {
    savedStation:()=>JSON.stringify({origin:mock.site,name:'测试站'}),
    saveStation:()=>true, clearSession(){}, isDebugBuild:()=>true,
    setWallMode:on=>mock.screens.push(on),
    getPreference:key=>mock.prefs[mock.key(key)] || '',
    putPreference(key,value) {
      if (mock.noSave) return false
      mock.writes.push(key)
      mock.prefs[mock.key(key)] = value
      return true
    },
    request(raw) {
      const {id,path,method} = JSON.parse(raw)
      mock.actions.push({method,path})
      const reply = (status,body)=>setTimeout(()=>window.onHuinengResponse(id,status,structuredClone(body)),0)
      if (path==='/api/session') return reply(200,{mode:'authenticated',
        user:{username:mock.user,permissions:['monitor.view','devices.view','alarms.view','analysis.view']}})
      if (mock.offline) return reply(0,{error:'连接中断'})
      if (path==='/api/telemetry') return reply(200,mock.telemetry)
      if (path==='/api/alarms') return reply(200,{events:mock.events})
      if (path.startsWith('/api/calculated-points')) {
        const now=Date.now()
        const item={id:'calc-'+'c'.repeat(32),name:'支路差额',unit:'kW',gatewayId:'room-gateway',source:'ingest',
          version:1,formula:'[in1.p]-[out1.p]',inputs:['in1.p','out1.p'].map((pointId,i)=>
            ({pointId,unit:'kW',sampleTime:now,value:i?7:12,stale:false})),
          sampleTime:now,value:5,stale:false,reason:'',lastReceivedAt:now}
        if (mock.denyVirtual) return reply(403,{})
        if (path==='/api/calculated-points') return reply(200,{generatedAt:now,items:[item],canHistory:!mock.noTrace})
        if (path.endsWith('?id='+item.id)) return reply(200,{generatedAt:now,item:{...item,version:mock.altered?2:1},
          samples:[{time:now-15000,value:6,breakBefore:false},{time:now-1000,value:5,breakBefore:true}]})
      }
      if (path.startsWith('/api/history?')) {
        if (mock.expired) return reply(401,{})
        const query = new URL(path,mock.site).searchParams
        const history = data.history[query.get('point')]?.[query.get('hours')]
        return reply(history ? 200:404,history || {})
      }
      return reply(404,{})
    }
  }
},fixture)
const open = kind=>page.locator('#watchTools [data-watch="'+kind+'"]').tap()
const back = ()=>page.evaluate(()=>window.onHuinengBack())
const refresh = ()=>page.evaluate(()=>refresh())
const resize = (width,height)=>page.setViewportSize({width,height})
const select = (name,value)=>page.getByLabel(name,{exact:true}).selectOption(value)
const tiles = ()=>page.locator('.wd-tile').evaluateAll(items=>items.map(item=>item.dataset.target))
async function shot(name,fit=false) {
  await page.waitForTimeout(320)
  const overflow = await page.evaluate(fit=>{
    const root = document.getElementById('watchDesk')
    if (!root) return []
    return [root,...root.querySelectorAll('#wdBody,.wd-tile,.wd-table,.wd-chart,.wd-device')].filter(
      e=>e.scrollWidth>e.clientWidth+2 || (fit && e.scrollHeight>e.clientHeight+2)
    ).map(e=>[e.className || e.id,e.scrollWidth,e.clientWidth,e.scrollHeight,e.clientHeight])
  },fit)
  await page.screenshot({path:fileURLToPath(new URL('watch-'+name+'.png',output))})
  assert.deepEqual(overflow,[],name+' overflow')
}
async function reconnect(user,site) {
  await page.evaluate(async ({user,site})=>{
    await leave()
    mock.user = user
    mock.site = site
    $('origin').value = site
    $('connection').requestSubmit()
  },{user,site})
  await page.waitForFunction(()=>feed?.data && alarmFeed?.data && !loading)
}
try {
  await page.goto(base+'index.html')
  await page.waitForFunction(()=>feed?.data && alarmFeed?.data && !loading)
  await page.locator('#twinStage canvas').first().waitFor()
  assert.ok(await page.locator('#watchTools button').evaluateAll(buttons=>buttons.length===4 &&
    buttons.every(b=>b.offsetWidth>=b.scrollWidth && b.offsetHeight===44)))
  await page.locator('#interval').evaluate(el=>{el.value='0'; el.onchange()})
  await open('wall')
  const defaults = await tiles()
  assert.deepEqual(defaults,['in1.p','in1.u','in1.i','in1','out1'])
  assert.deepEqual(await page.evaluate(()=>mock.screens),[true])
  await page.locator('.wd-meter .wd-note').first().waitFor({state:'hidden'})
  await shot('wall',true)
  await resize(1024,650)
  await shot('compact',true)
  await resize(813,1150)
  await shot('portrait',true)
  await resize(1219,764)
  await page.locator('.wd-head').getByText('自定义').tap()
  await shot('edit',true)
  await select('选择设备','out2')
  await select('选择测点','out2.p')
  await page.getByText('添加到看板').tap()
  await page.getByLabel('上移第 6 项').tap()
  await page.getByLabel('移除第 3 项').tap()
  await page.locator('[data-kind="status"]').tap()
  await page.getByText('添加到看板').tap()
  await page.evaluate(()=>{mock.noSave=true})
  await page.getByText('保存并值守').tap()
  await page.getByText(/保存失败/).waitFor()
  await page.evaluate(()=>{mock.noSave=false})
  await page.getByText('保存并值守').tap()
  const saved = ['in1.p','in1.u','in1','out2.p','out1','out2']
  assert.deepEqual(await tiles(),saved)
  await shot('mixed',true)
  await page.evaluate(()=>{mock.offline=true})
  await refresh()
  assert.match(await page.locator('#wdSource').innerText(),/网关上报.*room-gateway.*最后接收.*2026-/s)
  assert.match(await page.locator('#wdSource').innerText(),/缓存失效/)
  assert.match(await page.locator('.wd-curve').first().innerText(),/上次值/)
  await shot('offline',true)
  assert.equal(await back(),true)
  assert.deepEqual(await page.evaluate(()=>mock.screens),[true,false,true,false])
  await page.evaluate(()=>{mock.offline=false})
  await refresh()
  await open('wall')
  assert.deepEqual(await tiles(),saved)
  await page.locator('.wd-head').getByText('退出值守').tap()
  for (const [user,site,expected] of [
    ['two','https://example.com',defaults],['one','https://other.example.com',defaults],
    ['one','https://example.com',saved]
  ]) {
    await reconnect(user,site)
    await open('wall')
    assert.deepEqual(await tiles(),expected)
    await back()
  }

  await open('edit')
  await page.getByRole('button',{name:'新建页'}).tap()
  await page.getByLabel('看板名称').fill('重点回路')
  await select('轮播间隔','15')
  await select('选择设备','out4')
  await page.locator('[data-kind="status"]').tap()
  await page.getByText('添加到看板').tap()
  await page.getByText('保存并值守').tap()
  assert.deepEqual(await tiles(),['out4'])
  await page.getByRole('button',{name:'上一页看板'}).tap()
  assert.deepEqual(await tiles(),saved)
  await shot('rotation',true)
  await page.getByText('暂停轮播').tap()
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+20000})
  await page.waitForTimeout(1100)
  assert.deepEqual(await tiles(),saved)
  await page.getByText('继续轮播').tap()
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+20000})
  await page.getByText('重点回路').waitFor()
  assert.deepEqual(await tiles(),['out4'])
  await back()
  await reconnect('two','https://example.com')
  await open('wall')
  assert.deepEqual(await tiles(),defaults)
  assert.equal(await page.locator('.wd-pages').count(),0)
  await back()
  await reconnect('one','https://example.com')
  await open('wall')
  await page.getByRole('button',{name:'下一页看板'}).tap()
  assert.deepEqual(await tiles(),['out4'])
  await page.locator('.wd-head').getByText('自定义').tap()
  await page.getByText('删除页').tap()
  await page.getByText('确认删除').tap()
  await page.getByText('保存并值守').tap()
  assert.deepEqual(await tiles(),saved)
  await back()

  await open('compare')
  await page.locator('.wd-caption').getByText('添加').tap()
  await select('对比设备 4','out4')
  await shot('compare',true)
  const area = await page.locator('.wd-chart canvas').boundingBox()
  await page.mouse.move(area.x+area.width*.8,area.y+30)
  await page.mouse.down()
  await page.waitForFunction(()=>document.querySelector('.wd-legend small')?.textContent)
  await page.mouse.up()
  await resize(1024,650)
  await shot('compare-compact',true)
  await resize(768,1040)
  await shot('compare-portrait',true)
  await select('对比设备 4','')
  await select('趋势参数',JSON.stringify(['i','A']))
  await page.locator('.wd-legend').getByText('历史读取失败').first().waitFor()
  await page.locator('.wd-chart').getByText('6小时').tap()
  assert.equal(await page.locator('.wd-device').count(),3)
  await back()
  await resize(1219,764)
  await page.evaluate(()=>{
    mock.telemetry.points.find(p=>p.id==='out2.p').quality = 'alarm'
    mock.events = [
      {id:'high',device:'动力回路',pointId:'out1.i',start:Date.now(),message:'电流越限',level:3,end:null},
      {id:'wrong',device:'空调回路',pointId:'missing.p',start:Date.now(),message:'无匹配测点',level:3,end:null},
      {id:'past',device:'空调回路',pointId:'out3.i',start:Date.now()-1000,message:'已恢复',level:3,end:Date.now()}
    ]
  })
  await refresh()
  await page.locator('#twWait').waitFor({state:'hidden'})
  await open('fault')
  await page.locator('#twinStage[data-focus="out1"]').waitFor()
  assert.equal(await page.locator('.tw-device[data-fault-kind=alarm]').count(),2)
  assert.equal(await page.locator('.tw-locate').count(),2)
  await page.waitForTimeout(850)
  await shot('fault')
  await page.locator('.tw-locate[data-fault="out2"]').tap()
  await refresh()
  await page.locator('#twinStage[data-focus="out2"]').waitFor()
  await page.locator('.tw-follow [aria-pressed=false]').tap()
  await page.locator('#twinStage[data-focus="out1"]').waitFor()
  await page.evaluate(()=>{ mock.events=[] })
  await refresh()
  await page.locator('#twinStage[data-focus="out2"]').waitFor()
  await page.evaluate(()=>{mock.offline=true})
  await refresh()
  await page.locator('#twinStage[data-focus=""]').waitFor()
  assert.equal(await page.locator('.tw-device[data-fault-kind=stale]').count(),9)
  await page.evaluate(()=>{mock.offline=false})
  await refresh()
  await back()
  await page.locator('.tw-follow').waitFor({state:'detached'})
  // Unmapped names have no camera target. Retain the fault explanation.
  await page.evaluate(()=>{
    mock.originalPoints = mock.telemetry.points
    mock.telemetry.points = [{...mock.originalPoints.find(p=>p.id==='out2.p'),id:'unmapped.p'}]
  })
  await refresh()
  await open('fault')
  await page.locator('.tw-unplaced').filter({hasText:'照明回路'}).waitFor()
  assert.equal(await page.locator('#twinStage').count(),0)
  await back()
  await page.evaluate(()=>{mock.telemetry.points = mock.originalPoints})
  await refresh()
  assert.equal(await page.evaluate(()=>mock.actions.some(q=>q.path.includes('calculated-points'))),false)
  await open('edit')
  await page.getByLabel('移除第 6 项').tap()
  await page.locator('[data-kind="calculated"]').tap()
  const cid='calc-'+'c'.repeat(32)
  await select('选择虚拟测点',cid)
  await page.getByText('添加到看板').tap()
  await page.getByText('保存并值守').tap()
  const virtual=page.locator('.wd-calculated')
  await virtual.getByText('近 5 分钟').waitFor()
  assert.match(await virtual.innerText(),/支路差额.*现场采集.*5.*kW.*接收/s)
  assert.equal(await page.evaluate(()=>mock.actions.some(q=>q.path.includes('history?point=calc-'))),false)
  assert.doesNotMatch(await page.evaluate(()=>mock.prefs[mock.key('wall')]),/支路差额|formula|room-gateway/)
  await shot('virtual',true)
  await resize(1024,650)
  await shot('virtual-compact',true)
  await resize(1219,764)
  await virtual.getByText('支路差额').tap()
  await page.locator('#calculated article').getByText('[in1.p]-[out1.p]').waitFor()
  await back()
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+31000})
  await virtual.getByText('数据已过期').waitFor()
  await page.evaluate(()=>{mock.offline=true})
  await refresh()
  await virtual.getByText('上次值').waitFor()
  assert.match(await virtual.innerText(),/连接中断.*接收/s)
  await page.evaluate(()=>{mock.offline=false;mock.noTrace=true})
  await refresh()
  await virtual.getByText('无历史查看权限').waitFor()
  await page.evaluate(()=>{mock.noTrace=false;mock.altered=true})
  await refresh()
  await virtual.getByText('目标不可用，请重新选择').waitFor()
  await page.evaluate(()=>{mock.altered=false;mock.denyVirtual=true})
  await refresh()
  await virtual.getByText('无虚拟测点权限').waitFor()
  assert.doesNotMatch(await virtual.innerText(),/支路差额|现场采集|接收/)
  await page.evaluate(()=>{session.user.permissions=['monitor.view'];watchDesk.update()})
  await page.locator('.wd-head').getByText('自定义').tap()
  assert.equal(await page.locator('[data-kind="calculated"]').count(),0)
  await back()
  await back()
  await reconnect('two','https://example.com')
  await open('wall')
  assert.deepEqual(await tiles(),defaults)
  await back()
  await page.evaluate(()=>{mock.expired=true})
  await open('wall')
  await page.locator('#watchDesk').getByText('刷新',{exact:true}).tap()
  await page.locator('#credentials').waitFor()
  assert.equal(await page.locator('#watchDesk').count(),0)
  assert.equal(await page.evaluate(()=>mock.screens.at(-1)),false)
  await page.locator('#cancel').tap()
  await page.locator('#example').tap()
  await open('edit')
  await page.getByLabel('移除第 1 项').tap()
  await page.getByText('保存并值守').tap()
  assert.equal((await tiles()).length,4)
  assert.match(await page.locator('#wdSource').innerText(),/离线样例/)
  await page.locator('.wd-head').getByText('自定义').tap()
  await back()
  await page.locator('.wd-wall').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#watchDesk').count(),0)
  assert.deepEqual(await page.evaluate(()=>mock.actions.filter(q=>q.method!=='GET')),[])
  assert.deepEqual(await page.evaluate(()=>mock.writes.filter(key=>key==='wall')),['wall','wall','wall','wall'])
  assert.deepEqual(errors,[])
  console.log('Wall, scoped custom layouts, multi-device trends, outage and 3D fault focus passed.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
