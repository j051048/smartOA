// Local pilot only. Drive the compiled WeChat API, H5 and Web with real HTTP calls.
// "run" preserves two synthetic leave histories. "verify" only reads them.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,localUsers}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/leaves',marker=out+'/ui.json',mode=process.argv[2]||'verify'
const users=localUsers(),errors=[],data=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):{}
let b,p,api,step='launch',temp
const save=values=>{Object.assign(data,values);fs.writeFileSync(marker,JSON.stringify(data,null,2))}
const day=(date,delta)=>new Date(Date.parse(date+'T00:00Z')+86400000*delta).toISOString().slice(0,10)
const row=id=>'[data-leave-id="'+id+'"]'
async function login(user,h5=false) {
  if(p)await p.close()
  const base='http://127.0.0.1:'+(h5?'5174':'5173')+'/'
  p=await b.newPage(h5?{viewport:{width:408,height:920},deviceScaleFactor:1.5,isMobile:true,hasTouch:true}:{viewport:{width:1490,height:1024}})
  p.setDefaultTimeout(8700)
  p.on('pageerror',e=>errors.push(e.message.slice(0,110)))
  p.on('response',r=>{if(r.status()>=400 && r.url().includes('/api/'))errors.push(r.status()+' '+r.url().split('/api/v1/')[1])})
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base)
  if(h5) {
    await p.locator('input').first().fill(user);await p.locator('input').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('#desk-leaves')
  } else {
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
    await p.waitForSelector('#nav-leaves')
  }
}
async function photo(name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4600})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}
async function accept(label) {
  await p.getByText(label,{exact:true}).last().tap()
}

async function change(trigger) {
  assert.equal(mode,'run')
  const response=p.waitForResponse(r=>/\/leaves(\/\d+\/actions)?$/.test(r.url())&&r.request().method()==='POST')
  await trigger()
  const result=await response
  assert.equal(result.status(),200)
  return result.json()
}
async function head(item,action,opinion,picture) {
  step='department '+action+' '+item.no
  await login('head')
  const task='[data-row="leave-'+item.id+'"]'
  await p.waitForSelector(task)
  if(action==='return') await photo('head-desk')
  await p.click(task)
  await p.waitForSelector('#leave-no')
  assert.equal(await p.innerText('#leave-no'),item.no)
  assert.ok(!(await p.innerText('.leave-details')).includes('私人备课安排'))
  await p.click('#leave-action-'+action)
  await p.fill('#leave-note',opinion)
  if(picture)await photo(picture)
  const updated=await change(()=>p.click('#leave-save'))
  await p.waitForSelector('#leave-save',{state:'hidden'})
  assert.equal(updated.version,item.version+1)
  return updated
}
async function compiled() {
  step='compiled submit'
  const date=day(data.today,-3)
  const period={start:date+'T09:00',end:date+'T16:00'}
  if(!data.wechat) {
    const pre=await api.checkLeave(period)
    assert.ok(!pre.schedules.length && !pre.conflicts.length)
    const r=await api.createLeave({...period,requestId:data.key,kind:'其他',reason:'教研资料交接后外出办理个人事务，课程已协调。'})
    save({wechat:r.id})
  }
  let r=await api.getLeave(data.wechat)
  assert.equal(r.start,period.start)
  if(r.state==='pending')r=await head(r,'approve','工作已交接，同意请假。','wechat-approve')
  if(r.state==='approved') {
    assert.ok((await api.listSchedules(date,date)).some(e=>e.leaveId===r.id && e.state==='open'))
    r=await api.leaveAction(r.id,{action:'report',version:r.version,actualEnd:date+'T15:00',note:'已提前一小时到岗。'})
  }
  if(r.state==='closing')r=await head(r,'confirm','已核实返岗情况。')
  assert.equal(r.state,'closed')
  assert.ok((await api.listSchedules(date,date)).some(e=>e.leaveId===r.id && e.state==='done' && e.end==='15:00'))
  console.log('PASS compiled miniapp submit, Web approval, compiled report, Web confirmation and shortened calendar',r.no)
}
async function form(item) {
  step=item?'H5 correct':'H5 apply'
  const date=day(data.today,-1)
  await login('teacher',true)
  if(item) {
    await p.tap('.desk-entry'+row(item.id))
    await p.waitForSelector('#leave-act-resubmit')
    await photo('mobile-return')
    await p.tap('#leave-act-resubmit')
  }else{
    await p.tap('#desk-leaves')
    await p.tap('#leave-create')
  }
  await p.fill('#leave-start',date+(item?'T14:00':'T13:00'))
  await p.fill('#leave-end',data.today+'T10:00')
  await p.fill('#leave-reason textarea',item?'办理个人事务，已与同组教师完成课程和班级值班交接。':'办理个人事务，已协调课程安排。')
  await p.tap('#leave-check')
  await p.waitForSelector('#leave-ack')
  assert.ok((await p.innerText('#leave-result')).includes('私人备课安排'))
  await p.tap('#leave-ack')
  await photo(item?'mobile-correct':'mobile-form')
  const r=await change(async()=>{await p.tap('#leave-submit');await accept('提交')})
  if(!item)save({h5:r.id})
  await p.waitForSelector('#leave-summary')
  assert.equal(r.state,'pending')
  return r
}
async function mobileItem(id) {
  await login('teacher',true)
  await p.tap('#desk-leaves')
  await p.tap('.ticket'+row(id))
  await p.waitForSelector('#leave-summary')
}
async function h5() {
  step='H5 start'
  const date=day(data.today,-1)
  let r=data.h5?await api.getLeave(data.h5):null
  if(!r || r.version<3) {
    temp=await request('teacher','schedules',{requestId:randomUUID(),title:'私人备课安排',date,
      start:'15:15',end:'16:15',place:'办公室',note:'个人日程联调，本人可见',inTodo:false})
  }
  if(!r)r=await form()
  assert.ok(r.start.startsWith(date) && r.end===data.today+'T10:00')
  if(r.state==='pending' && r.revision===1)r=await head(r,'return','请补充值班交接情况，并核对请假开始时间。','return')
  if(r.state==='returned')r=await form(r)
  if(r.state==='pending')r=await head(r,'approve','已核对课程及值班交接，同意。','approve')
  if(r.state==='approved') {
    step='H5 report via calendar'
    await mobileItem(r.id)
    await p.tap('#leave-calendar')
    const target='.schedule-entry'+row(r.id)
    await p.waitForSelector(target)
    await photo('mobile-calendar')
    await p.tap(target)
    await p.tap('#leave-act-report')
    await p.fill('#leave-actual',data.actualEnd)
    await p.fill('#leave-note textarea','事项已办结，已返岗并恢复工作。')
    await photo('mobile-report')
    r=await change(async()=>{await p.tap('#leave-confirm');await accept('确认')})
    assert.equal(r.state,'closing')
  }
  if(r.state==='closing')r=await head(r,'confirm','已核实，确认销假。','confirm')
  assert.equal(r.state,'closed')
  if(temp)assert.ok((await api.listSchedules(date,date)).some(s=>s.id===temp.id && s.state==='open'))
  console.log('PASS H5 schedule warning, Web return, H5 resubmission, Web approval, calendar report and confirmation',r.no)
}
async function verify() {
  step='verify histories'
  const r=await api.getLeave(data.h5)
  assert.equal(r.state,'closed');assert.equal(r.revision,2)
  assert.equal(r.actualEnd,data.actualEnd)
  assert.deepEqual([...r.events.map(e=>e.action)],['create','return','resubmit','approve','report','confirm'])
  const once=await api.getLeave(data.wechat)
  assert.equal(once.state,'closed')
  assert.ok(!(await request('head','workbench')).leaves.some(l=>[data.h5,data.wechat].includes(l.id)))
  const dates=await api.listSchedules(day(data.today,-1),data.today)
  assert.ok(dates.some(s=>s.leaveId===r.id && s.state==='done' && s.date+'T'+s.end===data.actualEnd))
  step='mobile history'
  await mobileItem(r.id)
  await photo('mobile-done')
  step='Web mine'
  await login('teacher')
  await p.click('#nav-mine');await p.click('#mine-leaves')
  await p.waitForSelector('.case-row'+row(r.id))
  await photo('mine')
  await p.click('.case-row'+row(r.id))
  await p.waitForSelector('#leave-calendar')
  assert.match(await p.innerText('.leave-details'),/有效时长/)
  await photo('history')
  await p.click('#leave-calendar')
  await p.waitForSelector('.cal-event'+row(r.id))
  await photo('calendar')
  await p.click('.cal-event'+row(r.id));await p.waitForSelector('#leave-no')
  assert.equal(await p.innerText('#leave-no'),r.no)
  step='Web conflict'
  await login('teacher')
  await p.click('#nav-leaves')
  await p.click('#leave-create')
  await p.fill('#leave-start',r.start);await p.fill('#leave-end',r.end)
  await p.fill('#leave-reason','检查已有记录，未提交')
  await p.click('#leave-check');await p.waitForSelector('#leave-conflicts')
  assert.ok((await p.innerText('#leave-conflicts')).includes(r.no))
  assert.ok(await p.isDisabled('#leave-save'))
  await photo('blocked')
  assert.deepEqual(errors,[])
  console.log('PASS read-only calendar round trip, history, conflict blocked, no browser error')
}
async function main(){
  assert.equal((await request(null,'status')).mode,'local')
  assert.ok(['run','verify'].includes(mode))
  fs.mkdirSync(out,{recursive:true})
  const {compiledClient,teacherAccount}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  api=compiledClient(()=>{}).api
  await api.login(...teacherAccount())
  b=await chromium.launch({channel:'msedge',headless:true})
  if(mode==='run'){
    if(!data.today) {
      const today=(await api.getWorkbench()).today
      const now=(await api.checkLeave({start:today+'T00:00',end:today+'T10:00'})).now
      const actualEnd=now>=today+'T08:00'?today+'T08:00':day(today,-1)+'T18:00'
      save({today,actualEnd,key:randomUUID()})
    }
    await compiled()
    await h5()
  }
  await verify()
}
main().catch(async e=>{
  console.error('FAIL',step,e.message,errors,e.stack?.split('\n').filter(s=>s.includes('leave-ui')).slice(0,3))
  if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible').count()) {
    await p.screenshot({path:out+'/error.png'}).catch(()=>{})
    console.log((await p.locator('body').innerText()).slice(0,320))
  }
  process.exitCode=1
}).finally(async()=>{await b?.close();if(temp)await request("teacher","schedules/"+temp.id+"/state",{version:temp.version,state:"cancelled"});await api?.logout();await signOut()})
