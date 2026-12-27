import assert from 'node:assert/strict'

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
  for (const [w,h] of [[320,568],[412,840],[840,700],[1200,800]]) {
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
        '#sheet,#detail,#detailInfo,.pt-desk,.pt-directory,.pt-list,.pt-stage,.pt-modes,.pt-row,.pt-tools,.pt-summary,.pt-lead,.pt-wall,.pt-controls'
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
