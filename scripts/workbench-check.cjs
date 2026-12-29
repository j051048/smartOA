// Isolated local pilot checks. Only the temporary calendar record created here is cancelled.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {request,signOut}=require('./pilot-client.cjs')
const work=user=>request(user,'workbench')
const list=(user,date)=>request(user,'schedules?from='+date+'&to='+date)
const teacher='teacher'
const accounts=[teacher,'other','head','finance','leader','principal','root','admin']

// Keep a private, synthetic task open while the same worker pool serves all eight identities.
async function concurrentScope(taskId) {
  const latencies=[]
  for (let round=0;round<12;round++) {
    await Promise.all(accounts.map(async(user,index)=>{
      const identity=(index+round)%3===0
      const start=performance.now()
      const result=await request(user,identity?'auth/me':'workbench')
      latencies.push(performance.now()-start)
      if(identity)assert.equal(result.username,user)
      else assert.equal(result.tasks.filter(t=>t.id===taskId).length,user===teacher?1:0,'private task scope '+user)
    }))
  }
  latencies.sort((a,b)=>a-b)
  const p95=latencies[Math.ceil(latencies.length*0.95)-1].toFixed(1)
  console.log('PASS concurrent identity and private tasks, 8 sessions,',latencies.length,'reads, p95',p95,'ms')
}
async function verify() {
  assert.equal((await request(null,'status')).mode,'local')
  const base=await work(teacher)
  for(const u of accounts) {
    const desk=await work(u)
    for(const scope of ['mine','pending']) {
      const allowed=scope==='mine'?[teacher,'other'].includes(u):['finance','head','leader','principal'].includes(u)
      const claims=allowed?await request(u,'claims?scope='+scope):[]
      assert.deepEqual(desk[scope].map(c=>c.id),claims.map(c=>c.id))
      for(const [i,c] of desk[scope].entries()) {
        assert.equal(c.canDecide,claims[i].canDecide);assert.equal(c.canResubmit,claims[i].canResubmit)
        assert.equal(c.state,claims[i].state)
        assert.ok(!['budget','attachments','records','description'].some(k=>k in c))
      }
    }
    assert.equal(desk.todayCount,(await list(u,desk.today)).length)
    assert.ok(desk.tasks.every(s=>s.state==='open' && s.inTodo))
  }
  console.log('PASS workbench scope, latest revisions, pending, privacy, eight pilot accounts')
  const input={date:base.today,title:'工作台联调 · 核对教学物资',start:'09:00',end:'09:35',place:'实验楼',note:'合成测试，仅本机',inTodo:true}
  const data={...input,requestId:randomUUID()}
  for(const bad of [{date:'2026-02-29'},{end:'09:00'},{ownerId:1},{inTodo:1},{title:''}])
    await request(teacher,'schedules',{...data,...bad},400)
  await request(teacher,'schedules?from=2026-01-01&to=2026-03-04',null,400)
  const [s,other]=await Promise.all([request(teacher,'schedules',data),request(teacher,'schedules',data)])
  const path='schedules/'+s.id
  const change=(state,version,expected)=>request(teacher,path+'/state',{state,version},expected)
  try {
    assert.equal(s.id,other.id);assert.equal(s.start,input.start);assert.equal(s.date,input.date)
    assert.equal((await work(teacher)).todayCount,base.todayCount+1)
    assert.equal((await work(teacher)).tasks.filter(t=>t.id===s.id).length,1)
    if(process.env.CAMPUS_RELEASE_QA==='1')await concurrentScope(s.id)
    if(process.env.CAMPUS_SCHEMA_CHECK==='1') {
      const cases=[['ScheduleCreate',data],['Schedule',s],['Workbench',await work(teacher)],['Schedules',await list(teacher,s.date)],
        ['ScheduleEdit',{...input,version:s.version}],['ScheduleChange',{state:'done',version:s.version}],
        ['ScheduleResult',{ok:true}],['Workbench',await work('root')]]
      const validate=`
import json,sys
from jsonschema import Draft202012Validator
with open('contracts/campus-api.openapi.json', encoding='utf-8') as f:
    components=json.load(f)['components']
cases=json.load(sys.stdin.buffer)
for name,body in cases:
    schema={'components':components, '$ref':'#/components/schemas/'+name}
    for e in Draft202012Validator(schema).iter_errors(body):
        sys.exit(f'OpenAPI mismatch {name} {e.json_path} {e.validator}')
print(f'PASS {len(cases)} OpenAPI payloads')
`
      require('node:child_process').execFileSync('python',['-B','-c',validate],{input:JSON.stringify(cases),stdio:['pipe','inherit','inherit']})
    }
    await request(teacher,'schedules',{...data,title:'另一日程'},409)
    for(const u of ['other','root','admin','finance']) {
      assert.ok(!(await list(u,s.date)).some(x=>x.id===s.id))
      assert.ok(!(await work(u)).tasks.some(x=>x.id===s.id))
      await request(u,path,{...input,version:s.version},403)
      await request(u,path+'/state',{version:s.version,state:'cancelled'},403)
    }
    const v=await request(teacher,path,{...input,end:'09:45',version:s.version})
    assert.equal(v.end,'09:45')
    await request(teacher,path,{...input,version:s.version},409)
    await change('done',s.version,409)
    const done=await change('done',v.version)
    assert.ok(!(await work(teacher)).tasks.some(t=>t.id===s.id))
    assert.equal((await list(teacher,s.date)).find(x=>x.id===s.id).state,'done')
    const open=await change('open',done.version)
    await request(teacher,path,{...input,inTodo:false,version:open.version})
    assert.ok(!(await work(teacher)).tasks.some(t=>t.id===s.id))
  } finally {
    const row=(await list(teacher,s.date)).find(x=>x.id===s.id)
    if(row) await change('cancelled',row.version)
  }
  await request(teacher,'schedules',data,409)
  assert.equal((await work(teacher)).todayCount,base.todayCount)
  console.log('PASS calendar idempotency, concurrent creates, owner isolation, validation, stale edit, done/open, cancellation')
}
verify().catch(e=>{console.error(e);process.exitCode=1}).finally(signOut)
