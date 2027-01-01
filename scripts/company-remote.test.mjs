import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createCompany} from './company-core.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {beijingMonth,encode,digest} from './delivery-format.mjs'
import {deliveryFixture} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'
import {remoteOnce,waitForUpgrade} from './school-remote.mjs'

const schoolCode='ridge',note='学校批准维护窗口'
const health={api:'ok',database:'ok',backup:'ok',ai:'ok',diskFreePercent:40,schema:47,release:'1.0.0-rc.3',revision:'a'.repeat(40)}
function setup(t){
  let now=Date.now(),sequence=0
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
  const clock=()=>new Date(now),month=beijingMonth(clock())
  const app=createCompany({path:':memory:',key,clock})
  t.after(()=>app.close())
  demoStaff(app)
  const ops=(action,data={})=>app.perform('ops',action,{schoolCode,...data})
  ops('school',{name:'山岭实验学校'})
  const call=(role,action,extra={})=>app.remoteAction(role,{schoolCode,action,note,...extra})
  const {secret}=call('ops','issue',{version:0})
  const pulse=(extra={})=>app.remoteSync(secret,{schoolCode,sequence:++sequence,health,observedAt:clock().toISOString(),allowUpgrade:true,...extra})
  const view=(who='ops')=>app.remoteReport(who,schoolCode)
  const ticket=ops('ticket',{title:'服务升级',note,priority:'normal',owner:'徐工'}).id
  const request=(scope='upgrade')=>call('support','request',{ticket,scope,minutes:15}).id
  const permit=()=>{const id=request();call('ops','approve',{id});return id}
  return {app,ops,pulse,view,call,request,permit,ticket,clock,secret,publicKey,month,advance:n=>{now+=n*1000}}
}
test('实名限时访问、跨校隔离、异常合并、派单、恢复及工单联动',t=>{
  const {app,ops,view,pulse,call,ticket,request,advance,secret}=setup(t)
  ops('school',{schoolCode:'south',name:'南校'})
  for(const role of ['finance','admin','reviewer'])assert.throws(()=>view(role),{status:403})
  assert.throws(()=>call('support','rotate',{version:1}),{status:403})
  assert.throws(()=>pulse({schoolCode:'south'}),{status:403})
  assert.throws(()=>pulse({health:{...health,teacher:'sensitive'}}),{status:400})
  assert.equal(view().status,'waiting')
  const monitored=()=>app.business('ops').rows.find(r=>r.schoolCode===schoolCode).site
  assert.equal(monitored(),'waiting')
  advance(181)
  assert.equal(monitored(),'offline')
  app.remoteSweep()
  assert.equal(view().status,'offline')
  pulse()
  assert.equal(view().status,'online')
  assert.equal(monitored(),'online')
  const warn={...health,database:'down',diskFreePercent:14}
  pulse({health:warn})
  pulse({health:warn})
  assert.equal(view().status,'warning')
  assert.equal(monitored(),'warning')
  assert.equal(view('support').health,null)
  assert.equal(view().alerts.filter(a=>a.state==='open').length,2)
  const alarm=view().alerts[0]
  call('support','ack',{id:alarm.id})
  const issue=()=>call('ops','ticket',{id:alarm.id,owner:'徐工'})
  assert.equal(issue().id,issue().id)
  assert.equal(app.view('support').tickets.length,2)
  pulse()
  assert.equal(view().alerts.every(a=>a.state==='resolved'),true)
  const g=request('inspect')
  assert.throws(()=>call('support','approve',{id:g}),{status:403})
  call('ops','approve',{id:g})
  assert.deepEqual(view('support').health,health)
  assert.throws(()=>call('support','queue',{grantId:g,dispatchId:'fake'}),{status:403})
  advance(900)
  assert.equal(view('support').health,null)
  assert.equal(view().grants[0].state,'expired')
  pulse()
  const again=request('inspect')
  call('ops','approve',{id:again})
  ops('progress',{id:ticket,state:'closed',note:'服务已完成'})
  assert.equal(view('support').health,null)
  assert.equal(view().grants[0].state,'revoked')
  const staff=app.view('admin').staff.find(r=>r.role==='support')
  app.perform('admin','staff',{...staff,allSchools:false,schoolCodes:['south']})
  assert.throws(()=>view('support'),{status:403})
  assert.deepEqual(app.remoteReport('support','south').fleet.map(x=>x.schoolCode),['south'])
  call('ops','rotate',{version:1})
  assert.throws(()=>pulse(),{status:401})
  assert.ok(!JSON.stringify([app.view('admin'),view()]).includes(secret))
  assert.ok(view().audit.some(a=>a.action==='读取健康详情'&&a.actor.includes('support')))
})

async function site(t){
  const ctx=setup(t)
  const {ops,app,publicKey,month,clock,secret,call,permit}=ctx
  const f=await deliveryFixture(schoolCode,t)
  const options={school:schoolCode,origin:'https://remote.test',state:join(f.dir,'state'),root:f.root,secretFile:join(f.dir,'secret'),
    public:f.pub,licensePublic:join(f.dir,'issuer.pub'),permit:join(f.dir,'permit.json')}
  mkdirSync(options.state,{mode:0o700})
  writeFileSync(options.secretFile,secret,{mode:0o600})
  writeFileSync(options.licensePublic,publicKey.export({type:'spki',format:'pem'}))
  f.mock.license=options.licensePublic
  writeFileSync(join(f.config,'runtime.env'),'CAMPUS_LICENSE_PUBLIC_KEY_FILE='+options.licensePublic+'\n')
  const initial=(await f.apply('install',f.bundle,f.execute,false)).target
  ops('delivery',{action:'install',...initial})
  ops('contract',{contract:'HT-UPG',fromMonth:month,toMonth:month,priceVersion:'P1',amountCents:12000,
    amount:50,plan:'标准',inputPrice:5,outputPrice:10,guide:1,invoice:2,receipt:2,contractPrice:3})
  approvedExample(app,'plan',{schoolCode,month})
  const bundle=await f.pack(2)
  const target=await release(['verify',...f.flags,'--bundle',bundle])
  const dispatch=ops('dispatch',{action:'upgrade',mode:'docker',target})
  const handoff=join(f.dir,'handoff.json')
  writeFileSync(handoff,app.dispatch(dispatch.id,'ops'))
  const local={school:schoolCode,dispatchId:dispatch.id,operator:'support',handoff,bundle,mode:'docker',config:f.config,
    sha256:dispatch.sha256,targetId:target.id,expiresAt:new Date(clock().getTime()+900000).toISOString()}
  writeFileSync(options.permit,JSON.stringify(local),{mode:0o600})
  const execute=(more={})=>remoteOnce(options,{clock,exchange:app.remoteSync,run:f.run,health:f.health,...more})
  const queue=()=>call('support','queue',{grantId:permit(),dispatchId:dispatch.id})
  return {...ctx,f,initial,target,options,dispatch,queue,execute}
}
test('在线确认固定升级单和窗口，支持开工前撤回，与校内本地许可同时生效',async t=>{
  const {app,execute,dispatch,view,clock,call,advance,ticket}=await site(t)
  const {secret}=app.serviceAction('ops',{action:'issue',schoolCode,version:0,note})
  const act=(action,data)=>app.schoolService(secret,{action,requestId:randomUUID(),schoolCode,...data})
  const id=act('create',{title:'安排升级',priority:'normal',text:'请发起维护确认'}).id
  const request=(ticket=id)=>call('support','request',{ticket,scope:'upgrade',minutes:15,dispatchId:dispatch.id}).id
  assert.equal((await execute()).status,'idle')
  assert.throws(()=>request(ticket),{status:409})
  assert.throws(()=>call('support','request',{ticket:id,scope:'upgrade',minutes:15}),{status:400})
  const g=request(id)
  assert.throws(()=>call('ops','approve',{id:g}),{status:409})
  act('deny',{id:g,note})
  assert.throws(()=>call('ops','approve',{id:g}),{status:409})
  function permit(delay){
    const id=request()
    act('approve',{id,note,startsAt:new Date(clock().getTime()+delay).toISOString()})
    call('ops','approve',{id})
    return id
  }
  const queue=(grantId,dispatchId=dispatch.id)=>call('support','queue',{grantId,dispatchId})
  const planned=permit(60000)
  assert.equal(view('support').health,null)
  assert.equal(view('support').grants[0].consent.sequence,2)
  assert.throws(()=>queue(planned),{status:403})
  advance(61)
  await execute()
  assert.throws(()=>queue(planned,'another'),{status:409})
  queue(planned)
  act('revoke',{id:planned,note})
  assert.equal(view().jobs[0].state,'cancelled')
  assert.equal((await execute()).status,'idle')
  queue(permit(0))
  assert.equal((await execute()).status,'success')
  assert.equal(view().jobs[0].state,'success')
  app.serviceAction('support',{schoolCode,action:'resolve',id,version:1,text:'升级完成'})
  act('rate',{id,version:2,rating:5,comment:'正常'})
  assert.equal(app.business('ops').score,5)
})
test('真实签名交付单关联校方许可，模拟 Docker 成功，回执断线重报及独立验收',async t=>{
  const {f,app,ops,view,clock,execute,queue,ticket,options,dispatch,month}=await site(t)
  assert.equal((await execute()).status,'idle')
  queue()
  assert.throws(()=>ops('cancelDispatch',{id:dispatch.id,note}),{status:409})
  await assert.rejects(execute({exchange:(key,payload)=>{
    const reply=app.remoteSync(key,payload)
    if(payload.result?.status==='success')throw Error('lost response')
    return reply
  }}),/lost response/)
  assert.equal(view().jobs[0].state,'success')
  const count=f.calls.length
  assert.equal((await execute()).status,'success')
  assert.equal((await execute()).status,'idle')
  assert.equal(count,f.calls.length)
  assert.equal(app.view('support').tickets.find(r=>r.id===ticket).history.length,2)
  assert.equal(app.view('ops').deliveries.length,1)
  const deployment=JSON.parse(readFileSync(join(options.state,dispatch.id+'.proof.json')))
  const receipt={format:'campus-acceptance-v1',deployment,schoolCode,month,serial:app.view('ops').licenses[0].serial,
    acceptedAt:new Date(Math.max(clock().getTime(),Date.parse(deployment.deployedAt))).toISOString(),
    versionVerified:true,onboardingReady:true,licenseImported:true}
  function accept(value){
    const bytes=encode(value)
    return ops('acceptDispatch',{id:dispatch.id,receipt:bytes.toString(),sha256:digest(bytes)})
  }
  assert.throws(()=>accept({...receipt,deployment:{...deployment,backup:'different'}}),{status:409})
  accept(receipt)
  assert.equal(app.view('ops').deliveries[0].sequence,2)
})
test('升级健康失败回到旧版，生成异常和工单跟进，原交付不能重复执行',async t=>{
  const {f,view,initial,options,queue,call,app,clock,advance}=await site(t)
  let checks=0,waits=0
  const result=await waitForUpgrade(options,{clock,exchange:app.remoteSync,run:f.run,
    sleep:async ms=>{assert.equal(++waits,1);advance(ms/1000);queue()},
    health:async()=>++checks===1?{revision:'bad'}:f.health()})
  assert.equal(waits,1)
  assert.equal(result.status,'rolled_back')
  assert.equal(f.state().current,initial.id)
  assert.equal(view().jobs[0].state,'rolled_back')
  assert.throws(()=>app.perform('ops','acceptDispatch',{schoolCode,id:view().jobs[0].dispatchId,receipt:'{}'}),/未确认成功/)
  const alert=view().alerts.find(a=>a.kind==='upgrade')
  assert.equal(alert.state,'open')
  assert.throws(()=>call('support','resolve',{id:alert.id}),{status:403})
  call('ops','resolve',{id:alert.id})
  assert.equal(app.view('support').tickets[0].state,'working')
  assert.equal(app.view('ops').deliveries.length,1)
})
test('校方启动一次限时窗口，过期和更换许可都立即收回取单能力',async t=>{
  const {f,options,view,advance,app,clock}=await site(t)
  const permit=JSON.parse(readFileSync(options.permit))
  const save=data=>writeFileSync(options.permit,JSON.stringify(data))
  const count=f.calls.length
  const wait=sleep=>waitForUpgrade(options,{clock,sleep,exchange:app.remoteSync,run:f.run,health:f.health})
  const changed=await wait(async()=>save({...permit,operator:'other'}))
  assert.equal(changed.status,'window_closed')
  assert.equal(view().allowUpgrade,false)
  save({...permit,expiresAt:new Date(clock().getTime()+2000).toISOString()})
  const expired=await wait(async ms=>{assert.equal(ms,2000);advance(2)})
  assert.equal(expired.status,'window_closed')
  assert.equal(f.calls.length,count)
  await assert.rejects(wait(()=>{}),/有效的限时升级许可/)
})
test('派发后撤销、过期和换岗均阻止开工，恢复旧公司快照立即撤销接入',async t=>{
  const {app,view,pulse,queue,advance,call}=await site(t)
  for(const end of ['revoke','expire','staff']){
    pulse()
    queue()
    const {job}=pulse()
    if(end==='expire')advance(901)
    else if(end==='revoke')call('ops','revoke',{id:view().jobs[0].grantId})
    else app.perform('admin','staff',app.view('admin').staff.find(s=>s.username==='support'))
    assert.equal(pulse({result:{jobId:job.id,token:job.token,status:'started',code:'ready'}}).ack,'rejected')
    assert.equal(view().jobs[0].state,'cancelled')
  }
  pulse()
  queue()
  app.provision([{username:'admin',name:'管理员',role:'admin',password:'offline-only-new-credentials',
    allSchools:true,schoolCodes:[]}],true,true)
  assert.throws(()=>pulse(),{status:401})
})
test('已开始不能重复执行，超时后的迟到结果留原记录且不重复追加工单',async t=>{
  const {app,ops,ticket,pulse,queue,advance,view}=await site(t)
  pulse()
  queue()
  const {job}=pulse()
  const ref={jobId:job.id,token:job.token}
  const start=()=>pulse({result:{...ref,status:'started',code:'ready'}})
  assert.equal(start().ack,'accepted')
  assert.equal(start().ack,'rejected')
  assert.throws(()=>ops('progress',{id:ticket,state:'closed',note}),{status:409})
  advance(7201)
  app.remoteSweep()
  assert.equal(view().jobs[0].code,'interrupted')
  const submit=()=>pulse({result:{...ref,status:'rolled_back',code:'restored'}})
  assert.equal(submit().ack,'accepted')
  assert.equal(submit().ack,'accepted')
  assert.equal(view().jobs[0].state,'manual')
  assert.equal(view().audit.filter(a=>a.action==='迟到回执待复核').length,1)
  assert.equal(app.view('support').tickets[0].history.length,3)
})

test('可选资源快照限制字段和取值，受授权约束，关闭上报清除上次样本',t=>{
  const {pulse,view}=setup(t)
  const performance={requests:10,serverErrors:1,meanMs:18,cpuPercent:null,memoryPercent:64}
  for (const patch of [{requests:-1},{serverErrors:11},{cpuPercent:110},{memoryPercent:'9'},{meanMs:null},{detail:'private'}]) {
    assert.throws(()=>pulse({health:{...health,performance:{...performance,...patch}}}))
  }
  pulse({health:{...health,performance}})
  assert.deepEqual(view().health.performance,performance)
  assert.equal(view('support').health,null)
  assert.ok(!JSON.stringify(view('support')).includes('cpuPercent'))
  pulse()
  assert.equal(view().health.performance,undefined)
})
