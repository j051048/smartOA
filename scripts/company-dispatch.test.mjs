import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {createCompany} from './company-core.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {digest,encode,parseDispatch} from './delivery-format.mjs'

const schoolCode='north',month='2027-12',name='北山学校'
const target=sequence=>({result:'verified',school:schoolCode,sequence,schema:47,release:'1.0.0-rc.3',
  revision:String(sequence).padStart(40,'a'),id:digest(String(sequence))})
const order={schoolCode,mode:'docker',action:'install',target:target(1)}
function start(t){
  let now=new Date('2027-12-31T15:50:00.000Z')
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
  const app=createCompany({path:':memory:',key,clock:()=>now})
  t.after(()=>app.close())
  demoStaff(app)
  const ops=(action,data)=>app.perform('ops',action,data)
  ops('school',{schoolCode,name,phone:'18900001234',note:'客户备注'})
  const sign=()=>{
    ops('contract',{schoolCode,fromMonth:month,toMonth:'2028-02',contract:'HT-01',amount:100,inputPrice:1,
      outputPrice:1,amountCents:34000,plan:'基础',priceVersion:'v1',guide:1,invoice:1,receipt:1,contractPrice:2})
  }
  const grant=()=>approvedExample(app,'plan',{schoolCode,month})
  function file(row){
    return parseDispatch(app.dispatch(row.id,'ops'),{school:schoolCode,publicKey,sha256:row.sha256,now})
  }
  function evidence(row,backup=''){
    const d=file(row),time=now.toISOString()
    return {format:'campus-acceptance-v1',deployment:{format:'campus-deployment-v1',dispatchId:d.id,
      sha256:row.sha256,mode:d.mode,action:d.action,target:d.target,backup,deployedAt:time},schoolCode,
      month:d.month,serial:d.serial,acceptedAt:time,licenseImported:true,onboardingReady:true,versionVerified:d.mode==='docker'}
  }
  function accept(receipt,hash){
    const bytes=encode(receipt)
    return app.perform('support','acceptDispatch',{schoolCode,id:receipt.deployment.dispatchId,
      receipt:bytes.toString(),sha256:hash??digest(bytes)})
  }
  return {app,ops,sign,grant,file,evidence,accept,next(){now=new Date('2027-12-31T16:00:00.000Z')}}
}
test('签约及复核后生成最小交付文件，验收严格绑定版本、学校、账期、原件及独立摘要',t=>{
  const {app,ops,sign,grant,file,evidence,accept}=start(t)
  const issue=()=>ops('dispatch',order)
  assert.equal(app.view('ops').rollout[0].status,'unsigned')
  assert.throws(issue,/有效合同/)
  sign()
  assert.throws(issue,/签发复核/)
  const plan=grant()
  assert.throws(()=>ops('dispatch',{...order,target:{...order.target,school:'south'}}))
  assert.throws(()=>ops('dispatch',{...order,target:{...order.target,argv:['--apply']}}))
  assert.throws(()=>app.perform('support','dispatch',order))
  const row=issue(),d=file(row)
  assert.deepEqual(row,issue())
  assert.equal(d.license,app.license(plan.serial,'ops'))
  assert.doesNotMatch(JSON.stringify(d),/客户备注|18900001234/)
  for(const role of ['support','admin','finance','reviewer'])assert.throws(()=>app.dispatch(row.id,role))
  assert.equal(app.view('support').dispatches[0].serial,'')
  assert.equal(app.view('finance').dispatches.length,0)
  assert.throws(()=>ops('dispatch',{...order,target:target(2)}))
  assert.throws(()=>ops('delivery',{...order,...order.target}),/回执/)
  const receipt=evidence(row)
  for(const patch of [{onboardingReady:false},{versionVerified:false},{licenseImported:false},{serial:'other'},
    {schoolCode:'south'},{month:'2028-01'},{unknown:'no'},{acceptedAt:'2028-01-01T00:00:00.000Z'},
    {deployment:{...receipt.deployment,target:{...d.target,revision:'f'.repeat(40)}}},
    {deployment:{...receipt.deployment,mode:'files_only'}}])assert.throws(()=>accept({...receipt,...patch}))
  assert.throws(()=>accept(receipt,row.sha256),/摘要/)
  assert.equal(app.view('ops').deliveries.length,0)
  assert.deepEqual(accept(receipt),accept(receipt))
  assert.equal(app.view('ops').deliveries.length,1)
  assert.throws(()=>accept({...receipt,serial:'other'}))
  assert.throws(()=>app.dispatch(row.id,'ops'))
  assert.throws(issue)
  const up=ops('dispatch',{...order,action:'upgrade',target:target(2)})
  assert.throws(()=>accept(evidence(up)),/备份/)
  const backup='20271231T154900Z-'+'a'.repeat(32)
  accept(evidence(up,backup))
  const latest=app.view('ops')
  assert.equal(latest.deliveries.length,2)
  assert.equal(latest.deliveries[0].backup,backup)
  assert.equal(latest.rollout[0].sequence,2)
  assert.throws(()=>ops('dispatch',{...order,action:'upgrade',target:target(1)}))
})
test('演练不能更改上线版本，跨校隐藏订单及文件，工单重放不重复派发，停用作废',t=>{
  const {app,ops,sign,grant,evidence,accept}=start(t)
  sign()
  grant()
  const drill=ops('dispatch',{...order,mode:'files_only'})
  const real=ops('dispatch',order)
  const r=evidence(drill)
  assert.throws(()=>accept({...r,versionVerified:true}))
  accept(r)
  const {rollout,deliveries}=app.view('ops')
  assert.equal(deliveries.length,0)
  assert.equal(rollout[0].drillSequence,1)
  assert.equal(rollout[0].sequence,0)
  const request={schoolCode,id:real.id,note:'到校诊断',owner:'维护员',priority:'high'}
  const service=()=>app.perform('support','serviceDispatch',request)
  assert.equal(service().ticket,service().ticket)
  assert.equal(app.view('support').tickets.length,1)
  ops('school',{schoolCode:'south',name:'南山学校'})
  const limited=app.perform('admin','staff',{...app.view('ops').me,allSchools:false,schoolCodes:['south']})
  assert.equal(app.view(limited).dispatches.length,0)
  assert.throws(()=>app.dispatch(real.id,limited))
  assert.throws(()=>app.perform(limited,'serviceDispatch',{...request,schoolCode:'south'}))
  assert.throws(()=>app.perform(limited,'cancelDispatch',request))
  app.perform('admin','staff',{...limited,allSchools:true,schoolCodes:[]})
  const receipt=evidence(real)
  ops('updateSchool',{name,schoolCode,version:1,enabled:false})
  ops('updateSchool',{name,schoolCode,version:2,enabled:true})
  assert.throws(()=>accept(receipt),/已取消/)
  const again=ops('dispatch',order)
  ops('cancelDispatch',{id:again.id,schoolCode,note:'重新核定'})
  assert.throws(()=>app.dispatch(again.id,'ops'))
})
test('北京跨年结算，已办结的纸面回执可补录，补发后不可接受旧单',t=>{
  const {app,ops,sign,grant,next,evidence,accept}=start(t)
  sign()
  grant()
  const drill=evidence(ops('dispatch',{...order,mode:'files_only'}))
  const current=ops('dispatch',order),old=evidence(current)
  assert.equal(app.view('ops').rollout[0].daysLeft,0)
  next()
  assert.equal(app.view('ops').dispatches[0].state,'expired')
  assert.throws(()=>app.dispatch(current.id,'ops'))
  assert.equal(app.view('ops').rollout[0].status,'missing')
  assert.throws(()=>ops('dispatch',order))
  assert.equal(accept(drill).state,'accepted')
  approvedExample(app,'plan',{schoolCode,month:'2028-01'})
  const renewed=ops('dispatch',order)
  assert.notEqual(renewed.id,current.id)
  assert.throws(()=>accept(old))
  accept(evidence(renewed))
  assert.equal(app.view('ops').deliveries.length,1)
})
