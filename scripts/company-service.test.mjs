import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,randomBytes} from 'node:crypto'
import {createCompany} from './company-core.mjs'
import {demoStaff} from './company-sample.mjs'

const note='核实校方联系人',schoolCode='east'
function setup(t){
  let now=Date.parse('2026-08-20T10:00:00Z')
  const app=createCompany({key:generateKeyPairSync('ed25519').privateKey,path:':memory:',clock:()=>new Date(now)})
  t.after(()=>app.close())
  demoStaff(app)
  const ops=(action,data)=>app.perform('ops',action,{schoolCode,...data})
  ops('school',{name:'东校'})
  ops('school',{schoolCode:'west',name:'西校'})
  const issue=(schoolCode,action='issue',version=0)=>app.serviceAction('ops',{schoolCode,action,version,note}).secret
  const secret=issue('east'),other=issue('west')
  const act=(action,data)=>app.schoolService(secret,{schoolCode,requestId:randomUUID(),action,...data})
  const view=points=>app.schoolService(secret,{schoolCode,action:'view',page:1,...(points?{points}:{})})
  const reply=(id,version,action='reply')=>app.serviceAction('support',{schoolCode,id,version,action,text:'处理反馈'})
  const request={title:'预览缺页',priority:'normal',text:'请协助查看'}
  return {app,ops,issue,act,view,reply,request,secret,other,advance:ms=>now+=ms,stamp:()=>new Date(now).toISOString()}
}

test('客服对话仅归本校，提交与评价可安全重试，内部记录与旧结单入口隔离',t=>{
  const {app,ops,act,view,reply,request,secret,other}=setup(t)
  const internal=ops('ticket',{title:'内部检查',priority:'high',owner:'售后',note:'内部调查记录'})
  const req={...request,requestId:randomUUID()}
  const {id}=act('create',req)
  assert.equal(act('create',req).id,id)
  assert.throws(()=>act('create',{...req,title:'不同内容'}),{status:409})
  assert.throws(()=>act('create',{...request,owner:'某人'}),{status:400})
  assert.throws(()=>act('create',{...request,text:secret}),{status:400})
  assert.throws(()=>app.schoolService(other,{schoolCode,action:'view',page:1}),{status:403})
  assert.throws(()=>app.serviceReport('support','west',1,id),{status:404})
  assert.throws(()=>act('reply',{id:internal.id,version:1,text:'跨工单'}),{status:404})
  assert.throws(()=>ops('progress',{id,state:'closed',note}),{status:409})
  assert.equal(app.view('finance').tickets.some(r=>r.id===id),false)
  assert.doesNotMatch(JSON.stringify(view()),/内部调查|内部检查|sk_svc_/)
  assert.equal(view().total,1)
  assert.throws(()=>act('rate',{id,version:1,rating:4,comment:''}),{status:409})
  assert.throws(()=>app.serviceAction('support',{schoolCode,id,version:1,action:'reply',text:'密码：示例值'}),{status:400})
  reply(id,1)
  assert.throws(()=>reply(id,1),{status:409})
  reply(id,2,'resolve')
  assert.throws(()=>reply(id,3),{status:409})
  act('reply',{id,version:3,text:'仍需检查'})
  assert.equal(view().tickets[0].state,'working')
  reply(id,4,'resolve')
  const rate={requestId:randomUUID(),id,rating:4,version:5,comment:'已完成'}
  assert.throws(()=>act('rate',{...rate,rating:0}),{status:400})
  act('rate',rate)
  act('rate',rate)
  assert.throws(()=>act('rate',{...rate,version:6,requestId:randomUUID()}),{status:409})
  assert.throws(()=>ops('progress',{id,state:'open',note}),{status:409})
  const last=app.serviceReport('support','east',1,id).tickets[0]
  assert.equal(last.rating,4)
  assert.equal(last.messages.length,5)
  assert.equal(last.state,'closed')
  assert.equal(app.business('ops').score,4)
})
test('服务密钥轮换与停用清除旧授权，校方许可不可退回旧工单模式',t=>{
  const {app,ops,issue,view,act,request}=setup(t)
  const id=act('create',request).id
  const run=(role,action,data)=>app.remoteAction(role,{schoolCode,action,note,...data})
  run('ops','issue',{version:0})
  const apply=()=>run('support','request',{scope:'inspect',minutes:15,ticket:id})
  const grant=apply().id
  act('approve',{id:grant,note,startsAt:''})
  run('ops','approve',{id:grant})
  const renewed=issue(schoolCode,'rotate',1)
  assert.throws(()=>view(),{status:401})
  assert.equal(app.remoteReport('ops',schoolCode).grants[0].state,'revoked')
  assert.equal(app.schoolService(renewed,{schoolCode,action:'view',page:1}).tickets[0].id,id)
  issue(schoolCode,'disable',2)
  assert.throws(()=>apply(),{status:409})
  assert.throws(()=>app.schoolService(renewed,{schoolCode,action:'view',page:1}),{status:401})
  issue(schoolCode,'issue',3)
  const old=ops('ticket',{title:'内部需求',priority:'normal',owner:'售后',note}).id
  assert.throws(()=>run('support','request',{scope:'inspect',ticket:old,minutes:15}),{status:409})
})
test('经营看板沿用合同与续约口径，按校过滤，余额过期不再提醒',t=>{
  const {app,ops,view,advance,stamp,act,request,secret:token}=setup(t)
  const contract={contract:'HT-202608',fromMonth:'2026-08',toMonth:'2026-08',priceVersion:'P1',amountCents:12300,
    amount:50,plan:'标准',inputPrice:5,outputPrice:10,guide:1,invoice:2,receipt:2,contractPrice:3}
  ops('contract',contract)
  const points={month:'2026-08',quota:'10',available:'1.000000',observedAt:stamp()}
  assert.throws(()=>view({...points,available:'11'}),{status:400})
  assert.equal(view(points).renewals.length,1)
  assert.equal(app.business('finance').low,1)
  assert.equal(app.business('finance').expiring,1)
  advance(1000)
  const post=data=>app.schoolService(token,{schoolCode,action:'balance',points:{...points,available:'1.000001',observedAt:stamp()},...data})
  assert.throws(()=>post({text:'extra'}),{status:400})
  assert.deepEqual(post(),{ok:true,id:1})
  view(points)
  assert.equal(app.business('finance').low,0)
  advance(1000)
  view({...points,observedAt:stamp()})
  advance(86401000)
  const stale=app.business('finance')
  assert.equal(stale.low,0)
  assert.equal(stale.rows[0].points.stale,true)
  ops('contract',{...contract,contract:'HT-202609',fromMonth:'2026-09',toMonth:'2026-12'})
  assert.equal(view().renewals.length,0)
  act('create',request)
  const board=app.business('ops')
  assert.deepEqual([board.due,board.renewed,board.expiring,board.contractCents,board.opened],[1,1,0,24600,1])
  assert.equal(app.business('ops','2026-07').contractCents,0)
  for(const m of ['2026-13','2026-09','2025-08',''])assert.throws(()=>app.business('finance',m),{status:400})
  for(const role of ['support','admin','reviewer'])assert.throws(()=>app.business(role),{status:403})
  for(const role of ['finance','admin','reviewer'])assert.throws(()=>app.serviceReport(role,schoolCode),{status:403})
  assert.throws(()=>app.serviceAction('support',{schoolCode,action:'disable',version:1,note}),{status:403})
  const password=randomBytes(20).toString('base64url')
  const staff=app.perform('admin','staff',{username:'westonly',name:'西校运营',enabled:true,role:'ops',allSchools:false,
    schoolCodes:['west'],password,version:0})
  const me=app.change(staff,password,randomBytes(20).toString('base64url'))
  assert.throws(()=>app.serviceReport(me,'east'),{status:403})
  assert.doesNotMatch(JSON.stringify(app.business(me)),/east|东校/)
  assert.equal(app.business(me).opened,0)
})
