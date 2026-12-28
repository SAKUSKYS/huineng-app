import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const assets=new URL('www/',import.meta.url)
const {telemetry}=JSON.parse(await readFile(new URL('example.json',assets),'utf8'))
const points=telemetry.points.filter(p=>p.id.startsWith('in1.') || p.id.startsWith('out1.'))
const site='https://station.example.com'
const base='https://appassets.androidplatform.net/www/'
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
const page=await browser.newPage({viewport:{width:1200,height:800},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
page.setDefaultTimeout(4000)
const errors=[],writes=[]
const meta={actor:'maint',at:'2026-03-02T12:00:00+08:00',note:'检查设备接线',bytes:0}
const task={...meta,id:1,title:'接线排检查',kind:'service',due:'2026-03-01',daysLeft:-1,dueNow:true,
  basis:'hours',current:220,limit:240,closed:false,history:[]}
const record={revision:1,today:'2026-03-02',device:'in1',canManage:true,items:[task]}
const other={...record,device:'out1',items:[{...task,title:'绝缘复测',kind:'test',basis:'date',current:null,limit:null,
  due:'2026-04-01',daysLeft:30,dueNow:false,history:[]}]}
let mode=''
page.on('pageerror',e=>errors.push(e.message))
await page.route('**/*',route=>{
  const url=route.request().url(),file=url.slice(base.length)
  assert.ok(url.startsWith(base) && /^[a-z0-9-]+\.(js|css|html|json|svg|webp)$/.test(file))
  if (file==='tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
  return route.fulfill({path:fileURLToPath(new URL(file,assets))})
})
await page.exposeFunction('api',req=>{
  const {method,path,body}=req
  if (req.origin!==site) errors.push('bad origin')
  if (method==='GET') {
    if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'maint',administrator:mode!=='reader',
      permissions:['monitor.view','devices.view']}}]
    if (path==='/api/telemetry') return [200,{...telemetry,points,timestamp:Date.now()}]
    if (path==='/api/alarms') return [200,{events:[]}]
    if (path==='/api/device-care?device=in1') return mode==='offline'?[0,{}]:mode==='denied'?[403,{}]:[200,record]
    if (path==='/api/device-care?device=out1') return [200,mode==='mismatch'?record:{...other,canManage:mode!=='readonly'}]
    return [404,{}]
  }
  if (method!=='POST' || path!=='/api/device-care?device=in1') errors.push(path)
  writes.push(body)
  if (mode==='conflict') return [409,{}]
  if (task.closed || body.revision!==record.revision || body.parent!==task.id) errors.push('bad revision')
  const {revision,...fields}=body
  task.history.unshift({...meta,...fields,id:++record.revision})
  if (body.kind==='reading') task.current=body.current
  else { task.closed=true;task.dueNow=false }
  return mode==='lost'?[0,{}]:[200,record]
})
await page.addInitScript(origin=>{
  window.HuinengNative={savedStation:()=>JSON.stringify({origin,name:'配电房'}),clearSession(){},
    async request(raw) {
      const req=JSON.parse(raw)
      const [status,data]=await window.api(req)
      window.onHuinengResponse(req.id,status,data)
    }}
},site)
const $=s=>page.locator(s)
const tap=name=>$('.cd-info').getByRole('button',{name,exact:true}).tap()
const ready=()=>$('.cd-head button:enabled').waitFor()
const back=()=>page.evaluate(()=>window.onHuinengBack())
const fill=(key,text)=>$('.cd-form [name='+key+']').fill(text)
async function open() {
  await $('nav [data-tab=devices]').tap()
  await $('#careDeskOpen').tap()
  await ready()
}
async function resize(width,height) {
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))
  assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#workbenchBody,.cd-grid *')].filter(e=>
    e.clientWidth && e.scrollWidth>e.clientWidth+1 && !e.matches('input,select,textarea')).map(e=>e.className)),[])
}
try {
  await page.goto(base+'index.html')
  await open()
  assert.deepEqual(await $('.cd-list .cd-modes b').allTextContents(),['2','1','1','0'])
  await resize(1200,800)
  for (const node of ['.cd-history','.cd-edit','.cd-rows']) assert.ok(await $(node).isVisible())
  await $('.cd-tools select').selectOption('out1')
  assert.equal(await $('.cd-row').count(),1)
  assert.equal(await $('.cd-spec h3').textContent(),'绝缘复测')
  mode='readonly'
  await $('.cd-head button').tap()
  await ready()
  assert.equal(await $('.cd-form').count(),0)
  mode=''
  await $('.cd-tools select').selectOption('in1')
  await fill('note','未提交记录')
  await back()
  assert.match(await $('.cd-form .warn').textContent(),/放弃/)
  await back()
  assert.equal(await $('.cd-form textarea').inputValue(),'')
  await tap('登记读数')
  await fill('current','219')
  await fill('note','现场核对')
  await tap('核对记录')
  assert.match(await $('.cd-form .warn').textContent(),/220/)
  await fill('current','250')
  await tap('核对记录')
  assert.equal(writes.length,0)
  await $('.cd-form').evaluate(f=>{f.requestSubmit();f.requestSubmit()})
  await $('.cd-note.ok').waitFor()
  assert.deepEqual(writes,[{kind:'reading',revision:1,parent:1,note:'现场核对',current:250}])
  assert.match(await $('.cd-history').textContent(),/累计 250/)
  await resize(820,860)
  await resize(320,680)
  await $('.cd-row').first().tap()
  await $('.cd-form select').selectOption('pass')
  await fill('note','更换压接端子')
  await fill('before','2.5')
  await tap('核对记录')
  assert.match(await $('.cd-form .warn').textContent(),/单位/)
  await fill('measure','接触电阻')
  await fill('unit','mΩ')
  await fill('after','1.5')
  await resize(320,680)
  mode='conflict'
  await tap('核对记录')
  await tap('确认提交')
  assert.match(await $('.cd-form .warn').textContent(),/更新/)
  await tap('重新读取')
  await $('.cd-note.warn').waitFor()
  assert.equal(writes.length,2)
  assert.deepEqual(writes[1],{kind:'complete',parent:1,revision:2,note:'更换压接端子',
    result:'pass',measure:'接触电阻',unit:'mΩ',before:2.5,after:1.5})
  mode='lost'
  await $('.cd-form select').selectOption('fail')
  await fill('note','复测未达标')
  await tap('核对记录')
  await tap('确认提交')
  await tap('重新读取')
  await $('.cd-note.ok').waitFor()
  assert.match(await $('.cd-history').textContent(),/未通过.*复测未达标/)
  assert.equal(await $('.cd-form').count(),0)
  assert.equal(writes.length,3)
  await back()
  mode='offline'
  await $('.cd-head button').tap()
  await ready()
  assert.match(await $('.cd-warning').textContent(),/上次接收/)
  mode='mismatch'
  await $('.cd-tools select').selectOption('')
  await $('.cd-head button').tap()
  await ready()
  assert.match(await $('.cd-warning').textContent(),/档案不匹配/)
  mode='denied'
  await $('.cd-head button').tap()
  await $('#workbenchBody .empty').waitFor()
  assert.equal(await $('.cd-row').count(),0)
  mode='reader'
  await page.reload()
  await open()
  await $('.cd-row').first().tap()
  assert.match(await $('.cd-spec').textContent(),/只读/)
  assert.equal(await $('.cd-form').count(),0)
  assert.deepEqual(errors,[])
  console.log('Device care: queue, counter, confirmation, conflict, lost receipt, stale data, authorization and 3 widths OK')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
