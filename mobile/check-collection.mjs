import assert from 'node:assert/strict'

// Use the same isolated, read-only bridge and coverage fixtures as test-acquisition.
export async function checkCollection(browser,open,{base,telemetry,quality,stats,at}) {
  const channels=['east','west'].map((gatewayId,i)=>({
    gatewayId,serverTime:at,mode:'ingest',
    outbox:i?null:{enabled:true,healthy:true,paused:false,pending:3,bytes:3124,retries:1,replayed:6,
      expired:0,oldestAt:at-9000,latestAt:at-3000,reportedAt:at-11000},
    backfill:{frames:2,ranges:[{start:at-15000,end:at-14500,receivedAt:at-12000,count:2,
      counts:{total:5,written:1,duplicate:2,expired:0,skipped:2}}]}
  }))
  for (const [w,h,admin,sso] of [[320,568,true,false],[390,844,false,false],[768,1024,true,true],[1152,720,true,false]]) {
    const privileged=admin && !sso
    const calls=[]
    const body=structuredClone(telemetry)
    body.delivery.channels.forEach((c,i)=>Object.assign(c,{mode:'ingest',devices:[i?'pv2':'in1'],
      sentAt:at-500,lastReceivedAt:at-400,staleMs:8000,intervalMs:2000,freshMs:30000}))
    body.points[0].quality='alarm'
    Object.assign(body.points[1],{value:null,quality:'stale',staleReason:'deviceOffline',lastValid:{value:0,time:at-5000}})
    let mode=''
    const {page,errors,$}=await open(browser,w,h,async path=>{
      calls.push(path)
      if (path==='/api/session') return [200,{mode:'authenticated',user:{
        username:'staff',permissions:['monitor.view'],sso,administrator:admin}}]
      if (path==='/api/telemetry') return mode==='cache'?[0,{}]:[200,body]
      if (path==='/api/alarms') return [200,{events:[]}]
      if (path.startsWith('/api/history?')) return [200,{point:'in2.u',unit:'V',samples:[]}]
      if (path==='/api/history-quality') return [200,quality()]
      if (path.startsWith('/api/history-statistics?')) return [200,stats(path)]
      if (path==='/api/edge-collection') {
        if (mode==='denied') return [403,{}]
        if (mode==='expired') return [401,{}]
        const copy=structuredClone(channels)
        if (mode==='advanced') Object.assign(copy[0].outbox,{reportedAt:at,latestAt:at-500,pending:4})
        if (mode==='invalid') copy[0].backfill.ranges[0].counts.total=6
        if (mode==='mismatch') copy[1].gatewayId='external'
        if (mode==='repeat') copy[1].gatewayId='east'
        return [200,{channels:copy}]
      }
      errors.push(path)
      return [404,{}]
    })
    const back=()=>page.evaluate(()=>window.onHuinengBack())
    const text=async (selector,pattern)=>assert.match(await $(selector).innerText(),pattern)
    const inspect=async()=>{
      await page.waitForFunction(()=>!document.querySelector('#collectionRefresh').disabled)
      assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll(
        '#sheet,#collectionRefresh,#detail,#detailInfo,.dc-desk *'
      )).filter(x=>x.clientWidth && x.scrollWidth>x.clientWidth+1).map(x=>x.id||x.className)),[])
    }
    const refresh=async state=>{
      mode=state
      await $('#collectionRefresh').tap()
      await inspect()
    }
    try {
      await page.goto(base+'index.html')
      await $('#gatewayHealth .gateway-entry').first().waitFor()
      await page.evaluate(()=>{
        const node=document.getElementById('interval')
        node.value='0'
        node.dispatchEvent(new Event('change'))
      })
      await $('#gatewayHealth .link').tap()
      await $('.dc-device').first().waitFor()
      await inspect()
      await text('.dc-headline',/1 台设备受影响/)
      assert.equal(await $('.dc-device').first().getAttribute('data-device'),'in2')
      assert.equal(await $('.dc-route').count(),privileged?1:0)
      assert.equal(calls.filter(p=>p.endsWith('edge-collection')).length,privileged?1:0)
      await $('.dc-gate').last().tap()
      assert.equal(await $('.dc-device').count(),1)
      await text('.dc-device',/西区逆变器/)
      await $('.dc-gate').first().tap()
      await $('.dc-filter[data-filter=limit]').tap()
      assert.equal(await $('.dc-device').count(),1)
      await text('.dc-device',/进线柜/)
      await $('.dc-filter[data-filter=invalid]').tap()
      await $('.dc-search input').fill('IN2')
      await text('.dc-device mark',/in2/)
      await $('.dc-device').tap()
      await text('.dc-point',/0 V/)
      await text('.dc-point',/设备离线/)
      await text('.dc-point',/上次 09-20 02:15:25/)
      await inspect()
      await $('.dc-point').tap()
      await text('#detailTitle',/测点详情/)
      await back()
      await text('.dc-point',/设备离线/)
      if (w<760) await back()
      await $('.dc-search input').fill('')
      await $('.dc-filter[data-filter=all]').tap()
      if (privileged) {
        await $('.dc-route').tap()
        await inspect()
        await text('.dc-jump',/上次 .*待传 3 批/)
        await text('.dc-queue',/3 批 · 3.1 KiB/)
        await text('.dc-receipt',/已存在\s*2/)
        await refresh('advanced')
        await text('.dc-queue',/\+1 批 · 有新入队/)
        await $('.dc-gate').last().tap()
        await text('.dc-queue',/暂无现场上报/)
        assert.doesNotMatch(await $('.dc-queue').innerText(),/3.1 KiB/)
        await $('.dc-gate').first().tap()
        for (const state of ['invalid','mismatch','repeat','denied']) {
          await refresh(state)
          await text('.dc-queue',/队列数据与本站不符|无权读取现场队列/)
          assert.equal(await $('.dc-receipt').count(),0)
        }
        await back()
      }
      await refresh('cache')
      await text('.dc-headline',/实时请求失败/)
      await text('.dc-summary',/本机缓存/)
      assert.doesNotMatch(await $('.dc-headline').innerText(),/上报中断/)
      body.delivery.channels[0].connected=false
      await refresh('')
      await text('.dc-headline',/网关上报中断/)
      body.delivery.channels[0].connected=true
      await refresh('')
      await page.evaluate(()=>{
        feed.at-=9000
        render()
      })
      await text('.dc-headline',/本机数据过期/)
      await refresh('')
      await $('.dc-gate').last().tap()
      await $('.dc-device').tap()
      await $('.dc-history').tap()
      await $('.aq-title').waitFor()
      await text('.aq-title',/pv2.p/)
      await $('nav [data-tab=profile]').tap()
      await $('#accountCollection').tap()
      await inspect()
      if (privileged) {
        mode='expired'
        await $('#collectionRefresh').tap()
        await $('#entry').waitFor()
        assert.equal(await $('.dc-desk').count(),0)
      } else {
        await $('#close').tap()
        await $('#account .gateway-entry').last().tap()
        await $('#gatewayDiagnosis').tap()
        await text('.dc-headline',/west/)
        await back()
        await text('#detailTitle',/连接诊断/)
        assert(!calls.some(p=>p.includes('edge-collection')))
      }
      assert.deepEqual(errors,[])
      console.log('Gateway isolation, queue visibility and drill-down passed',w)
    } finally { await page.close() }
  }
}
