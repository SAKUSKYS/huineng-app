// Browser-only camera, scanner and preference doubles. No real station, device
// files or system camera are used, including in the upload and submit paths.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = 'https://appassets.androidplatform.net/www/'
const web = new URL('www/',import.meta.url)
const fixture = JSON.parse(await readFile(new URL('example.json',web),'utf8'))
const site = 'https://monitor.example.com'
const device = '1号进线'
const actor = 'inspector'
const note = '风扇异响，需复核'
const plans = '/api/inspections', visits = '/api/inspection-records', orders = '/api/workorders'
const photoPath = id=>(id.startsWith('IR-')?visits:orders)+'/photos'

function station(writer,nfc) {
  const permissions = ['alarms.view','monitor.view','inspections.view','workorders.view']
  if (nfc && writer) permissions.push('devices.view')
  if (writer) permissions.push('inspections.manage','workorders.manage')
  const now = Date.now()
  const plan = {id:'IP-000001',name:'进线例检',device,checklist:'柜门闭锁\n散热风扇',intervalDays:1,
    active:true,nextDue:now,revision:1}
  const order = {id:'WO-000001',revision:1,device,title:'检查散热风扇',priority:'high',
    status:'pending',assignee:actor,description:note,createdAt:now,updatedAt:now,records:[]}
  const record = {id:'IR-000001',planId:plan.id,planName:plan.name,device,checklist:plan.checklist,
    dueAt:now,executedAt:now,actor,note:'已检查',result:'normal',workOrderId:null}
  const records = [record]
  const photos = new Map()
  const s = {plan,order,records,writes:[],reads:[],errors:[],offline:false}
  s.request = ({origin,path,method,body,id})=>{
    if (origin!==site) s.errors.push('Wrong station '+origin)
    if (method==='GET') s.reads.push(path)
    else s.writes.push({path,method,body})
    if (s.offline) return [0,{error:'连接中断'}]
    if (path==='/api/session/devices') {
      if (s.denied) return [s.denied,{}]
      const before=s.sessions.length
      if (method==='POST') s.sessions=s.sessions.filter(row=>row.current || (!body.others && body.id!==row.id))
      return [200,{sessions:s.sessions,serverTime:now,revoked:before-s.sessions.length}]
    }
    if (method==='GET') {
      if (path==='/api/session') {
        s.loginId=id
        return [200,{mode:'authenticated',user:{username:actor,permissions,sso:!!s.sso}}]
      }
      if (path==='/api/telemetry') return [200,{...fixture.telemetry,timestamp:Date.now()}]
      if (path==='/api/alarms') return [200,fixture.alarms]
      if (path==='/api/device-care?device=in1' && nfc && writer) {
        if(s.careDenied) return [s.careDenied,{}]
        const meta={actor,at:'2026-03-01T09:00:00+08:00',bytes:0}
        return [200,{device:s.wrongDevice?'out1':'in1',revision:6,today:'2026-03-30',items:[
          {...meta,id:4,title:'绝缘电阻',kind:'test',closed:true,basis:'date',due:'2026-03-01',dueNow:false,
            history:[{...meta,id:5,kind:'complete',parent:4,before:1.8,after:3.6,measure:'绝缘电阻',unit:'MΩ',
              result:'pass',note:'复核完成',bytes:2048}]},
          {...meta,id:3,title:'柜体维护',kind:'service',closed:false,basis:'hours',current:152,limit:150,
            due:'2026-04-01',daysLeft:2,dueNow:true,history:[]},
          {...meta,id:2,title:'维保合同',kind:'contract',closed:false,start:'2025-06-01',due:'2026-06-01',
            dueNow:false,vendor:'本地维修班',history:[]},
          {...meta,id:1,title:'使用手册',kind:'document',closed:false,bytes:4096,history:[]}
        ]}]
      }
      if (path==='/api/assets' && nfc && writer) {
        if (s.denied) return [s.denied,{}]
        const entry={siteId:'@current-station',code:'ZZ-107',name:'配电开关柜',category:'电气',areaId:'low',deviceId:'in1',
          notes:'低压进线',owner:actor,commissionedOn:'2024-06-01',warrantyUntil:'2027-06-30',status:'active'}
        return [200,{devices:[{id:'in1',name:device}],areas:[{id:'low',name:'低压配电区'}],
          assets:[entry,{...entry,name:'其他站点',siteId:'other'},{...entry,name:'其他回路',deviceId:'out1'}]}]
      }
      if (path.startsWith('/api/history?')) return [403,{}]
      if (path===plans && s.revoked) return [403,{}]
      if (path===plans) return [200,{plans:[plan],devices:[device],supportsSignature:!!s.ink}]
      if (path===visits) return [200,{records:records.map(({signature,...r})=>r),devices:[device]}]
      if (path===orders) return [200,{orders:[order],devices:[device]}]
      if (path===plans+'?id='+plan.id) return [200,plan]
      if (path===orders+'?id='+order.id) return [200,order]
      for (const r of records) if (path===visits+'?id='+r.id) return [200,r]
    }
    if (writer && method==='POST' && path===plans+'/execute') {
      if (body.id!==plan.id || plan.revision!==body.revision) return [409,{error:'计划已变更'}]
      if (s.drop==='request') return [0,{}]
      if (s.reject) return [400,{error:'请核对巡检内容'}]
      const executedAt = Date.now()
      const next = {...record,id:'IR-'+String(records.length+1).padStart(6,'0'),executedAt,note:body.note,result:body.result,dueAt:plan.nextDue}
      if (body.signature) { next.signed=true;next.signature=body.signature }
      records.unshift(next)
      plan.revision++
      plan.lastRun = executedAt
      plan.nextDue += 86400000
      if (s.drop==='response') return [0,{}]
      return [201,{plan,record:next}]
    }
    for (const {id} of [...records,order]) {
      const api = photoPath(id)
      const stage = id===order.id?'现场':'巡检'
      if (!photos.has(id)) photos.set(id,[{id:'PH-000001',stage,author:actor,createdAt:now}])
      const rows = photos.get(id)
      const query = api+'?id='+id
      if (method==='GET' && path===query) return [200,{id,photos:rows}]
      if (method==='GET' && path===query+'&photo='+rows[0].id)
        return [200,{id,photo:rows[0].id,image:s.jpeg}]
      if (writer && method==='POST' && path===api && body.id===id) {
        rows.push({id:'PH-000002',stage:body.stage,author:actor,createdAt:Date.now()})
        return [201,{id,photos:rows}]
      }
    }
    s.errors.push(method+' '+path)
    return [404,{}]
  }
  return s
}

async function run(browser,width,height,writer,nfc=false) {
  const page = await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:true,
    reducedMotion:'reduce',timezoneId:'Asia/Shanghai',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const s = station(writer,nfc)
  page.on('pageerror',error=>s.errors.push(error.message))
  await page.route('**/*',route=>{
    const url = route.request().url(), file = url.slice(base.length)
    if (url===base+'tablet-twin.js') return route.fulfill({contentType:'text/javascript',body:''})
    if (url.startsWith(base) && /^[a-z0-9-]+\.(html|css|js|json|svg|webp)$/.test(file))
      return route.fulfill({path:fileURLToPath(new URL(file,web))})
    s.errors.push('Unexpected network request '+url)
    return route.abort()
  })
  await page.exposeFunction('stationRequest',s.request)
  await page.addInitScript(({origin,nfc})=>{
    const mock = window.mockKit = {scans:[],photos:[],tags:[],preferences:new Map()}
    const pixel = document.createElement('canvas')
    pixel.width = 768
    pixel.height = 512
    mock.jpeg = pixel.toDataURL('image/jpeg').split(',')[1]
    window.HuinengNative = {
      isDebugBuild:()=>false,clearSession(){},
      savedStation:()=>JSON.stringify({origin,name:'配电房'}),
      scanSite:()=>mock.scans.push('camera'),
      scanSiteImage:()=>mock.scans.push('album'),
      getPreference:key=>mock.preferences.get(key) || '',
      putPreference(key,json) {
        if (key==='drafts' && (json && !Array.isArray(JSON.parse(json)) || mock.full)) return false
        mock.preferences.set(key,json)
        return true
      },
      async request(raw) {
        const req = JSON.parse(raw)
        const [status,data] = await window.stationRequest(req)
        window.onHuinengResponse(req.id,status,data)
      }
    }
    window.HuinengTools = {
      hasNfc:()=>nfc,
      readTag:token=>mock.tags.push(token),
      deviceCode(text) { mock.code=JSON.parse(text); return pixel.toDataURL('image/png').split(',')[1] },
      photo(token,album) { mock.photos.push({token,album}) }
    }
  },{origin:site,nfc})
  const $ = selector=>page.locator(selector)
  const tap = selector=>$(selector).tap()
  const back = ()=>page.evaluate(()=>window.onHuinengBack())
  const poll = ()=>page.evaluate(()=>refresh())
  const panel = $('#fieldPanel')
  const action = name=>panel.getByRole('button',{name,exact:true})
  const draftList = ()=>page.evaluate(()=>JSON.parse(window.HuinengNative.getPreference('drafts') || '[]'))
  const noteInput = $('#ipForm [name=note]')
  async function layout(label) {
    const overflow = await page.evaluate(()=>[...document.querySelectorAll(
      '#fieldPanel,#fieldPanel *,#sheet,#inspectionDetail,#ipForm,#ipForm *')].filter(el=>
      el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className || el.tagName))
    assert.deepEqual(overflow,[],width+'px '+label+' '+JSON.stringify(overflow))
  }
  async function sessions() {
    const before=s.writes.length, now=Date.now()
    s.sessions=['web','android','unknown'].map((client,i)=>({
      id:String(i).repeat(32),current:i===1,client,version:i===1?'0.11.2':null,
      createdAt:i===2?null:now,lastSeenAt:i===2?null:now,expiresAt:now+600000
    }))
    await tap('nav [data-tab=profile]')
    s.denied=404
    await tap('#accountSessions')
    await panel.getByText(/暂不支持会话管理/).waitFor()
    s.denied=403
    await action('刷新').tap()
    await panel.getByText(/无权管理会话/).waitFor()
    s.denied=0
    s.offline=true
    await action('刷新').tap()
    await panel.getByText(/无法读取登录会话/).waitFor()
    s.offline=false
    s.sessions[0].expiresAt=1
    await action('刷新').tap()
    await panel.getByText(/无法读取登录会话/).waitFor()
    assert.equal(await action('注销').count(),0)
    s.sessions[0].expiresAt=now+600000
    await action('刷新').tap()
    await panel.getByText('当前会话').waitFor()
    const here=panel.locator('.fk-session').first()
    assert.match(await here.innerText(),/安卓客户端 0.11.2/)
    assert.equal(await here.locator('button').count(),0)
    assert.equal(await action('注销').count(),2)
    assert.doesNotMatch(await panel.innerText(),/[0-9a-f]{32}/)
    await layout('sessions')
    await action('注销').first().tap()
    await layout('confirm session')
    await back()
    assert.equal(s.writes.length,before)
    await action('注销').first().tap()
    await action('确认注销').tap()
    await panel.getByText('其他会话 · 1').waitFor()
    await action('注销所有其他会话').tap()
    await action('取消').tap()
    assert.equal(s.writes.length,before+1)
    await action('注销所有其他会话').tap()
    await action('确认注销').tap()
    await panel.getByText('没有其他登录会话').waitFor()
    assert.deepEqual(s.writes.slice(before).map(x=>x.body),[{id:'0'.repeat(32)},{others:true}])
    await page.evaluate(id=>window.onHuinengSessionExpired(id-1),s.loginId)
    assert.ok(await panel.isVisible())
    if (width===320) {
      s.denied=401
      await action('刷新').tap()
    } else await page.evaluate(id=>window.onHuinengSessionExpired(id),s.loginId)
    await $('#credentials').waitFor()
    assert.equal(await panel.count(),0)
    assert.equal(await $('#ipDrafts').textContent(),'')
    assert.equal(await $('#account').textContent(),'')
    assert.equal(await $('#monitor').isVisible(),false)
    s.sso=true
    await page.reload()
    await tap('nav [data-tab=profile]')
    assert.equal(await $('#accountSessions').count(),0)
    assert.equal(await $('#accountDrafts').count(),0)
  }
  async function scanner() {
    await tap('nav [data-tab=devices]')
    await tap('#deviceList [data-device="'+device+'"]')
    await tap('#deviceTag')
    await page.waitForFunction(()=>document.querySelector('#fieldPanel .fk-qr')?.naturalWidth)
    const payload = await page.evaluate(()=>window.mockKit.code)
    assert.deepEqual(payload,{type:'huineng-device',version:1,origin:site,code:'in1'})
    await layout('QR')
    await back()
    await tap('#close')
    await tap('#scanDevice')
    await page.evaluate(()=>window.onHuinengScan('',''))
    assert.equal(await panel.count(),0,'back exits the initial viewfinder')
    await tap('#scanDevice')
    await page.evaluate(()=>window.onHuinengScan('','',true))
    await panel.waitFor()
    assert.equal(await panel.locator('input').evaluate(input=>input===document.activeElement),true)
    await layout('manual device code')
    assert.ok(await panel.evaluate(p=>p.clientHeight-p.querySelector('header').offsetHeight-p.querySelector('.fk-body').offsetHeight<40))
    await panel.locator('input').fill('unknown')
    await panel.locator('input').press('Enter')
    await panel.getByText(/未找到/).waitFor()
    await action('相机扫码').tap()
    const scan = value=>page.evaluate(v=>window.onHuinengScan(JSON.stringify(v),''),value)
    await scan({...payload,origin:'https://other.example.com'})
    await panel.getByText(/其他站点/).waitFor()
    assert.equal(await $('#overlay').isVisible(),false)
    await action('从相册识别').tap()
    await scan({...payload,extra:'invalid'})
    await panel.getByText(/请扫描设备二维码/).waitFor()
    await panel.locator('input').fill('unknown')
    await action('按编码定位').tap()
    await panel.getByText(/未找到/).waitFor()
    await action('相机扫码').tap()
    await scan(payload)
    await $('#deviceTag').waitFor()
    assert.deepEqual(await page.evaluate(()=>window.mockKit.scans),['camera','camera','camera','album','camera'])
    assert.equal(await page.evaluate(()=>selected.id),device)
    assert.equal(s.reads.filter(p=>p==='/api/session').length,1)
    await tap('#close')
  }
  async function deviceTag() {
    const tag={type:'huineng-device',version:1,origin:site,code:'in1'}
    const start=async()=>{
      await action('NFC 识别').tap()
      return page.evaluate(()=>window.mockKit.tags.at(-1))
    }
    const deliver=async(token,data=tag)=>page.evaluate(([token,data])=>window.fieldKit.tag(token,
      typeof data==='string'?data:JSON.stringify(data),''),[token,data])
    await tap('nav [data-tab=devices]')
    await tap('#scanDevice')
    await layout('NFC reader')
    const first=await start()
    await action('取消读取').tap()
    await deliver(first)
    assert.equal(await $('#deviceTag').count(),0)
    await deliver(await start(),'in1')
    await panel.getByText(/格式无效/).waitFor()
    await deliver(await start(),{...tag,origin:'https://another.example'})
    await panel.getByText(/其他站点/).waitFor()
    await deliver(await start(),{...tag,code:'outside'})
    await panel.getByText(/未找到/).waitFor()
    const closed=await start()
    await back()
    await deliver(closed)
    assert.equal(await panel.count(),0)
    await tap('#scanDevice')
    await deliver(await start())
    await $('#deviceTag').waitFor()
    assert.equal(await page.evaluate(()=>selected.id),device)
    if (writer) {
      await panel.getByText('配电开关柜').waitFor()
      assert.doesNotMatch(await panel.innerText(),/其他站点|其他回路/)
      await layout('equipment archive')
      s.denied=403
      await action('刷新档案').tap()
      await panel.getByText('配电开关柜').waitFor({state:'detached'})
      await action('设备实况').tap()
      s.denied=0
      await tap('#close')
      await tap('#scanDevice')
      await action('相机扫码').tap()
      await page.evaluate(t=>window.onHuinengScan(JSON.stringify(t),''),tag)
      await panel.getByText('配电开关柜').waitFor()
      assert.equal(s.reads.filter(p=>p==='/api/assets').length,3)
      await action('维保档案').tap()
      await panel.getByText(/超出 2 小时/).waitFor()
      await panel.getByText('履历 · 1').tap()
      await panel.getByText(/1.8 → 3.6 MΩ/).waitFor()
      await panel.getByText(/PDF 2 KB/).waitFor()
      await layout('care records')
      await action('已到期 1').tap()
      assert.doesNotMatch(await panel.innerText(),/绝缘电阻|合同|使用手册/)
      await action('已到期 1').tap()
      await panel.getByLabel('搜索维保档案').fill('本地维修班')
      assert.match(await panel.innerText(),/维保合同/)
      assert.doesNotMatch(await panel.innerText(),/柜体维护/)
      s.offline=true
      await action('刷新档案').tap()
      await panel.getByText(/维保数据失效/).waitFor()
      assert.match(await panel.innerText(),/维保合同/)
      s.offline=false
      s.wrongDevice=true
      await action('刷新档案').tap()
      await panel.getByText(/与当前设备不符/).waitFor()
      assert.doesNotMatch(await panel.innerText(),/维保合同/)
      s.wrongDevice=false
      await action('刷新档案').tap()
      await panel.getByText(/柜体维护/).waitFor()
      s.careDenied=403
      await action('刷新档案').tap()
      await panel.getByText('无权读取维保档案').waitFor()
      assert.doesNotMatch(await panel.innerText(),/柜体维护/)
      assert.ok(s.reads.filter(p=>p.startsWith('/api/device-care')).every(p=>p==='/api/device-care?device=in1'))
    } else {
      assert.equal(await panel.count(),0)
      assert.equal(await $('#deviceAssets').count(),0)
      assert(!s.reads.includes('/api/assets'))
    }
    assert.equal(s.writes.length,0)
  }
  async function photos(id) {
    const order = id===s.order.id
    const before = s.writes.length
    const stage = order?'维修后':'巡检'
    await tap(order?'#orderPhotos':'#visitPhotos')
    const list = panel.locator('.fk-pictures .fk-siterow')
    await list.first().tap()
    await page.waitForFunction(()=>document.querySelector('.fk-preview img')?.naturalWidth)
    assert(s.reads.includes(photoPath(id)+'?id='+id+'&photo=PH-000001'))
    await layout('photo preview')
    if (!writer) {
      assert.equal(await panel.locator('select').count(),0)
      assert.equal(await action('拍照').count(),0)
      assert.equal(await action('相册').count(),0)
      assert.equal(await action('标注').count(),0)
      await back()
      return
    }
    if (order) await panel.getByLabel('照片类型').selectOption(stage)
    await action(order?'相册':'拍照').tap()
    const pick = await page.evaluate(()=>window.mockKit.photos.at(-1))
    assert.equal(pick.album,order)
    const preview = token=>page.evaluate(t=>window.fieldKit.photo(t,window.mockKit.jpeg,''),token)
    await preview(pick.token-1)
    assert.equal(await action('确认上传').count(),0,'wrong callback token')
    await preview(pick.token)
    await action('确认上传').waitFor()
    await layout('upload')
    if (order) {
      await action('标注').tap()
      const canvas=panel.locator('.pm-frame canvas')
      const box=await canvas.boundingBox()
      assert(box.width>180 && box.height>100)
      await canvas.tap()
      await action('方框').tap()
      await action('青色').tap()
      await page.mouse.move(box.x+box.width*.1,box.y+box.height*.2)
      await page.mouse.down()
      await page.mouse.move(box.x+box.width*.3,box.y+box.height*.7)
      await page.mouse.up()
      await action('文字').tap()
      await panel.getByLabel('标注文字').fill('散热风扇')
      await layout('mark tools')
      await canvas.tap({position:{x:box.width*.65,y:box.height*.86}})
      await panel.getByText(/已标注 3 处/).waitFor()
      for (let i=0;i<3;i++) await action('撤销').tap()
      assert.equal(await action('撤销').isDisabled(),true)
      for (let i=0;i<3;i++) await action('重做').tap()
      await action('完成标注').tap()
      await panel.getByText(/已标注 3 处/).waitFor()
      await layout('marked photo')
      await action('拍照').tap()
      assert.equal(await page.evaluate(()=>window.mockKit.photos.at(-1).token),pick.token)
    }
    assert.equal(s.writes.length,before,'photo was sent before confirmation')
    if (!order) {
      s.offline = true
      await poll()
      await action('确认上传').tap()
      assert.equal(s.writes.length,before,'offline photo submission')
      s.offline = false
      await poll()
    }
    await action('确认上传').tap()
    await list.nth(1).waitFor()
    assert.equal(s.writes.length,before+1)
    const jpeg=s.writes.at(-1).body.image
    assert.deepEqual(s.writes.at(-1),{method:'POST',path:photoPath(id),body:{id,stage,image:order?jpeg:s.jpeg}})
    if (order) {
      assert.notEqual(jpeg,s.jpeg)
      const bytes=Buffer.from(jpeg,'base64')
      assert(bytes.length<=262144)
      assert(!bytes.includes('ICC_PROFILE') && !bytes.includes('Exif'))
      const pixels=await page.evaluate(async raw=>{
        const img=new Image()
        img.src='data:image/jpeg;base64,'+raw
        await img.decode()
        const c=document.createElement('canvas')
        c.width=img.naturalWidth
        c.height=img.naturalHeight
        const g=c.getContext('2d')
        g.drawImage(img,0,0)
        const d=g.getImageData(0,0,c.width,c.height).data
        let red=0,cyan=0
        for (let i=0;i<d.length;i+=4) {
          if (d[i]>175 && d[i+2]<130) red++
          if (d[i+1]>175 && d[i+2]>175) cyan++
        }
        return {red,cyan}
      },jpeg)
      assert(pixels.red>60 && pixels.cyan>150)
    }
    await back()
  }
  async function saveDraft() {
    await tap('#ipList [data-plan]')
    await tap('#ipRun')
    const rows = $('#ipForm .ip-check')
    await rows.first().locator('[data-answer=normal]').tap()
    await rows.last().locator('[data-answer=abnormal]').tap()
    await noteInput.fill(note)
    await page.evaluate(()=>{ window.mockKit.full=true })
    s.offline = true
    await poll()
    assert.equal(await $('#ipSave').isDisabled(),true)
    const before = s.writes.length
    await layout('draft')
    await tap('#saveDraft')
    await $('#ipForm').getByText(/保存失败/).waitFor()
    assert.deepEqual(await draftList(),[])
    await tap('#close')
    await tap('.wo-discard .wo-primary')
    assert.equal(await noteInput.inputValue(),note)
    await page.evaluate(()=>{ window.mockKit.full=false })
    await tap('#saveDraft')
    const drafts = await draftList()
    assert.equal(drafts.length,1)
    assert.equal(drafts[0].note,note)
    assert.deepEqual(drafts[0].answers,['normal','abnormal'])
    assert(drafts[0].offlineAt>0)
    assert.equal(s.writes.length,before)
    await tap('#close')
    assert.equal(await $('.wo-discard').count(),0,'saved draft was marked dirty')
    await $('#overlay').waitFor({state:'hidden'})
  }
  async function restored() {
    assert.equal(await noteInput.inputValue(),note)
    assert.deepEqual(await $('#ipForm [aria-pressed=true][data-answer]').evaluateAll(
      buttons=>buttons.map(b=>b.dataset.answer)),['normal','abnormal'])
  }
  async function lostReceipt() {
    const before=s.writes.length
    const count=s.records.length
    await tap('#ipList [data-plan]')
    await tap('#ipRun')
    s.offline=true
    await poll()
    const rows=$('#ipForm .ip-check')
    await rows.first().locator('[data-answer=normal]').tap()
    await rows.last().locator('[data-answer=abnormal]').tap()
    await tap('#ipForm .ip-sign summary')
    async function sign() {
      const canvas=$('#ipForm .ip-signature')
      await canvas.scrollIntoViewIfNeeded()
      const box=await canvas.boundingBox()
      const move=(x,y)=>page.mouse.move(box.x+box.width*x,box.y+box.height*y,{steps:4})
      await move(.1,.35)
      await page.mouse.down()
      await move(.3,.77)
      await move(.5,.2)
      await page.mouse.up()
      await $('#ipForm .ip-sign').getByText(/已签/).waitFor()
    }
    await sign()
    await $('#ipForm').getByRole('button',{name:'撤销',exact:true}).tap()
    assert.equal(await $('#ipForm .ip-signature').isVisible(),true)
    await sign()
    await noteInput.fill(note)
    await $('#ipForm').getByText(/内容已修改/).waitFor()
    await sign()
    await page.waitForFunction(()=>JSON.parse(window.HuinengNative.getPreference('drafts') || '[]')[0]?.signature?.length)
    assert.equal((await draftList())[0].note,note)
    const expectedInk=(await draftList())[0].signature
    assert(expectedInk[0].length>=6)
    await layout('signature')
    await tap('#close')
    await $('#overlay').waitFor({state:'hidden'})
    s.offline=false
    await poll()
    await $('#ipDrafts').getByText(/草稿 1/).waitFor()
    await tap('#ipDrafts')
    await action('核对补交').tap()
    await restored()
    await $('#ipForm .ip-sign').getByText(/已签/).waitFor()
    s.reject=true
    await tap('#ipSave')
    await $('#ipFeedback').getByText(/请核对巡检内容/).waitFor()
    assert.equal((await draftList())[0].pending,undefined)
    s.reject=false
    s.drop='request'
    await tap('#ipSave')
    await $('#ipFeedback').getByText(/未确认/).waitFor()
    assert.equal((await draftList())[0].pending.actor,actor)
    assert.equal(await $('#ipSave').isDisabled(),true)
    await tap('#close')
    await tap('#ipList [data-plan]')
    await tap('#ipRun')
    await action('核对回执').tap()
    await action('重新核对内容').tap()
    await restored()
    assert.equal(s.writes.length,before+2)
    s.drop='response'
    await tap('#ipSave')
    await $('#ipFeedback').getByText(/未确认/).waitFor()
    await tap('#close')
    await tap('#ipDrafts')
    await action('核对回执').tap()
    await panel.getByText(/内容相符/).waitFor()
    assert.equal(await action('重新核对内容').count(),0)
    await layout('lost receipt')
    await action('查看记录').tap()
    await $('#visitPhotos').waitFor()
    await $('#inspectionDetail').getByRole('img',{name:'现场签名'}).waitFor()
    assert.deepEqual(s.writes.at(-1).body.signature,expectedInk)
    assert.equal(await page.evaluate(()=>window.inspections.data.records[0].signature),undefined)
    await tap('#close')
    await tap('#ipDrafts')
    await action('删除').tap()
    await action('确认删除').tap()
    await back()
    assert.deepEqual(await draftList(),[])
    assert.equal(s.writes.length,before+3)
    assert.equal(s.records.length,count+1)
    s.drop=''
  }
  try {
    await page.goto(base+'index.html')
    await page.waitForFunction(()=>feed?.at && alarmFeed?.at)
    s.jpeg = await page.evaluate(()=>{ $('interval').value='0'; schedule(); return window.mockKit.jpeg })
    if (nfc) return await deviceTag()
    await scanner()
    await tap('nav [data-tab=alarms]')
    await tap('#inspectionsTab')
    await $('#ipList [data-plan]').waitFor()
    if (writer) {
      await saveDraft()
      await tap('#ipList [data-plan]')
      await tap('#ipRun')
      assert.equal(await $('#ipForm .ip-sign').count(),0,'legacy station offered a signature')
      await restored()
      assert.equal(await $('#ipSave').isDisabled(),true)
      await tap('#close')
      s.offline = false
      await poll()
      await tap('nav [data-tab=profile]')
      await tap('#accountDrafts')
      await action('核对补交').tap()
      await $('#ipSave:enabled').waitFor()
      await restored()
      assert.deepEqual(s.writes,[],'reconnection must not submit a draft')
      const at = await page.evaluate(time=>date(time,true),(await draftList())[0].offlineAt)
      await tap('#ipSave')
      await $('#visitPhotos').waitFor()
      assert.deepEqual(s.writes,[{method:'POST',path:plans+'/execute',
        body:{id:s.plan.id,revision:1,result:'abnormal',note:'离线巡检 · 本机记录 '+at+'\n异常项 2\n'+note}}])
      assert.deepEqual(await draftList(),[])
    } else {
      await tap('#ipModes [data-view=records]')
      await tap('#ipList [data-visit]')
    }
    await photos(s.records[0].id)
    await tap('#close')
    await tap('nav [data-tab=alarms]')
    await tap('#ordersTab')
    await tap('#orderList [data-order]')
    await photos(s.order.id)
    await tap('#close')
    if (!writer) {
      assert.deepEqual(s.writes,[])
      return
    }
    s.ink=true
    await tap('#inspectionsTab')
    await lostReceipt()
    const before = s.writes.length
    await saveDraft()
    s.plan.revision++
    s.plan.checklist = '新检查项目'
    s.offline = false
    await poll()
    await tap('nav [data-tab=profile]')
    await tap('#accountDrafts')
    await action('核对补交').tap()
    await panel.getByText(/变更|更新|不一致/).first().waitFor()
    assert.equal(await $('#ipForm').count(),0)
    assert.equal((await draftList()).length,1)
    assert.equal(s.writes.length,before,'changed plan was submitted')
    s.revoked=true
    await action('核对补交').tap()
    await panel.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>window.fieldKit.canDraft()),false)
    assert.equal((await draftList()).length,1)
    await sessions()
  } finally {
    await page.close()
    assert.deepEqual(s.errors,[])
  }
}

const browser = await chromium.launch({channel:process.env.MOBILE_TEST_BROWSER || 'msedge'})
try {
  await run(browser,320,568,true)
  await run(browser,1158,772,true)
  await run(browser,390,844,false)
  await run(browser,320,568,true,true)
  await run(browser,1158,772,true,true)
  await run(browser,390,844,false,true)
  console.log('Field kit passed: QR scope, drafts, revision guards, photos, viewer permissions, sessions and revocation')
} finally {
  await browser.close()
}
