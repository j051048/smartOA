// Compile both clients, start scripts/mysql.ps1 -Action start -WechatTest, then run node scripts/meal-check.mjs --ui.
// Reuse the 13316-only pilot, synthetic attachments and loopback WeChat transport. No daily users or records.
import {strict as assert} from 'node:assert'
import {execFileSync} from 'node:child_process'
import {randomUUID as key} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'

let step='initialization'
function validate(cases){
  const script=[
    'import sys,json,jsonschema',
    "with open('contracts/campus-api.openapi.json',encoding='utf8') as f: doc=json.load(f)",
    'for path,body,row in json.load(sys.stdin.buffer):',
    "  op=doc['paths']['/api/v1/'+path]['get' if body is None else 'post']",
    "  for spec,data in [(op['responses']['200'],row),(op.get('requestBody'),body)]:",
    "    if data is None: continue",
    "    schema={'components':doc['components'],**spec['content']['application/json']['schema']}",
    "    for issue in jsonschema.Draft202012Validator(schema).iter_errors(data): raise AssertionError((path,issue.json_path,issue.validator))",
  ]
  execFileSync('python',['-B','-c',script.join('\n')],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
  console.log('PASS OpenAPI meal planning, duties, records, reminders and workbench')
}
async function eventually(fn){
  for(let i=0;i<65;i++){
    if(await fn())return
    await wait(250)
  }
  throw Error('Timeout during '+step)
}
async function verify(pilot){
  const {call,api,login,people,passes,sessions,subscribe,origin,pixel,compiledClient,wx,issue}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const {compiledClaimPhoto}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const cases=[]
  const sample=(route,request,response)=>cases.push([route,request,response])
  const roles=()=>call('root','food/roles')
  const duty=(board,hall,who)=>board.duties.find(r=>r.hallId===hall&&r.userId===people[who])
  const shift=id=>'meals/'+id
  const todo=async(user,id)=>(await call(user,'workbench')).meals.some(m=>m.id===id&&m.todo)
  const messages=async(user,id)=>(await call(user,'messages')).items.filter(m=>m.module==='meal'&&m.objectId===id)
  const workers=async hall=>(await call('admin','food')).halls.find(h=>h.id===hall).workers.map(w=>w.id)
  const img=async(user,id,expected)=>{
    const response=await fetch(origin+'attachments/'+id,{headers:{Authorization:'Bearer '+sessions[user]},
      redirect:'error',signal:AbortSignal.timeout(10000)})
    assert.equal(response.status,expected,user+' photo HTTP '+response.status)
    const buf=await response.arrayBuffer()
    if(expected===200)assert.ok(buf.byteLength>0)
  }
  const blocked=async(user,route,body,codes=[403,404])=>{
    // Some endpoints hide the existence of a record and some reject the current role.
    const res=await fetch(origin+route,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions[user]},body:body?JSON.stringify(body):undefined})
    await res.arrayBuffer()
    assert.ok(codes.includes(res.status),user+' '+route+' unexpected HTTP '+res.status)
  }
  const role=async input=>{
    const update={version:(await roles()).version,reason:'陪餐试点授权核对',...input}
    const result=await call('root','food/roles',update)
    sample('food/roles',update,result)
    return result
  }
  for(const u of ['teacher','head','otherhead','admin','root','vendor','repairer','leader','principal'])await login(u)
  const initial=await roles()
  const today=initial.today
  const day=offset=>new Date(Date.parse(today+'T12:00:00Z')+offset*86400000).toISOString().slice(0,10)
  const created=[]
  const unitId=(await call('teacher','auth/me')).unitId
  async function staff(prefix,name){
    // Completed meals are immutable. Fresh local teachers keep repeated same-day runs independent.
    const username=prefix+key().slice(0,8),password=key()
    const user=await call('root','admin/users',{username,password,name,unitId,roles:['teacher'],enabled:true})
    passes.set(username,password)
    created.push(user)
    await login(username)
    assert.equal(user.id,people[username])
    return username
  }
  let visitor,agent
  try{
    step='isolated meal accounts'
    visitor=await staff('meal','唐若宁')
    agent=await staff('proxy','沈子安')
    const visitorId=people[visitor],agentId=people[agent]
    assert.ok(!duty(initial,1,'head')?.agentId,'A pre-existing delegation must be preserved; use a clean isolated pilot.')
    const grant={action:'grant',hallId:2,userId:agentId,duty:'fix'}
    const delegate={action:'delegate',hallId:1,userId:people.head,targetId:agentId,start:today,end:today}
    const normal={abnormal:false,note:'隐私标记 · 已核对窗口秩序与餐具摆放，未见异常。',attachmentIds:[]}
    const test={...pilot,visitor,agent,today,role,workers,blocked,img,todo,sample}
    if(process.argv.includes('--ui-only'))return await (await import('./meal-ui.mjs')).verifyUi(test)

    step='food authorization and agent dates'
    await call(null,'meals',null,401)
    await call('teacher','food/roles',null,403)
    await call('admin','food/roles',null,403)
    for(const u of ['repairer','vendor'])await call(u,'meals',null,403)
    const base=await roles()
    sample('food/roles',null,base)
    assert.ok(base.people.some(u=>u.id===agentId))
    assert.ok(!base.people.some(u=>[people.root,people.repairer,people.vendor].includes(u.id)))
    const edit={...grant,version:base.version,reason:'岗位权限试验'}
    await call('admin','food/roles',edit,403)
    await call('root','food/roles',{...edit,reason:''},400)
    await blocked('root','food/roles',{...edit,userId:people.vendor},[400,403,409])
    const added=await role(grant)
    assert.ok(duty(added,2,agent)?.active)
    assert.ok((await workers(2)).includes(agentId)&&!(await workers(1)).includes(agentId))
    await call('root','food/roles',edit,409)
    const replaced=await role({action:'replace',hallId:2,userId:agentId,targetId:visitorId})
    assert.ok(duty(replaced,2,visitor)?.active&&!duty(replaced,2,agent))
    await role({action:'revoke',hallId:2,userId:visitorId})
    assert.ok(!(await workers(2)).includes(agentId))
    const tomorrow=await role({...delegate,start:day(1),end:day(2)})
    assert.ok(!duty(tomorrow,1,'head').delegated)
    assert.ok((await workers(1)).includes(people.head)&&!(await workers(1)).includes(agentId))
    await role({action:'restore',hallId:1,userId:people.head})
    const delegated=await role(delegate)
    assert.ok(duty(delegated,1,'head').delegated)
    assert.ok((await workers(1)).includes(agentId)&&!(await workers(1)).includes(people.head))
    await role({action:'restore',hallId:1,userId:people.head})
    assert.ok(!(await workers(1)).includes(agentId)&&(await workers(1)).includes(people.head))
    assert.deepEqual((await call(agent,'auth/me')).roles,['teacher'])
    console.log('PASS independent food grants, replacement and revocation, future and immediate delegations, original OA roles preserved')

    step='date, change, cancellation and cross-hall conflicts'
    const future={requestId:key(),hallId:2,date:day(1),meal:'dinner',userId:visitorId}
    await blocked('root','meals',{...future,date:day(-1)},[400,409])
    await call(visitor,'meals',future,403)
    await call('principal','meals',future,403)
    await blocked('root','meals',{...future,userId:people.vendor},[400,403,409])
    const planned=await call('admin','meals',future)
    sample('meals',future,planned)
    assert.equal((await call('admin','meals',future)).id,planned.id)
    assert.equal(planned.state,'scheduled')
    assert.ok(!(await todo(visitor,planned.id)))
    await call('root','meals',{...future,hallId:1,requestId:key()},409)
    await call(visitor,shift(planned.id)+'/submit',{...normal,version:planned.version},409)
    const change={version:planned.version,userId:agentId,reason:'次日陪餐临时调班'}
    const changed=await call('root',shift(planned.id)+'/change',change)
    sample('meals/{id}/change',change,changed)
    assert.equal(changed.userId,agentId)
    assert.ok(!(await call(visitor,'meals')).shifts.some(s=>s.id===planned.id&&s.mine))
    await call('root',shift(planned.id)+'/change',change,409)
    const cancel={version:changed.version,reason:'取消次日联调安排'}
    const cancelled=await call('admin',shift(changed.id)+'/cancel',cancel)
    sample('meals/{id}/cancel',cancel,cancelled)
    assert.equal(cancelled.state,'cancelled')
    console.log('PASS no early submission, duplicate assignment and cross-hall conflicts blocked, staff change and cancellation')

    step='compiled WeChat normal record and reminder'
    // The fake code is valid only on the in-process loopback simulator.
    await wx(visitor,'/bind',{code:issue(visitor),password:passes.get(visitor)})
    await subscribe(visitor,'todo')
    await api.login(visitor,passes.get(visitor))
    const plan={...future,date:today,meal:'breakfast',requestId:key()}
    const scheduled=await call('admin','meals',plan)
    const mine=await api.getMeal(scheduled.id)
    assert.ok(mine.mine&&mine.todo&&mine.canSubmit)
    assert.ok((await api.getMeals()).shifts.some(m=>m.id===mine.id&&m.mine))
    assert.ok(await todo(visitor,mine.id))
    sample('meals',null,await call('principal','meals'))
    sample('meals/{id}',null,mine)
    sample('workbench',null,await call(visitor,'workbench'))
    await eventually(async()=> (await messages(visitor,mine.id)).some(m=>m.openable&&m.delivery==='sent'))
    await blocked('teacher',shift(mine.id))
    await call(agent,shift(mine.id)+'/submit',{...normal,version:mine.version},403)
    await call(visitor,shift(mine.id)+'/submit',{...normal,version:mine.version,note:'  '},400)
    const before=await call('principal',shift(mine.id))
    assert.ok(before.canRemind&&!before.userId&&!before.person)
    const reminder={version:before.version}
    const reminded=await call('principal',shift(mine.id)+'/remind',reminder)
    sample('meals/{id}/remind',reminder,reminded)
    assert.ok(reminded.reminders>0&&!reminded.canRemind)
    await call('principal',shift(mine.id)+'/remind',{version:reminded.version},409)
    if(mine.overdue){
      await eventually(async()=> (await api.getMeal(mine.id)).reminders===2)
      assert.ok((await messages('principal',mine.id)).some(m=>m.openable&&m.kind==='progress'))
      console.log('PASS late meal reminder and escalation to supervisor alongside the manual nudge')
    }
    const picture=await compiledClaimPhoto(api,'site.png',pixel.length)
    const content={...normal,version:(await api.getMeal(mine.id)).version,attachmentIds:[picture.id]}
    const completed=await api.submitMeal(mine.id,content)
    sample('meals/{id}/submit',content,completed)
    assert.equal(completed.state,'submitted')
    assert.ok(completed.reminders>=reminded.reminders)
    if(mine.overdue)assert.equal(completed.reminders,2)
    assert.equal(completed.note,normal.note)
    assert.equal(completed.files[0].id,picture.id)
    assert.ok(!completed.caseId&&!completed.canSubmit&&!await todo(visitor,mine.id))
    await call(visitor,shift(mine.id)+'/submit',{...content,note:'重复提交'},409)
    for(const user of ['root','admin','principal']){
      const hidden=await call(user,shift(mine.id))
      assert.ok(!hidden.note&&!hidden.files.length)
      assert.ok(!JSON.stringify(hidden).includes('隐私标记'))
      await img(user,picture.id,403)
    }
    await img(visitor,picture.id,200)
    await call(visitor,'repairs',{requestId:key(),title:'测试现场照片',place:'餐厅',description:'测试禁止跨业务使用',
      attachmentIds:[picture.id]},409)
    assert.ok(!(await messages(visitor,mine.id)).some(m=>m.kind==='todo'&&m.openable))
    console.log('PASS compiled WeChat duty, simulated subscription, individual access, supervisor privacy, normal record with photo')

    step='compiled WeChat abnormal meal and linked food case'
    const dinner=await call('root','meals',{...plan,meal:'dinner',requestId:key()})
    const extra=await compiledClaimPhoto(api,'site.png',pixel.length)
    const report={version:dinner.version,abnormal:true,note:'隐私标记 · 二楼洗手处水龙头滴水，请核实。',attachmentIds:[extra.id]}
    const submitted=await api.submitMeal(dinner.id,report)
    sample('meals/{id}/submit',report,submitted)
    assert.equal(submitted.state,'abnormal')
    assert.ok(submitted.caseId&&submitted.caseNo)
    assert.equal(submitted.files[0].id,extra.id)
    assert.equal(submitted.caseState,'triage')
    assert.ok(!await todo(visitor,dinner.id))
    const path='food/'+submitted.caseId
    const incident=await call('admin',path)
    assert.equal(incident.no,submitted.caseNo)
    assert.equal(incident.hallId,dinner.hallId)
    assert.ok(incident.description.includes('水龙头'))
    assert.ok(incident.events.some(e=>e.files.length))
    await call(visitor,shift(dinner.id)+'/submit',{...report,note:'不允许重复生成'},409)
    assert.ok(!(await call('root',shift(dinner.id))).caseId)
    assert.ok(!(await call('principal',shift(dinner.id))).note)
    await img('principal',extra.id,403)
    await blocked('teacher',path)
    const sent=await call('admin',path+'/actions',{version:incident.version,action:'assign',workerId:people.otherhead,hours:12,
      note:'请核实并维修漏水的龙头。'})
    const worker=compiledClient(()=>pixel).api
    await worker.login('otherhead',passes.get('otherhead'))
    const proof=await worker.uploadAttachment('repaired.png')
    const review=await worker.foodAction(incident.id,{version:sent.version,action:'fix',note:'已经检修并复测。',attachmentIds:[proof.id]})
    assert.equal((await api.getMeal(dinner.id)).caseState,'verify')
    const pass={version:review.version,action:'pass',note:'内部复核记录',reply:'已检修，谢谢反馈。'}
    await call(visitor,path+'/actions',pass,403)
    await call('leader',path+'/actions',pass)
    const final=await api.getMeal(dinner.id)
    assert.equal(final.caseState,'done')
    assert.equal(final.caseId,incident.id)
    assert.equal(final.files[0].id,extra.id)
    assert.equal(final.note,report.note)
    const reply=await api.getFood(final.caseId)
    assert.equal(reply.reply,pass.reply)
    assert.ok(!JSON.stringify(reply).includes(pass.note))
    console.log('PASS compiled abnormal meal, exactly one linked food ticket, independent review and closed progress',final.caseNo)
    if(process.argv.includes('--ui')){
      step='browser UI'
      await (await import('./meal-ui.mjs')).verifyUi(test)
    }
    if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
      step='OpenAPI'
      validate(cases)
    }
  }finally{
    // Scope cleanup to temporary teachers created here. Do not undo existing school assignments.
    const ids=new Set(created.map(u=>u.id))
    if(ids.size){
      const board=await roles()
      for(const d of board.duties.filter(d=>ids.has(d.agentId)))
        await role({action:'restore',hallId:d.hallId,userId:d.userId})
      for(const d of board.duties.filter(d=>ids.has(d.userId)))
        await role({action:'revoke',hallId:d.hallId,userId:d.userId})
      const pending=(await call('root','meals')).shifts.filter(s=>ids.has(s.userId)&&s.canCancel)
      for(const row of pending)await call('root',shift(row.id)+'/cancel',{version:row.version,reason:'结束本轮陪餐联调'})
      for(const {id,name,unitId,roles} of created){
        const res=await fetch(origin+'admin/users/'+id,{method:'PUT',redirect:'error',signal:AbortSignal.timeout(10000),
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions.root},
          body:JSON.stringify({name,unitId,roles,enabled:false})})
        await res.arrayBuffer()
        assert.equal(res.status,200,'Disable temporary teacher '+id)
      }
    }
  }
}
runWechatPilot({verify,meals:true}).catch(error=>{
  console.error('Meal step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('meal-')).slice(0,4))
  process.exitCode=1
})
