// Run the packaged UI against an in-memory station. StationHistoryTest covers the native round trip.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base='https://appassets.androidplatform.net/www/'
const web=new URL('www/',import.meta.url)
const example=JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const origin='https://electric.example.com'
const target='https://next.example.com'
const browser=await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})

async function test(width,permission) {
  const page=await browser.newPage({viewport:{width,height:730},hasTouch:true})
  page.setDefaultTimeout(4500)
  const errors=[],writes=[],reads=[],removed=[]
  const username='operator'
  const permissions=permission==='none'?[]:['workorders.view']
  if (permission==='manage') permissions.push('workorders.manage')
  const task={id:'WO-000001',title:'复核',device:'进线',status:'pending'}
  const handovers=[{id:'HB-000001',author:'previous',recipient:username,createdAt:Date.now(),shift:'夜班',
    canAccept:permission==='manage',note:'核对进线',items:[task]}]
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',route=>{
    const url=route.request().url()
    const asset=url.slice(base.length)
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    if (url.startsWith(base) && /^[a-z0-9-]+[.](html|css|js|json|svg|webp)$/.test(asset))
      return route.fulfill({path:fileURLToPath(new URL(asset,web))})
    errors.push(url)
    return route.abort()
  })
  await page.exposeFunction('routeStation',req=>{
    if (req.origin!==origin) errors.push('Cross-site request')
    if (req.method==='GET') {
      reads.push(req.path)
      if (req.path==='/api/session') return [200,{mode:'authenticated',user:{username,permissions}}]
      if (req.path==='/api/telemetry') return [200,example.telemetry]
      if (req.path==='/api/alarms') return [200,example.alarms]
      if (req.path==='/api/handovers') return [200,{handovers}]
      if (req.path==='/api/workorders') return [200,{orders:[task,{...task,id:'WO-000002',status:'completed'}]}]
    } else if (req.path==='/api/handovers') {
      const body=req.body
      writes.push(body)
      if (body.receipt) {
        Object.assign(handovers[0],{receipt:body.receipt,acceptedAt:Date.now(),canAccept:false})
        return [200,handovers[0]]
      }
      const row={...body,id:'HB-000002',items:[task],author:username,createdAt:Date.now()}
      handovers.unshift(row)
      return [201,row]
    } else errors.push(req.path)
    return [403,{}]
  })
  await page.exposeFunction('removeSite',site=>removed.push(site))
  await page.addInitScript(({origin,target})=>{
    const sites=[{origin,name:'配电站'},{origin:target,name:'光伏站'},
      {origin:'https://unused.example.com',name:'备用站'},{origin:'http://untrusted.example.com',name:'无效'}]
    window.HuinengNative={
      isDebugBuild:()=>false,
      clearSession(){},
      savedStation:()=>JSON.stringify(sites[0]),
      savedSites:()=>JSON.stringify(sites),
      removeSite(site){window.removeSite(site);return true},
      async request(raw) {
        const req=JSON.parse(raw)
        const [status,data]=await window.routeStation(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
  },{origin,target})
  const tap=async s=>page.locator(s).tap()
  const panel=page.locator('#fieldPanel')
  const press=label=>panel.getByRole('button',{name:label,exact:true}).tap()
  try {
    await page.goto(base+'index.html')
    await tap('#stationInfo')
    await page.locator('#accountSites').waitFor()
    const separated=await page.locator('#account').evaluate(account=>{
      let last=0
      return [...account.querySelectorAll(':scope > .relation')].every(button=>{
        const {width,height,top,bottom}=button.getBoundingClientRect()
        const clear=width>=account.clientWidth-2 && height>=44 && top>=last
        last=bottom
        return clear
      })
    })
    assert.ok(separated,'Profile actions need separate full-width touch targets')
    if (permission==='none') {
      assert.equal(await page.locator('#accountHandover').count(),0)
      assert.ok(!reads.includes('/api/handovers'))
    } else {
      await tap('#accountHandover')
      await panel.getByText('核对进线').waitFor()
      if (permission==='manage') {
        await press('签收')
        await press('确认签收')
        assert.equal(writes.length,0)
        await panel.locator('textarea').fill('已核对')
        await press('确认签收')
        await panel.getByText('已签收',{exact:true}).waitFor()
        assert.deepEqual(writes,[{id:'HB-000001',receipt:'已核对'}])
        await press('交班')
        await panel.getByPlaceholder('接班账号').fill('next')
        await panel.locator('textarea').fill('晚班复查')
        assert.equal(await panel.locator('input[type=checkbox]').count(),1)
        await panel.locator('input[type=checkbox]').check()
        await press('返回')
        assert.ok(await panel.isVisible())
        await press('确认交班')
        await panel.getByText('晚班复查').waitFor()
        assert.equal(writes.length,2)
        const {requestId,...payload}=writes[1]
        assert.match(requestId,/^[a-z0-9-]{12,48}$/)
        assert.deepEqual(payload,{recipient:'next',shift:'早班',note:'晚班复查',items:[task.id]})
      } else {
        assert.equal(await panel.locator('#handoverNew,.fk-block button').count(),0)
        assert.equal(writes.length,0)
      }
      await press('返回')
    }
    await tap('#accountSites')
    const sites=panel.locator('.fk-siterow')
    assert.equal(await sites.count(),3)
    await sites.last().getByText('移除').tap()
    await press('确认移除')
    assert.deepEqual(removed,['https://unused.example.com'])
    assert.equal(await sites.count(),2)
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await press('切换')
    await page.locator('#connect').waitFor()
    assert.equal(await page.locator('#origin').inputValue(),target)
    assert.deepEqual(errors,[])
  } finally { await page.close() }
}

try {
  await test(320,'manage')
  await test(1158,'manage')
  await test(390,'view')
  await test(390,'none')
  console.log('Handover rights, receipts, selection of pending work, editing guards and station switching passed')
} finally { await browser.close() }
