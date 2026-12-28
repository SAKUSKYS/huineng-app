// Exercise the inventory snapshot through the same native callback as Android.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const www=new URL('www/',import.meta.url)
const base='https://appassets.androidplatform.net/www/'
const origin='https://stock.example.com'
const {telemetry}=JSON.parse(await readFile(new URL('example.json',www),'utf8'))
const stamp='2026-03-09T22:10:32.500Z'
const id=n=>n.toString(16).padStart(32,'0')
function part(n,name,code,balance,minimum,location) {
  return {id:id(n),siteId:'@current-station',name,code,model:'DC 24 V',unit:'只',location,
    balance,minimum,revision:1,updatedAt:stamp}
}
function move(n,p,direction,quantity,balance,reason) {
  return {id:id(n+300),partId:id(p),direction,quantity,balance,reason,actorName:'值班员',createdAt:stamp}
}
const parts=[part(1,'控制模块','PLC-01',8,3,'控制室'),part(2,'散热风扇','FAN-02',1,1,'配电库'),
  part(3,'继电器','KA-03',0,3,'配电库'),part(4,'熔芯','FU-04',2,4,'')]
const movements=[move(1,2,'in',1,1,'WO-000019 · 退回 · 余料回库'),move(2,2,'out',2,0,'WO-000019 · 领用 · 散热处理'),
  move(3,2,'in',2,2,'到货核对'),move(4,1,'out',1,8,'WO-000019 · 领用 · 更换'),move(5,1,'in',9,9,'期初盘点'),
  move(6,4,'in',2,2,'备注提及 WO-000019')]
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
  timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
page.setDefaultTimeout(5000)
const errors=[]
let mode='',release,reads=0
page.on('pageerror',err=>errors.push(err.message))
await page.route('**/*',route=>{
  const url=route.request().url(),file=url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  return route.fulfill({path:fileURLToPath(new URL(file,www))})
})
await page.exposeFunction('mockStation',req=>{
  if (req.method!=='GET' || req.origin!==origin || req.body) errors.push('Unexpected request '+req.path)
  if (req.path==='/api/session') return [200,{mode:'authenticated',
    user:{username:'reader',permissions:mode==='limited'?['monitor.view']:['monitor.view','devices.view']}}]
  if (req.path==='/api/telemetry') return mode==='lost' ? [0,{}] :
    [200,{...telemetry,timestamp:Date.now(),delivery:{...telemetry.delivery,connected:mode!=='gateway'}}]
  if (req.path==='/api/alarms') return [200,{events:[]}]
  if (req.path!=='/api/spare-parts') return [404,{}]
  reads++
  if (mode==='held') return new Promise(resolve=>{release=()=>resolve([403,{}])})
  if (mode==='offline') return [0,{}]
  if (mode==='denied') return [403,{}]
  if (mode==='expired') return [401,{}]
  if (mode==='empty') return [200,{parts:[],movements:[]}]
  if (mode==='foreign') return [200,{parts:[{...parts[0],siteId:'other'}],movements:[]}]
  if (mode==='invalid') return [200,{parts:[{...parts[0],balance:null}],movements:[]}]
  if (mode==='long') return [200,{parts:Array.from({length:52},(_,i)=>part(i+1,
    '风扇组件'.repeat(20),'KA-'+'0'.repeat(42)+i,2147483647,8,'A'.repeat(80))),movements:[]}]
  return [200,{parts,movements}]
})
await page.addInitScript(host=>{
  window.HuinengNative={savedStation:()=>JSON.stringify({origin:host,name:'配电房'}),clearSession(){},
    async request(raw) {
      const req=JSON.parse(raw)
      const [status,data]=await window.mockStation(req)
      window.onHuinengResponse(req.id,status,data)
    }}
},origin)
const $=selector=>page.locator(selector)
const rows=$('.sb-row'), info=$('.sb-info'), title=$('.sb-head small')
const search=$('.sb-tools input')
const back=()=>page.evaluate(()=>window.onHuinengBack())
const ready=()=>$('.sb-head button:enabled').waitFor()
async function refresh(next) {
  mode=next
  await $('.sb-head button').tap()
  if (!['expired','held'].includes(next)) await ready()
}
async function layout(width,height) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  const overflow=await page.evaluate(()=>[...document.querySelectorAll('#workbenchBody,.sb-page,.sb-page *')].filter(e=>
    e.clientWidth && e.scrollWidth>e.clientWidth+1 && !e.matches('select,input')).map(e=>e.className || e.tagName))
  assert.deepEqual(overflow,[],width+'px '+overflow.join())
}

try {
  await page.goto(base+'index.html')
  await $('nav [data-tab=devices]').tap()
  assert.equal(reads,0)
  await $('#stockBookOpen').tap()
  await ready()
  assert.equal(await rows.count(),4)
  assert.match(await rows.first().textContent(),/继电器/)
  assert.deepEqual(await $('.sb-list .sb-modes b').allTextContents(),['4','3','1'])
  await layout(320,660)
  await $('.sb-list .sb-modes button').nth(1).tap()
  assert.equal(await rows.count(),3)
  await $('.sb-tools select').tap()
  await page.getByRole('listbox',{name:'筛选库位'}).getByRole('option',{name:'配电库'}).tap()
  assert.equal(await rows.count(),2)
  await search.fill('ＦＡＮ')
  assert.equal(await rows.count(),1)
  assert.equal(await $('.sb-row mark').textContent(),'FAN')
  await rows.first().tap()
  assert.match(await info.textContent(),/已达下限/)
  assert.equal(await $('.sb-record').count(),3)
  assert.match(await $('.sb-record').first().textContent(),/入库 \+1 只.*余料回库.*2026-03-10 06:10:32/)
  await $('.sb-info .sb-modes button').nth(2).tap()
  assert.equal(await $('.sb-record').count(),1)
  assert.match(await $('.sb-record').first().textContent(),/出库 −2 只/)
  await layout(320,660)
  await back()
  assert.equal(await search.inputValue(),'ＦＡＮ')
  await rows.first().tap()
  await $('.sb-record button').first().tap()
  assert.equal(await rows.count(),2)
  assert.equal(await search.inputValue(),'WO-000019')
  assert.ok(await $('.sb-row mark').count())
  await layout(1200,800)
  assert.ok(await info.isVisible())
  await rows.filter({hasText:'控制模块'}).tap()
  assert.equal(await $('.sb-record').count(),1)
  await info.getByText('查看全部流水').tap()
  assert.equal(await $('.sb-record').count(),2)
  mode='gateway'
  await page.evaluate(()=>refresh())
  assert.match(await title.textContent(),/^接收于/)
  mode='lost'
  await page.evaluate(()=>refresh())
  assert.match(await title.textContent(),/数据失效/)
  mode=''
  await page.evaluate(()=>refresh())
  await ready()
  assert.match(await title.textContent(),/^接收于/)
  await refresh('offline')
  assert.match(await title.textContent(),/失效.*上次接收/)
  assert.equal(await rows.count(),4)
  await refresh('denied')
  assert.match(await title.textContent(),/权限/)
  assert.doesNotMatch(await $('.sb-page').textContent(),/控制模块|WO-000019/)
  for (const scenario of ['foreign','invalid']) {
    await refresh(scenario)
    assert.match(await title.textContent(),/数据无效/)
    assert.equal(await rows.count(),0)
  }
  await refresh('empty')
  assert.match(await $('.sb-list').textContent(),/暂无备件/)
  await refresh('long')
  await $('.sb-more').tap()
  assert.equal(await rows.count(),52)
  await layout(820,900)
  await layout(320,660)
  await refresh('held')
  for (let i=0; i<30 && !release; i++) await page.waitForTimeout(50)
  assert.ok(release)
  await back()
  mode=''
  await $('#stockBookOpen').tap()
  await ready()
  release()
  await page.waitForTimeout(100)
  assert.equal(await rows.count(),4)
  await refresh('expired')
  await $('#credentials').waitFor()
  assert.equal(await $('.sb-page').count(),0)
  mode='limited'
  await page.reload()
  await $('nav [data-tab=devices]').tap()
  assert.ok(await $('#stockBookOpen').isHidden())
  assert.deepEqual(errors,[])
  console.log('Stock book: station scope, thresholds, filters, ledger, stale state, late response, permissions and 3 widths OK')
} finally {
  await browser.close()
}
