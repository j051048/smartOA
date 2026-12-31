// Runs behind the private school.test gateway only. No local pilot, WeChat or external services.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,createHmac,randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'
import {verifyCommercial} from './license-journey.mjs'

const school='隔离验收学校',reason='请更换模糊的签收单。',note='已更换清晰签收单，保留原发票。'
const amountCents=12850,limitCents=100000,projectCode='LAB-01'
const people=[
  ['teacher','黄老师','实验中心','经办教师'],['head','王主任','实验中心','部门负责人'],
  ['finance','郑会计','校办','财务人员'],['leader','董副校长','校办','分管领导'],
  ['principal','曾校长','校办','校领导'],['other','张老师','校办','经办教师'],
  ['cashier','刘出纳','校办','财务人员'],
]
const approvers=people.slice(1,5)
const hash=data=>createHash('sha256').update(data).digest('hex')
const python=process.platform==='win32'?'python':'python3'

// Run on the source and on the isolated restored server. Keep only hashes in the recovery proof.
async function archiveProof(api,step,sheet,originals,receipt,expected){
  const {claim,sha256}=sheet,path='claims/'+claim.id+'/archive-evidence'
  step('sealed archive and historical reprint')
  const sealed=await api('finance',path)
  assert.equal(sealed.state,'sealed')
  assert.equal(sealed.format,1)
  assert.equal(sealed.revisionId,claim.id)
  assert.equal(sealed.archiveNo,claim.archiveNo)
  assert.match(sealed.sha256,/^[a-f0-9]{64}$/)
  assert.equal(sheet.evidenceVersion,sealed.format)
  assert.equal(sha256,sealed.sha256)
  if(expected)assert.equal(sha256,expected.manifest)
  assert.equal(sealed.school,sheet.school)
  assert.deepEqual(sealed.claim,claim)
  const reprint=await api('finance','claims/'+claim.id+'/archive-document',{kind:'annotated'})
  assert.deepEqual(reprint,sheet)
  assert.equal(sealed.reviews.policy.version,claim.ruleVersion)
  assert.equal(sealed.reviews.review.claimAmountCents,claim.amountCents)
  assert.deepEqual(sealed.reviews.flow.stages,[1,2,3,4])
  assert.deepEqual(sealed.reviews.flow.requiredStages,[1,2,3,4])
  assert.ok(sealed.reviews.flow.requiredVersion>0)
  assert.ok(sealed.reviews.clearance.history.some(h=>h.item.key==='receipt-'+claim.attachments[1].id && h.decision==='manual'))
  assert.ok(sealed.payments.some(p=>p.hasReceipt && p.receiptSha256===hash(receipt) && p.vouchers.length))

  step('frozen originals and preview pages')
  const parts=sealed.parts.filter(p=>p.kind==='original')
  assert.deepEqual(parts.map(p=>p.attachmentId),claim.attachments.map(a=>a.id))
  assert.deepEqual(parts.map(p=>p.sha256),originals.map(hash))
  for(const part of sealed.parts.filter(p=>p.kind!=='reviews')){
    const data=await api('finance',path+'/parts/'+part.no)
    assert.equal(data.length,part.size)
    assert.equal(hash(data),part.sha256)
  }
  for(const who of ['teacher','root','other']){
    await api(who,path,undefined,403)
    await api(who,path+'/parts/'+parts[0].no,undefined,403)
    await api(who,path+'/package',undefined,403)
  }
  step('verify archive package offline')
  const zip=await api('finance',path+'/package')
  const verifier=fileURLToPath(new URL('./verify-archive.py',import.meta.url))
  execFileSync(python,['-B','-c',
    'import io,runpy,sys;runpy.run_path(sys.argv[1])["verify"](io.BytesIO(sys.stdin.buffer.read()),sys.argv[2])',
    verifier,sha256],{input:zip,windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:15000})
  // The ZIP timestamp and live payment appendix can change. Compare the frozen content and actual reprint response.
  const summary={manifest:sha256,reprint:hash(JSON.stringify(reprint)),originals:parts.map(p=>p.sha256),
    reviews:hash(JSON.stringify(sealed.reviews))}
  if(expected)assert.deepEqual(summary,expected)
  return summary
}

// Fill the actual school template, as in approval-check.mjs. No credential files or CLI arguments.
function workbook(template,rows){
  return execFileSync(python,['-B','-c',[
    'from openpyxl import load_workbook','from io import BytesIO','import sys,json,base64',
    'data=json.loads(sys.stdin.buffer.read())','book=load_workbook(BytesIO(base64.b64decode(data["template"])))',
    'for i,row in enumerate(data["rows"],2):','    for j,value in enumerate(row,1): book.worksheets[0].cell(i,j,value)',
    'out=BytesIO()','book.save(out)','sys.stdout.buffer.write(out.getvalue())'
  ].join('\n')],{input:JSON.stringify({template:template.toString('base64'),rows}),windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:15000})
}

function upload(data,name,digest){
  const form=new FormData()
  form.append('file',new Blob([data],{type:name.endsWith('.pdf')?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),name)
  if(digest)form.append('digest',digest)
  return form
}

// Test-only policy. There is no implicit confirmation in a real school.
function rules(pending){
  const req=(code,label)=>({code,label,min:1,max:1})
  const requirements={
    procurement:[req('invoice','发票'),req('receipt','签收单')],
    repair:[req('invoice','发票'),req('repair_detail','维修明细')],
    rental:[req('invoice','发票'),req('contract','合同')],
    service:[req('invoice','发票'),req('acceptance','验收单')],
    travel:[req('itinerary','行程单')]
  }
  return pending.rules.map(r=>({...r,requirements:requirements[r.category],confirmed:true}))
}

// Verify leave history, school grants, original bytes and accounting before and after an isolated restore.
async function meetingProof(api,step,ids,expected){
  step('school meeting and follow-up')
  const pdfs=[5,6,7].map(i=>samplePdf(i))
  let id=expected?.id
  if(!expected){
    const file=async (who,i)=>(await api(who,'attachments',upload(pdfs[i],'meeting-'+i+'.pdf'))).id
    const {now}=await api('root','meetings/audience')
    const at=n=>new Date(Date.parse(now+'Z')+n*60000).toISOString().slice(0,16)
    const due=at(2880).slice(0,10)
    const meeting=await api('root','meetings',{title:'教研周安排',place:'教研组',note:'准备资料',
      opens:at(-10),start:at(-5),end:at(60),closes:at(30),requestId:randomUUID(),userIds:[ids.teacher],
      unitIds:[],recipientIds:[ids.teacher],attachmentIds:[await file('root',0)]})
    id=meeting.id
    const minutes=await api('root','meetings/'+id+'/minutes',{body:'按分工整理资料。',requestId:randomUUID(),
      attachmentIds:[await file('root',1)],tasks:[{title:'资料归集',assigneeId:ids.teacher,due},
        {title:'课件审阅',assigneeId:ids.head,due}]})
    const task=minutes.tasks.find(t=>t.assigneeId===ids.teacher)
    const path='meetings/tasks/'+task.id+'/actions'
    const submitted=await api('teacher',path,{action:'feedback',requestId:randomUUID(),version:task.version,
      attachmentIds:[await file('teacher',2)],note:'资料已整理归档。'})
    await api('root',path,{action:'accept',requestId:randomUUID(),version:submitted.version,note:'材料齐全。'})
  }
  step('compare meeting evidence')
  const {minutes,files,tasks}=await api('teacher','meetings/'+id)
  assert.equal(tasks.length,1)
  assert.equal(tasks[0].state,'accepted')
  const item=await api('root','meetings/tasks/'+tasks[0].id)
  assert.deepEqual(item.events.map(e=>e.action),['assign','feedback','accept'])
  const linked=[files[0],minutes.files[0],item.events[1].files[0]]
  for(const [i,file] of linked.entries()){
    const path='attachments/'+file.id
    assert.deepEqual(await api(i===2?'root':'teacher',path),pdfs[i])
    await api('head',path,undefined,403)
  }
  const digest=hash(JSON.stringify([minutes,files,item,pdfs.map(hash)]))
  if(expected)assert.equal(digest,expected.digest)
  return {id,digest,bytes:pdfs.reduce((sum,f)=>sum+f.length,0)}
}

async function leaveProof(api,step,expected) {
  step('school leave settings')
  const pdf=samplePdf(4), year=2025, kind='年假'
  const settings=()=>api('root','leaves/policy?year='+year)
  let id=expected?.id
  if(!expected){
    const rule={kind,limitMinutes:960,proofMinutes:1,leaderMinutes:240,principalMinutes:480}
    const config=await api('root','leaves/policy',{year,version:(await settings()).version,rule})
    const proof=await api('teacher','attachments',upload(pdf,'leave.pdf'))
    step('school leave request')
    const period={kind,start:'2025-06-09T08:00',end:'2025-06-10T12:00'}
    let row=await api('teacher','leaves',{...period,reason:'请假材料恢复验收',requestId:randomUUID(),
      proofIds:[proof.id],policyVersion:config.version})
    id=row.id
    assert.equal(row.workMinutes,720)
    for(const [who,action] of [['head','approve'],['leader','approve'],['principal','approve'],['teacher','report'],['head','confirm']]){
      step('school leave '+who+' '+action)
      row=await api(who,'leaves/'+id+'/actions',{action,version:row.version,
        ...(action==='report'?{actualEnd:'2025-06-09T16:00'}:{})})
    }
  }
  step('compare school leave and proof')
  const {now,...item}=await api('teacher','leaves/'+id)
  assert.equal(item.state,'closed')
  assert.equal(item.workMinutes,360)
  assert.equal(item.events.length,6)
  const path='attachments/'+item.proofs[0].id
  assert.deepEqual(await api('teacher',path),pdf)
  await api('root',path,undefined,403)
  await api('other',path,undefined,403)
  const report=await api('teacher','leaves/attendance?year='+year+'&month=6&mine=true')
  const entry=report.entries.find(r=>r.kind===kind)
  assert.deepEqual([entry.usedMinutes,entry.closedMinutes,entry.remainingMinutes],[360,360,600])
  const digest=hash(JSON.stringify([item,report,await settings(),hash(pdf)]))
  if(expected)assert.equal(digest,expected.digest)
  return {id,digest,bytes:pdf.length}
}

export async function verifySchoolJourney({call,authority,admin,staff,expected,step,screen,fixture}){
  assert.equal(authority,'school.test:18486')
  const tokens={},ids={},names=people.map(([who])=>who)
  const credentials=who=>who==='root'?{username:'school_admin',password:admin}:
    {username:'qa_'+who,password:createHmac('sha256',staff).update(who).digest('hex')}
  const temporary=who=>({...credentials(who),password:createHmac('sha256',staff).update('temporary:'+who).digest('hex')})
  async function api(who,path,data,status=200,method){
    const headers={Origin:'https://'+authority}
    if(who)headers.Authorization='Bearer '+tokens[who]
    let body
    if(data!==undefined){
      if(data instanceof FormData){
        const res=new Response(data)
        headers['Content-Type']=res.headers.get('content-type')
        body=Buffer.from(await res.arrayBuffer())
      }else{
        headers['Content-Type']='application/json'
        body=Buffer.from(JSON.stringify(data))
      }
      headers['Content-Length']=body.length
    }
    const result=await call('/api/v1/'+path,{method:method??(body?'POST':'GET'),body,headers})
    if(result.status!==status)step(path.split('?')[0].replace(/[^a-zA-Z0-9]/g,' ')+' HTTP '+result.status)
    assert.equal(result.status,status)
    if(status!==200)return
    if(path.startsWith('admin/commercial/statement/export?'))return result.body
    if(path.startsWith('attachments/'))assert.equal(result.headers['cache-control'],'no-store')
    return result.headers['content-type']?.includes('application/json')?JSON.parse(result.body):result.body
  }
  async function login(who){
    if(!expected && (who!=='root'||fixture?.initialPassword)){
      const first=who==='root'?{...credentials(who),password:fixture.initialPassword}:temporary(who)
      const challenge=await api(null,'auth/login',first)
      assert.deepEqual(challenge,{passwordChangeRequired:true})
      const change={...first,newPassword:credentials(who).password}
      if(screen && who==='teacher')await screen('login',null,change)
      else{
        const result=await api(null,'auth/login',change)
        assert.ok(result.token)
        tokens[who]=result.token
        await api(who,'auth/logout',{})
      }
      await api(null,'auth/login',first,401)
    }
    const session=await api(null,'auth/login',credentials(who))
    assert.ok(session.token)
    tokens[who]=session.token
    const me=await api(who,'auth/me')
    assert.equal(me.username,credentials(who).username)
    ids[who]=me.id
  }
  const setup=()=>api('root','admin/onboarding')
  const unit=report=>report.units.find(u=>u.name==='实验中心')
  const center=()=>api('root','admin/approval-center')
  const print=(who,id,status)=>api(who,'claims/'+id+'/archive-document',{kind:'print'},status)
  step('school login')
  await login('root')
  if(fixture?.checkIdentity)await fixture.checkIdentity(api)
  step('initial quality set')
  const qualityPath='admin/models/quality'
  let quality=await api('root',qualityPath)
  assert.ok(quality.dataset.digest && quality.dataset.samples.length>=8)
  assert.deepEqual(quality.runs,[])
  if(!expected){
    const original=quality.dataset.digest
    await api('root',qualityPath+'/sample',{scene:'voucher',field:'SIGNATURE',fact:'MISSING',expected:true})
    quality=await api('root',qualityPath)
    assert.notEqual(quality.dataset.digest,original)
  }
  const signature=quality.dataset.samples.find(s=>s.source==='manual' && s.scene==='voucher' && s.field==='SIGNATURE')
  assert.ok(signature?.active && signature.expected && signature.request.facts.SIGNATURE==='MISSING')
  if(!expected){
    step('initial onboarding')
    const initial=await setup()
    assert.equal(initial.school,school)
    assert.ok(initial.formal && initial.confirmed===0 && initial.units.length===1 && !initial.units[0].ready)
    assert.ok(!initial.budgetEnabled && !initial.budgetPublished)
    const maintenance=await api('root','admin/maintenance')
    assert.ok(!maintenance.purgeEnabled && maintenance.retentionDays===30)
    await api('root','admin/maintenance',{action:'apply'},409)
    if(screen)await screen('empty',tokens.root)
    const modules=await api('root','auth/modules')
    await api('root','admin/modules',{...modules,budgets:true})
    step('school departments')
    const codes={'实验中心':'LAB','校办':'OFFICE'}
    for(const [name,code] of Object.entries(codes)){
      await api('root','admin/units',{parentId:initial.units[0].id,code,name})
    }
    step('XLSX staff import')
    const rows=people.map(([who,name,department,role])=>{
      const {username,password}=temporary(who)
      return [username,name,codes[department],role,password,'是']
    })
    const sheet=workbook(await api('root','admin/staff-import/template'),rows)
    if(screen)await screen('import',tokens.root,{sheet,count:people.length})
    else{
      const preview=await api('root','admin/staff-import/preview',upload(sheet,'staff.xlsx'))
      assert.equal(preview.valid,people.length)
      assert.ok(preview.digest && rows.every(row=>!JSON.stringify(preview).includes(row[4])))
      const result=await api('root','admin/staff-import/confirm',upload(sheet,'staff.xlsx',preview.digest))
      assert.equal(result.created,people.length)
    }
  }
  step('staff logins and isolation')
  for(const who of names)await login(who)
  if(!expected){
    step('revoke both sessions on disable and reset')
    const key='admin/users/'+ids.other
    const {name,unitId,roles}=await api('other','auth/me')
    const profile={name,unitId,roles,enabled:true}
    const edit=patch=>api('root',key,{...profile,...patch},200,'PUT')
    const checkRevoked=async patch=>{
      tokens.second=(await api(null,'auth/login',credentials('other'))).token
      await edit(patch)
      for(const who of ['other','second'])await api(who,'auth/me',undefined,401)
    }
    await checkRevoked({enabled:false})
    await api(null,'auth/login',credentials('other'),401)
    await edit({})
    tokens.other=(await api(null,'auth/login',credentials('other'))).token
    await checkRevoked({password:temporary('other').password})
    await api(null,'auth/login',credentials('other'),401)
    await login('other')
  }
  for(const path of ['admin/directory','admin/onboarding','admin/maintenance','admin/approval-center','admin/staff-import/template',qualityPath,'budgets'])
    await api('teacher',path,undefined,403)
  await api('root','budgets',undefined,403)
  const department=unit(await setup()),unitId=department.id
  const route=c=>c.routes.find(r=>r.unitId===unitId)
  const expectedIds=approvers.map(([who])=>ids[who])
  const rulePath='admin/approval-center/rules', ruleName='实验中心小额采购'
  const rule={id:0,version:0,unitId,name:ruleName,enabled:true,category:'procurement',
    minCents:amountCents,maxCents:amountCents+1,stages:[1,2,3,4],coSigners:[]}
  const pdfs=[1,2,3].map(samplePdf)
  let previous=expected?.previous,id=expected?.id
  if(!expected){
    step('four approvers')
    assert.ok(!department.ready && department.staff===2 && department.teachers===1)
    const request={unitId,version:route(await center()).version,approvers:expectedIds,reason:'隔离校验四级审批岗位'}
    await api('root','admin/approval-center/routes',request)
    await api('root','admin/approval-center/routes',request,409)
    const routed=unit(await setup())
    assert.ok(!routed.ready && routed.routed===1 && routed.applicants[0].path.length===4)
    step('formal policy')
    const [pending]=await api('root','admin/material-policies')
    assert.ok(pending.formal && pending.rules.length===5 && pending.rules.every(r=>!r.confirmed))
    step('teacher policy reminder')
    const waiting=await api('teacher','claim-drafts',{category:'procurement',title:'',description:'',amountCents,
      requestId:randomUUID(),ruleVersion:pending.version,attachmentIds:[],materialCodes:[]})
    const reminder='claim-drafts/'+waiting.id+'/policy-reminder', current={version:waiting.version}
    const inbox='admin/material-policies/reminders'
    await api('teacher',inbox,undefined,403)
    await api('finance',inbox,undefined,403)
    await api('other',reminder,current,403)
    await api('teacher',reminder,{version:waiting.version+1},409)
    await api('teacher',reminder,{...current,category:'repair'},400)
    assert.deepEqual(await api('root',inbox),[])
    const states=await Promise.all([1,2].map(()=>api('teacher',reminder,current)))
    assert.deepEqual(states.map(x=>x.state).sort(),['already','sent'])
    const band=pending.rules.find(r=>r.category==='procurement')
    assert.deepEqual(await api('root',inbox),[{category:'procurement',fromCents:band.fromCents,toCents:band.toCents,
      requesters:1,ruleVersion:pending.version}])
    if(screen){
      await screen('blocked',tokens.teacher,{id:waiting.id})
      current.version=(await api('teacher','claim-drafts/'+waiting.id)).version
      await screen('reminders',tokens.root)
    }
    const policy=await api('root','admin/material-policies',{baseVersion:pending.version,formal:true,confirmFormal:true,
      name:'隔离验收五类材料制度',basis:'合成演练，仅供学校模式验收',rules:rules(pending)})
    assert.deepEqual(await api('root',inbox),[])
    assert.deepEqual(await api('teacher',reminder,current),{state:'ready',ruleVersion:policy.version})
    const configured=await setup()
    assert.ok(configured.confirmed===5 && configured.budgetEnabled && !configured.budgetPublished && !unit(configured).ready)
    step('budget publication')
    const options=await api('teacher','budgets/options')
    assert.equal(options.version,0)
    const budget=await api('finance','budgets',{year:options.year,baseVersion:0,limitCents,warningPercent:80,reason:'隔离验收项目预算',
      units:[{unitId,limitCents,projects:[{code:projectCode,name:'实验材料',limitCents}]}]})
    const ready=await setup(), coverage=unit(ready).coverage
    assert.deepEqual(ready.requiredStages,[1,2,3,4])
    assert.ok(unit(ready).ready && coverage.complete && coverage.passed===5 && coverage.total===5 && coverage.eligible===1)
    assert.deepEqual(coverage.budgets,Array(5).fill('partial'))
    assert.ok(coverage.warnings.some(w=>w.area==='差旅'))
    const other=ready.units.find(u=>u.applicants.some(a=>a.id===ids.other))
    assert.ok(other && !other.ready && !other.coverage.complete && other.coverage.passed===0 && other.coverage.total===5)
    if(screen)await screen('ready',tokens.root,{unitId,expectedIds})
    step('all applicants, categories and one-cent wildcard boundary')
    const boundaryName='全类别单分金额检查'
    const boundary=(await api('root',rulePath,{...rule,name:boundaryName,category:'*',reason:'验收全校逐档检查'}))
      .rules.find(r=>r.name===boundaryName)
    const matrix=unit(await setup()).coverage
    assert.ok(matrix.complete && matrix.total===15 && matrix.passed===15)
    const exact=matrix.spans.filter(r=>r.ruleId===boundary.id)
    assert.equal(new Set(exact.map(s=>s.category)).size,5)
    assert.ok(exact.every(s=>s.fromCents===amountCents && s.toCents===amountCents))
    await api('root',rulePath,{...boundary,enabled:false,reason:'验证停用后重新检查'})
    assert.equal(unit(await setup()).coverage.total,5)
    step('upload and draft submission')
    const file=async i=>(await api('teacher','attachments',upload(pdfs[i-1],'proof-'+i+'.pdf'))).id
    const invoice=await file(1)
    const submit=async(receipt,change={})=>{
      const details={category:'procurement',title:'实验耗材采购',description:'隔离验收合成凭证',
        requestId:randomUUID(),ruleVersion:policy.version,amountCents,budgetYear:budget.year,budgetVersion:budget.version,projectCode}
      const body={...details,attachmentIds:[invoice,receipt],materialCodes:['invoice','receipt'],...change}
      let draft
      if(change.previousId)draft=await api('teacher','claim-drafts',body)
      else if(!screen)draft=await api('teacher','claim-drafts/'+waiting.id,{...body,...current})
      else{
        step('same draft after confirmation, add missing receipt')
        const path='claim-drafts/'+waiting.id
        const partial=await api('teacher',path,{...details,...current,attachmentIds:[invoice],materialCodes:['invoice']})
        await api('teacher',path+'/submit',{version:partial.version},400)
        assert.equal((await api('finance','budgets')).balance.heldCents,0)
        await screen('supplement',tokens.teacher,{id:waiting.id,receipt:pdfs[1]})
        draft=await api('teacher',path)
        assert.equal(draft.id,waiting.id)
        assert.ok(draft.version>partial.version)
        assert.deepEqual(draft.attachments.map(x=>x.code),['invoice','receipt'])
      }
      const path='claim-drafts/'+draft.id+'/submit'
      await api('other',path,{version:draft.version},403)
      const claim=await api('teacher',path,{version:draft.version})
      const replay=await api('teacher',path,{version:draft.version})
      assert.equal(replay.id,claim.id)
      assert.equal(claim.budget.state,'held')
      assert.equal((await api('finance','budgets')).balance.heldCents,amountCents)
      return claim
    }
    const decide=(claim,stage,decision='approved',status=200)=>api(approvers[stage-1][0],'claims/'+claim.id+'/decisions',
      {stage,decision,opinion:decision==='rejected'?reason:'已核对本版凭证，通过。'},status)
    step('school rule, snapshot and resubmission')
    const fixed=(await center()).required
    assert.deepEqual(fixed.stages,[1,2,3,4])
    for(const stages of [[1,2],[1,2,3],[1,2,4]]){
      await api('root','admin/approval-center/required',{version:fixed.version,stages,reason:'验证学校必经岗位锁定'},409)
      for(const category of ['procurement','*'])await api('root',rulePath,
        {...rule,stages,category,reason:'验证指定类别和通用规则均不能跳级'},409)
    }
    const legacyName='旧版两级规则'
    const inactive=(await api('root',rulePath,{...rule,name:legacyName,enabled:false,stages:[1,2],
      reason:'模拟已停用的旧规则'})).rules.find(r=>r.name===legacyName)
    assert.equal(inactive.enabled,false)
    await api('root',rulePath,{...inactive,enabled:true,reason:'验证旧规则不能再次启用'},409)
    const active=(await api('root',rulePath,{...rule,reason:'合成小额采购路径'})).rules.find(r=>r.name===ruleName)
    assert.ok(active?.enabled && active.version===1)
    await api('root',rulePath,{...active,stages:[1,2,4],reason:'验证修改不能跳级'},409)
    const preview=await api('root','admin/approval-center/preview',{ownerId:ids.teacher,category:'procurement',amountCents})
    assert.deepEqual(preview.steps.filter(s=>s.kind==='primary').map(s=>s.stage),rule.stages)
    const first=await submit(screen?undefined:await file(2))
    await api('teacher',reminder,current,409)
    previous=first.id
    assert.equal(first.flow.ruleName,ruleName)
    assert.deepEqual(first.flow.steps.map(s=>s.stage),rule.stages)
    const early={stage:1,version:first.flow.version,decision:'approved',opinion:'验证主审岗位防绕过'}
    await api('head','claims/'+previous+'/decisions',{...early,stage:4},409)
    await api('principal','claims/'+previous+'/decisions',early,403)
    await api('root',rulePath,{...active,enabled:false,reason:'下一版恢复默认四级审批'})
    const pinned=await api('teacher','claims/'+previous)
    assert.deepEqual(pinned.flow,first.flow)
    assert.equal(first.revision,1)
    await print('teacher',previous,409)
    step('finance return and budget release')
    await decide(first,1,'approved',409)
    const headSigned=await api('head','claims/'+previous+'/decisions',
      {stage:1,version:first.flow.version,decision:'approved',opinion:'已核对本版凭证，通过。'})
    const returned=await api('finance','claims/'+previous+'/decisions',
      {stage:2,version:headSigned.flow.version,decision:'rejected',opinion:reason})
    assert.ok(returned.state==='rejected' && returned.budget.state==='released')
    assert.equal((await api('finance','budgets')).balance.availableCents,limitCents)
    step('replacement and resubmission')
    const replacement=await file(3)
    const next=await submit(replacement,{previousId:previous,resubmissionNote:note})
    id=next.id
    assert.ok(id!==previous && next.claimNo===first.claimNo && next.revision===2)
    await decide(next,1)
    step('manual review and finance clearance')
    const clearance='claims/'+id+'/clearance'
    let report=await api('finance',clearance)
    for(let i=0;report.waiting && i<90;i++){await pause(500);report=await api('finance',clearance)}
    assert.ok(!report.waiting && report.formal && report.canReview && report.outstanding>0)
    assert.ok(report.items.some(i=>i.key==='receipt-'+replacement))
    await decide(next,2,'approved',409)
    for(const item of report.items.filter(i=>i.level!=='info')){
      await api('finance',clearance,{key:item.key,token:item.token,decision:'manual',note:'已人工核对合成原件及金额。'})
    }
    assert.equal((await api('finance',clearance)).outstanding,0)
    step('finance leader principal approvals')
    for(const n of [2,3,4])await decide(next,n)
  }
  step('verify school setup and approval route')
  const report=await setup()
  assert.ok(report.school===school && report.confirmed===report.bands && report.budgetEnabled && report.budgetPublished)
  assert.ok(unit(report).ready && unit(report).fundedProjects===1)
  assert.deepEqual(route(await center()).approvers,expectedIds)
  assert.equal((await api(null,'status')).rulesReady,true)
  step('verify print and return history')
  const sheet=await print('teacher',id),claim=sheet.claim
  assert.equal(sheet.school,school)
  assert.ok(claim.archiveNo && claim.state==='archived' && claim.amountCents===amountCents && claim.budget.state==='spent')
  assert.equal(claim.ruleVersion,report.policyVersion)
  assert.deepEqual(claim.records.filter(r=>r.revision===2).map(r=>[r.stage,r.actorName,r.decision]),
    approvers.map(([,name],i)=>[i+1,name,'approved']))
  if(screen)await screen('print',tokens.finance,claim)
  const old=await api('teacher','claims/'+previous)
  assert.ok(old.claimNo===claim.claimNo && old.state==='rejected' && old.budget.state==='released')
  assert.equal(old.flow.ruleName,ruleName)
  assert.equal(old.flow.ruleVersion,1)
  assert.deepEqual(old.flow.steps.map(s=>s.stage),rule.stages)
  assert.deepEqual(claim.flow.steps.map(s=>s.stage),[1,2,3,4])
  const disabled=(await center()).rules.find(r=>r.name===ruleName)
  assert.ok(disabled && !disabled.enabled && disabled.version===2)
  const comparisons=await api('finance','claims/'+id+'/resubmissions')
  assert.ok(comparisons.items.some(c=>c.reason===reason && c.note===note && c.files.some(f=>f.change==='kept') && c.files.some(f=>f.change==='replaced')))
  const review=await api('finance','claims/'+id+'/clearance')
  assert.ok(review.outstanding===0 && review.history.some(h=>h.item.key==='receipt-'+claim.attachments[1].id))
  // Exercise the same restricted school account before backup and on the restored server.
  // Never issue a second payment when verifying recovery.
  step('school payments')
  const pay=()=>api('finance','payments')
  const policy=await api('root','admin/payment-policy')
  assert.equal(policy.mode,'strict')
  assert.equal(policy.secondaryApproval,true)
  assert.ok(policy.cashiers.some(c=>c.id===ids.cashier))
  const progress=()=>api('teacher','claims/'+id+'/payment')
  const bankRef='TEST-'+claim.archiveNo
  const proof=samplePdf(bankRef)
  if(!expected){
    const day=(await center()).now.slice(0,10)
    assert.equal((await progress()).state,'waiting')
    const {id:batchId}=await api('finance','payments/batches',{
      revisionIds:[id],cashierId:ids.cashier,requestId:randomUUID(),note:'隔离学校演练'})
    const batch=(await api('principal','payments')).batches.find(b=>b.id===batchId)
    assert.ok(batch?.canApprove && batch.totalCents===amountCents && !batch.automatic && batch.mode==='strict')
    assert.equal((await progress()).state,'pending')
    await api('principal','payments/batches/'+batchId+'/decision',{version:batch.version,approve:true,opinion:'已核对归档'})
    const item=async()=>(await pay()).batches[0].items[0]
    const path='payments/items/'+batch.items[0].id+'/'
    await api('cashier',path+'register',{version:(await item()).version,success:true,bankRef,bankAmountCents:amountCents,paidOn:day})
    const data=upload(proof,'bank.pdf')
    data.set('version',String((await item()).version))
    await api('cashier',path+'receipt',data)
    await api('finance',path+'post',{version:(await item()).version,entryDate:day,debitCode:'实验耗材',creditCode:'银行存款',summary:claim.title})
  }
  step('verify bank receipt and four ledgers')
  const paid=await pay()
  const posted=await progress()
  assert.ok(posted.state==='posted' && posted.receiptUploaded && posted.entryDate && posted.paidOn)
  assert.ok(!JSON.stringify(posted).includes(bankRef))
  await api('other','claims/'+id+'/payment',undefined,403)
  const receiptPath='payments/items/'+paid.batches[0].items[0].id+'/receipt'
  assert.ok((await api('finance',receiptPath)).equals(proof))
  for(const who of ['teacher','root','other'])await api(who,receiptPath,undefined,403)
  const row=paid.claims.find(c=>c.id===id)
  assert.equal(row.status,'posted')
  assert.deepEqual([row.budgetCents,row.amountCents,row.paidCents,row.voucherCents],Array(4).fill(amountCents))
  assert.equal(paid.vouchers.length,1)
  assert.equal(paid.vouchers[0].amountCents,amountCents)
  assert.equal(paid.batches[0].items[0].bankRef,bankRef)
  assert.ok((await api('finance','payments/export')).subarray(0,2).equals(Buffer.from('PK')))
  const archive=await archiveProof(api,step,sheet,[pdfs[0],pdfs[2]],proof,expected?.archive)
  step('verify budget journal')
  const budget=await api('finance','budgets?year='+claim.budget.year)
  for(const b of [budget.balance,budget.units[0].balance,budget.units[0].projects[0].balance])
    assert.ok(b.spentCents===amountCents && b.heldCents===0 && b.availableCents===limitCents-amountCents)
  const ledger=await api('finance','budgets/ledger?year='+claim.budget.year)
  assert.deepEqual(ledger.rows.map(r=>r.kind),['spend','hold','release','hold'])
  assert.ok(ledger.rows.every(r=>r.claimNo===claim.claimNo && r.amountCents===amountCents))
  step('verify originals and role isolation')
  const originals=[old.attachments[0].id,old.attachments[1].id,claim.attachments[1].id]
  assert.equal(originals[0],claim.attachments[0].id)
  for(const [i,file] of originals.entries()){
    const path='attachments/'+file
    assert.ok((await api('teacher',path)).equals(pdfs[i]))
    await api('root',path,undefined,403)
    await api('other',path,undefined,403)
  }
  for(const who of ['root','other']){
    await api(who,'claims/'+id,undefined,403)
    await print(who,id,403)
  }
  await api('teacher','claims/'+id+'/clearance',undefined,403)
  step('verify single delivery per revision')
  const notices=[]
  for(const who of names){
    const messages=(await api(who,'messages')).items.filter(m=>m.module==='claim')
    assert.ok(messages.every(m=>m.delivery==='inbox' && [previous,id].includes(m.objectId)))
    if(who==='teacher'){
      assert.equal(messages.filter(m=>m.objectId===id && m.title==='报账已归档').length,1)
      assert.equal(messages.filter(m=>m.objectId===previous && m.title==='报账已退回').length,1)
    }
    if(who==='other')assert.equal(messages.length,0)
    notices.push(messages.map(m=>[m.id,m.objectId,m.kind,m.title,m.delivery]))
  }
  const meetings=await meetingProof(api,step,ids,expected?.meetings)
  const leave=await leaveProof(api,step,expected?.leave)
  step('school console and license')
  const summary=await api('root','admin/console')
  assert.equal(summary.school,school)
  assert.ok(summary.teachers>=2 && summary.formal)
  const delivery=await api('root','admin/delivery')
  assert.ok(delivery.expectedSchema>=48 && delivery.migration!=='mismatch')
  // Earlier assertions deliberately kept one applicant without a funded route. Only the
  // isolated test school now completes that applicant's planned transfer before acceptance.
  async function finishTransfer(){
    assert.ok(fixture&&!expected)
    const {name,roles}=await api('other','auth/me')
    await api('root','admin/users/'+ids.other,{name,roles,unitId,enabled:true},200,'PUT')
    await api('other','auth/me',undefined,401)
    tokens.other=(await api(null,'auth/login',credentials('other'))).token
    assert.equal((await api('other','auth/me')).unitId,unitId)
  }
  const commercial=fixture?.verifyDelivery??verifyCommercial
  const {month,points}=await commercial({api,ids,tokens,expected,step,screen,fixture,finishTransfer})
  step('logout and compare')
  for(const who of ['root',...names])await api(who,'auth/logout',{})
  await api('teacher','attachments/'+originals[0],undefined,401)
  const digest=hash(JSON.stringify([sheet,old,comparisons,review.history,budget,ledger,paid,hash(proof),ids,pdfs.map(hash),notices,quality.dataset.digest,archive,leave,meetings,points]))
  if(expected)assert.equal(digest,expected.digest)
  return {id,previous,digest,archive,leave,meetings,pointsMonth:month,bytes:pdfs.reduce((n,f)=>n+f.length,leave.bytes+meetings.bytes)}
}
