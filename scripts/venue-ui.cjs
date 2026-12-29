// Pilot fixture. run writes synthetic data only to loopback. verify checks the saved rows.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,localUsers}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/venues',marker=out+'/ui.json',mode=process.argv[2]||'verify'
const users=localUsers(),errors=[],data=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):{}
let b,p,api,step='launch'
const save=values=>{Object.assign(data,values);fs.writeFileSync(marker,JSON.stringify(data,null,2))}
const row=id=>'[data-booking-id="'+id+'"]'
async function login(user,h5=false) {
  if(p)await p.close()
  const base='http://127.0.0.1:'+(h5?'5174':'5173')+'/'
  p=await b.newPage(h5?{viewport:{width:408,height:920},deviceScaleFactor:1.5,isMobile:true,hasTouch:true}:{viewport:{width:1490,height:1024}})
  p.setDefaultTimeout(10500)
  p.on('pageerror',e=>errors.push(e.message.slice(0,110)))
  p.on('response',r=>{if(r.status()>=400 && r.url().includes('/api/'))errors.push(r.status()+' '+r.url().split('/api/v1/')[1])})
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base)
  if(h5) {
    await p.locator('input').first().fill(user);await p.locator('input').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('#desk-venues')
  } else {
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
    await p.waitForSelector('#nav-venues')
  }
}
async function photo(name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4600})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}


const slot=(start,end)=>({venueId:data.venue,start:data.day+'T'+start,end:data.day+'T'+end,people:18})
const get=(id,u='admin')=>request(u,'bookings/'+id)
const cases=[]
async function post(endpoint,trigger){
  assert.equal(mode,'run')
  const reply=p.waitForResponse(r=>r.url().endsWith('/api/v1/'+endpoint)&&r.request().method()==='POST')
  await trigger()
  const response=await reply
  assert.equal(response.status(),200)
  return [await response.json(),response.request().postDataJSON()]
}
async function manage(){
  step='Web manage venue'
  await login('admin')
  await p.click('#nav-venues')
  await p.click('#venue-manage')
  await p.click('#venue-create')
  await p.fill('#venue-name','行政楼 302')
  await p.fill('#venue-location','行政楼三层 · 东侧会议室')
  await p.fill('#venue-capacity','36')
  await p.fill('#venue-note','支持无线投屏和视频会议。离场请关闭设备。')
  await p.fill('#venue-hours-end-0','20:30')
  await photo('edit')
  const [v,form]=await post('venues',()=>p.click('#venue-save'))
  save({venue:v.id})
  assert.equal(v.hours[0].end,'20:30')
  cases.push(['Venue',v],['VenueCreate',form])
  console.log('PASS Web create venue with opening hours',v.name)
}
async function openMobile(){
  await login('teacher',true)
  await p.tap('#desk-venues')
  await p.waitForSelector('[data-book-venue="'+data.venue+'"]')
}
async function openItem(id){
  await openMobile()
  await p.tap('#booking-list')
  await p.tap('.ticket'+row(id))
  await p.waitForSelector('#booking-no')
}
async function form(start,end){
  await p.tap('[data-book-venue="'+data.venue+'"]')
  await p.fill('#booking-start',data.day+'T'+start)
  await p.fill('#booking-end',data.day+'T'+end)
  await p.fill('#booking-count input','18')
  await p.tap('#booking-check')
  await p.waitForSelector('#booking-result')
}
async function apply(){
  step='H5 availability and booking'
  await openMobile()
  await photo('mobile')
  await form('14:00','15:30')
  await p.fill('#booking-purpose textarea','教研组集体备课与教学案例交流')
  await p.locator('#booking-purpose textarea').blur()
  await photo('form')
  await p.tap('#booking-submit')
  const [r,input]=await post('bookings',()=>p.tap('.uni-modal__btn_primary'))
  save({main:r.id,no:r.no})
  assert.equal(r.state,'pending')
  assert.equal(r.people,18)
  await p.waitForSelector('#booking-no')
  await photo('pending')
  cases.push(['BookingCreate',input],['Booking',r])
  assert.ok((await api.getWorkbench()).bookings.some(x=>x.id===r.id&&x.mine))
  assert.equal((await api.getBooking(r.id)).state,'pending')
  console.log('PASS H5 seat/time check, submit, compiled WeChat application status',r.no)
}
async function approve(id,photoName){
  step='Web approval '+id
  assert.ok((await request('admin','workbench')).bookings.some(x=>x.id===id&&x.todo))
  await login('admin')
  const task='[data-row="booking-'+id+'"]'
  if(await p.locator(task).count()===0)await p.waitForTimeout(650)
  if(await p.locator(task).count()){
    if(photoName)await photo('desk')
    await p.click(task)
  }else{
    await p.click('#nav-venues')
    await p.click(row(id))
  }
  await p.waitForSelector('#booking-approve')
  await p.fill('#booking-note','人数和时段已核对，同意使用。')
  if(photoName)await photo('approval')
  await p.click('#booking-approve')
  const [approved,action]=await post('bookings/'+id+'/actions',()=>p.getByRole('button',{name:'确认批准',exact:true}).click())
  assert.equal(approved.state,'approved')
  assert.ok(!(await request('admin','workbench')).bookings.some(x=>x.id===id))
  assert.equal((await api.getBooking(id)).state,'approved')
  cases.push(['BookingAction',action],['Booking',approved])
  if(photoName)await photo('approved')
  console.log('PASS Web approval and workbench removal',approved.no)
}
async function link(){
  step='Web link meeting to approved booking'
  const teacher=(await request('teacher','auth/me')).id
  await login('admin')
  await p.click('#nav-meetings')
  await p.click('#meeting-create')
  await p.fill('#meeting-title','教研组集体备课交流会')
  await p.selectOption('#meeting-mode','booking')
  await p.selectOption('#meeting-booking',String(data.main))
  assert.equal(await p.inputValue('#meeting-start'),data.day+'T14:00')
  assert.equal(await p.inputValue('#meeting-end'),data.day+'T15:30')
  await p.fill('#meeting-note','请携带本周备课教案。（本机联调示例）')
  await p.check('[data-meeting-user="'+teacher+'"]')
  await p.click('#meeting-preview')
  await p.waitForSelector('#meeting-publish')
  await photo('meeting-preview')
  const [m,input]=await post('meetings',()=>p.click('#meeting-publish'))
  save({meeting:m.id,meetingNo:m.no,meetingInput:input})
  assert.equal(m.bookingId,data.main)
  assert.ok(m.place.includes('行政楼 302'))
  cases.push(['MeetingCreate',input],['HostedDetail',m])
  const retry=await request('admin','meetings',input)
  assert.equal(retry.id,m.id)
  await request('admin','meetings',{...input,requestId:randomUUID()},409)
  await p.waitForSelector('#meeting-linked-booking')
  await photo('meeting')
  await p.click('#meeting-linked-booking')
  await p.waitForSelector('#booking-no')
  assert.ok((await p.textContent('#booking-no')).includes(data.no))
  console.log('PASS Web association, attendee location, meeting to booking navigation',m.no)
}
async function cancellation(){
  step='compiled WeChat booking'
  const s=slot('15:30','16:30')
  if(!data.second){
    const query=await api.checkAvailability(s)
    assert.ok(query.available)
    const input={...s,requestId:randomUUID(),purpose:'集体备课成果展示 · 取消联调'}
    const b=await api.createBooking(input)
    save({second:b.id,secondNo:b.no})
    assert.equal((await api.createBooking(input)).id,b.id)
    console.log('PASS compiled WeChat adjacent booking, submission retry',b.no)
  }
  if((await get(data.second)).state==='pending')await approve(data.second,false)
  if((await get(data.second)).state==='approved'){
    assert.ok(!(await api.checkAvailability(s)).available)
    step='H5 cancel and release'
    await openItem(data.second)
    await p.tap('#booking-cancel')
    await p.fill('#booking-note textarea','活动时间调整，释放给其他教研组使用。')
    await p.tap('#booking-commit')
    const [r]=await post('bookings/'+data.second+'/actions',()=>p.tap('.uni-modal__btn_primary'))
    assert.equal(r.state,'cancelled')
    await photo('cancel')
  }
  assert.ok((await api.checkAvailability(s)).available)
  console.log('PASS mobile cancellation releases the approved period')
}
async function verify(){
  step='linked booking, privacy and availability'
  const mine=await api.getBooking(data.main)
  const catalog=await api.listVenues()
  const meeting=await api.getMeeting(data.meeting)
  const day=await api.getAvailability(data.venue,data.day)
  const free=await api.checkAvailability(slot('15:30','16:30'))
  const clash=await api.checkAvailability(slot('14:05','15:20'))
  const history=await api.listBookings()
  const host=await request('admin','meetings/'+data.meeting+'/attendance')
  assert.equal(mine.meetingId,data.meeting)
  assert.equal(host.bookingId,data.main)
  assert.equal(mine.meetingNo,meeting.no)
  assert.ok(meeting.place.includes(mine.venueName))
  assert.deepEqual(Array.from(mine.events,e=>e.action),['create','approve','link'])
  assert.ok(!mine.actions.includes('cancel'))
  assert.equal(history.find(r=>r.id===data.second).state,'cancelled')
  assert.equal(day.busy.length,1)
  assert.equal(day.busy[0].start,'14:00')
  assert.equal(day.busy[0].end,'15:30')
  await request('finance','bookings/'+data.main,null,403)
  if(catalog.now<data.day+'T14:00'){
    assert.ok(!clash.available && clash.conflicts.length===1 && free.available)
    assert.ok(day.free.some(x=>x.start==='15:30' && x.end==='20:30'))
    step='DEMO overlap on mobile'
    await openMobile()
    await form('14:05','15:20')
    await photo('conflict')
    await openItem(data.main)
    await p.waitForSelector('#booking-meeting')
    await photo('linked')
  }
  step='Web booking history'
  await login('admin')
  await p.click('#nav-venues')
  await p.click(row(data.main))
  await p.waitForSelector('#booking-no')
  await photo('results')
  cases.push(['VenueCatalog',catalog],['Booking',mine],['Availability',day],['BookingRows',history],
    ['SlotCheck',clash],['SlotCheck',free],['MeetingDetail',meeting],['HostedDetail',host],
    ['MeetingCreate',data.meetingInput],['Workbench',await api.getWorkbench()])
  const code=`import json,sys
from jsonschema import Draft202012Validator
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,obj in json.load(sys.stdin.buffer):
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(obj):
        sys.exit(f'{name} {e.json_path} {e.validator}')
print('PASS OpenAPI bookings, availability, hosted and attendee meeting details, workbench')`
  require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify(cases),stdio:['pipe','inherit','inherit']})
  assert.deepEqual(errors,[])
  console.log('PASS one occupied interval, cancelled adjacent period, historical approval, linked meeting',data.no,data.meetingNo)
}
async function main(){
  assert.ok(['run','verify'].includes(mode))
  assert.equal((await request(null,'status')).mode,'local')
  fs.mkdirSync(out,{recursive:true})
  const {compiledClient,teacherAccount}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  api=compiledClient(()=>{}).api
  await api.login(...teacherAccount())
  b=await chromium.launch({channel:'msedge',headless:true})
  if(mode==='run'){
    if(!data.day)save({day:new Date(Date.parse((await api.listVenues()).now.slice(0,10)+'T00:00Z')+6*86400000).toISOString().slice(0,10)})
    if(!data.venue)await manage()
    if(!data.main)await apply()
    if((await get(data.main)).state==='pending')await approve(data.main,true)
    if(!data.meeting)await link()
    await cancellation()
  }
  assert.ok(data.main,'Run the pilot fixture first')
  await verify()
}
main().catch(async e=>{
  console.error('FAIL',step,e.message,errors,e.stack?.split('\n').filter(s=>s.includes('venue-ui')).slice(0,3))
  if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible').count()) {
    await p.screenshot({path:out+'/error.png'}).catch(()=>{})
    console.log((await p.locator('body').innerText()).slice(-320))
  }
  process.exitCode=1
}).finally(async()=>{await b?.close();await api?.logout();await signOut()})
