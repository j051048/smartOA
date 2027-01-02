import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createCompany} from './company-core.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {beijingMonth} from './delivery-format.mjs'

const tariff={enabled:true,route:'primary',unitPriceCents:100,inputCostCents:10000,outputCostCents:20000}
const evidence={task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}
const success={advice:{CATEGORY:'CONFIRM_POLICY'},inputTokens:1000,outputTokens:100}
const matches=(row,expected)=>assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k=>[k,row[k]])),expected)

test('公司模型网关 · 独立学校密钥、授权、实时结算与恢复',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'campus-gateway-'))
  const path=join(dir,'company.db'),key=generateKeyPairSync('ed25519').privateKey
  let now=Date.parse('2027-05-12T10:00:00Z')
  const clock=()=>new Date(now),month=beijingMonth(clock())
  const routes={primary:{model:'a',baseUrl:'https://models.test/v1'}}
  const upstream=[]
  let reply=()=>success
  const gateway={routes,infer:async(config,input)=>{
    upstream.push({model:config.model,input})
    return reply()
  }}
  const open=()=>createCompany({path,key,clock,gateway})
  const app=open()
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  demoStaff(app)
  function school(schoolCode,amount=100,inputPrice=1000,outputPrice=2000){
    const name='学校'+schoolCode
    app.perform('ops','school',{schoolCode,name})
    app.perform('ops','contract',{schoolCode,contract:'HT-'+schoolCode,plan:'测试套餐',priceVersion:'P1',
      fromMonth:month,toMonth:month,amount,amountCents:20000,inputPrice,outputPrice,
      guide:1,invoice:2,receipt:2,contractPrice:3})
    const {serial}=approvedExample(app,'plan',{schoolCode,month})
    const report=()=>app.gatewayReport('ops',schoolCode,month)
    const action=(action,data={})=>app.gatewayAction('ops',{schoolCode,action,version:report().version,note:'测试',...data})
    const request=(requestId='1',extra={})=>({schoolCode,month,serial,requestId,scene:'guide',evidence,...extra})
    action('configure',tariff)
    const {secret}=action('issue')
    return {schoolCode,name,secret,report,action,request,serial,call:(...args)=>app.advise(secret,request(...args))}
  }
  await t.test('运营独享发放权，员工范围与学校、套餐、场景、证据均在上游请求前校验',async()=>{
    const a=school('east'),b=school('west')
    assert.match(a.secret,/^sk_oa_[A-Za-z0-9_-]{43}$/)
    assert.notEqual(a.secret,b.secret)
    assert.ok(a.report().keyHint.endsWith(a.secret.slice(-4)))
    const rotate={schoolCode:'west',version:2,note:'轮换',action:'rotate'}
    for(const actor of ['admin','finance','reviewer','support']){
      assert.throws(()=>app.gatewayAction(actor,rotate),{status:403})
      if(actor!=='finance')assert.throws(()=>app.gatewayReport(actor,'west',month),{status:403})
    }
    const limited=app.perform('admin','staff',{...app.view('ops').me,allSchools:false,schoolCodes:['east']})
    try{
      assert.throws(()=>app.gatewayAction('ops',rotate),{status:403})
      assert.throws(()=>app.gatewayReport('ops','west',month),{status:403})
      assert.equal(a.report().version,2)
    }finally{app.perform('admin','staff',{...limited,allSchools:true,schoolCodes:[]})}
    assert.throws(()=>a.action('issue'),{status:409})
    assert.throws(()=>a.action('rotate',{version:1}),{status:409})
    assert.throws(()=>a.action('rotate',{note:a.secret}),{status:400})
    for(const data of [{unitPriceCents:0},{outputCostCents:-1},{inputCostCents:1.2},{route:'unknown'},{key:'x'}])
      assert.throws(()=>a.action('configure',{...tariff,...data}),{status:400})
    await assert.rejects(app.advise('invalid',a.request()),{status:401})
    await assert.rejects(app.advise(a.secret,b.request()),{status:403})
    await assert.rejects(a.call('1',{serial:b.serial}),{status:403})
    await assert.rejects(a.call('1',{month:beijingMonth(new Date(now-31*86400000))}),{status:403})
    for(const data of [{scene:'contract'},{requestId:'0'},{requestId:1},{prompt:'x'},{evidence:{...evidence,raw:'x'}}])
      await assert.rejects(a.call('1',data),{status:400})
    assert.equal(upstream.length,0)
    const [east,west]=await Promise.all([a.call(),b.call()])
    assert.notEqual(east.schoolCode,west.schoolCode)
    assert.equal(a.report().calls,1)
    assert.equal(b.report().calls,1)
    assert.deepEqual(upstream,[{model:'a',input:evidence},{model:'a',input:evidence}])
    const fin=app.gatewayReport('finance','east',month)
    assert.equal(fin.revenue,'1.2')
    for(const secret of [a.secret,b.secret]){
      assert.ok(!JSON.stringify([app.view('admin'),app.view('ops'),fin,b.report()]).includes(secret))
      assert.ok(!readFileSync(path).includes(secret))
    }
  })
  await t.test('停用路由允许查已结算结果，轮换、吊销及停用客户撤销原密钥',async()=>{
    const a=school('rotate')
    const original=await a.call()
    a.action('configure',{...tariff,enabled:false})
    assert.deepEqual(await a.call(),original)
    await assert.rejects(a.call('2'),{status:403})
    a.action('configure',tariff)
    const {secret}=a.action('rotate')
    assert.notEqual(secret,a.secret)
    await assert.rejects(a.call(),{status:401})
    assert.deepEqual(await app.advise(secret,a.request()),original)
    a.action('disable')
    await assert.rejects(app.advise(secret,a.request()),{status:401})
    assert.throws(()=>a.action('rotate'),{status:409})
    const fresh=a.action('issue').secret
    const customer={schoolCode:a.schoolCode,name:a.name}
    app.perform('ops','updateSchool',{...customer,version:1,enabled:false})
    matches(a.report(),{calls:1,keyActive:false,enabled:false})
    assert.throws(()=>a.action('issue'),{status:409})
    await assert.rejects(app.advise(fresh,a.request()),{status:401})
    app.perform('ops','updateSchool',{...customer,version:2,enabled:true})
    await assert.rejects(app.advise(fresh,a.request()),{status:401})
  })
  await t.test('两连接竞争同一套餐，最大预扣避免透支，重放和冲突不产生第二次调用',async t=>{
    const a=school('limited',18),other=open(),count=upstream.length
    t.after(()=>other.close())
    const pending=Promise.withResolvers()
    reply=()=>pending.promise
    const first=a.call()
    matches(a.report(),{running:1,reserved:'17.408',available:'0.592',settled:'0',released:'0'})
    await assert.rejects(other.advise(a.secret,a.request()),{status:409})
    await assert.rejects(other.advise(a.secret,a.request('2')),{status:403})
    pending.resolve(success)
    reply=()=>success
    const result=await first
    assert.deepEqual(result,{...success,schoolCode:'limited',month,serial:a.serial,requestId:'1',scene:'guide',settled:'1.2'})
    assert.deepEqual(await other.advise(a.secret,a.request()),result)
    await assert.rejects(a.call('1',{evidence:{...evidence,signals:{}}}),{status:409})
    await assert.rejects(a.call('2'),{status:403})
    assert.equal(upstream.length,count+1)
    matches(a.report(),{calls:1,success:1,reserved:'0',available:'16.8',settled:'1.2',released:'16.208'})
    const ref={schoolCode:a.schoolCode,month,orderNo:'ADD-001'}
    app.perform('ops','order',{schoolCode:a.schoolCode,month,order:{...ref,amount:5,amountCents:500,serial:a.serial}})
    matches(app.business('finance'),{pendingCents:500,unissuedCents:0,receivedCents:0})
    app.perform('finance','receive',{...ref,amountCents:500,paymentRef:'REC-001',note:'已收款'})
    matches(app.business('finance'),{pendingCents:0,unissuedCents:500,receivedCents:500})
    assert.equal(a.report().quota,'18')
    approvedExample(app,'credit',ref)
    matches(app.business('finance'),{pendingCents:0,unissuedCents:0,receivedCents:500})
    await a.call('2')
    matches(a.report(),{quota:'23',available:'20.6',calls:2,settled:'2.4'})
  })
  await t.test('公司运营先升级旧版流水，历史结算和重放不变，未采集的缓存明细留空',async()=>{
    const a=school('legacy'),response=await a.call(),count=upstream.length
    const before=a.report()
    const db=new DatabaseSync(path)
    try{
      db.exec('ALTER TABLE gateway_calls DROP COLUMN cacheHitTokens; ALTER TABLE gateway_calls DROP COLUMN cacheMissTokens')
    }finally{db.close()}
    const upgraded=open()
    try{
      const after=upgraded.gatewayReport('finance',a.schoolCode,month)
      assert.deepEqual(after,before)
      matches(after.events[0],{cacheHitTokens:null,cacheMissTokens:null})
      assert.deepEqual(await upgraded.advise(a.secret,a.request()),response)
      assert.equal(upstream.length,count)
    }finally{upgraded.close()}
  })
  await t.test('小额积分和采购估算按历史快照逐笔核对，缓存拆分仅供公司核查',async()=>{
    const a=school('snapshot',100,3,10)
    a.action('configure',{...tariff,inputCostCents:220,outputCostCents:870})
    const old={version:3,model:'a',unitPriceCents:100,inputPrice:3,outputPrice:10,inputCostCents:220,outputCostCents:870}
    const start=upstream.length
    const samples=[
      ['5','guide','CLAIM_GUIDE',549,60,'0.002247','0.052025','0.0017298','0.0005172',{}],
      ['6','contract','CONTRACT',517,65,'0.002201','0.052071','0.0017029','0.0004981',{cacheHitTokens:512,cacheMissTokens:5}],
      ['7','voucher','INVOICE',267,15,'0.000951','0.053321','0.0007179','0.0002331',{cacheHitTokens:0,cacheMissTokens:267}]
    ]
    for(const [id,scene,task,inputTokens,outputTokens,settled,released,cost,profit,cache] of samples){
      const payload={scene,evidence:{...evidence,task}}
      reply=()=>({...success,inputTokens,outputTokens,...cache})
      const response=await a.call(id,payload)
      assert.equal('cacheHitTokens' in response||'cacheMissTokens' in response||'model' in response,false)
      assert.deepEqual(await a.call(id,payload),response)
      matches(a.report().events[0],{...old,scene,requestId:id,inputTokens,outputTokens,hold:'0.054272',settled,released,
        revenue:settled,cost,profit,cacheHitTokens:null,cacheMissTokens:null,...cache})
    }
    assert.equal(upstream.length-start,3)
    a.action('configure',tariff)
    const report=app.gatewayReport('finance',a.schoolCode,month)
    matches(report,{calls:3,inputTokens:1333,outputTokens:140,settled:'0.005399',reserved:'0',released:'0.157417',
      revenue:'0.005399',cost:'0.0041506',profit:'0.0012484',inputCostCents:tariff.inputCostCents})
    for(const row of report.events)matches(row,old)
    matches(app.business('finance').rows.find(row=>row.schoolCode===a.schoolCode),
      {calls:3,revenue:report.revenue,cost:report.cost,profit:report.profit})
    reply=()=>{throw Object.assign(new Error(),{code:'INVALID_ADVICE',inputTokens:150,outputTokens:10,cacheHitTokens:100,cacheMissTokens:50})}
    await assert.rejects(a.call('8'),{status:502})
    await assert.rejects(a.call('8'),{status:502})
    assert.equal(upstream.length-start,4)
    matches(a.report().events[0],{state:'released',settled:'0',released:'0.054272',cost:'0.017',profit:'-0.017',
      cacheHitTokens:100,cacheMissTokens:50})
    reply=()=>({...success,cacheHitTokens:512,cacheMissTokens:512})
    await a.call('9')
    matches(a.report().events[0],{cacheHitTokens:null,cacheMissTokens:null,settled:'0.004'})
    reply=()=>success
  })
  await t.test('在途调价按受理时快照计费，失败退还全部积分并区分供应商成本和待核实成本',async()=>{
    const a=school('cost'),pending=Promise.withResolvers()
    reply=()=>pending.promise
    const first=a.call()
    a.action('configure',{...tariff,unitPriceCents:200,inputCostCents:30000,outputCostCents:40000})
    pending.resolve(success)
    reply=()=>success
    await first
    matches(a.report().events[0],{settled:'1.2',revenue:'1.2',cost:'0.12',profit:'1.08'})
    await a.call('2')
    matches(a.report().events[0],{settled:'1.2',revenue:'2.4',cost:'0.34',profit:'2.06'})
    reply=()=>{throw Object.assign(new Error('private'),{code:'INVALID_ADVICE',inputTokens:1000,outputTokens:100})}
    await assert.rejects(a.call('3'),{status:502})
    matches(a.report().events[0],{state:'released',released:'17.408',reason:'INVALID_ADVICE',settled:'0',revenue:'0',cost:'0.34',profit:'-0.34'})
    const calls=upstream.length
    await assert.rejects(a.call('3'),{status:502})
    assert.equal(upstream.length,calls)
    reply=()=>{throw Object.assign(new Error('private'),{code:'TIMEOUT'})}
    await assert.rejects(a.call('4'),{status:502})
    reply=()=>({...success,inputTokens:16385})
    await assert.rejects(a.call('5'),{status:502})
    reply=()=>success
    const report=a.report()
    matches(report,{calls:5,success:2,failed:3,running:0,unpriced:2,reserved:'0',settled:'2.4',available:'97.6',
      inputTokens:3000,outputTokens:300,revenue:'3.6',cost:'0.8',profit:'2.8'})
    assert.ok(!JSON.stringify(report).includes('private'))
    const row=app.business('finance').rows.find(r=>r.schoolCode===a.schoolCode)
    matches(row,{calls:5,success:2,failed:3,refunded:'52.224',unpriced:2,cost:'0.8',profit:'2.8',
      failures:{INVALID_ADVICE:1,TIMEOUT:1,INVALID_RESPONSE:1}})
    const failures=app.gatewayReport('ops',a.schoolCode,month,1,'released')
    matches(failures,{total:3,calls:5,profit:'2.8',settled:'2.4'})
    assert.deepEqual(failures.events.map(r=>r.requestId),['5','4','3'])
    assert.throws(()=>app.gatewayReport('ops',a.schoolCode,month,1,'unknown'),{status:400})
  })
  await t.test('经营趋势按受理时的北京时间分日，排除在途，失败退还与成功返还预扣差额分开',async()=>{
    now=Date.parse('2027-05-12T15:59:59.900Z')
    app.refresh()
    const a=school('trend'),hold=Promise.withResolvers()
    const metric=()=>app.business('ops').rows.find(r=>r.schoolCode===a.schoolCode)
    reply=()=>hold.promise
    const pending=a.call()
    matches(metric(),{success:0,failed:0,running:1,calls:0,averageMs:null,samples:0,refunded:'0'})
    now+=200
    hold.resolve(success)
    await pending
    reply=()=>{now+=420;throw Object.assign(new Error('private'),{code:'TIMEOUT'})}
    await assert.rejects(a.call('2'),{status:502})
    reply=()=>success
    matches(metric(),{calls:2,success:1,failed:1,running:0,samples:2,averageMs:310,refunded:'17.408',
      days:[{date:'2027-05-12',success:1,failed:0,running:0},{date:'2027-05-13',success:0,failed:1,running:0}]})
    assert.deepEqual(a.report().events.map(e=>e.elapsedMs),[420,200])
    const report=app.business('finance')
    assert.equal(report.days.reduce((n,d)=>n+d.success+d.failed,0),report.calls)
    assert.equal(report.averageMs,Math.round(620/report.samples))
    const prior=app.business('ops','2027-04')
    matches(prior,{days:[],calls:0,failures:{},averageMs:null})
  })
  await t.test('同校最多四次并发，学校间仍能独立调用',async()=>{
    const a=school('parallel'),b=school('neighbor'),pending=Promise.withResolvers()
    reply=()=>pending.promise
    const operations=['1','2','3','4'].map(id=>a.call(id))
    await assert.rejects(a.call('5'),{status:429})
    operations.push(b.call())
    matches(a.report(),{running:4,reserved:'69.632'})
    assert.equal(b.report().running,1)
    pending.resolve(success)
    reply=()=>success
    await Promise.all(operations)
    matches(a.report(),{success:4,reserved:'0',settled:'4.8'})
  })
  await t.test('每校限频窗口内保留重放，分页与合计使用同一口径',async()=>{
    const a=school('window',120)
    for(let i=1;i<=60;i++)await a.call(String(i))
    await assert.rejects(a.call('61'),{status:429})
    assert.equal((await a.call('1')).requestId,'1')
    const second=app.gatewayReport('finance',a.schoolCode,month,2)
    matches(second,{page:2,size:20,total:60,success:60,settled:'72',available:'48'})
    assert.deepEqual(second.events.map(e=>e.requestId),Array.from({length:20},(_,i)=>String(40-i)))
    now+=61000
    app.refresh()
    await a.call('61')
    matches(a.report(),{calls:61,success:61,settled:'73.2'})
  })
  await t.test('失联路由不能开通，换模型须重新确认，重启清理中断预扣，迟到结果不重复记账',async t=>{
    const a=school('restart'),pending=Promise.withResolvers()
    reply=()=>pending.promise
    const first=a.call()
    now+=96000
    assert.equal(a.report().configured,false)
    assert.throws(()=>a.action('configure',tariff),{status:400})
    routes.primary={...routes.primary,model:'b'}
    const next=open()
    t.after(()=>next.close())
    next.refresh()
    matches(a.report(),{running:1,configured:false})
    await assert.rejects(next.advise(a.secret,a.request('2')),{status:403})
    now+=55000
    next.refresh()
    next.refresh()
    matches(a.report(),{calls:1,failed:1,unpriced:1,reserved:'0',available:'100',released:'17.408'})
    pending.resolve(success)
    reply=()=>success
    await assert.rejects(first,{status:502})
    await assert.rejects(next.advise(a.secret,a.request()),{status:502})
    matches(a.report().events[0],{state:'released',reason:'INTERRUPTED',settled:'0',elapsedMs:null})
    matches(app.business('finance').rows.find(r=>r.schoolCode===a.schoolCode),
      {failed:1,unpriced:1,failures:{INTERRUPTED:1},averageMs:null,samples:0})
    a.action('configure',tariff)
    await next.advise(a.secret,a.request('2'))
    assert.equal(upstream.at(-1).model,'b')
    matches(a.report(),{calls:2,success:1,failed:1,settled:'1.2',available:'98.8'})
  })
  await t.test('备份还原立即吊销全部密钥并释放未超时预扣，已结算流水保持原值',async t=>{
    const a=school('restore')
    await a.call()
    const pending=Promise.withResolvers()
    reply=()=>pending.promise
    const first=a.call('2')
    app.provision([{...app.view('admin').me,password:randomBytes(16).toString('hex')}],true,true)
    pending.resolve(success)
    await assert.rejects(first,{status:502})
    await assert.rejects(a.call(),{status:401})
    const db=new DatabaseSync(path,{readOnly:true})
    t.after(()=>db.close())
    assert.equal(db.prepare('SELECT count(*) n FROM gateway_catalog').get().n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM gateway_accounts WHERE keyHash IS NOT NULL OR enabled=1').get().n,0)
    const records=db.prepare('SELECT state,reason,charged FROM gateway_calls WHERE schoolCode=? ORDER BY requestId').all(a.schoolCode)
    assert.equal(records.length,2)
    matches(records[0],{state:'success',reason:'',charged:1200000})
    matches(records[1],{state:'released',reason:'INTERRUPTED',charged:0})
  })
})
