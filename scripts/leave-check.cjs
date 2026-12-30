// Local sample workflow. "run" creates one historical absence and one withdrawn test.
// "verify" only reads the stored example. The private overlapping schedule is always cancelled.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,resultsDir}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const dir=resultsDir+'leaves',saveFile=dir+'/check.json',mode=process.argv[2]||'verify'
const data=fs.existsSync(saveFile)?JSON.parse(fs.readFileSync(saveFile)):{}
const save=patch=>{Object.assign(data,patch);fs.writeFileSync(saveFile,JSON.stringify(data,null,2))}
const owner='other',head='otherhead'
const get=(user,id,status)=>request(user,'leaves/'+id,null,status)
const act=(user,l,action,extra={},status)=>request(user,'leaves/'+l.id+'/actions',{version:l.version,action,...extra},status)
const calendar=user=>request(user,'schedules?from='+data.from+'&to='+data.to)
const mine=async user=>(await calendar(user)).filter(s=>s.leaveId===data.id)
const post=(body,status)=>request(owner,'leaves',body,status)
const probe=(body,status)=>request(owner,'leaves/check',body,status)
const cases=[]
const day=(date,delta)=>new Date(Date.parse(date+'T00:00Z')+86400000*delta).toISOString().slice(0,10)
async function check() {
  const original=await get(owner,data.id)
  assert.equal(original.state,'closed')
  assert.equal(original.actualEnd,data.from+'T18:00')
  assert.equal(original.revision,2)
  assert.equal(original.events[0].note,data.input.reason)
  assert.equal(original.events[0].kind,'其他')
  assert.equal(original.kind,'事假')
  assert.deepEqual(original.events.map(e=>e.action),['create','return','resubmit','approve','report','sendBack','report','confirm'])
  assert.equal(original.events[5].actualEnd,data.to+'T08:00')
  const slots=await mine(owner)
  assert.deepEqual(slots.map(s=>[s.date,s.start,s.end,s.state]),[[data.from,'14:00','18:00','done']])
  assert.ok(!slots[0].note && !slots[0].inTodo && slots[0].id<0)
  assert.equal((await mine(head)).length,0)
  assert.equal((await mine('teacher')).length,0)
  const desk=await request(owner,'workbench')
  const record=desk.leaves.find(x=>x.id===data.id)
  assert.ok(record.mine && !record.todo && !('reason' in record))
  assert.ok(!(await request(head,'workbench')).leaves.some(x=>x.id===data.id))
  assert.equal((await get(head,data.id)).no,original.no)
  const overlap=await probe({start:data.from+'T17:59',end:data.to+'T08:00'})
  assert.equal(overlap.conflicts[0].end,original.actualEnd)
  const clear=await probe({start:original.actualEnd,end:data.input.end})
  assert.equal(clear.conflicts.length,0)
  cases.push(['Leave',original],['LeaveRows',await request(owner,'leaves')],['LeaveCheck',overlap],
    ['Workbench',desk],['Schedules',slots],['LeaveCreate',data.input])
  if(process.env.CAMPUS_SCHEMA_CHECK==='1') {
    const code=`import sys,json
from jsonschema import Draft202012Validator
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,body in json.load(sys.stdin.buffer):
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(body):
        sys.exit(f'{name} {e.json_path} {e.validator}')
print('PASS OpenAPI leave, check, list, calendar, workbench')`
    require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify(cases),stdio:['pipe','inherit','inherit']})
  }
  console.log('PASS time boundaries, version history, early return, privacy and workbench',original.no)
}
async function run() {
  await request(owner,'auth/me')
  if(!data.input) {
    const today=(await request(owner,'workbench')).today
    let from=day(today,-7),to=day(from,1)
    const input={requestId:randomUUID(),kind:'其他',start:from+'T13:00',end:to+'T11:00',reason:'本机试点 · 办理个人事务，已交接值班。',acknowledge:true}
    const available=await probe({start:input.start,end:input.end})
    assert.equal(available.conflicts.length+available.schedules.length,0,'Sample interval already in use')
    save({from,to,input,adjacent:randomUUID()})
  }
  const {from,to,input}=data
  const period={start:input.start,end:input.end}
  const appointment={date:from,title:'本人日程 · 值班交接',start:'15:00',end:'15:45',note:'联调专用',place:'办公室',inTodo:false}
  let temp
  try {
    for(const user of ['admin','root','finance','vendor','repairer']) {
      await request(user,'leaves',null,403)
      await request(user,'leaves/check',period,403)
      await request(user,'leaves',input,403)
    }
    for(const user of ['leader','principal']) {
      assert.ok(Array.isArray(await request(user,'leaves')))
      await request(user,'leaves/check',period,403)
      await request(user,'leaves',input,403)
    }
    if(!data.id) {
      temp=await request(owner,'schedules',{...appointment,requestId:randomUUID()})
      const result=await probe(period)
      assert.equal(result.minutes,1320)
      assert.equal(result.schedules[0].id,temp.id)
      cases.push(['LeaveCheck',result])
      await post({...input,acknowledge:false},409)
      for(const invalid of [{start:input.end},{kind:'未知'},{reason:''},{end:'2025-02-29T10:30'},{ownerId:2},{acknowledge:1}])
        await post({...input,...invalid},400)
      // Same key double tap and different key concurrent application must never reserve the interval twice.
      const raced=await Promise.allSettled([post(input),post(input),post({...input,requestId:randomUUID()})])
      const winners=raced.filter(r=>r.status==='fulfilled').map(r=>r.value.id)
      assert.ok(winners.length===1 || winners.length===2)
      assert.equal(new Set(winners).size,1)
      for(const x of raced.filter(x=>x.status==='rejected'))assert.match(x.reason.message,/got 409/)
      const r=await get(owner,winners[0])
      assert.equal(r.reason,input.reason)
      save({id:r.id})
      assert.equal(r.version,1)
      assert.equal((await request(owner,'leaves')).filter(x=>x.id===r.id).length,1)
      assert.ok((await request(head,'workbench')).leaves.some(x=>x.todo && x.id===r.id))
      assert.ok(!JSON.stringify(await get(head,r.id)).includes(appointment.title))
      assert.equal((await mine(owner)).length,0)
      await post({...input,requestId:randomUUID()},409)
      assert.equal((await probe({start:to+'T11:00',end:to+'T12:00'})).conflicts.length,0)
      await act(owner,r,'approve',{},403)
      await act(head,r,'return',{},400)
      for(const user of ['teacher','head','admin','root','finance','vendor']) {
        await get(user,r.id,403)
        await act(user,r,'approve',{},403)
      }
      await probe({...period,id:r.id},409)
      console.log('PASS concurrent requests, active overlap, personal schedule warning and department isolation')
    }
    let r=await get(owner,data.id)
    assert.equal(r.events[0].note,input.reason)
    if(r.state==='pending' && r.revision===1)r=await act(head,r,'return',{note:'请补充假别并确认交接时间'})
    if(r.state==='returned') {
      assert.ok((await get(owner,r.id)).todo)
      assert.equal((await probe(period)).conflicts.length,0)
      const next={...period,start:from+'T14:00',reason:'本机试点 · 事假，14 时前完成交接。',kind:'事假',acknowledge:true}
      r=await act(owner,r,'resubmit',next)
      await act(head,{...r,version:1},'approve',{},409)
    }
    if(r.state==='pending') {
      r=await act(head,r,'approve',{note:'同意本次请假。'})
      assert.equal(r.state,'approved')
      const parts=await mine(owner)
      assert.deepEqual(parts.map(s=>[s.start,s.end]),[['14:00','24:00'],['00:00','11:00']])
      cases.push(['Schedules',await calendar(owner)])
      await request(owner,'schedules/'+parts[0].id+'/state',{state:'cancelled',version:parts[0].version},400)
      assert.ok((await get(owner,r.id)).todo)
      await act(owner,r,'report',{actualEnd:r.start},400)
      await act(owner,r,'report',{actualEnd:'2099-12-30T12:00'},400)
      await act(head,r,'report',{actualEnd:to+'T08:00'},403)
    }
    if(r.version===4)r=await act(owner,r,'report',{actualEnd:to+'T08:00',note:'第一次填报'})
    if(r.version===5) {
      await act(owner,r,'confirm',{},403)
      await act(head,r,'sendBack',{note:' '},400)
      r=await act(head,r,'sendBack',{note:'请按实际返岗时间核对'})
      assert.equal((await get(owner,r.id)).actualEnd,null)
    }
    if(r.version===6)r=await act(owner,r,'report',{actualEnd:from+'T18:00',note:'已提前返岗，补正记录'})
    if(r.state==='closing') {
      assert.equal((await mine(owner)).length,2)
      await post({...input,requestId:randomUUID(),start:from+'T18:00'},409)
      r=await act(head,r,'confirm')
      await act(head,{...r,version:r.version-1},'confirm',{},409)
    }
    const adjacent=await post({...input,requestId:data.adjacent,start:r.actualEnd})
    const withdrawn=adjacent.state==='withdrawn'?adjacent:await act(owner,adjacent,'withdraw')
    assert.equal(withdrawn.state,'withdrawn')
    assert.ok(!withdrawn.actions.length)
    assert.equal((await calendar(owner)).filter(x=>x.leaveId===withdrawn.id).length,0)
    save({done:true})
    console.log('PASS rejection, resubmit, stale action, calendar protection, return correction, release and withdrawal')
  } finally {
    if(temp) await request(owner,'schedules/'+temp.id+'/state',{version:temp.version,state:'cancelled'})
  }
}
async function main() {
  assert.ok(['run','verify'].includes(mode))
  assert.equal((await request(null,'status')).mode,'local')
  fs.mkdirSync(dir,{recursive:true})
  if(mode==='run'&&!data.done)await run()
  await check()
}
main().catch(e=>{console.error(e.message,e.stack?.split('\n').filter(s=>s.includes('leave-check')).slice(0,3));process.exitCode=1}).finally(signOut)
