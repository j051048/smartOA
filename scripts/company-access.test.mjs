import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {request} from 'node:http'
import {once} from 'node:events'
import {createCompany} from './company-core.mjs'
import {phone} from './company-factor-fixture.mjs'
import {companyServer} from './company-http.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'

const secret=()=>randomBytes(16).toString('hex')
const today='2027-02-13T00:00:00Z',month='2027-02',ref={schoolCode:'east',month}
function start(t){
  const key=generateKeyPairSync('ed25519').privateKey
  const app=createCompany({path:':memory:',key,clock:()=>new Date(today)})
  t.after(()=>app.close())
  const pass=demoStaff(app)
  const ops=(a,d)=>app.perform('ops',a,d)
  const staff=d=>app.perform('admin','staff',d)
  for(const schoolCode of ['east','west']){
    ops('school',{schoolCode,name:'学校'+schoolCode})
    ops('contract',{schoolCode,contract:'HT-'+schoolCode,plan:'月度套餐',priceVersion:'p1',
      fromMonth:month,toMonth:month,amount:200,amountCents:120000,
      inputPrice:4,outputPrice:12,guide:1,invoice:1,receipt:2,contractPrice:4})
  }
  return {app,ops,staff,pass}
}
test('客户边界覆盖员工清单、授权、账单、工单、提醒、收入与审计，调整范围立即撤销旧会话',t=>{
  const {app,ops,staff}=start(t)
  const data={username:'eastonly',name:'东校运营',enabled:true,role:'ops',allSchools:false,
    schoolCodes:['east'],password:secret(),version:0}
  const fresh=staff(data)
  assert.ok(fresh.mustChange)
  assert.equal(app.view(fresh).schools.length,0)
  assert.throws(()=>app.perform(fresh,'plan',ref))
  assert.throws(()=>app.change(fresh,'not-correct',secret()))
  const me=app.change(fresh,data.password,secret())
  const foreign={schoolCode:'west',month}
  const other=approvedExample(app,'plan',foreign)
  ops('ticket',{schoolCode:'west',title:'上门培训',note:'周一',owner:'西校',priority:'normal'})
  const view=app.view(me)
  assert.deepEqual(view.schools.map(s=>s.schoolCode),['east'])
  assert.equal(view.alerts.length,1)
  assert.equal(view.income.length,1)
  for(const key of ['licenses','staff','reviews','tickets'])assert.equal(view[key].length,0)
  assert.ok(!JSON.stringify(view).includes('west'))
  assert.throws(()=>app.perform(me,'plan',foreign))
  assert.throws(()=>app.license(other.serial,me))
  assert.throws(()=>app.statement('west',month,me))
  const alert=app.view('ops').alerts.find(a=>a.schoolCode==='west')
  assert.throws(()=>app.perform(me,'readAlert',{schoolCode:'east',id:alert.id}))
  const pending=app.perform(me,'plan',ref)
  const updated=staff({...me,schoolCodes:['west']})
  assert.throws(()=>app.view(me),e=>e.status===401)
  assert.equal(app.view(updated).schools[0].schoolCode,'west')
  assert.equal(app.view('ops').reviews.find(x=>x.id===pending.id).state,'expired')
  assert.throws(()=>app.perform('reviewer','review',{id:pending.id,schoolCode:'east',decision:'approve',note:'核对'}))
  staff({...updated,enabled:false})
  assert.throws(()=>app.view(updated),e=>e.status===401)
  assert.throws(()=>staff({...updated,enabled:true}))
  assert.throws(()=>staff({...app.view('admin').me,enabled:false}))
})
test('原收款人调岗仍不得复核本人收款，驳回重提与重复批准只生成一份授权',t=>{
  const {app,ops,staff}=start(t)
  const base=approvedExample(app,'plan',ref)
  const order={...ref,serial:base.serial,orderNo:'ORD-45',amount:500,amountCents:32000}
  ops('order',{...ref,order})
  const req={...ref,orderNo:order.orderNo}
  app.perform('finance','receive',{...req,amountCents:32000,paymentRef:'REF-45',note:'已核对实收'})
  const first=ops('credit',req)
  const decision={id:first.id,schoolCode:'east',decision:'approve',note:'已确认合同'}
  assert.throws(()=>ops('review',decision))
  assert.throws(()=>app.perform('admin','review',decision))
  const cashier=staff({...app.view('finance').me,role:'reviewer'})
  assert.throws(()=>app.perform(cashier,'review',decision),/核收人/)
  assert.equal(app.view('ops').licenses.length,1)
  app.perform('reviewer','review',{...decision,decision:'reject'})
  const second=ops('credit',req)
  assert.notEqual(second.id,first.id)
  const approve=()=>app.perform('reviewer','review',{...decision,id:second.id})
  assert.equal(approve().serial,approve().serial)
  const v=app.view('ops')
  assert.equal(v.licenses.length,2)
  assert.equal(v.income.find(i=>i.schoolCode==='east').unissuedCents,0)
  assert.equal(v.orders[0].state,'issued')
})

test('HTTPS 入口要求指定主机、协议和来源，健康响应脱敏，岗位重置即时撤销会话',async t=>{
  const {app,pass,staff}=start(t)
  const host='operations.campus.test',origin='https://'+host
  assert.throws(()=>companyServer(app,{origin:'http://'+host}))
  const code=app.issueFactor('ops'),now=Date.parse(today)
  const server=companyServer(app,{origin,mfaKey:randomBytes(32),clock:()=>now})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  let cookie=''
  const send=(path,payload,headers={})=>new Promise((done,fail)=>{
    const req=request({host:'127.0.0.1',port:server.address().port,path:'/ops/'+path,
      method:payload?'POST':'GET',headers:{host,origin,cookie,'x-forwarded-proto':'https','content-type':'application/json',...headers}},
      res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>done({status:res.statusCode,headers:res.headers,body:JSON.parse(body)}))})
    req.on('error',fail)
    req.end(payload?JSON.stringify(payload):undefined)
  })
  assert.equal((await send('health',null,{host:'unknown.test'})).status,403)
  assert.equal((await send('health',null,{'x-forwarded-proto':'http'})).status,403)
  assert.deepEqual((await send('health')).body,{status:'ok',mode:'company',schema:7})
  const credentials={username:'ops',password:pass.ops}
  assert.equal((await send('login',credentials,{origin:'https://other.test'})).status,403)
  assert.equal((await send('login',{role:'ops',password:pass.ops})).status,401)
  const first=await send('login',credentials)
  assert.equal(first.headers['set-cookie'],undefined)
  assert.equal(first.body.step,'activate')
  const pair=await send('factor',{challenge:first.body.challenge,code})
  assert.equal(pair.body.step,'pair')
  const logged=await send('factor',{challenge:pair.body.challenge,code:phone(pair.body.secret,now)})
  assert.equal(logged.status,200)
  const set=logged.headers['set-cookie'][0]
  assert.match(set,/; Secure/)
  assert.ok(!JSON.stringify(logged.body).includes(pass.ops))
  cookie=set.split(';')[0]
  assert.equal((await send('view')).status,200)
  staff({...logged.body.me,password:secret()})
  assert.equal((await send('view')).status,401)
  assert.equal((await send('login',credentials)).status,401)
})
