// Dedicated local pilot. No production credentials, existing claims or user files.
import {pilotJava} from './pilot-java.mjs'
import { readFileSync, openSync, existsSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID as key } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { reviewFixture } from './review-fixture.mjs'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const apiBuild=process.env.CAMPUS_QA_BUILD==='pending'&&process.argv.includes('--web-review')?'.local/verification/pending-queue-java'
  :process.env.CAMPUS_QA_BUILD==='desk'&&process.argv.includes('--desk-query')?'.local/desk-target'
  :process.env.CAMPUS_QA_BUILD==='archive'&&process.argv.includes('--archive-jobs')?'.local/verification/rc-export-target'
  :process.env.CAMPUS_QA_BUILD==='release'?'.local/verification/release/target'
  :process.env.CAMPUS_QA_BUILD==='school'&&process.argv.includes('--advice')?'.local/verification/school/target':'apps/api/target'
const reservation=createServer()
await new Promise((ok,fail)=>reservation.once('error',fail).listen(0,'127.0.0.1',ok))
const port=reservation.address().port
await new Promise(ok=>reservation.close(ok))
process.env.CAMPUS_PORT=String(port)
const {compiledClient,sampleBudget,compiledClaimPhoto}=await import('../apps/miniapp/scripts/compiled-client.mjs')
const advice=process.argv.includes('--advice')
const scan=process.argv.includes('--scan')
const formal=process.argv.includes('--formal')
const webReview=formal && process.argv.includes('--web-review')
const dir='.local/verification/'+(webReview?reviewFixture():formal?'formal':'previews'), pilot=dir+'/pilot'
const cfg=JSON.parse(readFileSync(pilot+'/.local/mysql-local.json','utf8'))
assert.equal(cfg.port,webReview?13406:formal?13356:13346)
const origin='http://127.0.0.1:'+port+'/api/v1/'
const tokens={}, passwords=new Map()
// Each offline guide replay gets an independent pilot teacher. Never reset live hourly usage.
let guideUser
const adviceRaw=(user,...args)=>raw(user==='teacher'?'guideTeacher':user,...args)
const samples=resolve('output/材料联合审核联调')
const files={'invoice.pdf':resolve('output/图文财务审核联调/invoice.pdf'),'receipt-first.pdf':samples+'/receipt-first.pdf',
  'invoice.png':resolve('output/智能财务复核联调/invoice.png'),
  'uncertain.pdf':samples+'/receipt.pdf',
  'receipt.pdf':resolve('output/智能财务复核联调/corrected.pdf'),'contract.pdf':resolve('output/合同风控联调/original.pdf')}
let page
const {api}=compiledClient(name=>name==='site.png'
  ?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  :readFileSync(files[name]),bytes=>{page=bytes})
const roots=['teacher','head','finance','leader','principal','other','admin','root','vendor','otherhead']
async function raw(user,path,body,expected=200,method=body?'POST':'GET'){
  const headers=body instanceof FormData ? {} : {'Content-Type':'application/json'}
  if(user)headers.Authorization='Bearer '+tokens[user]
  const response=await fetch(origin+path,{method,headers,body:body instanceof FormData?body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(60000),redirect:'error'})
  if (expected===200 && path.startsWith('material-previews?')) assert.match(response.headers.get('cache-control')||'',/no-store/)
  const data=response.headers.get('content-type')?.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())
  assert.equal(response.status,expected,user+' '+path+' '+response.status+' '+(data.message||''))
  return data
}
async function setup(child){
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('Dedicated local test service failed to start')
    if(existsSync(pilot+'/.local/campus-accounts.txt')){
      try{if((await raw(null,'status')).mode==='local')break}catch{}
    }
    await pause(250)
  }
  for(const line of readFileSync(pilot+'/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/)){
    const [u,p]=line.split('\t');passwords.set(u,p)
  }
  for(const u of roots)tokens[u]=(await raw(null,'auth/login',{username:u,password:passwords.get(u)})).token
  if(process.argv.includes('--desk-query')) return
  if(advice) {
    const unitId=(await raw('teacher','auth/me')).unitId
    const username='guide'+key().slice(0,8),password=key()
    guideUser=await raw('root','admin/users',{username,password,name:'引导验收教师',unitId,roles:['teacher'],enabled:true})
    tokens.guideTeacher=(await raw(null,'auth/login',{username,password})).token
  }
  await api.login('teacher',passwords.get('teacher'))
  const options=await api.getBudgetOptions()
  if(!options.version){
    await raw('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'合成材料预审联调',warningPercent:80,
      units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'EDU-01',name:'教学教研',limitCents:50000000}]}]})
  }
}


const review='material-previews'
const ready=async input=>{
  let last
  for(let i=0;i<260;i++){
    last=await api.previewMaterials(input)
    if(last.items.every(t=>t.state!=='running'))return last
    await pause(750)
  }
  throw Error('Timed out waiting for material previews')
}
const schemaCases=[]
const policy='admin/risk-policies'
const currentRisk=async()=>(await raw('root',policy))[0]
const publishRisk=(p,thresholdCents)=>raw('root',policy,{baseVersion:p.version,thresholdCents,reason:'隔离测试规则更新',
  paymentDays:p.paymentDays,warrantyMonths:p.warrantyMonths,checks:p.checks})
async function edges(){
  const file=async name=>(await api.uploadAttachment(name)).id
  const one=(upload,code='voucher')=>({attachmentIds:[upload],materialCodes:[code],amountCents:200000})
  const invoice=await file('invoice.pdf'),contract=await file('contract.pdf')
  const probe=one(invoice)
  const [left,right]=await Promise.all([api.previewMaterials(probe),raw('teacher',review,probe)])
  assert.equal(left.items[0].taskId,right.items[0].taskId)
  const flagged=await ready(one(contract,''))
  assert.ok(flagged.items[0].contract && flagged.issues.some(i=>i.code==='contract_type'))
  const specified=await ready(one(contract,'contract'))
  assert.ok(specified.items[0].contract)
  assert.notEqual(specified.items[0].taskId,flagged.items[0].taskId)
  const other=await ready(one(invoice,'minutes'))
  assert.equal(other.items[0].state,'skipped')
  const rawReport=await ready(probe)
  const task=rawReport.items[0]
  assert.deepEqual(task.scan.map(v=>[v.field,v.page]),[['amountCents',2],['title',2],['description',2]])
  assert.equal(task.scan[0].value,'200000')
  assert.deepEqual(other.items[0].scan,[])
  const edit=review+'/'+task.taskId+'/corrections'
  const change={version:0,reason:'核实购买方',changes:[{field:'buyer',lineIndex:null,value:'合成学校'}]}
  const submissions=await Promise.allSettled([api.correctMaterial(task.taskId,change),api.correctMaterial(task.taskId,change)])
  assert.equal(submissions.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(submissions.find(r=>r.status==='rejected').reason.status,409)
  const adjusted=await ready(probe)
  assert.equal(adjusted.items[0].version,1)
  assert.equal(adjusted.items[0].voucher.buyer,'合成学校')
  await raw('teacher',edit,{...change,version:1,changes:[{field:'number',lineIndex:null,value:'ABC'}]},400)
  await raw('teacher',edit,{...change,version:1,changes:[{field:'totalCents',lineIndex:null,value:'199800'}]})
  const update=(await ready(probe)).items[0].scan.find(v=>v.field==='amountCents')
  assert.equal(update.value,'199800')
  assert.equal(update.page,null)
  assert.match(update.text,/修正/)
  console.log('PASS same task on concurrent starts, one of two edits, automatic contract detection and changed classification')
  const prior=await currentRisk()
  const next=await publishRisk(prior,prior.thresholdCents+1)
  try{
    await raw('teacher',review+'?ids='+task.taskId,null,409)
    await raw('teacher',edit,{...change,version:1},409)
    const after=await ready(probe)
    assert.equal(after.riskVersion,next.version)
    assert.notEqual(after.items[0].taskId,task.taskId)
    assert.equal(after.items[0].history.length,0)
    assert.ok(!after.issues.some(i=>i.code==='unit_price_at_or_above_limit'))
  }finally{ await publishRisk(await currentRisk(),prior.thresholdCents) }
  const incomplete=await ready(one(await file('uncertain.pdf'),'receipt'))
  assert.equal(incomplete.items[0].voucher.totalCents,null)
  assert.ok(incomplete.issues.some(i=>i.code==='missing_total'))
  const form=new FormData()
  form.append('file',new Blob(['%PDF-1.7\nsynthetic broken test input\n%%EOF']),'unreadable.pdf')
  const bad=one((await raw('teacher','attachments',form)).id)
  const failed=(await ready(bad)).items[0]
  assert.deepEqual(failed.scan,[])
  assert.equal(failed.state,'failed')
  assert.ok(failed.error)
  assert.equal((await api.previewMaterials({...bad,retryId:failed.taskId})).items[0].state,'running')
  assert.equal((await ready(bad)).items[0].state,'failed')
  await raw('teacher',review,{...bad,retryId:task.taskId},409)
  console.log('PASS policy invalidation, missing totals sent for manual review, failed OCR and explicit retry')
}
async function verify(){
  const items=[scan?'invoice.png':'invoice.pdf','receipt-first.pdf','contract.pdf']
  const upload=async file=>(await api.uploadAttachment(file)).id
  const ids=[]
  for (const file of items) ids.push(file==='invoice.png'
    ? (await compiledClaimPhoto(api,file,readFileSync(files[file]).length)).id : await upload(file))
  const [invoiceId,receiptId,contractId]=ids
  const materialCodes=['voucher','voucher','contract']
  const input={attachmentIds:ids,materialCodes,amountCents:200000}
  const initial=await api.previewMaterials({...input,amountCents:0})
  assert.ok(initial.items.every(i=>i.state==='running'||i.state==='ready'))
  await raw('other',review,input,403)
  await raw('finance',review,input,403)
  await raw('root',review,input,403)
  await raw('teacher',review,{...input,attachmentIds:[receiptId,receiptId,contractId]},400)
  const trial=await api.precheck('procurement',input.amountCents)
  const valid=trial.ruleVersion
  assert.deepEqual(trial.simulation.steps,trial.approvalSteps)
  assert.ok(!trial.simulation.preference || trial.simulation.preference.sampled<=20)
  console.log('PASS authenticated precheck projects approval stages and private history')
  const body={...input,title:'教学展示台采购 · 预审 '+key().slice(0,6),category:'procurement',description:'跨端预审核验',
    ruleVersion:valid,requestId:key(),...await sampleBudget(api,input.amountCents)}
  const draft=await api.createClaimDraft(scan?{...body,title:'',description:'',amountCents:0}:body)
  const report=await ready(input)
  const [invoice,receipt,contract]=report.items
  const progressPath=review+'?ids='+[contract.taskId,invoice.taskId,receipt.taskId].join(',')
  const progressFor=items=>({items:[items[2],items[0],items[1]].map(({taskId,state,version})=>({taskId,state,version}))})
  const progress=await raw('teacher',progressPath)
  assert.deepEqual(progress,progressFor(report.items))
  schemaCases.push(['MaterialPreviewProgress',progress])
  for (const actor of ['other','finance','root']) await raw(actor,progressPath,null,403)
  await raw('teacher',progressPath+','+invoice.taskId,null,400)
  await raw('teacher',progressPath+'&ids='+invoice.taskId,null,400)
  await raw('teacher',progressPath+',999999999',null,403)
  console.log('PASS progress vs report bytes (ready, three files)',Buffer.byteLength(JSON.stringify(progress)),Buffer.byteLength(JSON.stringify(report)))
  console.log('Initial',report.items.map(t=>[t.state,t.voucher?.kind??'contract',t.voucher?.totalCents,t.pages,t.error]))
  assert.ok(report.items.every(t=>t.state==='ready'))
  assert.equal(invoice.voucher.kind,'invoice')
  assert.equal(receipt.voucher.kind,'receipt')
  assert.equal(invoice.voucher.totalCents,200000)
  assert.equal(receipt.voucher.totalCents,180000)
  assert.ok(report.issues.some(i=>i.code==='receipt_amount_mismatch'))
  assert.ok(report.issues.some(i=>i.code==='unit_price_at_or_above_limit'))
  assert.ok(contract.contract.findings.some(f=>f.level==='high'))
  const noMoney=await api.previewMaterials({...input,amountCents:0})
  const values=t=>Object.fromEntries(t.scan.map(({field,value})=>[field,value]))
  const scanned=values(invoice)
  assert.equal(scanned.amountCents,'200000')
  assert.ok(scanned.title && scanned.description)
  assert.deepEqual(receipt.scan,[])
  assert.deepEqual(values(contract),{project:'教学展示台采购',partyA:'星河实验学校',partyB:'星河设备有限公司'})
  assert.deepEqual(noMoney.items.map(t=>t.scan),report.items.map(t=>t.scan))
  console.log('PASS scan suggestions before amount, invoice only, heading and A/B parties anchored on contract')
  assert.ok(!noMoney.issues.some(i=>['receipt_amount_mismatch','invoice_amount_mismatch'].includes(i.code)))
  assert.deepEqual(noMoney.items.map(i=>i.taskId),initial.items.map(i=>i.taskId))
  const marks=contract.contract.findings.flatMap(f=>f.evidence)
  assert.ok(marks.some(m=>m.page===2 && m.box.length===4))
  for(const t of [invoice,receipt,contract]){
    const index=t===contract?2:1
    await api.downloadMaterialPage(t.taskId,index)
    assert.ok(page.length>1000 && page[0]===255 && page[1]===216)
    await raw('other',review+'/'+t.taskId+'/pages/1',null,403)
  }
  await raw('teacher',review+'/'+contract.taskId+'/pages/300',null,400)
  const correction={version:0,reason:'对照原件核对金额，等待换领签收单',changes:[{field:'totalCents',lineIndex:null,value:'200000'}]}
  const path=review+'/'+receipt.taskId+'/corrections'
  await raw('other',path,correction,403)
  await api.correctMaterial(receipt.taskId,correction)
  await raw('teacher',path,correction,409)
  const note={version:0,reason:'请重点核对第 2 页的质保期限',changes:[]}
  await api.correctMaterial(contract.taskId,note)
  const corrected=await api.previewMaterials(input)
  assert.deepEqual(await raw('teacher',progressPath),progressFor(corrected.items))
  assert.equal(corrected.receiptTotalCents,200000)
  assert.equal(corrected.items[1].history[0].changes[0].before,'180000')
  assert.ok(!corrected.issues.some(i=>i.code==='receipt_amount_mismatch'))
  assert.equal(corrected.items[2].history[0].reason,note.reason)
  schemaCases.push(['MaterialPreviewReport',initial],['MaterialPreviewReport',report],['MaterialPreviewReport',corrected])
  const health=await raw('root','admin/runtime-health')
  assert.ok(health.experience?.vouchers>0 && health.forms && health.performance)
  await raw('teacher','admin/runtime-health',null,403)
  console.log('PASS runtime aggregate and teacher access isolation')
  console.log('PASS compiled WeChat uploads, queued OCR and agent, highlights, privacy, version conflict and recalculation')
  let claimId,nextId
  if(process.argv.includes('--ui')){
    const ui={tokens:{teacher:tokens.teacher,head:tokens.head,finance:tokens.finance},port,
      draftId:draft.id,invoiceId,receiptId,contractId,replacement:files['receipt.pdf'],scan}
    execFileSync(process.execPath,['scripts/material-preview-mobile.cjs'],{
      input:JSON.stringify({...ui,tokens:{teacher:tokens.teacher}}),windowsHide:true,stdio:['pipe','inherit','inherit']})
    if(scan){
      const resumed=await api.getClaimDraft(draft.id)
      assert.equal(resumed.amountCents,200000)
      assert.equal(resumed.description,scanned.description)
      assert.equal(resumed.title,'')
      assert.equal(resumed.projectCode,draft.projectCode)
    }
    execFileSync(process.execPath,['scripts/material-preview-ui.cjs'],{input:JSON.stringify(ui),windowsHide:true,stdio:['pipe','inherit','inherit']})
    const result=JSON.parse(readFileSync(dir+'/ui-result.json','utf8'))
    claimId=result.claimId; nextId=result.receiptId
  }else{
    await api.correctMaterial(invoice.taskId,{version:0,reason:'核实发票抬头',changes:[{field:'buyer',lineIndex:null,value:'示范学校教学部'}]})
    nextId=await upload('receipt.pdf')
    const replaced={...input,attachmentIds:[invoiceId,nextId,contractId]}
    const updated=await api.updateClaimDraft(draft.id,{...body,...replaced,requestId:key(),version:draft.version})
    const fresh=await ready(replaced)
    assert.ok(fresh.items[1].taskId!==receipt.taskId && fresh.items[1].history.length===0)
    assert.equal(fresh.items[1].voucher.totalCents,200000)
    claimId=(await api.submitClaimDraft(draft.id,{version:updated.version})).id
    await raw('head','claims/'+claimId+'/decisions',{stage:1,decision:'approved'})
  }
  await raw('teacher',progressPath,null,403)
  const claim='claims/'+claimId
  await raw('teacher',claim+'/archive-document',{kind:'print'},409)
  const snapshot=await raw('finance',claim+'/'+review)
  assert.equal(snapshot.items.length,3)
  assert.ok(snapshot.items.every(i=>i.reused && i.id!==receiptId))
  assert.equal(snapshot.items.find(i=>i.id===nextId).history.length,0)
  assert.equal(snapshot.items.find(i=>i.id===contractId).history[0].reason,note.reason)
  assert.equal(snapshot.items.find(i=>i.id===invoiceId).history[0].changes[0].after,'示范学校教学部')
  await raw('teacher',claim+'/'+review,null,403)
  await raw('head',claim+'/'+review,null,403)
  await raw('teacher',review+'/'+invoice.taskId+'/corrections',{...note,version:1},403)
  const vouchers=await raw('finance',claim+'/review')
  assert.equal(vouchers.editVersion,0)
  const original=vouchers.documents.find(d=>d.id===invoiceId)
  assert.notEqual(original.buyer,'示范学校教学部')
  assert.ok(original.cached && vouchers.documents.find(d=>d.id===nextId).cached)
  const contracts=await raw('finance',claim+'/contracts')
  const doc=contracts.documents[0]
  assert.ok(doc.cached && !contracts.complete && doc.state==='ready' && !doc.review)
  if(advice) await (await import('./ai-advice-check.mjs')).verifyAdvice({raw:adviceRaw,claimId,contractId,port,tokens,schemaCases,dir})
  else {
    const local=await raw('finance','ai/advice',{scene:'contract',claimId,revision:1,attachmentId:contractId})
    assert.ok(local.source==='rule' && local.state==='fallback' && local.manualReview && local.items.length>=6)
  }
  const decision=(user,stage,status)=>raw(user,claim+'/decisions',{stage,decision:'approved',opinion:'已对照原件核实'},status)
  await decision('finance',2,409)
  const brief=await api.request('/'+claim+'/brief')
  assert.ok(brief.contractsPending===1 && brief.high>0 && brief.receiptPages.length===0)
  schemaCases.push(['ApprovalBrief',brief])
  const submitter=await raw('teacher',claim+'/contracts'), head=await raw('head',claim+'/contracts')
  assert.ok(submitter.documents[0].analysis.findings.every(f=>!f.reason.includes('风险提示') && f.reason.startsWith('经办人仅')))
  assert.ok(head.documents[0].analysis.findings.some(f=>!f.reason.startsWith('经办人仅')))
  await raw('other',claim+'/brief',undefined,403)
  await raw('admin',claim+'/brief',undefined,403)
  await raw('root',claim+'/brief',undefined,403)
  if(process.argv.includes('--phone')){
    execFileSync(process.execPath,['scripts/phone-finance-ui.cjs'],{input:JSON.stringify({port,id:claimId,token:tokens.finance,
      receiptId:nextId,invoiceId,contractId}),stdio:['pipe','inherit','inherit'],windowsHide:true})
    assert.equal((await raw('finance',claim+'/review')).editVersion,1)
    assert.ok((await raw('finance',claim+'/contracts')).complete)
  }else{
  const changes={baseVersion:vouchers.editVersion,sourceToken:vouchers.sourceToken,attachmentId:invoiceId,
    changes:[{field:'buyer',lineIndex:null,value:'示范学校教学部'}],reason:'财务核对原件后独立记录修正'}
  const reviewed=await raw('finance',claim+'/review/corrections',changes)
  assert.equal(reviewed.editVersion,1)
  if(advice) {
    const rerun=await raw('finance','ai/advice',{scene:'voucher',claimId,revision:1})
    assert.equal(rerun.state,'pending','corrections must invalidate the original inference')
    await (await import('./ai-advice-check.mjs')).verifyRecovery({raw:adviceRaw,claimId,dir,port,tokens,schemaCases})
  }
  const reviewedContracts=await raw('finance',claim+'/contracts/'+contractId+'/review',{
    taskId:doc.taskId,attempt:doc.attempt,manual:false,summary:'联调人工核对六类条款与原件，已登记风险。',
    decisions:doc.analysis.findings.map(f=>({code:f.code,decision:'confirmed',note:'按合同原文记录'}))})
  assert.ok(reviewedContracts.complete)
  }
  assert.equal((await raw('finance',claim+'/brief')).contractsPending,0)
  await decision('finance',2)
  await decision('leader',3)
  const done=await decision('principal',4)
  assert.ok(done.state==='archived' && done.budget.state==='spent')
  const sheet=await raw('teacher',claim+'/archive-document',{kind:'print'})
  assert.ok(sheet.school && sheet.claim.archiveNo===done.archiveNo)
  const archive=claim+'/archive-evidence'
  const evidence=await raw('finance',archive)
  assert.equal(evidence.state,'sealed')
  assert.equal(sheet.evidenceVersion,1)
  assert.equal(sheet.sha256,evidence.sha256)
  assert.deepEqual(sheet.claim,evidence.claim)
  assert.equal(evidence.reviews.policy.version,done.ruleVersion)
  assert.equal(evidence.reviews.originals.length,done.attachments.length)
  assert.equal(evidence.parts.filter(p=>p.kind==='original').length,done.attachments.length)
  assert.ok(evidence.reviews.marks.length && !evidence.reviews.missingPages.length)
  const first=evidence.parts.find(p=>p.kind==='original')
  await raw('teacher',archive,undefined,403)
  await raw('teacher',archive+'/parts/'+first.no,undefined,403)
  await raw('other',archive+'/package',undefined,403)
  await raw('finance',archive+'/parts/0',undefined,404)
  const source=await raw('finance',archive+'/parts/'+first.no)
  assert.equal((await import('node:crypto')).createHash('sha256').update(source).digest('hex'),first.sha256)
  schemaCases.push(['ArchiveInfo',evidence])
  if (process.argv.includes('--archive-jobs')) {
    const list='claims/archive/exports',queue=archive+'/exports'
    await raw('teacher',queue,{},403)
    await raw('other',list,undefined,403)
    const task=await raw('finance',queue,{})
    schemaCases.push(['ArchiveExportTask',task])
    assert.equal(task.claimId,claimId)
    assert.equal(task.archiveNo,done.archiveNo)
    assert.equal((await raw('finance',queue,{})).job,task.job)
    assert.equal((await raw('finance',list)).items.filter(t=>t.job===task.job).length,1)
    const path=queue+'/'+task.job
    await raw('teacher',path+'/file',undefined,403)
    await raw('teacher',path,undefined,403,'DELETE')
    await raw('finance','claims/'+(claimId+1)+'/archive-evidence/exports/'+task.job+'/file',undefined,404)
    assert.equal((await raw('finance',path,undefined,200,'DELETE')).ok,true)
    await raw('finance',path+'/file',undefined,404)
    assert.ok(!(await raw('finance',list)).items.some(t=>t.job===task.job))
    console.log('PASS owner-scoped archive export, deduplication, wrong claim and cancellation')
  }
  if(process.argv.includes('--phone')){
    const prior=await currentRisk()
    const next=await publishRisk(prior,prior.thresholdCents+1)
    try{
      assert.notEqual(next.version,evidence.reviews.risk.version)
      const historical=await raw('finance',archive)
      assert.equal(historical.sha256,sheet.sha256)
      assert.deepEqual(historical.reviews,evidence.reviews)
      assert.deepEqual(await raw('teacher',claim+'/archive-document',{kind:'print'}),sheet)
    }finally{ await publishRisk(await currentRisk(),prior.thresholdCents) }
    console.log('PASS republished risk policy cannot rewrite frozen marks, OCR, opinion history or approval sheet')
  }
  await raw('teacher',claim+'/archive-document',{kind:'annotated'},403)
  await raw('other',claim+'/archive-document',{kind:'print'},403)
  await raw('finance',claim+'/archive-document',{kind:'invalid'},400)
  if(process.argv.includes('--phone') || process.argv.includes('--archive-jobs')){
    execFileSync(process.execPath,['scripts/archived-evidence-ui.cjs'],{input:JSON.stringify({port,id:claimId,
      token:tokens.finance,archiveNo:done.archiveNo,claimNo:done.claimNo,sha256:sheet.sha256}),stdio:['pipe','inherit','inherit'],windowsHide:true})
  }
  const joint=await raw('finance',claim+'/joint-review')
  console.log('PASS new sources only, cached raw facts, finance correction, mandatory contract disposition, joint status',joint.status,'archive',done.archiveNo)
  schemaCases.push(['MaterialPreviewSnapshots',snapshot],['ArchiveDocument',sheet],['SchoolModules',await raw('teacher','auth/modules')])
  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    const check=`import json,sys,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,data in json.load(sys.stdin.buffer):
    v=jsonschema.Draft202012Validator({'$ref':'#/components/schemas/'+name,'components':components})
    for e in v.iter_errors(data): raise AssertionError((name,e.json_path,e.validator))
print('PASS OpenAPI preview and snapshot')`
    execFileSync('python',['-B','-c',check],{input:JSON.stringify(schemaCases),windowsHide:true,stdio:['pipe','inherit','inherit']})
  }
}
async function main(){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^CAMPUS_|^SPRING_|^JAVA_TOOL_OPTIONS|^JDK_JAVA_OPTIONS/i.test(k)))
  const log=openSync(dir+'/api.log','w')
  env.CAMPUS_MYSQL_PASSWORD=cfg.password
  const jar=resolve(apiBuild,'campus-api.jar')
  const launcher=['-jar',jar]
  if(advice){
    assert.equal(formal,false)
    const testClasses=resolve(apiBuild,'test-classes')
    assert.ok(existsSync(testClasses))
    launcher.splice(0,2,'-Dcampus.qa-advice=true','-Dloader.path='+testClasses,'-cp',jar,
      'org.springframework.boot.loader.launch.PropertiesLauncher')
    // The preview fixture models an existing 035 installation with its old default
    // route enabled before a policy has been published in the model center.
    Object.assign(env,{CAMPUS_AI_ENABLED:'1',CAMPUS_AI_LEGACY_DEFAULT:'1',CAMPUS_AI_REQUESTS_PER_MINUTE:'180',CAMPUS_AI_TIMEOUT_SECONDS:'2',CAMPUS_AI_CHAT_MODEL:'advice-fixture-'+key().slice(0,8)})
  }
  const child=spawn(pilotJava(),[
    webReview?'-Dcampus.isolated-review=true':formal?'-Dcampus.isolated-formal=true':'-Dcampus.isolated-previews=true',...launcher,'--spring.profiles.active=local','--server.address=127.0.0.1',
    '--server.port='+port,'--campus.risk.port=18010',
    '--spring.datasource.url=jdbc:mysql://127.0.0.1:'+cfg.port+'/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED'
  ],{windowsHide:true,env,stdio:['ignore',log,log]})
  try{
    await setup(child)
    if(process.argv.includes('--desk-query')||process.argv.includes('--desk')) {
      await (await import('./desk-query-check.mjs')).verifyDeskQueries(raw,roots)
      if(process.argv.includes('--desk-query'))return
    }
    if(webReview) await (await import('./desk-upgrade-ui.mjs')).verifyDesk({
      raw,port,tokens,files,api,ready,dir,sampleBudget,webReview:true})
    else if(formal) await (await import('./formal-clearance-check.mjs')).verifyFormal({api,raw,ready,key,sampleBudget,port,tokens,dir})
    else if(['--desk','--multi','--mobile'].some(flag=>process.argv.includes(flag))) await (await import('./desk-upgrade-ui.mjs')).verifyDesk({
      raw,port,tokens,files,multi:process.argv.includes('--multi'),api,ready,dir,experience:process.argv.includes('--mobile'),sampleBudget})
    else if(process.argv.includes('--sentences')) await (await import('./sentence-fill-check.mjs')).verifySentences({api,raw,key})
    else if(process.argv.includes('--edges')) await edges()
    else await verify()
  }finally{
    try{
      if(guideUser && child.exitCode===null){
        const {name,unitId,id}=guideUser
        await raw('root','admin/users/'+id,{name,unitId,roles:['teacher'],enabled:false},200,'PUT')
      }
    }finally{ if(child.exitCode===null)child.kill() }
  }
}
main().catch(err=>{console.error(err.message,err.stack?.split('\n').filter(l=>/material-preview-|formal-clearance-|ai-advice-|model-center-|quality-check/.test(l)).slice(0,4));process.exitCode=1})
