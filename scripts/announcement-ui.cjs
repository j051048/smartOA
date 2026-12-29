// Pilot only. run creates two synthetic messages. verify checks them after restart without reading any new notice.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,localUsers,resultsDir,clientOrigin}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out=resultsDir+'announcements',marker=out+'/ui.json',mode=process.argv[2]||'verify'
const users=localUsers(),errors=[],data=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):{}
let b,p,api,step='launch'
const save=values=>{Object.assign(data,values);fs.writeFileSync(marker,JSON.stringify(data,null,2))}
const day=(date,delta)=>new Date(Date.parse(date+'T00:00Z')+86400000*delta).toISOString().slice(0,10)
const row=id=>'[data-announcement-id="'+id+'"]'
async function login(user,h5=false) {
  if(p)await p.close()
  const base=clientOrigin(h5)
  p=await b.newPage(h5?{viewport:{width:408,height:920},deviceScaleFactor:1.5,isMobile:true,hasTouch:true}:{viewport:{width:1490,height:1024}})
  p.setDefaultTimeout(10500)
  p.on('pageerror',e=>errors.push(e.message.slice(0,110)))
  p.on('response',r=>{if(r.status()>=400 && r.url().includes('/api/'))errors.push(r.status()+' '+r.url().split('/api/v1/')[1])})
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base)
  if(h5) {
    await p.locator('input').first().fill(user);await p.locator('input').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('#desk-announcements')
  } else {
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
    await p.waitForSelector('#nav-announcements')
  }
}
async function photo(name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4600})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}

const route=()=> 'announcements/'+data.id
const admin=()=>request('admin',route())
const inbox=async u=>(await request(u,'announcements/inbox')).find(x=>x.id===data.id)
const desk=async u=>(await request(u,'workbench')).announcements.find(x=>x.id===data.id)
const cases=[]
const stats=a=>[a.total,a.readCount,a.ackCount,a.remindCount]
const send=(suffix,body,expected)=>request('admin',route()+suffix,body,expected)
async function action(endpoint,trigger){
  assert.equal(mode,'run')
  const response=p.waitForResponse(r=>r.url().endsWith('/api/v1/'+endpoint)&&r.request().method()==='POST')
  await trigger()
  const result=await response
  assert.equal(result.status(),200)
  return [await result.json(),result.request().postDataJSON()]
}
async function web(){
  await login('admin')
  await p.click('#nav-announcements')
  if(data.id){
    // Other scenarios publish new records. Find this exact fixture even after it leaves page one.
    assert.ok(data.no)
    await p.fill('#announcement-search',data.no)
    await p.click(row(data.id))
    await p.waitForSelector('#announcement-stats')
  }
}
async function publish(){
  step='select recipients and publish'
  const audience=await request('admin','announcements/audience')
  const ids={}
  for(const user of ['teacher','head','leader','other','finance']){
    ids[user]=(await request(user,'auth/me')).id
  }
  const unit=audience.users.find(u=>u.id===ids.teacher).unitId
  const recipients=[ids.teacher,ids.head,ids.leader,ids.other].sort((a,b)=>a-b)
  assert.deepEqual(audience.users.filter(u=>u.unitId===unit).map(u=>u.id).sort((a,b)=>a-b),recipients.filter(id=>id!==ids.other))
  const due=day(audience.today,3)
  const title='期末教研材料提交安排'
  const body='各位老师好，\n\n请各教研组整理本学期的集体备课记录和教学反思，按年级汇总后交至教务处。\n\n请在截止日前点击下方“确认收到”。如需补交材料，请提前联系教务处。\n\n（校内联调示例）'
  await web()
  await p.click('#announcement-create')
  await p.fill('#announcement-title',title); await p.fill('#announcement-body',body)
  await p.fill('#announcement-due',due)
  await p.check('[data-announce-unit="'+unit+'"]')
  for(const person of [ids.teacher,ids.other])await p.check('[data-announce-user="'+person+'"]')
  await photo('publish')
  await p.click('#announcement-preview')
  assert.equal(await p.locator('[data-preview-user]').count(),4)
  await photo('preview')
  const [a,form]=await action('announcements',()=>p.click('#announcement-publish'))
  save({id:a.id,no:a.no,ids,form})
  assert.deepEqual(stats(a),[4,0,0,0])
  assert.deepEqual(a.recipients.map(r=>r.id).sort((a,b)=>a-b),recipients)
  console.log('PASS Web publish',a.no)
}
async function boundaries(){
  step='permissions, preview and idempotency'
  const {form,ids}=data
  const due=(await request('admin','announcements/audience')).today
  const publish=(extra,status)=>request('admin','announcements',{...form,due,requestId:randomUUID(),...extra},status)
  assert.equal((await request('admin','announcements',form)).id,data.id)
  await publish({requestId:form.requestId,title:'已修改'},409)
  await publish({recipientIds:[ids.teacher]},409)
  await publish({userIds:[9999999]},409)
  await publish({userIds:[],unitIds:[]},400)
  await publish({due:'2025-02-29'},400)
  await request('teacher','announcements',form,403)
  await request('teacher','announcements/audience',null,403)
  await request('teacher',route(),null,403)
  await request('root',route(),null,403)
  await request('root',route()+'/export',{scope:'all'},403)
  await request('root',route()+'/remind',{requestId:randomUUID(),userIds:[ids.teacher]},403)
  await request('finance',route()+'/open',{},403)
  await request('finance',route()+'/ack',{},403)
  assert.equal(await inbox('finance'),undefined)
  for(const u of ['admin','repairer','vendor'])await request(u,'announcements/inbox',null,403)
  await send('/remind',{requestId:randomUUID(),userIds:[ids.finance,ids.head]},400)
  await send('/remind',{requestId:randomUUID(),userIds:[]},400)
  await send('/export',{scope:'other'},400)
  await request('leader',route()+'/ack',{},409)
  assert.equal((await inbox('leader')).readAt,null)
  console.log('PASS isolation, stale audience, duplicate publication, invalid dates and recipients')
}
async function compiled(){
  step='compiled mp-weixin API'
  const msg=(await api.listAnnouncements()).find(x=>x.id===data.id)
  if(!msg.ackAt){
    if(!msg.readAt){
      assert.ok(msg.unread && !('body' in msg))
      assert.ok((await api.getWorkbench()).announcements.some(x=>x.id===data.id))
    }
    const open=await api.openAnnouncement(data.id)
    assert.equal(open.body,data.form.body)
    assert.ok(open.readAt&&!open.ackAt&&!open.unread)
    assert.equal((await api.openAnnouncement(data.id)).readAt,open.readAt)
    assert.ok(await desk('teacher'))
    const acks=await Promise.all([api.ackAnnouncement(data.id),api.ackAnnouncement(data.id)])
    assert.ok(acks[0].ackAt && acks[0].ackAt===acks[1].ackAt)
    assert.equal(acks[0].readAt,open.readAt)
    cases.push(['InboxDetail',open],['InboxDetail',acks[0]])
  }
  assert.equal(await desk('teacher'),undefined)
  console.log('PASS compiled WeChat inbox, read, explicit acknowledgement, concurrent retry and workbench')
}
async function remind(){
  step='read before reminder'
  const {ids}=data
  const head=await request('head',route()+'/open',{})
  const other=await request('other',route()+'/open',{})
  const stale={requestId:randomUUID(),userIds:[ids.teacher]}
  assert.equal((await send('/remind',stale)).sent,0)
  assert.equal((await admin()).remindCount,0)
  await web()
  await photo('progress')
  step='Web remind'
  await p.click('#announcement-remind')
  const ok=p.getByRole('button',{name:'确认催办',exact:true})
  await ok.waitFor()
  await photo('remind')
  const [result,form]=await action(route()+'/remind',()=>ok.click())
  cases.push(['AnnouncementReminder',form],['ReminderResult',result])
  assert.equal(result.sent,3)
  assert.deepEqual(stats(result.detail),[4,3,1,1])
  assert.equal((await send('/remind',form)).sent,3)
  await send('/remind',{...form,userIds:[ids.head]},409)
  for(const [u,first] of [['head',head],['other',other]]){
    const after=await desk(u)
    assert.equal(after.readAt,first.readAt)
    assert.ok(after.unread && after.remindCount===1 && !after.ackAt)
  }
  assert.equal((await inbox('teacher')).remindCount,0)
  console.log('PASS reminder for 3 pending only, retry and preserved first-read times')
}
async function mobile(){
  step='H5 reminder inbox'
  await login('other',true)
  const item='.announcement-item'+row(data.id)
  await p.tap('#desk-announcements')
  await p.waitForSelector(item)
  await photo('mobile')
  step='H5 open and confirm'
  await p.tap(item)
  await p.waitForSelector('#announcement-ack')
  assert.ok((await p.textContent('#announcement-body')).includes('集体备课记录'))
  assert.equal((await inbox('other')).unread,false)
  assert.ok(await desk('other'))
  await photo('detail')
  await p.tap('#announcement-ack')
  await p.tap('.uni-modal__btn_primary')
  await p.waitForSelector('#announcement-receipt')
  await photo('receipt')
  assert.equal(await desk('other'),undefined)
  console.log('PASS mobile reminder, open and explicit receipt')
}
// A separate, fully settled fixture keeps the main four-person example unchanged.
async function targeted(){
  step='targeted reminder'
  const root=(suffix='',body)=>request('root','announcements/'+data.targetId+suffix,body)
  const people=['otherhead','otherleader']
  if(!data.direct) {
    const ids=await Promise.all(people.map(async user=>(await request(user,'auth/me')).id))
    save({direct:{title:'教研资料整理分工',body:'请两位老师核对各自负责的资料并确认收到。（定向催办联调示例）',
      requestId:randomUUID(),due:(await request('root','announcements/audience')).today,
      unitIds:[],userIds:ids,recipientIds:ids}})
  }
  const [first,second]=data.direct.recipientIds
  if(!data.targetId){
    assert.equal(mode,'run')
    const pair=await Promise.all([1,2].map(()=>request('root','announcements',data.direct)))
    assert.equal(pair[0].id,pair[1].id)
    save({targetId:pair[0].id})
  }
  const id=data.targetId,endpoint='announcements/'+id
  if(!(await root()).remindCount){
    await login('root')
    await p.click('#nav-announcements')
    await p.click(row(id))
    await p.check('[data-remind-user="'+first+'"]')
    await p.click('#announcement-remind')
    const confirm=p.getByRole('button',{name:'确认催办',exact:true})
    await confirm.waitFor()
    await photo('targeted')
    const [sent,form]=await action(endpoint+'/remind',()=>confirm.click())
    assert.deepEqual(form.userIds,[first])
    assert.equal(sent.sent,1)
    assert.equal(sent.detail.recipients.find(x=>x.id===second).remindCount,0)
  }
  for(const [index,user] of people.entries()) {
    if((await root()).recipients.find(r=>r.id===data.direct.recipientIds[index]).ackAt)continue
    assert.ok((await request(user,'workbench')).announcements.some(x=>x.id===id))
    await login(user)
    await p.click('#nav-announcements')
    await p.click(row(id))
    await p.waitForSelector('#announcement-ack')
    assert.ok((await request(user,'workbench')).announcements.some(x=>x.id===id && x.readAt && !x.ackAt))
    const [result]=await action(endpoint+'/ack',()=>p.click('#announcement-ack'))
    assert.ok(result.ackAt)
    assert.ok(!(await request(user,'workbench')).announcements.some(x=>x.id===id))
  }
  const a=await root()
  assert.deepEqual(stats(a),[2,2,2,1])
  assert.equal(a.recipients.find(x=>x.id===first).remindCount,1)
  assert.equal(a.recipients.find(x=>x.id===second).remindCount,0)
  await request('admin',endpoint,null,403)
  console.log('PASS direct selection, concurrent publish, targeted reminder and both Web receipts',a.no)
}
async function verify(){
  step='recipient history'
  const a=await admin()
  assert.deepEqual(stats(a),[4,3,2,1])
  const sent=await request('admin','announcements/sent')
  assert.deepEqual(stats(sent.find(x=>x.id===data.id)),stats(a))
  assert.equal(sent.filter(x=>x.id===data.id).length,1)
  const mine=(await api.listAnnouncements()).find(x=>x.id===data.id)
  assert.equal(mine.ackAt,a.recipients.find(x=>x.id===data.ids.teacher).ackAt)
  assert.equal(await desk('teacher'),undefined)
  assert.equal(await desk('other'),undefined)
  const waiting=await desk('head')
  assert.ok(waiting.readAt && waiting.unread && !waiting.ackAt)
  const fresh=await desk('leader')
  assert.ok(fresh.unread && !fresh.readAt && !fresh.ackAt)
  assert.equal(await desk('finance'),undefined)
  if(data.targetId){
    const direct=await request('root','announcements/'+data.targetId)
    assert.deepEqual(stats(direct),[2,2,2,1])
    assert.equal(direct.recipients.find(r=>r.id===data.direct.recipientIds[0]).remindCount,1)
    assert.equal(direct.recipients.find(r=>r.id===data.direct.recipientIds[1]).remindCount,0)
  }
  await login('other',true)
  await p.tap('#desk-announcements')
  await p.tap('#announcement-filter-acked')
  await p.waitForSelector('.announcement-item'+row(data.id))
  step='Web statistics and Excel'
  await web()
  for(const [group,n] of Object.entries({read:3,unread:1,pending:2,acknowledged:2,all:4})){
    await p.click('[data-receipt-filter="'+group+'"]')
    assert.equal(await p.locator('[data-recipient-id]').count(),n)
  }
  await photo('results')
  for(const scope of ['all','pending']){
    const download=p.waitForEvent('download')
    await p.click('#announcement-export'+(scope==='all'?'':'-pending'))
    const file=await download
    assert.ok(file.suggestedFilename().startsWith(data.no))
    await file.saveAs(out+'/'+scope+'.xlsx')
  }
  cases.push(['Audience',await request('admin','announcements/audience')],['SentDetail',a],['Publish',data.form],
    ['SentRows',sent],['InboxRows',await request('head','announcements/inbox')],['Workbench',await request('head','workbench')])
  const code=`import sys,json,openpyxl
from jsonschema import Draft202012Validator
cases,a,path=json.load(sys.stdin.buffer)
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,body in cases:
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(body):
        sys.exit(f'{name} {e.json_path} {e.validator}')
for scope in ['all','pending']:
    wb=openpyxl.load_workbook(path+'/'+scope+'.xlsx')
    summary,detail=wb.worksheets
    assert summary['B2'].value==a['title'] and summary['B3'].value==a['no']
    assert [summary[key].value for key in ['B7','D7','B8','D8','B9','D9']]==[4,1,3,1,2,2]
    people=[x for x in a['recipients'] if scope=='all' or not x['ackAt']]
    assert detail.max_row==len(people)+1 and summary['D10'].value==len(people)
    for row,item in zip(list(detail.values)[1:],people):
        assert row[1:3]==(item['unitName'],item['name']) and row[7]==item['remindCount']
        assert bool(row[4])==bool(item['readAt']) and bool(row[6])==bool(item['ackAt'])
    assert all(c.data_type!='f' for ws in wb for row in ws for c in row)
    wb.close()
print('PASS OpenAPI payloads and two Excel reports')`
  require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify([cases,a,out]),stdio:['pipe','inherit','inherit']})
  assert.deepEqual(errors,[])
  console.log('PASS',data.no,'received 4, read 3, unread 1, acknowledged 2, pending 2')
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
    if(!data.id)await publish()
    await boundaries()
    await compiled()
    if(!(await admin()).remindCount)await remind()
    if(!(await inbox('other')).ackAt)await mobile()
    await targeted()
  }
  assert.ok(data.id,'Run the local fixture first')
  await verify()
}
main().catch(async e=>{
  console.error('FAIL',step,e.message,errors,e.stack?.split('\n').filter(s=>s.includes('announcement-ui')).slice(0,3))
  if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible').count()) {
    await p.screenshot({path:out+'/error.png'}).catch(()=>{})
    console.log((await p.locator('body').innerText()).slice(-340))
  }
  process.exitCode=1
}).finally(async()=>{await b?.close();await api?.logout();await signOut()})
