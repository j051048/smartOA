// After build and scripts/mysql.ps1 -Action start -WechatTest. Isolated 13316 / 18080 / 18081.
// --ui uses built local assets with browser traffic pinned to the same loopback pilot.
import {strict as assert} from 'node:assert'
import {randomUUID as key} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {execFileSync} from 'node:child_process'
import {runWechatPilot} from './wechat-check.mjs'

const {compiledClaimPhoto,sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
const official='repairs/official', appId='wx1111111111111111', openId='fake_wx_repair_official'
const oauth=new Set(), captured=[], outcomes=new Map(), cases=[]
let access, stage='start'
const deliveries=(id,kind)=>captured.filter(item=>item.id===id&&(!kind||item.kind===kind))
function gateway(url,data,reply){
  const query=url.searchParams
  if(url.pathname==='/sns/oauth2/access_token'){
    assert.ok(query.get('appid')===appId && query.has('secret') && query.get('grant_type')==='authorization_code')
    reply(oauth.delete(query.get('code'))?
      {openid:openId,access_token:'SENSITIVE_SENTINEL',expires_in:7200,scope:'snsapi_base'}:{errcode:40029})
  }else if(url.pathname==='/cgi-bin/stable_token' && data.appid===appId){
    assert.ok(data.secret && data.grant_type==='client_credential')
    access=key()
    reply({access_token:access,expires_in:7200})
  }else if(url.pathname==='/cgi-bin/message/template/send'){
    assert.ok(access && query.get('access_token')===access)
    assert.ok(data.touser===openId && data.template_id==='pilot_official')
    assert.equal(data.miniprogram.appid,'wx0000000000000000')
    const link=data.miniprogram.pagepath.match(/^pages\/repair\/index\?id=(\d+)&assignment=(\d+)$/)
    assert.ok(link && !JSON.stringify(data).includes('隐私标记'))
    const id=Number(link[1]), assignment=Number(link[2])
    const kind=data.data.thing1.value
    assert.ok(['维修派单','维修催办','维修待办'].includes(kind))
    assert.match(data.data.time2.value,/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
    const result=outcomes.get(id)?.shift()??0
    captured.push({id,assignment,kind,result})
    reply(result==='unknown'?{}:{errcode:result,errmsg:'SENSITIVE_SENTINEL',msgid:captured.length})
  }else return false
  return true
}
async function eventually(description,read,match,ms=18000){
  const until=Date.now()+ms
  do{
    const data=await read()
    if(match(data))return data
    await wait(220)
  }while(Date.now()<until)
  throw Error('Timeout: '+description)
}
async function verify({api,compiledClient,pixel,call,wx,issue,origin,login,seed,people,passes,sessions}){
  const ui=process.argv.includes('--ui')?(await import('./repair-partner-ui.mjs')).checkUi:null
  stage='accounts'
  for(const user of ['teacher','admin','head','repairer','other','finance','leader','principal'])await login(user)
  await seed('vendor')
  const vendor=compiledClient(()=>pixel).api
  assert.equal((await vendor.wechatLogin(issue('vendor'))).id,people.vendor)
  await api.login('teacher',passes.get('teacher'))
  const password=passes.get('vendor')
  const status=()=>call('vendor',official)
  const unbind=()=>call('vendor',official+'/unbind',{password})
  if((await status()).bound)await unbind()
  const start=async()=>{
    const auth=await call('vendor',official+'/start',{})
    const url=new URL(auth.url)
    assert.equal(url.origin,'https://open.weixin.qq.com')
    assert.equal(url.searchParams.get('appid'),appId)
    assert.equal(url.searchParams.get('scope'),'snsapi_base')
    cases.push(['RepairOfficialStart',auth])
    const state=url.searchParams.get('state')
    assert.ok(state && Date.parse(auth.expiresAt)>Date.now())
    return state
  }
  async function callback(state,expected=200){
    const code=key().replaceAll('-','')
    oauth.add(code)
    // Never navigate a real OAuth URL. Only the pinned pilot receives these test credentials.
    const local=new URL('auth/repair-official/callback',origin)
    local.search=new URLSearchParams({state,code})
    const res=await fetch(local,{redirect:'error',signal:AbortSignal.timeout(8000)})
    const html=await res.text()
    assert.equal(res.status,expected)
    assert.match(res.headers.get('cache-control')||'',/no-store/)
    assert.ok(!/fake_wx_|openid|SENSITIVE_SENTINEL|access_token/i.test(html))
    if(expected===200){
      const proof=html.match(/<strong>(\d{8})<\/strong>/)
      assert.ok(proof)
      return proof[1]
    }
  }
  const bind=async()=>{
    const state=await start()
    const proof=await callback(state)
    await callback(state,400)
    const confirm=official+'/confirm'
    // Possession of a different live session for the same vendor must not redeem this proof.
    sessions.parallel=(await wx(null,'/login',{code:issue('vendor')})).token
    await call('parallel',confirm,{password,verifyCode:proof},400)
    await call('vendor',confirm,{password,verifyCode:proof==='11111111'?'22222222':'11111111'},400)
    const bound=await call('vendor',confirm,{password,verifyCode:proof})
    assert.ok(bound.enabled && bound.eligible && bound.bound && bound.boundAt)
    cases.push(['RepairOfficialStatus',bound])
    await call('vendor',official+'/start',{},409)
    return bound
  }
  await call('teacher',official,null,403)
  await call('repairer',official+'/start',{},403)
  await callback(key().replaceAll('-',''),400)
  assert.equal((await status()).bound,false)
  assert.ok((await wx('vendor')).bound)
  console.log('PASS miniapp identity separated from official account and non-vendor role blocked')
  const route=r=>'repairs/'+r.id
  const via=(r,user,expected=200)=>call(user,route(r)+'?assignment='+r.assignment,null,expected)
  const read=(r,user='admin')=>call(user,route(r))
  const act=(user,r,action,fields={},expected=200)=>call(user,route(r)+'/actions',{version:r.version,action,note:'',...fields},expected)
  const worker=(r,action,fields={})=>vendor.repairAction(r.id,{version:r.version,action,note:'',...fields})
  const assign=(r,providerId=people.vendor)=>act('admin',r,'assign',{providerId})
  const create=async()=>api.createRepair({title:'实训室投影仪风扇检修',place:'教学楼 A302',description:'隐私标记 · 运行十分钟后自动关机',
    requestId:key(),attachmentIds:[(await compiledClaimPhoto(api,'site.png',pixel.length)).id]})
  const upload=async name=>[(await vendor.uploadAttachment(name+'.png')).id]
  const dispatch=async outcome=>{
    const r=await create()
    if(outcome)outcomes.set(r.id,[outcome])
    return assign(r)
  }
  const delivery=(r,state)=>eventually(state+' for repair '+r.id,()=>read(r),job=>job.followup.delivery===state)
  const reject=r=>act('admin',r,'reject',{note:'结束隔离异常用例'})
  stage='unbound and decline'
  let r=await dispatch()
  await via(r,'vendor',403)
  assert.ok(['none','inbox'].includes(r.followup.delivery))
  assert.equal((await vendor.getRepair(r.id)).state,'assigned')
  await worker(r,'decline',{note:'当前没有匹配的备件'})
  r=await read(r)
  assert.ok(r.state==='new'&&r.followup.declined)
  assert.equal(deliveries(r.id).length,0)
  await readDenied(r)
  await reject(r)
  async function readDenied(job){
    await call('vendor',route(job),null,403)
    await act('vendor',job,'accept',{},403)
  }
  stage='official binding'
  if(ui){
    await ui('bind',sessions.vendor,{password,callback})
    assert.ok((await status()).bound)
  }else await bind()
  console.log('PASS unbound inbox, decline back to dispatcher, official OAuth and confirmed binding')

  stage='delivery outcomes and reassignment'
  for(const [result,expected] of [[43004,'denied'],['unknown','unknown']]){
    r=await delivery(await dispatch(result),expected)
    assert.equal(deliveries(r.id,'维修派单').length,1)
    const issue=async()=> (await call('admin','messages')).items.find(m=>
      m.module==='repair' && m.objectId===r.id && m.title==='服务号投递异常')
    await eventually('dispatcher delivery exception',issue,message=>message?.openable)
    assert.ok((await call('admin','workbench')).repairs.some(j=>j.id===r.id && j.todo))
    const prior=r
    const old=r.assignment
    r=await assign(r,people.repairer)
    assert.notEqual(r.assignment,old)
    assert.equal((await issue()).openable,false)
    await readDenied(r)
    await via(prior,'vendor',403)
    await reject(r)
  }
  const old=await delivery(await dispatch(-1),'retry')
  const reassigned=await assign(old,people.repairer)
  const restored=await delivery(await assign(reassigned),'sent')
  await via(old,'vendor',403)
  await via(restored,'vendor')
  await reject(restored)
  if(ui)await ui('stale',sessions.vendor,old)
  console.log('PASS official denial and uncertain result recorded, stale links blocked even after reassignment back')
  stage='manual and automatic reminder'
  r=await delivery(await dispatch(),'sent')
  assert.equal((await via(r,'vendor')).id,r.id)
  assert.equal((await vendor.getRepair(r.id,r.assignment)).id,r.id)
  await via(r,'teacher',403)
  assert.equal(deliveries(r.id,'维修派单')[0].assignment,r.assignment)
  const remind=route(r)+'/remind'
  await call('other',remind,{version:r.version},403)
  r=await eventually('unaccepted dispatch SLA',()=>read(r),v=>v.overdue&&v.reminders.some(a=>a.automatic))
  assert.ok(r.followup.canRemind)
  assert.ok((await call('admin','repairs')).some(v=>v.id===r.id&&v.overdue))
  await eventually('official automatic nudge',()=>deliveries(r.id,'维修催办'),a=>a.length===1)
  if(ui)await ui('admin',sessions.admin,r)
  else await call('admin',remind,{version:r.version})
  r=await read(r)
  await call('admin',remind,{version:r.version},409)
  assert.ok(!r.followup.canRemind && r.followup.count===2)
  assert.equal(r.reminders.filter(n=>n.automatic).length,1)
  cases.push(['Repair',r])
  await eventually('manual nudge',()=>deliveries(r.id,'维修催办'),a=>a.length===2)
  const assigned=r
  if(ui){
    await ui('entry',sessions.vendor,r)
    r=await vendor.getRepair(r.id)
  }else r=await worker(r,'accept')
  assert.equal(r.state,'checking')
  await call('admin',remind,{version:assigned.version},409)
  assert.equal(r.followup.count,0)
  assert.equal(deliveries(old.id).filter(t=>t.assignment===old.assignment).length,1)
  for(const t of captured.filter(c=>c.result===43004||c.result==='unknown'))
    assert.equal(deliveries(t.id,'维修派单').length,1)
  console.log('PASS overdue assignment visible to admin, one automatic and one manual nudge, duplicates and stale version blocked')

  stage='quote, approval and progress'
  const quote=async (job,cents)=>worker(job,'quote',{amountCents:cents,basis:'维保备件单价与安装工时清单',note:'更换风扇并清理风道',attachmentIds:await upload('quote')})
  const due=r.followup.dueAt
  await act('vendor',r,'progress',{note:''},400)
  r=await worker(r,'progress',{note:'已到场，检查风扇轴承'})
  assert.ok(due && due===r.followup.dueAt)
  r=await quote(r,15000)
  assert.equal(r.state,'pricing')
  await act('teacher',r,'approve',{},403)
  await act('vendor',r,'progress',{note:'试图越过报价审批'},403)
  const first=r
  r=await act('head',r,'return',{note:'核对合同折扣后重新报价'})
  r=await quote(r,12850)
  await act('head',first,'approve',{},409)
  r=await act('head',r,'approve',{note:'同意按折后价格维修'})
  assert.ok(r.state==='working'&&r.amountCents===12850&&r.quoteVersion===2)
  const working=r
  if(ui)await ui('vendor',sessions.vendor,r)
  else await worker(r,'progress',{note:'配件已到，正在更换散热风扇。',attachmentIds:await upload('progress')})
  r=await api.getRepair(r.id)
  assert.equal(r.followup.dueAt,working.followup.dueAt)
  assert.equal(r.events.at(-1).action,'progress')
  assert.equal(r.events.at(-1).files.length,1)
  const progressFile=r.events.at(-1).files[0].id
  cases.push(['Repair',r])
  await act('vendor',working,'finish',{note:'过期工单版本',attachmentIds:[]},409)
  await act('other',r,'progress',{note:'无权跟进'},403)
  r=await worker(r,'finish',{note:'已更换风扇，完成通电测试。',attachmentIds:await upload('done')})
  assert.equal(r.state,'accepting')
  await act('vendor',r,'confirm',{},403)
  r=await act('teacher',r,'rework',{note:'请补充持续运行记录'})
  r=await worker(r,'finish',{note:'持续运行 30 分钟，风扇正常。',attachmentIds:await upload('reworked')})
  r=await act('teacher',r,'confirm',{note:'已核实现场运行正常'})
  assert.equal(r.state,'closed')
  console.log('PASS paid quote returned and approved, progress with photo retains deadline, rework and acceptance',r.no)

  stage='repair claim'
  r=await act('teacher',r,'convert')
  const bill=await api.getRepairDraft(r.id)
  assert.equal(bill.amountCents,12850)
  assert.equal(bill.source.files.length,2)
  assert.ok(!bill.source.files.some(f=>f.id===progressFile))
  cases.push(['RepairDraft',bill])
  const budget=await api.getBudgetOptions()
  if(!budget.version)await call('finance','budgets',{year:budget.year,baseVersion:0,limitCents:50000000,reason:'外协报修隔离测试',warningPercent:80,
    units:[{unitId:budget.unitId,limitCents:50000000,projects:[{code:'TEST-01',name:'校园设备维修',limitCents:50000000}]}]})
  const {amountCents,title,category,description,repairId}=bill
  const form={amountCents,title,category,description,repairId,requestId:key(),...await sampleBudget(api,amountCents),
    ruleVersion:(await api.precheck('repair',amountCents)).ruleVersion,materialCodes:['voucher'],
    attachmentIds:[(await api.uploadAttachment('voucher.pdf')).id]}
  await call('teacher','claim-drafts',{...form,amountCents:12851},409)
  const draft=await api.createClaimDraft(form)
  let claim=await api.submitClaimDraft(draft.id,{version:draft.version})
  assert.ok(claim.budget.state==='held' && claim.repair.id===r.id)
  await call('vendor','claims/'+claim.id,null,403)
  for(const [i,role] of ['head','finance','leader','principal'].entries()){
    assert.equal(claim.stage,i+1)
    claim=await call(role,'claims/'+claim.id+'/decisions',{stage:i+1,decision:'approved',opinion:'核对维修结算单据和现场记录'})
  }
  assert.ok(claim.state==='archived' && claim.budget.state==='spent' && claim.amountCents===12850)
  assert.equal((await api.getRepair(r.id)).claimState,'archived')
  console.log('PASS locked repair bill, cross-device draft, four approvals, archived with spent budget',claim.archiveNo)

  stage='provider revocation'
  const profile=(await call('admin','repairs/providers')).find(p=>p.id===people.vendor)
  const {company,contact,phone,expiresOn}=profile
  const update=enabled=>call('admin','repairs/providers/'+profile.id,{enabled,company,contact,phone,expiresOn})
  const revoked=await delivery(await dispatch(),'sent')
  try{
    await update(false)
    assert.ok(!(await status()).eligible && !(await status()).bound)
    await call('vendor',official+'/start',{},403)
    await readDenied(revoked)
  }finally{await update(true)}
  await bind()
  await via(revoked,'vendor',403)
  await readDenied(revoked)
  await reject(revoked)
  stage='unbind'
  const final=await delivery(await dispatch(),'sent')
  await via(final,'vendor')
  assert.ok(!(await unbind()).bound)
  assert.ok((await wx('vendor')).bound)
  await via(final,'vendor',403)
  await reject(final)
  console.log('PASS roster removal cancels access; restoring a provider or unlinking official does not revive links')
  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    execFileSync('python',['-B','-c',[
      'import sys,json,jsonschema',
      "with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']",
      'for name,row in json.load(sys.stdin.buffer):',
      "  schema={'$ref':'#/components/schemas/'+name,'components':components}",
      '  for issue in jsonschema.Draft202012Validator(schema).iter_errors(row): raise AssertionError((name,issue.json_path,issue.validator))',
    ].join('\n')],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
    console.log('PASS OpenAPI repair details and claim source')
  }
}
runWechatPilot({gateway,verify}).catch(err=>{
  const location=err.stack?.split('\n').filter(s=>/repair-partner-(check|ui)\.mjs:\d+/.test(s)).slice(0,3)
  const detail=/^Timeout: |^repairs\/[a-z0-9/]+ HTTP |^claims\/\d+\/decisions HTTP /.test(err.message)?err.message.split(' ').slice(0,5).join(' '):err.name
  console.error('FAIL',stage,detail,location)
  process.exitCode=1
})
