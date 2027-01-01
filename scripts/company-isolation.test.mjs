// In-memory company rehearsal, synthetic schools, no external account or provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {demoStaff,month,prior,seed,sha} from './company-sample.mjs'

const east='xinghe',west='chunshan',note='合成验收数据'
const evidence={task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}
const health={api:'ok',database:'ok',backup:'warn',ai:'ok',diskFreePercent:64,release:'1.0.0-rc.3',revision:'a'.repeat(40),schema:47}
const denied=(fn,status=403)=>assert.throws(fn,e=>e.status===status)
const errorOf=fn=>{
  try{fn()}catch(e){return [e.status,e.message]}
  assert.fail('应拒绝该操作')
}

function company(t){
  const clock={},now=()=>clock.earlier??new Date()
  let calls=0
  const gateway={routes:{primary:{model:'test'}},infer:async()=>({
    advice:{CATEGORY:'CONFIRM_POLICY'},inputTokens:++calls*1000,outputTokens:50})}
  const app=createCompany({path:':memory:',key:generateKeyPairSync('ed25519').privateKey,clock:now,gateway})
  t.after(()=>app.close())
  const passwords=demoStaff(app)
  // Frozen statements use the real clock in the shared demo fixture.
  const statement=seed(app,clock)
  app.perform('finance','statement',statement)
  const assign=(person,schoolCodes)=>app.perform('admin','staff',{...person,allSchools:false,schoolCodes})
  const requestId=randomUUID()
  function customer(schoolCode){
    const ref={schoolCode,month},issue={schoolCode,version:0,action:'issue',note}
    const serial=app.gatewayReport('ops',schoolCode,month).serial
    const billing={...ref,serial,requestId:'1',scene:'guide',evidence}
    app.gatewayAction('ops',{...issue,action:'configure',enabled:true,route:'primary',unitPriceCents:10,
      inputCostCents:200,outputCostCents:100})
    const ai=app.gatewayAction('ops',{...issue,version:1}).secret
    const service=app.serviceAction('ops',issue).secret
    const remote=app.remoteAction('ops',issue).secret
    const observedAt=now().toISOString()
    const pulse={schoolCode,sequence:1,observedAt,health,allowUpgrade:false}
    app.remoteSync(remote,pulse)
    const read={schoolCode,action:'view',page:1}
    const create={schoolCode,action:'create',title:'校方工单 '+schoolCode,priority:'normal',text:'公开对话 '+schoolCode,requestId}
    const ticket=app.schoolService(service,create).id
    const points={month,observedAt,quota:'100',available:schoolCode===east?'99':'5'}
    app.schoolService(service,{schoolCode,action:'balance',points})
    const grant=app.remoteAction('support',{schoolCode,action:'request',scope:'inspect',minutes:15,ticket,note}).id
    const permit={schoolCode,action:'approve',id:grant,startsAt:'',note,requestId:randomUUID()}
    const alert=app.remoteReport('ops',schoolCode).alerts[0].id
    const dispatch=app.perform('ops','dispatch',{schoolCode,action:'install',mode:'files_only',
      target:{result:'verified',school:schoolCode,sequence:1,schema:47,release:'1.0.0-rc.3',revision:'a'.repeat(40),id:sha(schoolCode)}})
    return {ref,serial,ai,service,remote,billing,pulse,read,ticket,create,grant,permit,alert,dispatch}
  }
  const first=customer(east)
  // Requests of the same scope are independent for each school.
  const second=customer(west)
  const overview=app.view('ops')
  second.order=overview.orders.find(o=>o.schoolCode===west&&o.state==='pending')
  second.review=overview.reviews.find(r=>r.serial===second.serial)
  assert.ok(second.order&&second.review)
  return {app,first,second,assign,passwords,count:()=>calls}
}

test('公司客户隔离 · 双校同号请求，权限、凭据、下载、计费与更名收回',async t=>{
  const {app,first:a,second:b,assign,passwords,count}=company(t)
  await t.test('相同请求号分别记账，AI、客服和运维凭据三方分离',async()=>{
    await assert.rejects(app.advise(a.ai,b.billing),{status:403})
    await assert.rejects(app.advise(a.ai,{...a.billing,serial:b.serial}),{status:403})
    for(const token of [a.service,a.remote])await assert.rejects(app.advise(token,a.billing),{status:401})
    for(const token of [a.ai,a.remote])denied(()=>app.schoolService(token,a.read),401)
    for(const token of [a.ai,a.service])denied(()=>app.remoteSync(token,a.pulse),401)
    denied(()=>app.schoolService(a.service,b.read))
    denied(()=>app.remoteSync(a.remote,{...b.pulse,sequence:2}))
    assert.equal(count(),0)
    assert.equal(app.schoolService(a.service,a.create).id,a.ticket)
    assert.equal(app.schoolService(b.service,b.create).id,b.ticket)
    assert.notEqual(a.ticket,b.ticket)
    assert.equal((await app.advise(a.ai,a.billing)).inputTokens,1000)
    assert.equal((await app.advise(b.ai,b.billing)).inputTokens,2000)
    assert.equal((await app.advise(a.ai,a.billing)).inputTokens,1000)
    assert.equal(count(),2)
    assert.equal(app.gatewayReport('finance',east,month).calls,1)
    assert.equal(app.gatewayReport('finance',west,month).calls,1)
    assert.equal(app.business('finance',month).low,1)
  })
  const staff={}
  for(const role of ['ops','finance','support','reviewer']){
    const me=assign(app.view(role).me,[east])
    staff[role]=me
    await t.test(role+' 仅返回负责学校，禁止越校下载、回复、签发和改配置',()=>{
      const board=app.view(me)
      assert.deepEqual(board.schools.map(r=>r.schoolCode),[east])
      for(const row of Object.values(board).filter(Array.isArray).flat()){
        if(row.schoolCode)assert.equal(row.schoolCode,east)
      }
      assert.doesNotMatch(JSON.stringify(board),/chunshan|春山外国语学校|XY-704/)
      denied(()=>app.serviceReport(me,west))
      denied(()=>app.remoteReport(me,west))
      denied(()=>app.gatewayReport(me,west,month))
      denied(()=>app.statement(west,prior,me))
      denied(()=>app.license(b.serial,me),role==='ops'?404:403)
      denied(()=>app.dispatch(b.dispatch.id,me),role==='ops'?404:403)
      denied(()=>app.serviceAction(me,{schoolCode:west,id:b.ticket,version:1,action:'reply',text:'跨校'}))
      denied(()=>app.gatewayAction(me,{schoolCode:west,action:'rotate',version:2,note}))
      denied(()=>app.remoteAction(me,{schoolCode:west,action:'disable',version:1,note}))
      denied(()=>app.perform(me,'plan',b.ref))
      if(['ops','support'].includes(role)){
        assert.deepEqual(app.remoteReport(me).fleet.map(r=>r.schoolCode),[east])
        assert.equal(app.serviceReport(me,east).total,1)
      }else{
        denied(()=>app.serviceReport(me,east))
        denied(()=>app.remoteReport(me,east))
      }
      if(['ops','finance'].includes(role)){
        const metrics=app.business(me)
        assert.deepEqual([metrics.schools,metrics.opened,metrics.calls,metrics.low],[1,1,1,0])
        assert.equal(metrics.rows[0].schoolCode,east)
        assert.equal(metrics.days.length,1)
        assert.equal(metrics.days[0].success,1)
        assert.equal(metrics.cost,app.gatewayReport(me,east,month).cost)
        if(role==='ops')assert.equal(metrics.rows[0].site,'warning')
        else assert.ok(!Object.hasOwn(metrics.rows[0],'site'))
        assert.doesNotMatch(JSON.stringify(metrics),/chunshan|春山外国语学校|keyHint|keyHash|requestId|health|answer/)
        assert.equal(JSON.parse(app.statement(east,prior,me)).schoolCode,east)
      }else denied(()=>app.business(me))
    })
  }
  await t.test('限定学校下传入其他学校的编号，不能办理也不披露对方工单类型',()=>{
    const {support,ops,reviewer,finance}=staff
    assert.ok(app.license(a.serial,ops))
    assert.equal(JSON.parse(app.dispatch(a.dispatch.id,ops)).schoolCode,east)
    denied(()=>app.perform(ops,'cancelDispatch',{schoolCode:east,id:b.dispatch.id,note}),404)
    denied(()=>app.serviceReport(support,east,1,b.ticket),404)
    denied(()=>app.serviceAction(support,{schoolCode:east,id:b.ticket,version:1,action:'resolve',text:note}),404)
    denied(()=>app.remoteAction(ops,{schoolCode:east,action:'approve',id:b.grant,note}),404)
    denied(()=>app.remoteAction(support,{schoolCode:east,action:'ack',id:b.alert,note}),404)
    denied(()=>app.schoolService(a.service,{...a.permit,id:b.grant}),404)
    const progress=id=>errorOf(()=>app.perform(support,'progress',{schoolCode:east,id,state:'closed',note}))
    assert.deepEqual(progress(b.ticket),progress(99999999))
    denied(()=>app.perform(reviewer,'review',{schoolCode:east,id:b.review.id,decision:'approve',note}),400)
    denied(()=>app.perform(finance,'receive',{...a.ref,orderNo:b.order.orderNo,amountCents:b.order.amountCents,paymentRef:'PAY-07',note}),400)
    assert.equal(app.schoolService(b.service,b.read).tickets[0].version,1)
    assert.equal(app.serviceReport(support,east).keyHint,'')
    assert.equal(app.remoteReport(support,east).keyHint,'')
    assert.ok(app.serviceReport(ops,east).keyHint)
    assert.ok(app.remoteReport(ops,east).keyHint)
    assert.equal(app.remoteReport(support,east).health,null)
    // The initial move from all schools to a single school revoked both previous applications.
    denied(()=>app.schoolService(a.service,a.permit),409)
    const fresh=app.remoteAction(support,{schoolCode:east,action:'request',scope:'inspect',minutes:15,ticket:a.ticket,note})
    app.schoolService(a.service,{...a.permit,id:fresh.id,requestId:randomUUID()})
    app.remoteAction(ops,{schoolCode:east,action:'approve',id:fresh.id,note})
    assert.equal(app.remoteReport(support,east).health.api,'ok')
    staff.support=assign(support,[west])
    denied(()=>app.remoteReport(support,east),401)
    denied(()=>app.remoteReport(staff.support,east))
    assert.equal(app.remoteReport(ops,east).grants[0].state,'revoked')
  })
  await t.test('隔离 HTTP 会话的学校范围收回后，原会话不能查询或下载',async()=>{
    const server=companyServer(app,{demo:true})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    try{
      const origin='http://127.0.0.1:'+server.address().port,base=origin+'/ops/'
      const login=await fetch(base+'login',{method:'POST',headers:{origin,'content-type':'application/json'},
        body:JSON.stringify({username:'ops',password:passwords.ops})})
      assert.equal(login.status,200)
      const cookie=login.headers.get('set-cookie').split(';')[0]
      const download=async path=>{
        const res=await fetch(base+path,{headers:{cookie,origin}})
        await res.arrayBuffer()
        return res.status
      }
      assert.equal(await download('service?schoolCode='+east),200)
      assert.equal(await download('service?schoolCode='+west),403)
      assert.equal(await download('business?month='+month),200)
      assert.equal(await download('gateway?schoolCode='+west+'&month='+month+'&state=released'),403)
      assert.equal(await download('license?serial='+b.serial),404)
      assert.equal(await download('dispatch?id='+b.dispatch.id),404)
      staff.ops=assign(staff.ops,[])
      assert.equal(await download('service?schoolCode='+east),401)
      assert.equal(await download('license?serial='+a.serial),401)
      assert.equal(await download('business'),401)
      const empty=app.business(staff.ops)
      assert.equal(empty.schools,0)
      assert.deepEqual([empty.days,empty.failures,empty.samples,empty.pendingCents,empty.averageMs],[[],{},0,0,null])
      assert.equal(app.remoteReport(staff.ops).fleet.length,0)
      assert.equal(app.view(staff.ops).tickets.length,0)
    }finally{server.closeAllConnections();server.close()}
  })
  await t.test('更名暂停签发以及三种接入，未变更的学校订单和凭据保持独立',async()=>{
    const ops=assign(staff.ops,[west]),finance=assign(staff.finance,[west]),reviewer=assign(staff.reviewer,[west])
    const target=app.view(ops).schools[0]
    const order=app.view(ops).orders.find(o=>o.state==='pending')
    const draft={...b.ref,orderNo:order.orderNo}
    const payment={...draft,paymentRef:'REF-QA-07',amountCents:order.amountCents}
    denied(()=>app.perform(finance,'receive',{...payment,note:'密码：测试'}),400)
    app.perform(finance,'receive',{...payment,note})
    const id=app.perform(ops,'credit',draft).id
    const decision={schoolCode:west,id,decision:'approve',note}
    denied(()=>app.perform(reviewer,'review',{...decision,note:'密钥：测试'}),400)
    app.perform(ops,'updateSchool',{...target,name:'更名后学校'})
    assert.equal(app.view(ops).reviews.find(r=>r.id===id).state,'expired')
    denied(()=>app.perform(reviewer,'review',decision),409)
    denied(()=>app.dispatch(b.dispatch.id,ops),409)
    denied(()=>app.schoolService(b.service,b.read),401)
    denied(()=>app.remoteSync(b.remote,{...b.pulse,sequence:2}),401)
    await assert.rejects(app.advise(b.ai,b.billing),{status:401})
    assert.equal(app.schoolService(a.service,a.read).schoolCode,east)
    assert.equal(app.remoteSync(a.remote,{...a.pulse,sequence:2}).ok,true)
    assert.equal((await app.advise(a.ai,a.billing)).inputTokens,1000)
    assert.equal(count(),2)
  })
})
