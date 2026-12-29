// After building, run scripts/mysql.ps1 -Action start -WechatTest, then node scripts/food-check.mjs --ui.
// Reuse the isolated DB, accelerated reminders, credentials, compiled miniapp and loopback-only WeChat simulator.
import {strict as assert} from 'node:assert'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'

let step='start'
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
  console.log('PASS OpenAPI food requests, public board, details and workbench')
}
async function eventually(get,check){
  const end=Date.now()+20000
  do{
    const current=await get()
    if(check(current))return current
    await wait(260)
  }while(Date.now()<end)
  throw Error('Timed out waiting for '+step)
}

async function verify(pilot){
  const {call,api,login,seed,people,passes,sessions,subscribe,origin,pixel,compiledClient}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const {compiledClaimPhoto}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const endpoint=id=>'food/'+id
  const act=(user,row,action,fields={},status)=>call(user,endpoint(row.id)+'/actions',{version:row.version,action,...fields},status)
  const messages=async(user,id)=>(await call(user,'messages')).items.filter(m=>m.module==='food' && m.objectId===id)
  const todo=async(user,id)=>(await call(user,'workbench')).food.some(item=>item.id===id&&item.todo)
  const hall=(board,id=1)=>board.halls.find(h=>h.id===id)
  const stats=async id=>hall(await api.getFoodBoard(),id).stats
  async function rejected(user,path,body,codes=[403,404]){
    const res=await fetch(new URL(path,origin),{redirect:'error',method:body?'POST':'GET',signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+sessions[user],'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
    await res.arrayBuffer()
    assert.ok(codes.includes(res.status),user+' '+path+' unexpected HTTP '+res.status)
  }

  step='account scopes'
  if(process.argv.includes('--ui-only')){
    for(const u of ['teacher','admin','head','leader','principal'])await login(u)
    return (await import('./food-ui.mjs')).verifyUi(pilot)
  }
  for(const u of ['teacher','admin','root','repairer','other','vendor','leader','principal','otherhead'])await login(u)
  await seed('head')
  await api.login('teacher',passes.get('teacher'))
  const worker=compiledClient(()=>pixel).api
  await worker.login('head',passes.get('head'))
  const board=await api.getFoodBoard()
  const inspector=await call('admin','food')
  assert.ok(board.halls.length>=2 && board.halls.every(h=>!h.roles.length&&!h.workers.length))
  assert.ok(hall(inspector).roles.includes('inspect'))
  assert.ok(hall(inspector).workers.some(w=>w.id===people.head))
  assert.ok(!hall(inspector,2).workers.some(w=>w.id===people.head))
  await call(null,'food',null,401)
  for(const u of ['root','repairer','vendor'])await call(u,'food',null,403)
  console.log('PASS isolated WeChat client, account scopes, separate workers by dining hall')

  step='publication'
  const publish={hallId:1,version:hall(inspector).publicationVersion,bulletin:'今日午餐 · 番茄炒蛋、清炒时蔬、冬瓜汤。欢迎反馈就餐体验。'}
  await call('teacher','food/publish',publish,403)
  await call('admin','food/publish',{...publish,bulletin:'  '},400)
  const publication=await call('admin','food/publish',publish)
  const published=hall(publication)
  assert.ok(published.publishedAt && published.publicationVersion>publish.version)
  await call('admin','food/publish',{...publish,bulletin:'旧版本'},409)
  assert.equal(hall(await api.getFoodBoard()).bulletin,publish.bulletin)
  console.log('PASS same-day bulletin visible on mobile, stale publication blocked')

  step='daily inspection'
  const inspection=abnormal=>({requestId:randomUUID(),hallId:1,kind:'inspection',category:'消毒记录',
    description:abnormal?'隐私标记 · 消毒记录缺少复核栏，请重新核对。':'记录齐全，原始台账留存。',attachmentIds:[],abnormal})
  const before=await stats()
  await call('teacher','food',inspection(true),403)
  await call('admin','food',{...inspection(false),category:'菜品反馈'},400)
  const normalInput=inspection(false), normal=await call('admin','food',normalInput)
  assert.equal(normal.state,'recorded')
  assert.equal((await call('admin','food',normalInput)).id,normal.id)
  await call('admin','food',{...normalInput,abnormal:true},409)
  assert.ok(!await todo('head',normal.id))
  await subscribe('head','todo')
  const issue=await call('admin','food',inspection(true))
  assert.equal(issue.state,'rectify')
  assert.ok(await todo('head',issue.id))
  assert.ok(!await todo('otherhead',issue.id))
  await rejected('teacher',endpoint(issue.id))
  await rejected('otherhead',endpoint(issue.id))
  const redacted=await call('principal',endpoint(issue.id))
  assert.ok(!redacted.description && !JSON.stringify(redacted).includes('隐私标记'))
  const after=await stats()
  assert.equal(after.inspections,before.inspections+2)
  assert.equal(after.issues,before.issues+1)
  assert.equal(after.pending,before.pending+1)
  assert.equal(after.closed,before.closed)
  assert.ok(!JSON.stringify(await api.getFoodBoard()).includes('隐私标记'))
  step='only mock WeChat receives a generic worker notification'
  const sent=await eventually(()=>messages('head',issue.id),items=>items.some(m=>m.kind==='todo'&&m.openable&&m.delivery==='sent'))
  assert.ok(!JSON.stringify(sent).includes('隐私标记'))
  console.log('PASS normal and abnormal self-inspection, automatic dispatch, workbench todo, simulated subscription')

  step='overdue and deduplicated reminders'
  const read=()=>call('admin',endpoint(issue.id))
  const due=await eventually(read,r=>r.overdue&&r.events.some(e=>e.action==='auto'))
  assert.equal(due.version,issue.version)
  assert.equal((await messages('principal',issue.id)).filter(m=>m.openable&&m.kind==='progress').length,1)
  assert.ok((await stats()).overdue>=1)
  const reminded=await act('principal',due,'remind')
  assert.ok(reminded.reminders>=2)
  await act('principal',reminded,'remind',{},409)
  await wait(1200)
  const latest=await read()
  assert.equal(latest.events.filter(e=>e.action==='auto').length,1)
  assert.equal(latest.events.filter(e=>e.action==='remind').length,1)
  assert.equal(latest.dueAt,issue.dueAt)
  console.log('PASS overdue work visible, automatic reminder once, manual supervisor nudge once, original deadline retained')

  step='proof and independent review'
  const fix={note:'补充当班复核签名，已完成台账核验。',attachmentIds:[]}
  await act('head',latest,'fix',fix,400)
  const proof=await worker.uploadAttachment('inspection-proof.png')
  fix.attachmentIds=[proof.id]
  await rejected('otherhead',endpoint(issue.id)+'/actions',{...fix,action:'fix',version:latest.version})
  const review=await worker.foodAction(issue.id,{...fix,action:'fix',version:latest.version})
  assert.equal(review.state,'verify')
  assert.ok(!!review.dueAt && review.dueAt!==latest.dueAt)
  assert.ok(!await todo('head',issue.id)&&await todo('leader',issue.id))
  const pass={note:'已核对原始台账和整改佐证。',reply:'记录已完善。'}
  for(const user of ['head','admin','principal']){
    await rejected(user,endpoint(issue.id)+'/actions',{...pass,action:'pass',version:review.version})
    if(user==='principal')await rejected(user,'attachments/'+proof.id)
  }
  await rejected('other','attachments/'+proof.id)
  const done=await act('leader',review,'pass',pass)
  assert.equal(done.state,'done')
  assert.ok(!done.overdue&&!done.dueAt)
  assert.equal((await stats()).pending,before.pending)
  assert.equal((await stats()).closed,before.closed+1)
  assert.ok(!await todo('leader',done.id))
  assert.ok(!(await messages('principal',issue.id)).some(m=>m.openable))
  assert.ok(!(await messages('head',done.id)).some(m=>m.kind==='todo' && m.openable))
  console.log('PASS mandatory proof, independent acceptance, ended tasks, hidden attachments and closed statistics',done.no)

  step='WeChat feedback and Web routing rules'
  const attachment=await compiledClaimPhoto(api,'site.png',pixel.length)
  const input={hallId:2,kind:'feedback',category:'设备设施',description:'二楼洗手液分配器故障，请检修。',
    requestId:randomUUID(),attachmentIds:[attachment.id]}
  const submitted=await api.createFood(input)
  assert.equal(submitted.state,'triage')
  assert.equal((await api.createFood(input)).id,submitted.id)
  assert.ok(await todo('admin',submitted.id))
  await rejected('other',endpoint(submitted.id))
  await rejected('principal','attachments/'+attachment.id)
  await rejected('other','attachments/'+attachment.id)
  await call('teacher','food',{...input,requestId:randomUUID()},409)
  await call('teacher','repairs',{requestId:randomUUID(),title:'测试附件归属',place:'第二食堂',
    description:input.description,attachmentIds:input.attachmentIds},409)
  await call('teacher','claim-drafts',{requestId:randomUUID(),category:'procurement',title:'',description:'',
    amountCents:0,attachmentIds:input.attachmentIds,materialCodes:['']},409)
  const dispatch={note:'已现场确认，请更换分配器。',hours:12,workerId:people.otherhead}
  await act('admin',submitted,'assign',{...dispatch,workerId:people.head},403)
  await act('admin',submitted,'assign',{...dispatch,hours:169},400)
  const assigned=await act('admin',submitted,'assign',dispatch)
  assert.equal(assigned.state,'rectify')
  await act('admin',submitted,'assign',dispatch,409)
  assert.ok(await todo('otherhead',submitted.id))
  assert.ok(!await todo('head',submitted.id))
  const otherWorker=compiledClient(()=>pixel).api
  await otherWorker.login('otherhead',passes.get('otherhead'))
  const next=await act('otherhead',assigned,'fix',{note:'已换新并完成测试。',attachmentIds:[(await otherWorker.uploadAttachment('fixed.png')).id]})
  const reply='分配器已更换，感谢反馈。'
  await act('leader',next,'pass',{note:'已核实',reply:''},400)
  await act('leader',next,'pass',{note:'内部验收记录已核实。',reply})
  const result=await api.getFood(submitted.id)
  assert.equal(result.state,'done')
  assert.equal(result.reply,reply)
  assert.ok(!JSON.stringify(result).includes('内部验收记录'))
  assert.ok((await messages('teacher',result.id)).some(m=>m.kind==='progress'&&m.openable))
  console.log('PASS compiled miniapp feedback and progress, cross-hall dispatch blocked, stale submission blocked, private notes withheld',submitted.no)

  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    step='OpenAPI'
    validate([
      ['food',null,inspector],['food',normalInput,normal],['food',input,submitted],['food/publish',publish,publication],
      ['food/{id}/actions',{version:submitted.version,action:'assign',...dispatch},assigned],
      ['food/{id}/actions',{version:latest.version,action:'fix',...fix},review],
      ['food/{id}/actions',{version:review.version,action:'pass',...pass},done],
      ['food/{id}',null,result],['workbench',null,await call('teacher','workbench')],
    ])
  }
  if(process.argv.includes('--ui')){
    step='Web and H5 UI'
    await (await import('./food-ui.mjs')).verifyUi(pilot)
  }
}
runWechatPilot({verify}).catch(error=>{
  console.error('Food step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('food-')).slice(0,3))
  process.exitCode=1
})
