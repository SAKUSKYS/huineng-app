import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'

// Four original 160 x 90 solid colours at 4 fps. A real, seekable H.264
// fixture keeps the standalone app tests independent of the station repo.
const clip=Buffer.from(
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAjBtZGF0AAAAQWWIhDoRigACM/HAAEA6OAAIA8nJycnJycnJyddddd'+
  'dddddddddddddddddddddddddddddddddddddddddddddeAAAAmkGaIBCvCkUAAQWIoAAgsRQABBYigACCxFAAEFiKAAILEUAAQWIoAAgsRQAB'+
  'BYigACCxFAAEFiKAAILEUAAQWIoAAgsRQABBYigACCxHAAEGWOAAIuGJ8T4nxPifE+J8T4nz+fz+fz+fz+fz+fz+fz+fz+fz+fz+fz+fz+fz+f'+
  'z+fz+fz+fz+fz+fz+fz+fz+fz+fz+fz+fz+fwAAACjQZpAEK8KRQABBYigACCxFAAEFiKAAILEUAAQWIoAAgsRQABBYigACCxFAAEFiKAAILEU'+
  'AAQWIoAAgsRQABBYigACCxFAAEFiKAAILEcAAQZY4AAi4YR6ReTWbxK4lcSuJXEriVxK4lc/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8'+
  '/n8/n8/n8/n8/n8/n8/n8X0bU/n8/n8/n8/n8/gAAAAJpBmmAQrwpFAAEFKKAAIKUUAAQUooAAgpRQABBSigACClFAAEFKKAAIKUUAAQUooAAg'+
  'pRQABBSigACClFAAEFKKAAIKUUAAQUooAAgpRwABBljgACL5ifE+J8T4nxPifE+J8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8'+
  '/n8/n8/n8/n8/n8/n8/n8/n8/n8/n8AAADI21vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAAPoAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAA'+
  'AAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAJNdHJhawAAAFx0a2hkAAAAAwAAAAAAAA'+
  'AAAAAAAQAAAAAAAAPoAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAACgAAAAWgAAAAAAJGVkdHMA'+
  'AAAcZWxzdAAAAAAAAAABAAAD6AAAAAAAAQAAAAABxW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAQAAAAEAAVcQAAAAAAC1oZGxyAAAAAAAAAA'+
  'B2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAAXBtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEA'+
  'AAAMdXJsIAAAAAEAAAEwc3RibAAAAKhzdHNkAAAAAAAAAAEAAACYYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAACgAFoASAAAAEgAAAAAAA'+
  'AAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAAC5hdmNDAULACv/hABdnQsAK2go35IQAAAMABAAAAwAiPEiagAEABGjO'+
  'D8gAAAAUYnRydAAAAAAAABFAAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAEAAAQAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQ'+
  'AAAAEAAAAEAAAAAQAAACRzdHN6AAAAAAAAAAAAAAAEAAAARQAAAJ4AAACnAAAAngAAABRzdGNvAAAAAAAAAAEAAAAwAAAAYnVkdGEAAABabWV0'+
  'YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2My4xNi4xMD'+
  'A=','base64')
const clipSha256=createHash('sha256').update(clip).digest('hex')
function projected(fields,cameras,at,id,mode) {
  const detector={name:'YOLOX',kind:'person',minScore:2500}
  const hits=[[],[[3900,4100,1400,3800,9020]],[[5000,5000,2500,5000,8126]],[]]
  const legacy=mode==='legacy', empty=id==='room2'
  const rows=cameras.slice(0,2).map((c,i)=>({...c,source:'model',frames:4,fps:4,offset:400,
    detector:legacy?undefined:{...detector,hitFrames:i?0:2}}))
  const track=id?{camera:id,fps:4,frames:4,width:160,height:90,
    tracks:{person:[[7000,5000,1500,3400]],helmet:[[7000,3500,700,800]]},
    recognition:legacy?undefined:{...detector,sha256:'f'.repeat(64),clipSha256:mode==='bad-clip'?'0'.repeat(64):clipSha256,
      frames:empty?[[],[],[],[]]:hits}}:null
  if (id && mode==='bad-box') hits[2][0][4]=10001
  if (id && mode==='bad-count') hits.pop()
  if (id && mode==='bad-kind') track.recognition.kind='vehicle'
  return {...fields,mode:'simulation',cameras:rows,track,events:[
    {id:'p',zone:rows[0].zone,title:'人员巡检',kind:'person',camera:'aisle',time:at-2000,score:0.8126}
  ]}
}

// Fire readings and images are local fixtures. No camera, model download or
// customer service is involved. Only the bridge can supply observation data.
export async function checkPatrol(browser,open,{base,telemetry,at}) {
  const sensors=[
    {id:'pump.pressure',name:'管网压力',zone:'消防泵房',kind:'pressure',unit:'MPa',value:0.65,state:'normal',labels:[]},
    {id:'aisle.smoke',name:'感烟探测器',zone:'高压柜列',kind:'smoke',unit:'',value:1,state:'alarm',labels:['正常','火警']},
    {id:'pump.source',name:'消防双电源',zone:'消防泵房',kind:'source',unit:'',value:null,state:'offline',labels:['主供'],lastValue:0}
  ].map(p=>({...p,gatewayId:'east',time:at,camera:'aisle'}))
  const cameras=Array.from({length:4},(_,i)=>({id:['aisle','room2','pump','transformer'][i],zone:i?'设备间':'高压柜列',
    name:['进线柜','低压柜','消防水泵','配电变压器'][i],classes:['person','helmet'],gatewayId:'east',source:'camera',
    width:160,height:90,state:'normal',time:at,devices:i?[]:['in1']}))
  const fields={mode:'ingest',channels:[{gatewayId:'east',lastAt:at,connected:true}],generatedAt:at}
  for (const [w,h] of [[320,568],[412,840],[840,700],[1200,800],[1366,768]]) {
    let mode='', jpeg='', waiter
    const calls=[]
    const {page,$,errors}=await open(browser,w,h,async path=>{
      calls.push(path)
      if (path==='/api/session') return [200,{mode:'authenticated',user:{username:'staff',
        permissions:mode==='denied'?['devices.view']:['monitor.view']}}]
      if (path==='/api/telemetry') return [200,telemetry]
      if (path==='/api/alarms') return [200,{events:[]}]
      if (path.startsWith('/api/history?')) return [200,{point:'in1.p',unit:'kW',samples:[]}]
      const {pathname,searchParams:q}=new URL(path,'https://example.invalid')
      if (!/^\/api\/(?:fire|vision|equipment)-monitoring$/.test(pathname)) {errors.push(path);return [403,{}]}
      if (mode==='blocked') return [403,{}]
      if (mode==='offline') return [0,{}]
      if (mode==='slow') return new Promise(resolve=>{waiter=()=>resolve([403,{}])})
      if (pathname==='/api/fire-monitoring') {
        const id=q.get('point')
        const minutes=Number(q.get('minutes'))
        return [200,{...fields,sensors,events:[
          {id:'a',level:'alarm',title:'感烟火警',time:at-2200,point:'aisle.smoke',camera:'aisle',zone:'高压柜列',imageAt:at-2000},
          {id:'b',level:'offline',title:'电源失联',time:at-80000,point:'pump.source',camera:'pump',zone:'消防泵房'}
        ],trend:id?{id,minutes,samples:[[at-2000,0,'normal'],[at-1000,0,'normal'],[at,1,'alarm']]}:null}]
      }
      const cam=q.get('camera'), capture=Number(q.get('at')), time=capture || at
      if (capture && mode==='expired') return [410,{}]
      if (['detect','legacy','bad-clip','bad-box','bad-count','bad-kind'].includes(mode))
        return [200,projected(fields,cameras,at,cam,mode)]
      const video=pathname==='/api/equipment-monitoring'
      const boxes=video?[]:[['person',0.50,0.40,0.25,0.50,0.94],['helmet',0.5,0.25,0.10,0.10,0.72]]
      const frame=cam?{time,camera:mode==='mismatch'?'other':cam,width:160,height:90,jpeg,boxes}:null
      const events=video?[]:[{id:'v1',zone:'高压柜列',title:'人员',kind:'person',camera:'aisle',time:at-2000}]
      return [200,{...fields,cameras,events,frame,frameTimes:capture?[at-2000,at-1000,at]:[]}]
    })
    async function refresh(state) {
      mode=state
      await $('#patrolRefresh').tap()
      await $('.pt-desk[aria-busy=false]').waitFor()
    }
    const back=()=>page.evaluate(()=>window.onHuinengBack())
    const inspect=async()=>{
      const over=await page.evaluate(()=>[...document.querySelectorAll(
        '#sheet,#detail,#detailInfo,.pt-desk,.pt-directory,.pt-list,.pt-stage,.pt-modes,.pt-row,.pt-tools,.pt-summary,.pt-lead,.pt-wall,.pt-controls,.pt-layers,.pt-switches'
      )].filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.className || n.id))
      assert.deepEqual(over,[])
    }
    try {
      await page.goto(base+'index.html')
      jpeg=await page.evaluate(()=>{
        const sheet=document.createElement('canvas')
        sheet.width=160;sheet.height=90
        const ctx=sheet.getContext('2d')
        ctx.fillStyle='#163650'
        ctx.fillRect(0,0,160,90)
        return sheet.toDataURL('image/jpeg').split(',')[1]
      })
      const links='#patrolLinks [data-monitor='
      await $(links+'fire]').tap()
      await $('.pt-trend').waitFor()
      await inspect()
      assert.match(await $('.pt-lead').textContent(),/感烟探测器.*火警/)
      await $('.pt-segments button').nth(1).tap()
      await $('.pt-segments button[aria-pressed=true]').filter({hasText:'6 小时'}).waitFor()
      assert.ok(calls.includes('/api/fire-monitoring?point=aisle.smoke&minutes=360'))
      await $('.pt-search input').fill('泵房')
      assert.equal(await $('.pt-list mark').count(),2)
      await $('.pt-search input').fill('')
      await $('.pt-filters button').last().tap()
      assert.equal(await $('.pt-row').filter({hasText:'电源失联'}).locator('.pt-end small').count(),0)
      await $('.pt-row').filter({hasText:'感烟火警'}).tap()
      await $('.pt-box[data-kind=person]').waitFor()
      await inspect()
      assert.ok(calls.includes('/api/vision-monitoring?camera=aisle&at='+(at-2000)))
      assert.equal(await $('.pt-box').count(),2)
      const rect=await $('.pt-picture').boundingBox(), box=await $('.pt-box').first().boundingBox()
      assert.ok(Math.abs(box.x-rect.x-rect.width*0.375)<1 && Math.abs(box.height-rect.height*0.5)<1)
      await $('.pt-chips select').selectOption('85')
      assert.equal(await $('.pt-box').count(),1)
      await $('.pt-position').last().tap()
      await $('.pt-picture[data-captured="'+(at-1000)+'"]').waitFor()
      await refresh('expired')
      assert.equal(await $('.pt-picture').count(),0)
      assert.match(await $('.pt-blank').innerText(),/超出回看范围/)
      mode=''
      await $('.pt-blank button').tap()
      await $('.pt-box').first().waitFor()
      await refresh('offline')
      assert.equal(await $('.pt-box').count(),0)
      assert.match(await $('.pt-error').innerText(),/连接中断/)
      assert.match(await $('.pt-clock').innerText(),/上次/)
      await refresh('')
      await $('.pt-box').first().waitFor()
      await refresh('mismatch')
      assert.equal(await $('.pt-box').count(),0)
      await refresh('blocked')
      assert.equal(await $('.pt-picture').count(),0)
      assert.match(await $('.pt-blank').innerText(),/权限/)
      mode=''
      await $('.pt-modes [data-monitor=equipment]').tap()
      await $('.pt-picture[data-captured]').first().waitFor()
      if (w<840) await $('.pt-tools button').filter({hasText:'四画面'}).tap()
      await page.waitForFunction(()=>document.querySelectorAll('.pt-picture[data-captured]').length===4)
      await inspect()
      assert.equal(await $('.pt-box').count(),0)
      await $('.pt-reading-link').first().tap()
      await $('#deviceCamera').waitFor()
      await back()
      await $('.pt-picture[data-captured]').first().waitFor()
      mode='slow'
      await $('#patrolRefresh').tap()
      await page.waitForFunction(()=>document.querySelector('.pt-desk').getAttribute('aria-busy')==='true')
      mode=''
      await $('.pt-modes [data-monitor=fire]').tap()
      await $('.pt-trend').waitFor()
      waiter()
      await page.waitForTimeout(25)
      assert.equal(await $('.pt-picture').count(),0)
      assert.equal(await $('.pt-trend').count(),1)
      await $('#close').tap()
      await $('#overlay').waitFor({state:'hidden'})
      if (w===320 || w===1200 || w===1366) {
        let movieCount=0
        await page.route(base+'patrol/*.mp4',route=>{
          movieCount++
          return route.fulfill({contentType:'video/mp4',body:clip})
        })
        const layer=name=>$('.pt-switches button').filter({hasText:name})
        const screen=i=>$('.pt-picture[data-frame="'+i+'"]').waitFor()
        const event=async()=>{
          await $('.pt-filters button').last().tap()
          await $('.pt-row').filter({hasText:'人员巡检'}).tap()
          await screen(2)
        }
        mode='detect'
        await $('#patrolLinks [data-monitor=vision]').tap()
        await $('.pt-picture[data-frame]').waitFor()
        assert.equal(await layer('人员识别').getAttribute('aria-pressed'),'true')
        await event()
        await inspect()
        assert.equal(await $('.pt-box').count(),1)
        assert.match(await $('.pt-box').innerText(),/巡检人员 81\.3%/)
        const view=await $('.pt-picture').boundingBox(), mark=await $('.pt-box').boundingBox()
        assert.ok(Math.abs(mark.x-view.x-view.width*0.375)<1 && Math.abs(mark.height-view.height*0.5)<1)
        if (w>=840) {
          const controls=await $('.pt-inspection').boundingBox()
          assert.ok(controls.y+controls.height<=h,'frame and detection controls must fit')
        }
        const first=movieCount
        await layer('模型标注').tap()
        await screen(2)
        assert.deepEqual(await $('.pt-picture').boundingBox(),view)
        assert.equal(await $('.pt-box').count(),2)
        assert.equal(await $('.pt-layers select').isVisible(),false)
        assert.doesNotMatch(await $('.pt-box').first().innerText(),/%/)
        await layer('人员识别').tap()
        await $('.pt-position').last().tap()
        await screen(3)
        assert.equal(await $('.pt-box').count(),0)
        await $('.pt-peak').tap()
        await screen(1)
        assert.match(await $('.pt-box').innerText(),/90\.2%/)
        await $('.pt-layers select').tap()
        await $('#choicePanel [role=option]').filter({hasText:'95%'}).tap()
        assert.equal(await $('.pt-box').count(),0)
        assert.ok(await $('.pt-peak').isDisabled())
        await $('.pt-layers select').selectOption('25')
        assert.equal(await $('.pt-box').count(),1)
        assert.equal(movieCount,first)
        await $('.pt-tools [aria-label="放大画面"]').tap()
        await inspect()
        await $('.pt-tools [aria-label="退出画面放大"]').tap()
        await $('#patrolLive').tap()
        await page.waitForFunction(()=>document.querySelector('.pt-picture video')?.paused===false)
        await refresh('offline')
        assert.equal(await $('.pt-box').count(),0)
        assert.ok(await $('.pt-picture video').evaluate(v=>v.paused))
        await refresh('detect')
        await event()
        await $('.pt-filters button').first().tap()
        await $('.pt-row[data-key=room2]').tap()
        await $('.pt-picture[data-camera=room2][data-frame]').waitFor()
        assert.equal(await layer('模型标注').getAttribute('aria-pressed'),'true')
        await layer('人员识别').tap()
        assert.equal(await $('.pt-box').count(),0)
        assert.ok(await $('.pt-peak').isDisabled())
        await $('.pt-row[data-key=aisle]').tap()
        await $('.pt-picture[data-camera=aisle][data-frame]').waitFor()
        assert.equal(await layer('人员识别').getAttribute('aria-pressed'),'true')
        for (const state of ['bad-box','bad-count','bad-kind']) {
          await refresh(state)
          assert.equal(await $('.pt-box').count(),0)
          assert.match(await $('.pt-error').innerText(),/格式异常/)
        }
        await refresh('bad-clip')
        await $('.pt-media-msg').filter({hasText:'镜头与识别版本不符'}).waitFor()
        assert.equal(await $('.pt-box').count(),0)
        await refresh('legacy')
        await $('.pt-box[data-kind=helmet]').waitFor()
        assert.equal(await $('.pt-layers').isVisible(),false)
        await $('#close').tap()
        await $('#overlay').waitFor({state:'hidden'})
        console.log('Mobile YOLOX: source, timestamp, geometry, replay, gap, threshold, clip digest and legacy passed',w)
      }
      mode='denied'
      await page.reload()
      await $('#showDevices').waitFor()
      assert.equal(await $('#patrolLinks').count(),0)
      console.log('Mobile monitoring: fire, signed-feed format, link, frame, wall, outage and permissions passed',w)
    } finally {
      await page.close()
      assert.deepEqual(errors,[])
    }
  }
}
