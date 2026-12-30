// Only for the isolated school-check.ps1 rehearsal. The only simulated hop is the upstream completion.
import assert from 'node:assert/strict'
import {companyServer} from './company-http.mjs'
import {phone} from './company-factor-fixture.mjs'
import {createPrivateKey,randomUUID,randomBytes} from 'node:crypto'
import {createServer} from 'node:https'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createCompany} from './company-core.mjs'
import {demoStaff} from './company-sample.mjs'
import {remoteHandler} from './company-remote-server.mjs'
import {gatewayHandler} from './company-gateway-server.mjs'
import {infer} from './company-inference.mjs'

const schoolCode='schooltest'
export function simulatedGateway(){
  let calls=0
  return {routes:{primary:{model:'qa',key:'synthetic',baseUrl:'https://example.invalid/v1'}},
    infer:(config,evidence)=>infer(config,evidence,{fetchImpl:async(_url,request)=>{
      const facts=JSON.parse(JSON.parse(request.body).messages[1].content).facts
      calls++
      const advice=Object.fromEntries(Object.keys(facts).map(field=>[field,calls===1?'COMPARE_ORIGINAL':'INVALID']))
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({advice})}}],
        usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}})
    }})}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const base=fileURLToPath(new URL('../.local/verification/school/',import.meta.url))
  assert.match(relative(base,process.cwd()).replaceAll('\\','/'),/^[0-9a-f]{32}\/pilot$/)
  const key=createPrivateKey(readFileSync(0,'utf8'))
  const app=createCompany({path:resolve('../issuer.sqlite'),key,gateway:simulatedGateway()})
  try{
    demoStaff(app)
    app.perform('ops','school',{schoolCode,name:'隔离验收学校',owner:'运营员'})
    const config={schoolCode,note:'隔离学校端到端测试'}
    app.gatewayAction('ops',{...config,action:'configure',version:0,enabled:true,route:'primary',
      inputCostCents:100,outputCostCents:300,unitPriceCents:20})
    // Private pipe directly to the runner, never terminal output.
    const ai=app.gatewayAction('ops',{...config,action:'issue',version:1}).secret
    const service=app.serviceAction('ops',{...config,action:'issue',version:0}).secret
    process.stdout.write(ai+'\n'+service)
  }finally{app.close()}
}
export async function schoolInference(app,fixture,api,step,month){
  const gateway=gatewayHandler(app),service=remoteHandler(app)
  const server=createServer({key:fixture.key,cert:fixture.cert},(req,res)=>
    req.url==='/service/v1/school'?service(req,res):gateway(req,res))
  server.listen(18487,'127.0.0.1')
  await once(server,'listening')
  try{
    step('gateway scene switches')
    const model=await api('root','admin/models')
    assert.ok(model.companyManaged&&model.licensed&&model.enabled)
    const data={version:model.version,reason:'隔离学校核验公司调用和计费',routes:model.routes.map(({scene})=>({scene,enabled:scene==='guide'}))}
    step('gateway school restrictions')
    await api('root','admin/models/probe',{slot:'default',version:model.version},403)
    await api('root','admin/models/quality/run',{},403)
    await api('root','admin/models',{...data,providers:[]},400)
    await api('root','admin/models',data)
    async function ask(category,source){
      const input={scene:'guide',amountCents:177000,category,materials:[]}
      for(let i=0;i<60;i++){
        const report=await api('teacher','ai/advice',input)
        if(report.state==='pending'){await new Promise(r=>setTimeout(r,350));continue}
        const bill=app.gatewayReport('finance',schoolCode,month)
        step('gateway '+category+' '+report.state+' calls '+bill.total+' '+(bill.events[0]?.reason||'none'))
        assert.equal(report.source,source)
        assert.ok(report.manualReview)
        return report
      }
      throw Error('Advice processing timed out')
    }
    step('gateway actual school call')
    const first=await ask('procurement','llm')
    assert.equal((await ask('procurement','llm')).adviceId,first.adviceId)
    step('gateway failure fallback')
    await ask('repair','rule')
    const bill=app.gatewayReport('finance',schoolCode,month)
    assert.equal(bill.calls,2)
    assert.equal(bill.failed,1)
    assert.equal(bill.events.find(r=>r.state==='released').reason,'INVALID_ADVICE')
    assert.equal(bill.settled,'0.0008')
    assert.equal(bill.reserved,'0')
    assert.equal(bill.revenue,'0.00016')
    assert.equal(bill.cost,'0.00032')
    assert.equal(bill.profit,'-0.00016')
    step('gateway school usage visibility')
    const summary=await api('root','admin/models/usage')
    assert.deepEqual(summary.byProvider,[])
    assert.ok(bill.events.every(row=>summary.logs.some(log=>log.requestId===row.requestId&&
      !log.provider&&!log.model&&log.cost==='0')))
    await api('teacher','admin/models/usage',undefined,403)
    const desk=companyServer(app,{mfaKey:randomBytes(32)})
    desk.listen(0,'127.0.0.1')
    await once(desk,'listening')
    try{await verifySchoolService(app,api,step,month,bill,desk)}
    finally{desk.close();desk.closeAllConnections()}
  }finally{server.close();server.closeAllConnections()}
}
// A real first-login staff account confined to the commissioning school. Never reuse a school credential.
async function supportDesk(app,desk){
  const origin='http://127.0.0.1:'+desk.address().port,username='acceptance.support'
  let cookie='',csrf=''
  async function call(path,body,status=200){
    const r=await fetch(origin+'/ops/'+path,{method:body?'POST':'GET',redirect:'error',
      headers:{origin,cookie,'Content-Type':'application/json','X-CSRF-Token':csrf},
      body:body?JSON.stringify(body):undefined})
    assert.equal(r.status,status)
    const b=await r.json()
    if(r.headers.has('set-cookie')){
      cookie=r.headers.get('set-cookie').split(';')[0]
      csrf=b.csrf
    }
    return b
  }
  const password=randomUUID()
  app.perform('admin','staff',{username,name:'交付验收员',enabled:true,role:'support',allSchools:false,
    schoolCodes:[schoolCode],version:0,password})
  const code=app.issueFactor(username)
  const first=await call('login',{username,password})
  assert.equal(first.step,'activate')
  await call('view',undefined,401)
  const pair=await call('factor',{challenge:first.challenge,code})
  assert.equal(pair.step,'pair')
  const initial=await call('factor',{challenge:pair.challenge,code:phone(pair.secret)})
  assert.ok(initial.me.mustChange&&!initial.schools.length)
  await call('service?schoolCode='+schoolCode,undefined,403)
  const view=await call('password',{currentPassword:password,newPassword:randomUUID()})
  assert.deepEqual(view.schools.map(s=>s.schoolCode),[schoolCode])
  await call('service?schoolCode=other_school',undefined,403)
  return call
}
async function verifySchoolService(app,api,step,month,bill,desk){
  step('service permissions')
  const read=()=>api('root','admin/service?page=1')
  const act=(action,data)=>api('root','admin/service',{action,requestId:randomUUID(),...data})
  await api('teacher','admin/service',undefined,403)
  const initial=await read()
  step('service connection '+Number(initial.configured)+' '+Number(initial.connected))
  assert.ok(initial.connected&&initial.board.schoolCode===schoolCode&&initial.balance)
  assert.equal(initial.board.points.available,initial.balance.available)
  const create={action:'create',requestId:randomUUID(),priority:'high',title:'归档打印预览',text:'请协助检查预览服务'}
  await api('teacher','admin/service',create,403)
  await api('root','admin/service',{...create,schoolCode},400)
  step('service create and retry')
  const submitted=await api('root','admin/service',create)
  const {id}=submitted
  assert.ok(submitted.ok&&id>0)
  assert.deepEqual(await api('root','admin/service',create),submitted)
  step('company employee first login MFA and school scope')
  const support=await supportDesk(app,desk)
  const handle=(action,version,text)=>support('service',{action,schoolCode,id,version,text})
  await handle('reply',1,'请确认是否同意查看运行指标')
  const note='检查打印服务',remote=(role,action,x)=>app.remoteAction(role,{schoolCode,action,note,...x})
  remote('ops','issue',{version:0})
  const grant=await support('remote',{schoolCode,note,action:'request',ticket:id,scope:'inspect',minutes:15})
  step('service school consent')
  assert.equal((await read()).board.grants[0].id,grant.id)
  assert.throws(()=>remote('ops','approve',{id:grant.id}),{status:409})
  await act('approve',{id:grant.id,note:'同意检查',startsAt:''})
  remote('ops','approve',{id:grant.id})
  await act('revoke',{id:grant.id,note:'已完成检查'})
  assert.equal(app.remoteReport('ops',schoolCode).grants[0].state,'revoked')
  step('service resolve reopen and rate')
  await handle('resolve',2,'已调整预览设置')
  await act('reply',{id,version:3,text:'请继续核实打印设置'})
  await handle('resolve',4,'已完成复验')
  assert.equal((await read()).board.tickets[0].messages.length,5)
  await act('rate',{id,version:5,rating:5,comment:'已验证通过'})
  assert.equal((await read()).board.tickets[0].state,'closed')
  assert.equal((await support('service?schoolCode='+schoolCode)).tickets[0].rating,5)
  await support('logout',{})
  await support('view',undefined,401)
  const report=app.business('finance',month).rows.find(r=>r.schoolCode===schoolCode)
  assert.deepEqual([report.opened,report.closed,report.score,report.profit],[1,1,5,bill.profit])
  step('service end to end verified')
}
export function checkModels(app,usage,month){
  const bill=app.gatewayReport('finance',schoolCode,month)
  assert.equal(bill.calls,2)
  for(const c of bill.events){
    const local=usage.events.find(e=>e.source==='model'&&String(e.id)===c.requestId)
    assert.equal(local.service,c.scene)
    assert.equal(local.settled,c.settled)
    assert.equal(local.state,c.state)
    if(c.state==='success'){
      assert.equal(local.inputTokens,c.inputTokens)
      assert.equal(local.outputTokens,c.outputTokens)
    }
  }
}
