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
  console.log('PASS OpenAPI meal planning, duties, records, reminders, monthly ledgers and workbench')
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
  const race=async(user,route,body)=>{
    const send=()=>fetch(origin+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions[user]},body:JSON.stringify(body)})
    const replies=await Promise.all([send(),send()])
    const values=await Promise.all(replies.map(r=>r.json()))
    assert.deepEqual(replies.map(r=>r.status).sort(),[200,409],route+' must commit exactly once')
    return values[replies.findIndex(r=>r.status===200)]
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
  const nextMonth=new Date(Date.parse(today.slice(0,7)+'-01T12:00:00Z')+31*86400000).toISOString().slice(0,7)
  const published=new Set()
  const ledger=(user,month,hall)=>call(user,'meals/ledger?month='+month+(hall?'&hallId='+hall:''))
  const unitId=(await call('teacher','auth/me')).unitId
  async function staff(prefix,name,roles=['teacher']){
    // Completed meals are immutable. Fresh local teachers keep repeated same-day runs independent.
    const username=prefix+key().slice(0,8),password=key()
    const user=await call('root','admin/users',{username,password,name,unitId,roles,enabled:true})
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
    const test={...pilot,visitor,agent,today,role,workers,blocked,img,todo,sample,ledger,nextMonth,published}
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
    step='monthly personal ledger, scoped supervision and issue closure'
    const mineMonth=await ledger(visitor,today.slice(0,7))
    sample('meals/ledger',null,mineMonth)
    assert.ok(mineMonth.shifts.every(s=>s.mine&&s.userId===visitorId))
    assert.equal(mineMonth.summary.submitted,2)
    assert.equal(mineMonth.summary.abnormal,1)
    assert.equal(mineMonth.summary.closed,1)
    assert.equal(mineMonth.requirements.length,0)
    const supervisor=await ledger('principal',today.slice(0,7),2)
    assert.ok(supervisor.shifts.some(s=>s.id===dinner.id&&s.caseState==='done'&&!s.person&&!s.userId))
    assert.doesNotMatch(JSON.stringify(supervisor),/隐私标记|唐若宁/)
    const personal=await call('admin','meals?personal=true')
    assert.ok(!personal.people.length&&personal.shifts.every(s=>s.mine))
    sample('meals',null,personal)
    step='published rotation, vacancies and replacement'
    const lead=await staff('lead','方思远',['supervising_leader'])
    const deputy=await staff('deputy','陈子涵',['supervising_leader'])
    await rotationCheck({...test,lead,deputy,race,messages,unitId})
    if(process.argv.includes('--ui')){
      step='browser UI'
      await (await import('./meal-ui.mjs')).verifyUi({...test,leaders:[lead,deputy]})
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
      if(published.size){
        const month=await ledger('root',nextMonth,1)
        for(const req of month.requirements.filter(r=>published.has(r.id))){
          assert.ok(req.canClose,'Do not close services in use by other pilot participants')
          await call('root','meals/requirements/'+req.id+'/close',{version:req.version,reason:'本轮陪餐联调结束'})
        }
      }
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
async function rotationCheck({call,people,visitor,agent,lead,deputy,today,ledger,nextMonth:month,published,role,race,messages,
  blocked,sample,unitId}){
  const a=people[visitor],b=people[agent],c=people[lead],d=people[deputy]
  const monthPath='meals/ledger?month='+month
  const board=()=>ledger('root',month,1)
  const before=await board()
  const date=n=>month+'-'+String(n).padStart(2,'0')
  const days=[date(2),date(4),date(6)]
  const service=r=>days.includes(r.date)&&r.meal==='lunch'
  assert.ok(!before.requirements.some(service)&&!before.shifts.some(s=>service(s)&&s.state!=='cancelled'),
    'Use a clean pilot without existing meal requirements on the test dates')
  const command={hallId:1,requestId:key(),start:days[0],end:days[2],meals:['lunch'],
    weekdays:days.map(dt=>new Date(dt).getUTCDay()||7),leaders:1,teachers:1,leaderIds:[],teacherIds:[a,b]}
  await call('principal','meals/rotation',command,403)
  await call(visitor,monthPath+'&hallId=1',null,403)
  await call('vendor',monthPath,null,403)
  await call('root','meals/ledger?month=2026-13&hallId=1',null,400)
  await blocked('root','meals/rotation',{...command,leaderIds:[a]},[400,409])
  await blocked('root','meals/rotation',{...command,teacherIds:[d]},[400,409])
  await blocked('root','meals/rotation',{...command,end:date(2),weekdays:[0]},[400])
  const result=await call('admin','meals/rotation',command)
  const created=await board(),requirements=created.requirements.filter(service)
  for(const r of requirements)published.add(r.id)
  sample('meals/rotation',command,result)
  assert.deepEqual(result,{services:3,created:3,vacancies:3})
  assert.equal(requirements.length,3)
  assert.deepEqual(await call('admin','meals/rotation',command),result)
  await call('admin','meals/rotation',{...command,teachers:2},409)
  await call('admin','meals/rotation',{...command,requestId:key()},409)
  const assigned=created.shifts.filter(s=>service(s)&&s.state!=='cancelled').sort((x,y)=>x.date.localeCompare(y.date))
  assert.deepEqual(assigned.map(s=>s.userId),[a,b,a])
  assert.ok(assigned.every(s=>s.post==='teacher'))
  assert.ok(requirements.every(r=>r.missingLeaders===1&&r.assignedTeachers===1&&!r.missingTeachers&&!r.canClose))
  for(const [field,delta] of Object.entries({services:3,planned:3,vacancies:3,covered:0}))
    assert.equal(created.summary[field]-before.summary[field],delta,field)
  const who=(await ledger(visitor,month)).shifts
  assert.deepEqual(who.filter(s=>s.state!=='cancelled').map(s=>s.date).sort(),[days[0],days[2]])
  assert.ok(who.every(s=>s.mine&&s.userId===a))

  step='scoped supervisor and once-only notification'
  await role({action:'grant',hallId:1,userId:d,duty:'lead'})
  await call(deputy,monthPath+'&hallId=2',null,403)
  const restricted=await ledger(deputy,month,1)
  const mobile=await call('admin','meals?personal=true')
  assert.deepEqual(mobile.people,[])
  assert.ok(mobile.halls.some(h=>h.canPlan)&&mobile.shifts.every(s=>s.mine))
  sample('meals/ledger',null,restricted)
  assert.ok(restricted.shifts.filter(service).every(s=>!s.person&&!s.userId))
  const req=restricted.requirements.find(r=>service(r)&&r.date===days[0])
  assert.ok(req.canNotify&&!req.notified&&!req.canClose)
  const path='meals/requirements/'+req.id, notify={version:req.version}
  await call(visitor,path+'/notify',notify,403)
  await call(deputy,path+'/close',{...notify,reason:'督办不得撤销供餐'},403)
  await call('root',path+'/close',{...notify,reason:'仍有活跃排班'},409)
  sample('meals/requirements/{id}/notify',notify,await race(deputy,path+'/notify',notify))
  const reread=async()=> (await ledger(deputy,month,1)).requirements.find(r=>r.id===req.id)
  const reminded=await reread()
  assert.ok(reminded.notified&&!reminded.canNotify&&reminded.missingLeaders===1)
  const gapMessages=async()=> (await messages('admin',req.id)).filter(m=>m.openable&&m.mealGap)
  const gap=await gapMessages()
  assert.equal(gap.length,1)
  assert.deepEqual(gap[0].mealGap,{hallId:1,date:req.date})

  step='leader qualification, reassignment, replacement and close'
  const fill={requestId:key(),hallId:1,date:req.date,meal:req.meal,userId:c,post:'leader'}
  await blocked('admin','meals',{...fill,userId:b},[400,409])
  const leaderShift=await call('admin','meals',fill)
  sample('meals',fill,leaderShift)
  assert.equal(leaderShift.post,'leader')
  const covered=await reread()
  assert.ok(covered.assignedLeaders===1&&!covered.missingLeaders&&!covered.canNotify)
  assert.equal((await board()).summary.covered,before.summary.covered+1)
  assert.equal((await gapMessages()).length,0)
  await call(deputy,path+'/notify',{version:covered.version},409)
  await call('root','admin/users/'+c,{name:'方思远',unitId,roles:['teacher'],enabled:true},409,'PUT')
  const route='meals/'+leaderShift.id
  const change={version:leaderShift.version,userId:d,reason:'临时调班，由另一名负责人替班'}
  await blocked('admin',route+'/change',{...change,userId:b},[400,409])
  const switched=await race('admin',route+'/change',change)
  assert.equal(switched.post,'leader')
  assert.equal(switched.userId,d)
  assert.equal(switched.changes,1)
  assert.ok(!(await ledger(lead,month)).shifts.some(s=>s.id===leaderShift.id))
  assert.ok((await ledger(deputy,month)).shifts.some(s=>s.id===leaderShift.id&&s.mine))
  assert.equal((await board()).summary.changes,before.summary.changes+1)
  for(const r of [switched,assigned[0]])
    await call('admin','meals/'+r.id+'/cancel',{version:r.version,reason:'临时停餐'})
  const empty=(await board()).requirements.find(r=>r.id===req.id)
  assert.ok(empty.canClose&&empty.missingLeaders===1&&empty.missingTeachers===1)
  const close={version:empty.version,reason:'无活跃排班，确认本次停餐'}
  await call('admin',path+'/close',{...close,version:req.version},409)
  sample('meals/requirements/{id}/close',close,await call('admin',path+'/close',close))
  assert.ok(!await reread())
  assert.equal((await board()).summary.services,before.summary.services+2)
  // B has an existing future assignment and another duty today. Approve leave only after both are scheduled.
  step='approved leave, reassignment and early return'
  const breakfast=await call('admin','meals',{...fill,requestId:key(),date:today,meal:'breakfast',userId:b,post:'teacher'})
  const duty='meals/'+breakfast.id
  let prior=new Date(today+'T12:00:00Z')
  do{prior.setUTCDate(prior.getUTCDate()-1)}while([0,6].includes(prior.getUTCDay()))
  const yesterday=prior.toISOString().slice(0,10)
  let leave=await call(agent,'leaves',{requestId:key(),start:yesterday+'T10:00',end:days[1]+'T13:00',
    kind:'事假',reason:'陪餐换班联调',acknowledge:true})
  const act=async(who,action,fields={})=>{
    leave=await call(who,'leaves/'+leave.id+'/actions',{version:leave.version,action,...fields})
  }
  const report=()=>act(agent,'report',{actualEnd:yesterday+'T11:00'})
  const futureRequirement=async()=> (await board()).requirements.find(r=>service(r)&&r.date===days[1])
  try{
    assert.ok((await call(agent,duty)).canSubmit)
    await act('head','approve')
    assert.equal(leave.state,'approved')
    const current=await call(agent,duty)
    assert.ok(current.conflict&&!current.canSubmit)
    assert.ok(!(await call('principal',duty)).canRemind)
    await call(agent,duty+'/submit',{version:current.version,abnormal:false,note:'请假期间不可代填',attachmentIds:[]},409)
    assert.equal((await futureRequirement()).missingTeachers,1)
    await eventually(async()=> (await messages('admin',breakfast.id)).some(m=>m.title==='陪餐需换班'&&m.openable))
    await call('admin','meals',{...fill,requestId:key(),date:days[1]})
    assert.equal((await futureRequirement()).canNotify,false,'the school administrator is not a supervisor')
    const gapOnLeave=(await ledger(deputy,month,1)).requirements.find(r=>service(r)&&r.date===days[1])
    assert.ok(gapOnLeave.canNotify&&!gapOnLeave.missingLeaders)
    await call(deputy,'meals/requirements/'+gapOnLeave.id+'/notify',{version:gapOnLeave.version})
    const activeAlert=async()=> (await messages('admin',gapOnLeave.id)).some(m=>m.mealGap&&m.openable)
    assert.ok(await activeAlert())
    await call('admin','meals',{...fill,requestId:key(),userId:b,post:'teacher'},409)
    const republish={...command,requestId:key(),end:days[0],leaderIds:[c],teacherIds:[b,a]}
    const reopened=await call('admin','meals/rotation',republish)
    const updated=await board(),rebuilt=updated.requirements.find(r=>r.date===days[0]&&service(r))
    assert.ok(rebuilt&&rebuilt.id!==req.id)
    published.add(rebuilt.id)
    assert.deepEqual(reopened,{services:1,created:2,vacancies:0})
    assert.ok(updated.shifts.some(s=>s.date===days[0]&&s.meal==='lunch'&&s.userId===a&&s.state==='scheduled'))
    await report()
    assert.equal(leave.state,'closing')
    assert.equal((await futureRequirement()).missingTeachers,1)
    await act('head','confirm')
    assert.equal((await futureRequirement()).missingTeachers,0)
    assert.ok(!await activeAlert())
    assert.ok(!(await messages('admin',breakfast.id)).some(m=>m.title==='陪餐需换班'&&m.openable))
    assert.ok((await call(agent,duty)).canSubmit)
  }finally{
    if(leave.state==='pending')await act(agent,'withdraw')
    if(leave.state==='approved')await report()
    if(leave.state==='closing')await act('head','confirm')
    await call('root',duty+'/cancel',{version:breakfast.version,reason:'测试班次结束'})
  }
  console.log('PASS approved leave blocks assignment and reporting, skip busy staff, confirmed return restores coverage')
  await role({action:'revoke',hallId:1,userId:d})
  await call(deputy,monthPath+'&hallId=1',null,403)
  console.log('PASS rotating teachers, missing leaders, scoped and deduplicated gap alerts, role-safe replacement and service closure')

  step='leadership personal submission independent of supervision'
  const own=await call('admin','meals',{...fill,requestId:key(),date:today})
  const record={version:own.version,abnormal:false,note:'已核对本餐卫生和菜品供应情况。',attachmentIds:[]}
  const submitted=await race(lead,'meals/'+own.id+'/submit',record)
  assert.equal(submitted.state,'submitted')
  const personal=await ledger(lead,today.slice(0,7))
  assert.equal(personal.summary.submitted,1)
  assert.equal(personal.summary.onTime,submitted.lateSubmitted?0:1)
  assert.equal(personal.shifts[0].post,'leader')
  console.log('PASS leader self-service, concurrent duplicate suppression, monthly totals and issue closure')
}
runWechatPilot({verify,meals:true}).catch(error=>{
  console.error('Meal step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('meal-')).slice(0,4))
  process.exitCode=1
})
