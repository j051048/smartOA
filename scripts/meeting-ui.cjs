// Local pilot only. run creates a short synthetic meeting. verify checks it after closing.
// All active QR images and credentials remain in memory.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {request,signOut,localUsers,resultsDir,clientOrigin}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const rotation=process.argv[3]==='rotation'
const out=resultsDir+'meetings'+(rotation?'/rotation':''),marker=out+'/ui.json',mode=process.argv[2]||'verify'
const users=localUsers(),errors=[],data=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker)):{}
let b,p,api,host,step='launch'
const save=values=>{Object.assign(data,values);fs.writeFileSync(marker,JSON.stringify(data,null,2))}
const row=id=>'[data-meeting-id="'+id+'"]'
async function login(user,h5=false) {
  if(p && p!==host)await p.close()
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
    await p.waitForSelector('#desk-meetings')
  } else {
    await p.fill('#username',user);await p.fill('#password',users.get(user));await p.click('#login')
    await p.waitForSelector('#nav-meetings')
  }
}
async function photo(name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden',timeout:4600})
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows')
}


const {PNG}=require('../apps/miniapp/node_modules/pngjs')
const jsQR=require('../apps/miniapp/node_modules/jsqr')
const route=()=> 'meetings/'+data.id
const admin=()=>request('admin',route()+'/attendance')
const desk=async user=>(await request(user,'workbench')).meetings.find(x=>x.id===data.id)
const cases=[]
const stats=a=>[a.total,a.present,a.late,a.pending,a.absent]
const ms=s=>Date.parse(s+'+08:00')
const offset=(s,n)=>new Date(Date.parse(s+'Z')+60000*n).toISOString().slice(0,16)
async function waitForTime(target){
  const current=await admin()
  const delay=ms(target)-ms(current.now)
  if(delay>0){
    assert.ok(delay<255000)
    await new Promise(resolve=>setTimeout(resolve,delay+1200))
  }
}
async function web(){
  await login('admin')
  await p.click('#nav-meetings')
  host=p
  if(data.id){
    // Other scenarios publish new records. Find this exact fixture even after it leaves page one.
    assert.ok(data.no)
    await p.fill('#meeting-search',data.no)
    await p.click(row(data.id))
    await p.waitForSelector('#meeting-stats')
  }
}
async function create(){
  step='Web creation'
  const ids={}
  for(const u of ['teacher','head','leader','other','finance'])ids[u]=(await request(u,'auth/me')).id
  await web()
  await p.click('#meeting-create')
  const audience=await request('admin','meetings/audience')
  const unit=audience.users.find(u=>u.id===ids.teacher).unitId
  const group=audience.users.filter(u=>u.unitId===unit).map(u=>u.id).sort()
  assert.deepEqual(group,[ids.teacher,ids.head,ids.leader].sort())
  const at=audience.now
  const draft={title:rotation?'教研成果交流会':'学期末教研工作例会',place:'教学楼二层 · 研讨室 201',
    start:offset(at,1),end:offset(at,60),opens:offset(at,-10),closes:offset(at,Number(at.slice(-2))<30?3:4),
    note:'请带好本学期教研汇总表，入场时扫描现场签到码。\n本次为校内联调示例。'}
  for(const [field,value] of Object.entries(draft))await p.fill('#meeting-'+field,value)
  await p.check('[data-meeting-unit="'+unit+'"]')
  for(const id of [ids.teacher,ids.other])await p.check('[data-meeting-user="'+id+'"]')
  await photo('create')
  await p.click('#meeting-preview')
  await p.waitForSelector('#meeting-publish')
  assert.equal(await p.locator('[data-meeting-preview-user]').count(),4)
  await photo('preview')
  const response=p.waitForResponse(r=>r.url().endsWith('/api/v1/meetings') && r.request().method()==='POST')
  await p.click('#meeting-publish')
  const result=await response
  assert.equal(result.status(),200)
  const meeting=await result.json()
  save({id:meeting.id,no:meeting.no,ids,form:result.request().postDataJSON()})
  assert.deepEqual(stats(meeting),[4,0,0,4,0])
  assert.equal(meeting.phase,'open')
  await p.waitForSelector('#meeting-stats')
  console.log('PASS Web publication, department + individuals deduplicated',meeting.no,'closes',meeting.closes)
}
async function image(){
  const node=host.locator('#meeting-qr')
  await node.waitFor()
  const buffer=await node.screenshot({animations:'disabled'})
  const exact=await node.evaluate(img=>{
    const canvas=document.createElement('canvas')
    canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
    canvas.getContext('2d').drawImage(img,0,0)
    return canvas.toDataURL().split(',')[1]
  })
  const code=await decode(buffer).catch(()=>decode(Buffer.from(exact,'base64')))
  assert.ok(code.startsWith('campus-meeting:v1:'+data.id+':'))
  return {code,buffer}
}
async function decode(buffer){
  const png=PNG.sync.read(buffer)
  const content=jsQR(new Uint8ClampedArray(png.data.buffer,png.data.byteOffset,png.data.length),png.width,png.height)
  if(!content?.data)throw new Error('QR image failed to decode')
  return content.data
}
async function scanMobile(buffer){
  step='H5 scanning Web QR'
  await login('other',true)
  await p.tap('#desk-meetings')
  const item='.meeting-item'+row(data.id)
  await p.waitForSelector(item)
  await photo('mobile')
  await p.tap(item)
  await p.waitForSelector('#meeting-scan')
  await photo('scan')
  const choice=p.waitForEvent('filechooser')
  await p.tap('#meeting-scan')
  await (await choice).setFiles({name:'onsite.png',mimeType:'image/png',buffer})
  await p.waitForSelector('#meeting-receipt')
  await photo('receipt')
  assert.equal(await desk('other'),undefined)
  await p.close()
  p=host
  console.log('PASS H5 local image decoding and receipt')
}
async function boundaries(code){
  step='access, invalid input and retry'
  const {form,ids}=data
  const publish=(m,status)=>request('admin','meetings',{...form,requestId:randomUUID(),...m},status)
  assert.equal((await request('admin','meetings',form)).id,data.id)
  await publish({title:'已变更',requestId:form.requestId},409)
  await publish({recipientIds:[ids.teacher]},409)
  await publish({unitIds:[],userIds:[]},400)
  await publish({closes:form.start},400)
  await publish({opens:form.end},400)
  await publish({opens:'2025-02-29T08:00'},400)
  await request('teacher','meetings',form,403)
  await request('teacher','meetings/audience',null,403)
  for(const u of ['teacher','root']){
    await request(u,route()+'/attendance',null,403)
    await request(u,route()+'/code',{},403)
    await request(u,route()+'/export',{},403)
  }
  for(const u of ['repairer','vendor','admin'])await request(u,'meetings/mine',null,403)
  await request('finance',route(),null,403)
  assert.equal(await desk('finance'),undefined)
  const scan=(u,body,status)=>request(u,route()+'/check-in',body,status)
  await scan('finance',{code},403)
  await scan('leader',{code,userId:ids.teacher},400)
  await scan('leader',{code,signedAt:form.start},400)
  await scan('leader',{code:'invalid'},400)
  await scan('leader',{code:code.replace(':'+data.id+':',':999999:')},400)
  await scan('leader',{code:code.slice(0,-1)+(code.endsWith('A')?'B':'A')},409)
  assert.equal((await desk('leader')).status,'pending')
  console.log('PASS confidentiality, duplicate publish, invalid times, outsider, wrong meeting, forged fields and invalid code')
}
async function perform(){
  step='Web QR rotation'
  const reply=()=>host.waitForResponse(r=>r.url().endsWith('/'+route()+'/code')&&r.status()===200,{timeout:75000})
  const response=reply()
  await host.click('#meeting-code')
  const result=await response
  assert.match(result.headers()['cache-control'],/no-store/)
  const issued=await result.json()
  let rotated=0
  host.on('response',r=>{if(r.url().endsWith('/'+route()+'/code') && r.status()===200)rotated++})
  const first=await image()
  assert.ok(first.code===issued.code)
  const {compiledMeetingScan}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const scan=await compiledMeetingScan(data.id,first.code)
  assert.ok(scan===first.code)
  cases.push(['MeetingCode',issued],['MeetingCheckIn',{code:first.code}])
  step='WeChat first scan and retry'
  const detail=await api.getMeeting(data.id)
  if(!detail.signedAt){
    assert.ok((await api.getWorkbench()).meetings.some(m=>m.id===data.id))
    const pair=await Promise.all([1,2].map(()=>api.checkInMeeting(data.id,scan)))
    assert.ok(pair[0].signedAt && pair[0].signedAt===pair[1].signedAt)
    assert.equal(pair[0].status,'present')
    assert.equal(await desk('teacher'),undefined)
    cases.push(['MeetingDetail',pair[0]])
  }
  console.log('PASS actual displayed QR decoded, WeChat compiled API and concurrent duplicate check-in')
  if((await desk('other'))?.status==='pending')await scanMobile(first.buffer)
  await boundaries(first.code)
  assert.deepEqual(stats(await admin()),[4,2,0,2,0])
  step='real QR expiry'
  const waitUntil=ms(issued.expiresAt)>ms(offset(data.form.start,1))?issued.expiresAt:offset(data.form.start,1)
  await waitForTime(waitUntil)
  await request('head',route()+'/check-in',{code:first.code},409)
  assert.ok(rotated>=1,'QR did not rotate automatically')
  const next=await image()
  assert.ok(next.code!==first.code)
  // Keep just the presentation layout. Active scan data is neither logged nor saved.
  await host.screenshot({path:out+'/code.png',mask:[host.locator('#meeting-qr')],maskColor:'#ded9f4',animations:'disabled'})
  const late=await request('head',route()+'/check-in',{code:next.code})
  assert.equal(late.status,'late')
  const retry=await api.checkInMeeting(data.id,next.code)
  assert.equal(retry.status,'present')
  assert.equal(retry.signedAt,(await admin()).attendees.find(r=>r.id===data.ids.teacher).signedAt)
  assert.deepEqual(stats(await admin()),[4,2,1,1,0])
  await host.click('#meeting-code-close')
  await host.waitForSelector('#meeting-qr',{state:'hidden'})
  await photo('progress')
  console.log('PASS expired QR blocked while meeting open, auto refresh, late arrival, preserve original time')
  step='real window closing'
  await waitForTime(data.form.closes)
  await request('leader',route()+'/check-in',{code:next.code},409)
  await request('admin',route()+'/code',{},409)
  console.log('PASS check-in closed')
}
async function verify(){
  step='closed meeting statistics and Excel'
  const detail=await admin()
  assert.deepEqual(stats(detail),[4,2,1,0,1])
  assert.equal(detail.phase,'closed')
  const rows=await request('admin','meetings/hosted')
  assert.deepEqual(stats(rows.find(a=>a.id===data.id)),stats(detail))
  assert.equal(rows.filter(m=>m.id===data.id).length,1)
  for(const [u,status] of Object.entries({teacher:'present',other:'present',head:'late',leader:'absent'})){
    assert.equal(await desk(u),undefined)
    const item=await request(u,route())
    assert.equal(item.status,status)
    assert.ok(!('attendees' in item))
    assert.equal(item.signedAt,detail.attendees.find(x=>x.id===data.ids[u]).signedAt)
  }
  const signed=await api.getMeeting(data.id)
  assert.equal(signed.status,'present')
  const {compiledMeetingScan}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const sample='campus-meeting:v1:'+data.id+':'+'A'.repeat(43)
  assert.ok((await compiledMeetingScan(data.id,sample))===sample)
  for(const invalid of [null,'https://example.com/',sample.slice(0,-2)])assert.equal(await compiledMeetingScan(data.id,invalid),'')
  assert.equal(await compiledMeetingScan(data.id+1,sample),'')
  console.log('PASS compiled camera-only WeChat adapter, cancellation, malformed and wrong-meeting QR')
  await web()
  for(const [key,count] of Object.entries({present:2,late:1,absent:1,pending:0,all:4})){
    await p.click('[data-meeting-filter="'+key+'"]')
    assert.equal(await p.locator('[data-attendee-id]').count(),count)
  }
  assert.ok(await p.isDisabled('#meeting-code'))
  await photo('results')
  const downloaded=p.waitForEvent('download')
  await p.click('#meeting-export')
  const file=await downloaded
  assert.ok(file.suggestedFilename().endsWith('.xlsx'))
  await file.saveAs(out+'/attendance.xlsx')
  await login('leader',true)
  await p.tap('#desk-meetings')
  await p.tap('#meeting-filter-absent')
  await p.tap('.meeting-item'+row(data.id))
  await p.waitForSelector('#meeting-title')
  assert.equal(await p.locator('#meeting-scan').count(),0)
  await photo('absent')
  cases.push(['HostedRows',rows],['HostedDetail',detail],['MeetingDetail',signed],['MeetingRows',await api.listMeetings()],
    ['MeetingCreate',data.form],['MeetingAudience',await request('admin','meetings/audience')],['Workbench',await request('head','workbench')])
  const code=`import sys,json,openpyxl
from jsonschema import Draft202012Validator
cases,a,path=json.load(sys.stdin.buffer)
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,body in cases:
    for e in Draft202012Validator({'components':components,'$ref':'#/components/schemas/'+name}).iter_errors(body):
        sys.exit(f'{name} {e.json_path} {e.validator}')
wb=openpyxl.load_workbook(path+'/attendance.xlsx')
summary,detail=wb.worksheets
assert summary['B2'].value==a['title'] and summary['B4'].value==a['no']
assert [summary[key].value for key in ['B9','D9','B10','D10','B11','D11']]==[4,3,2,1,0,1]
assert detail.max_row==5
labels=dict(present='准时',late='迟到',absent='缺席')
for row,item in zip(list(detail.values)[1:],a['attendees']):
    assert row[1:4]==(item['unitName'],item['name'],labels[item['status']])
    assert (row[4] or '')==(item['signedAt'] or '').replace('T',' ')
assert all(c.data_type!='f' for ws in wb for row in ws for c in row)
wb.close()
print('PASS OpenAPI responses and Excel summary, names, statuses and timestamps')`
  require('node:child_process').execFileSync('python',['-B','-c',code],{input:JSON.stringify([cases,detail,out]),stdio:['pipe','inherit','inherit']})
  assert.deepEqual(errors,[])
  console.log('PASS',data.no,'4 invited, 2 on time, 1 late, 1 absent')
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
    if(!data.id)await create()
    else await web()
    if((await admin()).phase==='open')await perform()
  }
  assert.ok(data.id,'Run the local fixture first')
  await verify()
}
main().catch(async e=>{
  console.error('FAIL',step,e.message.replace(/campus-meeting:[^\s]+/g,'[private]'),errors,e.stack?.split('\n').filter(s=>s.includes('meeting-ui')).slice(0,3))
  if(p&&!p.isClosed()&&!await p.locator('input[type="password"]:visible,#meeting-qr').count()) {
    await p.screenshot({path:out+'/error.png'}).catch(()=>{})
    console.log((await p.locator('body').innerText()).slice(-270))
  }
  process.exitCode=1
}).finally(async()=>{await b?.close();await api?.logout();await signOut()})
