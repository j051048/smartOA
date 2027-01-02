// Run after campus.cmd build and scripts/mysql.ps1 start -WechatTest. Loopback only.
import {pilotJava} from './pilot-java.mjs'
import {listenLocal,startedWxPilot} from './wechat-pilot-ports.mjs'
import { readFileSync, openSync, closeSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID as key } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const apiBuild=process.env.CAMPUS_QA_BUILD==='release'?'.local/verification/release/target':'apps/api/target'
process.env.CAMPUS_PORT='18080'
const {compiledClient,sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
const dir='.local/verification/wechat', pilot=dir+'/pilot'
const cfg=JSON.parse(readFileSync(pilot+'/.local/mysql-local.json','utf8'))
assert.equal(cfg.port,13316)
const origin='http://127.0.0.1:18080/api/v1/', codes=new Map(), results=[], scenarios=new Map()
let authCount=0, authKey, transportFault=false
let partnerGateway
const identity=user=>'fake_wx_'+user
function issue(user){
  const code=key()
  codes.set(code,identity(user))
  return code
}
const mock=createServer(async (req,res)=>{
  res.setHeader('Content-Type','application/json')
  const reply=data=>res.end(JSON.stringify(data))
  try{
    const url=new URL(req.url,'http://127.0.0.1:18081')
    const chunks=[]
    for await (const c of req)chunks.push(c)
    const data=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{}
    if(partnerGateway && partnerGateway(url,data,reply,res))return
    if(url.pathname==='/sns/jscode2session'){
      const p=url.searchParams
      assert.equal(p.get('grant_type'),'authorization_code')
      assert.equal(p.get('appid'),'wx0000000000000000')
      assert.ok(p.has('secret'))
      const code=p.get('js_code'),openid=codes.get(code)
      codes.delete(code)
      return reply(openid?{openid,session_key:'SENSITIVE_SENTINEL'}:{errcode:40029,errmsg:'SENSITIVE_SENTINEL'})
    }
    if(url.pathname==='/cgi-bin/stable_token'){
      assert.equal(data.grant_type,'client_credential')
      assert.equal(data.force_refresh,authCount>0)
      authKey=key();authCount++
      return reply({access_token:authKey,expires_in:7200})
    }
    assert.equal(url.pathname,'/cgi-bin/message/subscribe/send')
    assert.ok(url.searchParams.get('access_token')===authKey)
    assert.match(data.page,/^pages\/messages\/index\?id=\d+$/)
    assert.equal(data.miniprogram_state,'trial')
    assert.equal(data.lang,'zh_CN')
    assert.ok(['pilot_progress','pilot_todo'].includes(data.template_id))
    assert.ok(data.touser.startsWith('fake_wx_'))
    for(const k of ['thing1','thing2']) assert.ok(data.data[k].value.length>0 && data.data[k].value.length<=20)
    if(data.template_id==='pilot_progress')assert.match(data.data.time3.value,/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
    assert.doesNotMatch(JSON.stringify(data),/隐私标记|WX-PAY-/)
    const result=scenarios.get(data.touser)?.shift()??0
    results.push({id:Number(data.page.split('=')[1]),recipient:data.touser,template:data.template_id,result,
      title:data.data.thing1.value,summary:data.data.thing2.value})
    if(result==='unknown'){res.writeHead(502);return res.end()}
    return reply({errcode:result,errmsg:'SENSITIVE_SENTINEL'})
  }catch{transportFault=true;res.writeHead(400);res.end()}
})
const sessions={}, people={}, passes=new Map()
async function call(user,route,body,status=200,method=body?'POST':'GET'){
  const multipart=body instanceof FormData
  const headers=multipart?{}:{'Content-Type':'application/json'}
  if(user)headers.Authorization='Bearer '+sessions[user]
  const resp=await fetch(origin+route,{method,headers,body:multipart?body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(8000),redirect:'error'})
  const raw=await resp.text()
  assert.ok(!/fake_wx_|openid|session_key|SENSITIVE_SENTINEL|access_token|local_fake_value_only/i.test(raw))
  const out=JSON.parse(raw)
  assert.equal(resp.status,status,route+' HTTP '+resp.status+' '+(out.message||''))
  return out
}
const wx=(u,r='',body,status)=>call(u,'auth/wechat'+r,body,status)
const subscribe=(u,kind='todo',decision='accept')=>wx(u,'/subscribe',{requestId:key(),code:issue(u),decisions:{[kind]:decision}})
const sub=(status,kind='todo')=>status.subscriptions.find(s=>s.kind===kind)
const login=async u=>{
  const session=await call(null,'auth/login',{username:u,password:passes.get(u)})
  sessions[u]=session.token
  people[u]=session.user.id
}
const seed=async u=>{
  await login(u)
  if((await wx(u)).bound){
    await wx(u,'/unbind',{password:passes.get(u)})
    await login(u)
  }
  if(u!=='teacher')assert.ok((await wx(u,'/bind',{code:issue(u),password:passes.get(u)})).bound)
}
const ready=async (proc,path)=>{
  for(let i=0;i<100 && proc.exitCode===null && !proc.signalCode;i++){
    if(!startedWxPilot(readFileSync(path,'utf8'),proc.pid)){await pause(300);continue}
    try{
      const c=await wx(null,'/config')
      if(c.templates.map(t=>t.templateId).join(',')==='pilot_todo,pilot_progress' && existsSync(pilot+'/.local/campus-accounts.txt'))return
    }catch{}
    await pause(300)
  }
  throw Error('Isolated WxPilot not ready on 127.0.0.1:18080. Check '+path)
}
const {samplePdf}=await import('../apps/miniapp/scripts/sample-pdf.mjs')
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const client=compiledClient(name=>name==='site.png'?pixel:samplePdf(1)), api=client.api
function loadPilotUsers(){
  readFileSync(pilot+'/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).forEach(line=>{
    const [u,p]=line.split('\t');passes.set(u,p)
  })
}
async function run(){
  for(const u of ['teacher','admin','root','head','repairer','other','finance','leader','principal'])await seed(u)
  await wx(null,'/login',{openid:'forged'},400)
  await wx(null,'/login',{code:issue('teacher')},409)
  await api.login('teacher',passes.get('teacher'))
  const valid=issue('teacher')
  await wx('teacher','/bind',{password:'invalid',code:issue('teacher')},400)
  const bound=await api.bindWechat(valid,passes.get('teacher'))
  assert.ok(bound.bound && bound.enabled && sub(bound).remaining===0)
  await login('otherhead')
  await wx('otherhead','/bind',{password:passes.get('otherhead'),code:issue('teacher')},409)
  await wx(null,'/login',{code:valid},400)
  await wx('teacher','/bind',{code:issue('newid'),password:passes.get('teacher')},409)
  await wx('teacher','/subscribe',{requestId:key(),code:issue('other'),decisions:{todo:'accept'}},409)
  assert.equal((await api.wechatLogin(issue('teacher'))).id,people.teacher)
  const consent={requestId:key(),code:issue('teacher'),decisions:{todo:'accept',progress:'reject'}}
  await api.subscribeWechat(consent)
  const retry=await api.subscribeWechat(consent)
  assert.equal(sub(retry).remaining,1)
  assert.equal(sub(retry,'progress').remaining,0)
  await wx('teacher','/subscribe',{...consent,decisions:{todo:'reject'}},409)
  assert.equal(sub(await api.disableWechat('todo')).remaining,0)
  await call('teacher','admin/wechat/overview',null,403)
  await call('teacher','messages')
  console.log('PASS compiled login, code reuse, binding conflicts, same-identity consent, idempotency, disable, role isolation')
  await workflows()
  assert.ok(!transportFault)
}
// Share the same isolated DB, mock-only transport, fake grants and compiled miniapp adapter.
export async function runWechatPilot(partner){
  partnerGateway=partner?.gateway
  const path=dir+(partner?'/repair-simulator.log':'/simulator.log')
  const java=pilotJava()
  const probe=createServer()
  await listenLocal(probe,18080)
  await new Promise(resolve=>probe.close(resolve))
  await listenLocal(mock,18081)
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^CAMPUS_|^SPRING_|^JAVA_TOOL_OPTIONS|^JDK_JAVA_OPTIONS/i.test(k)))
  env.CAMPUS_MYSQL_PASSWORD=cfg.password
  let proc
  try{
    const log=openSync(path,'w')
    try{
      proc=spawn(java,[
        ...(partner?.meals?['-Dcampus.meal.scan-ms=1000']:[]),
        ...(partner?['-Dcampus.isolated-repair-partner=true','-Dcampus.repair.test-seconds=4','-Dcampus.repair.scan-ms=1000']:[]),
        '-Dloader.path='+resolve(apiBuild,'test-classes'),'-Dloader.main=cn.campus.office.platform.WxPilot',
        '-cp',resolve(apiBuild,'campus-api.jar'),'org.springframework.boot.loader.launch.PropertiesLauncher'
      ],{windowsHide:true,env,cwd:pilot,stdio:['ignore',log,log]})
    }finally{closeSync(log)}
    await once(proc,'spawn')
    await ready(proc,path)
    loadPilotUsers()
    if(partner){
      await partner.verify({api,compiledClient,pixel,call,wx,issue,origin,login,seed,people,passes,sessions,subscribe})
      assert.ok(!transportFault,'unexpected request to local WeChat simulator')
    }else if(process.argv.includes('--ui-only'))execFileSync(process.execPath,['scripts/wechat-ui.cjs'],{stdio:'inherit',windowsHide:true,timeout:100000})
    else await run()
  }
  finally{
    mock.closeAllConnections();mock.close()
    if(proc?.pid && proc.exitCode===null && !proc.signalCode && proc.kill())await once(proc,'exit')
  }
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))runWechatPilot().catch(err=>{
  console.error(err.message,err.stack?.split('\n').filter(l=>l.includes('wechat-check.mjs')).slice(0,3));process.exitCode=1})
// Use the existing bound finance account as cashier. Only the isolated test's maker
// needs a second finance seat. Never change the duties or binding of existing users.
async function paymentDelivery({claim,amountCents,after,grant,remaining,find}){
  const {users}=await call('root','admin/directory')
  const finance=users.find(u=>u.id===people.finance)
  const spare=users.find(u=>u.enabled && u.id!==finance.id && u.roles.length===1 &&
    u.roles.includes('finance') && passes.has(u.username))
  const maker=spare?.username??'wxpay'+key().slice(0,8)
  const account={name:'微信付款联调财务',unitId:finance.unitId,roles:['finance']}
  let created
  try{
    if(!spare){
      passes.set(maker,key())
      created=await call('root','admin/users',{...account,username:maker,password:passes.get(maker),enabled:true})
    }
    await login(maker)
    const {id}=await call(maker,'payments/batches',{requestId:key(),revisionIds:[claim.id],
      cashierId:finance.id,note:'隐私标记·微信付款联调'})
    const batch=async user=>(await call(user,'payments')).batches.find(b=>b.id===id)
    const pending=await batch('principal')
    assert.ok(pending.canApprove && pending.state==='pending')
    await grant('finance')
    await call('principal','payments/batches/'+id+'/decision',{version:pending.version,approve:true,opinion:'隐私标记'})
    const ready=await find('finance','claim',claim.id,'todo','sent',after)
    assert.deepEqual([ready.title,ready.paymentBatchId,ready.openable],['报账待付款',id,true])
    assert.equal(await remaining('finance'),0)
    await call('teacher','messages/'+ready.id+'/read',{},404)
    const [item]=(await batch('finance')).items
    assert.ok(item.canPay && item.revisionId===claim.id)
    const path='payments/items/'+item.id+'/'
    const bankRef='WX-PAY-'+key()
    const paidOn=(await call('teacher','workbench')).today
    await grant('teacher','progress')
    await call('finance',path+'register',{version:item.version,success:true,bankAmountCents:amountCents,bankRef,paidOn})
    const paid=await find('teacher','claim',claim.id,'progress','sent',ready.id)
    assert.deepEqual([paid.title,paid.paymentBatchId,paid.openable],['报账已付款',null,true])
    assert.equal(await remaining('teacher','progress'),0)
    assert.equal((await api.readMessage(paid.id)).objectId,claim.id)
    const expired=await call('finance','messages/'+ready.id+'/read',{})
    assert.deepEqual([expired.openable,expired.paymentBatchId],[false,null])
    const receipt=new FormData()
    receipt.append('version',String((await batch('finance')).items[0].version))
    receipt.append('file',new Blob([samplePdf(bankRef)],{type:'application/pdf'}),'隐私标记.pdf')
    await call('finance',path+'receipt',receipt)
    const [attached]=(await batch(maker)).items
    assert.ok(attached.canPost)
    await grant('teacher','progress')
    await call(maker,path+'post',{version:attached.version,entryDate:paidOn,
      debitCode:'教学支出',creditCode:'银行存款',summary:'隐私标记·联调入账'})
    const posted=await find('teacher','claim',claim.id,'progress','sent',paid.id)
    assert.deepEqual([posted.title,posted.paymentBatchId,posted.openable],['报账已入账',null,true])
    assert.equal(await remaining('teacher','progress'),0)
    const progress=await call('teacher','claims/'+claim.id+'/payment')
    assert.equal(progress.state,'posted')
    assert.doesNotMatch(JSON.stringify([ready,paid,posted,progress]),/隐私标记|WX-PAY-|bankRef|receiptName|cashierId/)
    console.log('PASS simulated WeChat cashier task, expired link, private paid and posted updates, one grant per send')
  }finally{
    if(created)await call('root','admin/users/'+created.id,{...account,enabled:false},200,'PUT')
    if(!spare)passes.delete(maker)
  }
}
async function workflows(){
  const overviewBefore=await call('root','admin/wechat/overview')
  const expected=new Set(['leave','repair','booking','meeting','announcement','claim'])
  const delivered=new Map()
  const tag=key().slice(0,7)
  const today=(await call('teacher','workbench')).today
  const day=n=>new Date(Date.parse(today+'T12:00:00Z')+n*86400000).toISOString().slice(0,10)
  const remaining=async(u,k='todo')=>sub(await wx(u),k).remaining
  const grant=async(u,k='todo')=>assert.ok(sub(await subscribe(u,k),k).remaining>0)
  const find=async(u,module,id,kind,delivery='sent',after=0)=>{
    for(let i=0;i<65;i++){
      const item=(await call(u,'messages')).items.find(m=>m.id>after && m.module===module && m.objectId===id && m.kind===kind)
      if(item?.delivery===delivery){
        const sent=results.filter(r=>r.id===item.id && r.result===0)
        assert.equal(sent.length,delivery==='sent'?1:0)
        if(sent.length){
          delivered.set(item.id,module)
          assert.equal(sent[0].recipient,identity(u))
          assert.equal(sent[0].template,'pilot_'+kind)
          assert.deepEqual([sent[0].title,sent[0].summary],[item.title,item.summary])
        }
        return item
      }
      if(item && !['retry','queued','sending'].includes(item.delivery))
        throw Error(module+' '+u+' expected '+delivery+' got '+item.delivery)
      await pause(150)
    }
    throw Error(module+' '+u+' did not reach '+delivery)
  }
  const action=(u,route,item,action,extra={})=>call(u,route+'/'+item.id+'/actions',{version:item.version,action,note:'隐私标记',...extra})
  // A token error may be retried. Both attempts reserve a single grant.
  await grant('head')
  scenarios.set(identity('head'),[42001])
  let back=-2
  const leave=async()=>{
    let date
    do{date=day(back--)}while((await call('teacher','leaves/check',{start:date+'T10:00',end:date+'T11:00'})).conflicts.length)
    return api.createLeave({requestId:key(),kind:'其他',start:date+'T10:00',end:date+'T11:00',reason:'隐私标记',acknowledge:true})
  }
  const l=await leave()
  const todo=await find('head','leave',l.id,'todo')
  assert.ok(todo.openable && authCount===2)
  assert.equal(await remaining('head'),0)
  await call('teacher','messages/'+todo.id+'/read',{},404)
  await grant('teacher','progress')
  await action('head','leaves',l,'approve')
  const approved=await find('teacher','leave',l.id,'progress')
  assert.ok((await api.readMessage(approved.id)).readAt)
  assert.equal((await call('head','messages/'+todo.id+'/read',{})).openable,false)
  console.log('PASS leave, token refresh, single debit across retries, cross-account read blocked and obsolete approval closed')

  await grant('admin')
  await grant('repairer')
  const r=await api.createRepair({title:'工单'+tag,place:'隐私标记',description:'隐私标记',requestId:key(),
    attachmentIds:[(await api.uploadAttachment('site.png')).id]})
  await find('admin','repair',r.id,'todo')
  await find('root','repair',r.id,'todo','inbox')
  await action('admin','repairs',r,'assign',{providerId:people.repairer})
  await find('repairer','repair',r.id,'todo')
  await find('teacher','repair',r.id,'progress','inbox')
  console.log('PASS repair dispatcher, assigned worker, unconsented administrator and exhausted owner stay in inbox')

  const venue=await call('admin','venues',{name:'模拟教室'+tag,location:'隐私标记',capacity:32,note:'',
    enabled:true,hours:[{days:[1,2,3,4,5,6,7],start:'08:00',end:'20:00'}],requestId:key()})
  const start=day(3)+'T10:00', end=day(3)+'T11:00'
  await grant('admin')
  await grant('teacher','progress')
  const b=await api.createBooking({venueId:venue.id,start,end,people:12,purpose:'隐私标记',requestId:key()})
  await find('admin','booking',b.id,'todo')
  await action('admin','bookings',b,'approve')
  await find('teacher','booking',b.id,'progress')
  const roster=names=>({unitIds:[],userIds:names.map(u=>people[u]),recipientIds:names.map(u=>people[u])})
  const announcement=(...names)=>call('admin','announcements',{title:'模拟通知'+key().slice(0,7),body:'隐私标记',due:day(4),requestId:key(),...roster(names)})
  await grant('teacher')
  const m=await call('admin','meetings',{title:'联调会议'+tag,place:venue.name,note:'隐私标记',start,end,
    opens:day(3)+'T09:45',closes:day(3)+'T10:15',...roster(['teacher']),requestId:key()})
  await find('teacher','meeting',m.id,'todo')
  await grant('teacher')
  const a=await announcement('teacher','head')
  const published=await find('teacher','announcement',a.id,'todo')
  await find('head','announcement',a.id,'todo','inbox')
  await grant('teacher')
  const remind={requestId:key(),userIds:[people.teacher]}
  for(let i=0;i<2;i++)await call('admin','announcements/'+a.id+'/remind',remind)
  const nudged=await find('teacher','announcement',a.id,'todo','sent',published.id)
  assert.match(nudged.title,/催办/)
  assert.ok(!(await api.readMessage(published.id)).openable)
  console.log('PASS venue approval, meeting invite, targeted announcement, per-recipient consent and deduplicated reminder')

  const roles=['head','finance','leader','principal']
  for(const role of roles)await grant(role)
  for(let i=0;i<4;i++)await grant('teacher','progress')
  // The same initial fixture used by repair-partner-check. Keep any published version intact.
  const budget=await api.getBudgetOptions()
  if(!budget.version)await call('finance','budgets',{year:budget.year,baseVersion:0,limitCents:50000000,
    reason:'微信付款隔离测试',warningPercent:80,
    units:[{unitId:budget.unitId,limitCents:50000000,projects:[{code:'TEST-01',name:'校园设备维修',limitCents:50000000}]}]})
  const form={category:'procurement',title:'耗材'+tag,description:'隐私标记',amountCents:36700,
    ruleVersion:(await api.precheck('procurement',36700)).ruleVersion,requestId:key(),materialCodes:['voucher'],
    attachmentIds:[(await api.uploadAttachment('voucher.pdf')).id],...await sampleBudget(api,36700)}
  const c=await api.submitClaim(form)
  assert.equal((await api.submitClaim(form)).id,c.id)
  let progress=0
  for(const [i,role] of roles.entries()){
    const task=await find(role,'claim',c.id,'todo')
    assert.ok(task.openable)
    await call(role,'claims/'+c.id+'/decisions',{stage:i+1,decision:'approved',opinion:'隐私标记'})
    const next=await find('teacher','claim',c.id,'progress','sent',progress)
    progress=next.id
    if(i===3)assert.match(next.title,/归档/)
  }
  assert.equal(await remaining('teacher','progress'),0)
  console.log('PASS repeat submit, four distinct approvers, four progress updates including archive')

  await paymentDelivery({claim:c,amountCents:form.amountCents,after:progress,grant,remaining,find})
  if(form.projectCode) {
    expected.add('purchase')
    await grant('head')
    await grant('teacher','progress')
    const order=await api.createPurchase({requestId:key(),title:'采购'+tag,supplier:'模拟供应商',
      amountCents:36700,reason:'隐私标记',...await sampleBudget(api,36700)})
    const pending=await find('head','purchase',order.id,'todo')
    assert.ok(pending.openable)
    await action('head','purchases',order,'reject')
    await find('teacher','purchase',order.id,'progress')
    assert.ok(!(await call('head','messages/'+pending.id+'/read',{})).openable)
    console.log('PASS purchase approval reminder, rejection progress and expired link')
  }

  await grant('other');await grant('other')
  scenarios.set(identity('other'),[43101,'unknown'])
  const denied=await announcement('other')
  await find('other','announcement',denied.id,'todo','failed')
  assert.equal(await remaining('other'),0)
  await grant('other')
  const lost=await announcement('other')
  const unknown=await find('other','announcement',lost.id,'todo','unknown')
  await grant('other')
  const [x,y]=await Promise.all([announcement('other'),announcement('other')])
  await pause(1800)
  const pair=(await call('other','messages')).items.filter(m=>m.module==='announcement' && [x.id,y.id].includes(m.objectId))
  assert.equal(pair.length,2)
  assert.equal(pair.filter(m=>m.delivery==='sent').length,1)
  const winner=pair.find(m=>m.delivery==='sent')
  await find('other','announcement',winner.objectId,'todo')
  assert.equal(results.filter(r=>r.id===unknown.id).length,1)
  assert.ok(!transportFault)
  // A confirmed transient failure is safe to retry, unless already read or disabled.
  scenarios.set(identity('other'),[-1,-1])
  for(const action of ['read','disable']){
    await grant('other')
    const test=await announcement('other')
    const waiting=await find('other','announcement',test.id,'todo','retry')
    if(action==='read')await call('other','messages/'+waiting.id+'/read',{})
    else await wx('other','/disable',{kind:'todo'})
    await find('other','announcement',test.id,'todo','skipped')
    assert.equal(results.filter(r=>r.id===waiting.id).length,1)
  }
  assert.ok(!transportFault)
  const overview=await call('root','admin/wechat/overview')
  assert.deepEqual(new Set(delivered.values()),expected)
  for(const module of expected) {
    const before=overviewBefore.modules.find(m=>m.module===module)?.sent??0
    const current=overview.modules.find(m=>m.module===module)?.sent
    assert.equal(current-before,[...delivered.values()].filter(name=>name===module).length,module+' send count')
  }
  assert.ok(overview.counts.unknown && overview.counts.failed && overview.counts.inbox)
  console.log('PASS refusal, uncertain outcome without replay, contention, read/disable cancels retry, verified module deltas',expected.size)
  if(process.argv.includes('--ui'))execFileSync(process.execPath,['scripts/wechat-ui.cjs'],{stdio:'inherit',windowsHide:true,timeout:100000})
  await wx('teacher','/unbind',{password:'wrong'},400)
  await api.unbindWechat(passes.get('teacher'))
  await call('teacher','auth/me',null,401)
  await wx(null,'/login',{code:issue('teacher')},409)
  await login('teacher')
  assert.ok(!(await wx('teacher')).bound)
  await wx('teacher','/bind',{password:passes.get('teacher'),code:issue('newid')})
  assert.equal(sub(await wx('teacher')).remaining,0)
  assert.ok(!results.some(r=>r.recipient===identity('newid')))
  console.log('PASS unbind revokes all sessions, old identity blocked, new binding empty. Mock accepted:',results.filter(x=>!x.result).length)
}
