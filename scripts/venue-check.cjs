// Synthetic local pilot. No direct SQL or application clock changes.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,resultsDir}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const dir=resultsDir+'venues',marker=dir+'/race.json'
const data=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):{}
const save=patch=>{Object.assign(data,patch);fs.writeFileSync(marker,JSON.stringify(data,null,2))}
const slot=(a,b,n=15)=>({venueId:data.id,start:data.day+'T'+a,end:data.day+'T'+b,people:n})
const body=(key,s)=>({...s,purpose:'教研资料展示 · 联调',requestId:data.key+'-'+key})
const get=(id,user='admin')=>request(user,'bookings/'+id)
const check=(s,u='admin')=>request(u,'bookings/check',s)
const act=(r,u,action,extra={},status=200)=>request(u,'bookings/'+r.id+'/actions',
  {version:r.version,action,note:'',...extra},status)
const day=(s,n)=>new Date(Date.parse(s.slice(0,10)+'T00:00Z')+n*86400000).toISOString().slice(0,10)
const hours=(start,end)=>({days:[1,2,3,4,5,6,7],start,end})
const cases=[]
async function provision(){
  if(!data.key)save({key:randomUUID(),day:day((await request('admin','venues')).now,8)})
  const form={name:'综合楼多功能厅',location:'综合楼一层东侧',capacity:80,note:'配有投影、音响和移动白板。',
    enabled:true,hours:[hours('00:00','24:00')]}
  const create={...form,requestId:data.key}
  const v=await request('admin','venues',create)
  save({id:v.id})
  cases.push(['VenueCreate',create],['Venue',v])
  const edit=(version,patch,status=200)=>request('admin','venues/'+v.id,{...form,version,...patch},status)
  await request('teacher','venues',create,403)
  await request('admin','venues',{...create,capacity:90},409)
  await request('admin','venues',{...create,requestId:randomUUID()},409)
  await request('vendor','venues',null,403)
  await request('repairer','bookings',null,403)
  await edit(v.version,{hours:[hours('07:00','10:00'),hours('09:59','12:00')]},400)
  const cross={...slot('23:30','01:00'),end:day(data.day,1)+'T01:00'}
  if(v.version===1){
    assert.ok((await check(cross)).available)
    const crossBooking=await request('other','bookings',body('cross',cross))
    const c=await act(crossBooking,'admin','approve')
    const am=await request('teacher','venues/'+v.id+'/availability?date='+day(data.day,1))
    assert.deepEqual(am.busy,[{start:'00:00',end:'01:00'}])
    assert.deepEqual(am.free,[{start:'01:00',end:'24:00'}])
    cases.push(['Availability',am])
    await act(c,'other','cancel')
    await edit(1,{enabled:false})
  }
  if(v.version<=2){
    assert.ok(!(await request('teacher','venues')).venues.some(x=>x.id===v.id))
    await request('teacher','venues/'+v.id+'/availability?date='+data.day,null,403)
    await edit(1,{},409)
    const schedule=[hours('08:00','12:00'),hours('13:00','22:00')]
    cases.push(['VenueEdit',{...form,hours:schedule,version:2}])
    await edit(2,{hours:schedule})
  }
  for(const s of [cross,slot('11:59','13:01'),slot('09:00','10:00',81)]){
    assert.ok(!(await check(s)).available)
    await request('other','bookings',body(randomUUID().slice(0,12),s),409)
  }
  await request('other','bookings/check',slot('09:00','09:00'),400)
  await request('other','bookings/check',{...slot('09:00','10:00'),end:'invalid'},400)
  console.log('PASS creation, hours, overnight split, free intervals, disabled venues, capacity, optimistic edit and permission checks')
}
async function concurrent(){
  const period=slot('14:00','15:30')
  const input=body('first',period)
  const first=await request('teacher','bookings',input)
  const other=await request('other','bookings',body('second',period))
  save({first:first.id,other:other.id})
  assert.equal((await request('teacher','bookings',input)).id,first.id)
  await request('teacher','bookings',{...input,purpose:'重复'},409)
  await request('finance','bookings/'+first.id,null,403)
  if(!data.winner && first.state==='pending' && other.state==='pending'){
    await request('teacher','bookings',body('duplicate',period),409)
    await act(first,'teacher','approve',{},403)
    await act(first,'admin','return',{},400)
    assert.equal((await check(period)).pending,2)
    await request('root','bookings')
    const attempts=await Promise.allSettled([act(first,'admin','approve'),act(other,'root','approve')])
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1)
    assert.match(attempts.find(x=>x.status==='rejected').reason.message,/got 409/)
  }
  const rows=await Promise.all([get(data.first),get(data.other)])
  if(!data.winner)save({winner:rows.find(x=>x.state==='approved').id})
  const win=rows.find(x=>x.id===data.winner),lose=rows.find(x=>x.id!==win.id)
  const owner=r=>r.id===first.id?'teacher':'other'
  if(win.state==='approved'){
    assert.ok(!(await check(slot('14:05','15:20'))).available)
    assert.ok((await check(slot('13:00','14:00'))).available)
    assert.ok((await check(slot('15:30','16:30'))).available)
    const v=(await request('admin','venues')).venues.find(x=>x.id===data.id)
    const {id,...form}=v
    for(const patch of [{capacity:10},{enabled:false},{name:'更名'},{hours:[hours('08:00','12:00')]}]){
      await request('admin','venues/'+id,{...form,...patch},409)
    }
    const d=await request('finance','venues/'+id+'/availability?date='+data.day)
    assert.deepEqual(d.busy,[{start:'14:00',end:'15:30'}])
    assert.equal(JSON.stringify(d).includes(win.applicant),false)
    const checkResult=await check(period)
    cases.push(['SlotCheck',checkResult],['BookingCreate',input],['Booking',win],['SlotInput',period])
  }
  let r=lose
  if(r.state==='pending'&&r.version===1) {
    await act(r,'admin','approve',{},409)
    r=await act(r,'admin','return',{note:'场馆已占用，请改至相邻时段'})
    await act(lose,'admin','approve',{},409)
  }
  if(r.state==='returned'){
    assert.ok((await request(owner(r),'workbench')).bookings.some(x=>x.id===r.id && x.todo))
    r=await act(r,owner(r),'resubmit',{...slot('15:30','16:30'),purpose:'相邻时段交流'})
  }
  if(r.state==='pending')r=await act(r,'admin','approve')
  if(r.state==='approved')r=await act(r,owner(r),'cancel')
  assert.deepEqual(r.events.map(e=>e.action),['create','return','resubmit','approve','cancel'])
  if(win.state==='approved')await act(win,owner(win),'cancel')
  assert.ok((await check(period)).available)
  console.log('PASS two real concurrent approvals, one 200 and one 409, return/resubmit, adjacent time and cancellation')
}
async function meetings(){
  const invitee=(await request('otherleader','auth/me')).id
  const period=slot('14:00','15:30')
  const schedule={venueId:data.id,title:'校本课程研讨 · 场地联调',note:'教研交流',place:'综合楼多功能厅',
    start:period.start,end:period.end,opens:data.day+'T13:45',closes:data.day+'T14:20',
    unitIds:[],userIds:[invitee],recipientIds:[invitee],requestId:data.key+'-meeting'}
  const book=await request('head','bookings',body('rebook',period))
  const m=await request('root','meetings',schedule)
  save({meeting:m.id,linked:m.bookingId||data.linked,rebook:book.id})
  if(m.bookingId){
    assert.ok(m.place.includes('综合楼'))
    const attached=await get(m.bookingId)
    assert.equal(attached.meetingId,m.id)
    assert.ok(attached.direct)
    await act(book,'admin','approve',{},409)
    await request('admin','meetings',{...schedule,requestId:randomUUID()},409)
    await request('admin','meetings',{...schedule,bookingId:book.id},400)
    await act(attached,'admin','cancel',{},400)
    await act(attached,'root','cancel',{note:'改为线上',replacementPlace:'线上教研室'})
    assert.equal((await request('otherleader','meetings/'+m.id)).place,'线上教研室')
    assert.equal((await request('root','meetings/'+m.id+'/attendance')).bookingId,null)
    assert.ok((await check(period)).available)
    console.log('PASS meeting reserves the same slot atomically, conflict rolls back, relocation releases the venue')
  }
  let r=await get(book.id)
  if(r.state==='pending')r=await act(r,'admin','approve')
  if(r.state==='approved')await act(r,'head','cancel')
}
// Opt-in local probe of clock-driven transitions without manipulating the database or system clock.
async function expiry(){
  const catalog=await request('admin','venues')
  const now=catalog.now
  const at=n=>new Date(Date.parse(now+'Z')+n*60000).toISOString().slice(0,16)
  if(!data.deadline){
    const s={venueId:data.id,start:at(1),end:at(2),people:2}
    const open=await check(s)
    assert.ok(open.available,'Run this probe when the local pilot venue has two free minutes')
    const one=await request('finance','bookings',body('clock-a',s))
    const two=await request('principal','bookings',body('clock-b',s))
    const attempts=await Promise.allSettled([act(one,'admin','approve'),act(two,'root','approve')])
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1)
    assert.match(attempts.find(x=>x.status==='rejected').reason.message,/got 409/)
    save({deadline:{end:s.end,ids:[one.id,two.id]}})
  }
  const {end,ids}=data.deadline
  const delay=Date.parse(end+'Z')-Date.parse(now+'Z')
  if(delay>0) {
    assert.ok(delay<=120000)
    await new Promise(resolve=>setTimeout(resolve,delay+1500))
  }
  const results=await Promise.all(ids.map(id=>get(id)))
  assert.deepEqual(results.map(r=>r.state).sort(),['completed','expired'])
  const stale=results.find(r=>r.state==='expired')
  await act(stale,'admin','approve',{},409)
  assert.ok(!(await request('root','workbench')).bookings.some(r=>ids.includes(r.id)))
  assert.ok(results.every(r=>r.actions.length===0 && !r.todo))
  console.log('PASS real clock, single winner, approved slot completed, pending expired, late approval blocked')
}
async function verify(){
  const history=await request('admin','bookings')
  const catalog=await request('teacher','venues')
  assert.ok(catalog.venues.some(x=>x.id===data.id))
  for(const id of [data.first,data.other,data.rebook,data.linked])assert.equal((await get(id)).state,'cancelled')
  const m=await request('root','meetings/'+data.meeting+'/attendance')
  assert.equal(m.place,'线上教研室')
  assert.equal(m.bookingId,null)
  const desk=await request('teacher','workbench')
  cases.push(['HostedDetail',m],['BookingRows',history],['Booking',await get(data.linked)],['VenueCatalog',catalog],['Workbench',desk])
  const code=`import json,sys
from jsonschema import Draft202012Validator
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,obj in json.load(sys.stdin.buffer):
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(obj):
        sys.exit(f'{name} {e.json_path} {e.validator}')
print('PASS persisted bookings, attendance link and OpenAPI')`
  require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify(cases),stdio:['pipe','inherit','inherit']})
}
async function main(){
  assert.equal((await request(null,'status')).mode,'local')
  fs.mkdirSync(dir,{recursive:true})
  if(process.argv[2]==='run'&&!data.done){
    await provision()
    await concurrent()
    await meetings()
    save({done:true})
  }
  assert.ok(data.done,'First run the local synthetic scenario')
  if(process.argv[2]==='expiry')await expiry()
  await verify()
}
main().catch(e=>{console.error(e.message,e.stack?.split('\n').filter(x=>x.includes('venue-check')).slice(0,3));process.exitCode=1}).finally(signOut)
