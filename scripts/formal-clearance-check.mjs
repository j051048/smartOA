// Runs only through material-preview-check.mjs --formal against its own empty or reusable pilot on 13356.
import {strict as assert} from 'node:assert'
import {setTimeout as pause} from 'node:timers/promises'
import {execFileSync} from 'node:child_process'

const req=(code,label,min=1,max=1)=>({code,label,min,max})
const five={
 procurement:[req('invoice','发票'),req('receipt','签收单',1,3),req('contract','合同',0,2),req('voucher','其他凭证',0,1)],
 repair:[req('invoice','发票'),req('repair_detail','维修明细')],
 rental:[req('invoice','发票'),req('contract','合同')],
 service:[req('invoice','发票'),req('acceptance','验收单')],
 travel:[req('itinerary','行程单')]
}
const bands=[[1,999999],[1000000,2999999,'a'],[3000000,4999999,'b'],[5000000,10000000,'c'],[10000001,99999999999]]
export function template(){
  return Object.entries(five).flatMap(([category,base])=>bands.map(([fromCents,toCents,form])=>{
    const requirements=[...base]
    if(form)requirements.push(req('application_'+form,'事前申请单 '+form.toUpperCase()))
    if(form==='c')requirements.push(req('minutes','会议纪要'))
    return {category,fromCents,toCents,requirements,confirmed:true}
  }))
}

export async function verifyFormal({api,raw,ready,key,sampleBudget,port,tokens,dir}) {
 const materials='admin/material-policies',risk='admin/risk-policies'
 const publish=async rules=>raw('root',materials,{name:'隔离验证五类材料制度',formal:true,confirmFormal:true,
  basis:'合成案例，仅供隔离联调',baseVersion:(await raw('root',materials))[0].version,rules})
 const setBasis=async thresholdBasis=>{
   const p=(await raw('root',risk))[0]
   return raw('root',risk,{baseVersion:p.version,reason:'合成数据口径核验',thresholdCents:100000,thresholdBasis,
    paymentDays:p.paymentDays,warrantyMonths:p.warrantyMonths,checks:p.checks})
 }
 const upload=async f=>(await api.uploadAttachment(f+'.pdf')).id
 const pay=200000
 const make=async (version,ids,codes,amount=pay)=>({category:'procurement',amountCents:amount,attachmentIds:ids,
   materialCodes:codes,title:'教学设备签收与报账 '+key().slice(0,6),description:'采购演示设备，核对财务凭据',
   ruleVersion:version,requestId:key(),...await sampleBudget(api,amount)})
 const cases=[]
 const bulk=process.argv.includes('--ui')
 const previewBody=(version,rules)=>({name:'五类制度预览',formal:true,confirmFormal:true,basis:'合成制度验证',
   baseVersion:version,rules})
 const previewPolicy=async (version,rules)=>{
   const view=await raw('root',materials+'/preview',previewBody(version,rules))
   assert.equal(view.baseVersion,version)
   assert.equal(view.nextVersion,version+1)
   cases.push(['MaterialImpact',view])
   return view
 }
 const check=(id,user='finance')=>raw(user,'claims/'+id+'/clearance')
 const end=(id,stage,decision='approved',code=200)=>raw(['','head','finance','leader','principal'][stage],
  'claims/'+id+'/decisions',{stage,decision,opinion:decision==='rejected'?'签收单与发票金额不一致，请补交更正原件。':'核对本次报账材料及处理记录。'},code)
 const post=(id,item,expected=200,decision='manual',note='已逐行核对原件及账单金额，记录预警原因。',actor='finance')=>raw(actor,
  'claims/'+id+'/clearance',{key:item.key,token:item.token,decision,note},expected)
 const settled=async id=>{
  for(let i=0;i<130;i++){ let a=await check(id);if(!a.waiting)return a;await pause(500) }
  throw Error('OCR did not finish')
 }
 const review=async (id,allowLate=false,actor='finance')=>{
  const report=await check(id,actor)
  for(const item of report.items) if(item.level!=='info' && !report.history.some(x=>x.item.token===item.token)){
    if(item.key==='followup')assert.ok(allowLate)
    assert.notEqual(item.level,'block')
    await post(id,item,200,item.key==='followup'?'followed':'manual',undefined,actor)
  }
 }
 const rules=template()
 rules[0].confirmed=false
 if(bulk)for(const r of rules)if(r.fromCents===1)r.confirmed=false
 const draft=await publish(rules)
 assert.equal((await raw(null,'status')).rulesReady,false)
 const invoice=await upload('invoice'),old=await upload('receipt-first')
 const codes=['invoice','receipt']
 const first=await make(draft.version,[invoice,old],codes)
 await raw('teacher','claims',first,409)
 const baseline=await previewPolicy(draft.version,template())
 const save=await api.createClaimDraft({...first,requestId:key()})
 await raw('teacher','claim-drafts/'+save.id+'/submit',{version:save.version},409)
 const impact=await previewPolicy(draft.version,template())
 assert.equal(impact.changes.length,bulk?5:1)
 assert.equal(impact.drafts.changed,baseline.drafts.changed+1)
 assert.equal(impact.drafts.needsFiles,baseline.drafts.needsFiles)
 const trial=previewBody(draft.version,template())
 await raw('teacher',materials+'/preview',trial,403)
 await raw('finance',materials+'/preview',trial,403)
 await raw('root',materials+'/preview',{...trial,confirmFormal:false},400)
 await raw('root',materials+'/preview',{...trial,rules:trial.rules.slice(1)},400)
 assert.equal((await raw('root',materials))[0].version,draft.version)
 let policy
 if(bulk){
   execFileSync(process.execPath,['scripts/formal-clearance-ui.cjs'],{input:JSON.stringify({port,id:save.id,
     token:tokens.root,policy:draft.version}),stdio:['pipe','inherit','inherit'],windowsHide:true})
   policy=(await raw('root',materials))[0]
   assert.deepEqual(policy.rules,template())
 }else policy=await publish(template())
 assert.equal(policy.version,draft.version+1)
 await raw('root',materials+'/preview',trial,409)
 await raw('root',materials,trial,409)
 await raw('teacher','claim-drafts/'+save.id+'/submit',{version:save.version},409)
 await api.deleteClaimDraft(save.id,{version:save.version})
 console.log('PASS policy impact, draft count, read-only preview, role, revision and validation gates')
 assert.ok((await raw(null,'status')).rulesReady)
 assert.ok(policy.formal && policy.rules.length===25)
 await raw('teacher','claims',first,409)
 await raw('root',materials,{baseVersion:policy.version,name:'禁止切回演示',rules:[]},409)
 for(const category of Object.keys(five))for(const bound of [1000000,3000000,5000000,10000000])for(const delta of [-1,0,1]){
   const n=bound+delta
   const preview=await api.precheck(category,n)
   const expected=template().find(a=>a.category===category && n>=a.fromCents && n<=a.toCents)
   assert.ok(preview.formal && preview.confirmed && preview.fromCents===expected.fromCents && preview.toCents===expected.toCents)
   assert.deepEqual(preview.requirements.map(d=>d.code).sort(),expected.requirements.map(d=>d.code).sort())
 }
 const minute=await make(policy.version,[invoice,old],codes)
 await raw('teacher','claims',{...minute,amountCents:5000000},400)
 // Check each wrong form before touching storage. Relaxing the UI must not bypass the policy.
 const extra=await upload('contract')
 for(const [amount,wrongCode] of [[1000000,'application_b'],[3000000,'application_a'],[5000000,'application_c']]){
  await raw('teacher','claims',{...minute,requestId:key(),amountCents:amount,attachmentIds:[invoice,old,extra],
   materialCodes:[...codes,wrongCode]},400)
 }
 console.log('PASS formal V'+policy.version+', unconfirmed draft only, stale publication, all 60 boundary checks, mandatory files')
 const pinned=await setBasis('line_amount')
 const initial=await ready({attachmentIds:[invoice,old],materialCodes:codes,amountCents:pay})
 const suggestions=Object.fromEntries(initial.items[0].scan.map(s=>[s.field,s.value]))
 assert.equal(suggestions.amountCents,String(pay))
 assert.ok(suggestions.description.includes('展示台'))
 assert.deepEqual(initial.items[1].scan,[])
 assert.equal(initial.thresholdBasis,'line_amount')
 assert.ok(initial.issues.some(i=>i.code==='receipt_amount_mismatch'))
 const added=template()
 added[0].requirements.push(req('minutes','会议纪要'))
 const prior=await previewPolicy(policy.version,added)
 const firstClaim=await api.submitClaim({...minute,amountCents:Number(suggestions.amountCents),description:suggestions.description})
 const id=firstClaim.id
 assert.equal(firstClaim.stage,1)
 await end(id,1)
 const live=await previewPolicy(policy.version,added)
 assert.equal(live.inReview.changed,prior.inReview.changed+1)
 assert.equal(live.inReview.needsFiles,prior.inReview.needsFiles+1)
 if(bulk){
   const pinnedVersion=policy.version
   const revised=await publish(added)
   const frozen=await previewPolicy(revised.version,added)
   assert.equal(frozen.changes.length,0)
   assert.deepEqual(frozen.inReview,live.inReview)
   assert.equal((await api.getClaim(id)).ruleVersion,pinnedVersion)
   const missing=await raw('teacher','claims',await make(revised.version,
     [await upload('invoice'),await upload('receipt')],codes),400)
   assert.match(missing.message,/会议纪要/)
   policy=await publish(template())
   assert.equal((await api.getClaim(id)).ruleVersion,pinnedVersion)
 }
 await raw('teacher','claims/'+id+'/clearance',undefined,403)
 await raw('leader','claims/'+id+'/clearance',undefined,403)
 await setBasis('unit_price')
 const wrong=await settled(id)
 assert.ok(wrong.formal && wrong.outstanding>0 && wrong.riskVersion===pinned.version && wrong.thresholdBasis==='line_amount')
 await end(id,2,'approved',409)
 const receipt=wrong.items.find(i=>i.key==='receipt-'+old)
 assert.ok(receipt)
 await post(id,receipt,400,'manual',' ')
 await post(id,{...receipt,token:'0'.repeat(64)},409)
 await post(id,receipt)
 await post(id,receipt,409)
 if(process.argv.includes('--ui')){
  execFileSync(process.execPath,['scripts/formal-clearance-ui.cjs'],{input:JSON.stringify({port,id,claimNo:firstClaim.claimNo,token:tokens.finance,reject:true}),
    stdio:['pipe','inherit','inherit'],windowsHide:true})
 }else await end(id,2,'rejected')
 assert.equal((await api.getClaim(id)).budget.state,'released')
 const returned={scene:'supplement',claimId:id,revision:1}
 const supplementAdvice=await raw('teacher','ai/advice',returned)
 assert.ok(supplementAdvice.source==='rule' && supplementAdvice.manualReview && supplementAdvice.items[0].title.includes('退回'))
 await raw('other','ai/advice',returned,403)
 console.log('PASS compiled WeChat submission, pinned line threshold, receipt decisions, role isolation, stale and duplicate writes, returned budget')
 const newId=await upload('receipt')
 const rejectedImpact=await previewPolicy(policy.version,added)
 assert.equal(rejectedImpact.returned.changed,prior.returned.changed+1)
 assert.equal(rejectedImpact.inReview.changed,prior.inReview.changed)
 const change={...await make(policy.version,[invoice,newId],codes),previousId:id}
 await raw('teacher','claims',change,400)
 const supplement={...change,requestId:key(),resubmissionNote:'已更换签收单，合计由 1800 元更正为 2000 元，发票保持不变。'}
 const d=await api.createClaimDraft(supplement)
 const supplemented=await previewPolicy(policy.version,added)
 assert.deepEqual(supplemented.returned,rejectedImpact.returned)
 assert.deepEqual(supplemented.drafts,rejectedImpact.drafts)
 const renewed=await ready({attachmentIds:supplement.attachmentIds,materialCodes:codes,amountCents:pay})
 assert.equal(renewed.thresholdBasis,'unit_price')
 assert.deepEqual(renewed.items[0].scan,initial.items[0].scan)
 assert.deepEqual(renewed.items[1].scan,[])
 assert.ok(renewed.items.every(t=>t.state==='ready' && t.history.length===0))
 const next=await api.submitClaimDraft(d.id,{version:d.version})
 const resubmitted=await previewPolicy(policy.version,added)
 assert.deepEqual(resubmitted.returned,prior.returned)
 assert.deepEqual(resubmitted.inReview,live.inReview)
 assert.equal(next.ruleVersion,policy.version)
 console.log('PASS in-flight frozen version, missing file count, supplement counted once and resubmission on current version')
 assert.equal(next.revision,2)
 await raw('teacher','ai/advice',returned,403)
 assert.equal(next.claimNo,firstClaim.claimNo)
 const briefRoute='claims/'+next.id+'/brief'
 const receiptPage=briefRoute+'/receipts/'+newId+'/pages/1'
 const head=await raw('head',briefRoute)
 cases.push(['ApprovalBrief',head])
 assert.ok(head.receiptPages.length===1 && head.receiptPages[0].id===newId && head.receiptPages[0].lines.length)
 assert.ok(head.thresholdBasis==='unit_price' && head.pendingChecks>0 && head.pendingReceipts===1 && head.formal)
 assert.ok(!/(token|history|opinion|seller|sourceToken|buyer|evidence|reviewer)"/i.test(JSON.stringify(head)))
 assert.ok((await raw('head',receiptPage)).length>100)
 if(process.argv.includes('--ui')){
  execFileSync(process.execPath,['scripts/formal-clearance-ui.cjs'],{input:JSON.stringify({port,id:next.id,claimNo:next.claimNo,
   token:tokens.head,readOnly:true}),stdio:['pipe','inherit','inherit'],windowsHide:true})
 }
 if(process.argv.includes('--phone')){
  execFileSync(process.execPath,['scripts/phone-finance-ui.cjs'],{input:JSON.stringify({port,id:next.id,
   receiptId:newId,token:tokens.head,head:true}),stdio:['pipe','inherit','inherit'],windowsHide:true})
 }
 await raw('head',briefRoute+'/receipts/'+invoice+'/pages/1',undefined,403)
 await raw('teacher',receiptPage,undefined,403)
 await raw('other',briefRoute,undefined,403)
 await raw('principal',briefRoute,undefined,403)
 assert.equal((await raw('teacher',briefRoute)).receiptPages.length,0)
 await end(next.id,1)
 const snapshot=await raw('finance','claims/'+next.id+'/material-previews')
 assert.ok(snapshot.items.length===2 && snapshot.items.every(t=>t.reused && t.id!==old))
 console.log('PASS both originals rechecked with new threshold basis, then 2/2 raw results reused')
 const changes=await raw('finance','claims/'+next.id+'/resubmissions')
 cases.push(['Resubmissions',changes])
 assert.ok(changes.items.some(c=>c.note===supplement.resubmissionNote && c.files.some(f=>f.change==='replaced') && c.files.some(f=>f.change==='kept')))
 await raw('other','claims/'+next.id+'/resubmissions',undefined,403)
 const again=await settled(next.id)
 assert.equal(again.history.length,0)
 assert.equal(again.thresholdBasis,'unit_price')
 assert.ok(again.items.some(d=>d.key==='receipt-'+newId))
 cases.push(['ClearanceReport',again])
 await end(next.id,2,'approved',409)
 if(process.argv.includes('--phone')){
  execFileSync(process.execPath,['scripts/phone-finance-ui.cjs'],{input:JSON.stringify({port,id:next.id,token:tokens.finance,
   receiptId:newId,approve:true}),stdio:['pipe','inherit','inherit'],windowsHide:true})
 }else if(process.argv.includes('--ui')){
  execFileSync(process.execPath,['scripts/formal-clearance-ui.cjs'],{input:JSON.stringify({port,dir,id:next.id,claimNo:next.claimNo,token:tokens.finance}),
    stdio:['pipe','inherit','inherit'],windowsHide:true})
 }else{
  await review(next.id)
  assert.equal((await end(next.id,2)).stage,3)
 }
 const after=await check(next.id)
 assert.equal(after.outstanding,0)
 assert.ok(after.history.some(h=>h.item.key==='receipt-'+newId))
 cases.push(['ClearanceReport',after])
 await post(next.id,again.items[0],403)
 const third=await raw('leader',briefRoute)
 assert.equal(third.receiptPages.length,0)
 assert.equal(third.pendingChecks,0)
 assert.equal(third.pendingReceipts,0)
 await raw('leader',receiptPage,undefined,403)
 await end(next.id,3)
 const fourth=await raw('principal',briefRoute)
 assert.equal(fourth.receiptPages.length,1)
 assert.ok((await raw('principal',receiptPage)).length>100)
 console.log('PASS scoped brief, threshold basis, protected receipt pages, reviewer-only details withheld')
 const archived=await end(next.id,4)
 assert.ok(archived.state==='archived' && archived.budget.state==='spent')
 const closed=await previewPolicy(policy.version,added)
 assert.deepEqual(closed.inReview,prior.inReview)
 assert.deepEqual(closed.returned,prior.returned)
 assert.deepEqual(closed.drafts,prior.drafts)
 await end(next.id,4,'approved',409)
 console.log('PASS supplement diff, new review, no inherited opinions, four decisions, budget and archive',archived.archiveNo)

 if(process.argv.includes('--edges')){
  // A contract mislabelled as a general voucher must never silently satisfy the formal check.
  const fresh=async extra=>api.submitClaim(await make(policy.version,
    [await upload('invoice'),await upload('receipt'),...extra],extra.length?[...codes,'voucher']:codes))
  const bad=await fresh([await upload('contract')])
  await end(bad.id,1)
  const mis=await settled(bad.id)
  const blocked=mis.items.find(i=>i.level==='block')
  assert.ok(blocked)
  await post(bad.id,blocked,400)
  await end(bad.id,2,'approved',409)
  await end(bad.id,2,'rejected')
  console.log('PASS wrong-type contract flagged after submission, ordinary confirmation refused, returned for reclassification')
  const badForm=new FormData()
  badForm.append('file',new Blob(['%PDF-1.7\nsynthetic damaged receipt\n%%EOF']),'damaged-receipt.pdf')
  const unreadable=(await raw('teacher','attachments',badForm)).id
  const multi=await api.submitClaim(await make(policy.version,[await upload('invoice'),await upload('receipt'),unreadable],
    ['invoice','receipt','receipt']))
  await end(multi.id,1)
  const both=await settled(multi.id)
  const separate=both.items.filter(i=>i.key.startsWith('receipt-'))
  assert.equal(separate.length,2)
  const damaged=separate.find(i=>i.attachmentId===unreadable)
  assert.ok(damaged.messages.some(m=>m.includes('人工核对')))
  await post(multi.id,separate.find(i=>i!==damaged))
  const partial=await raw('finance','claims/'+multi.id+'/brief')
  assert.equal(partial.pendingReceipts,1)
  assert.equal(partial.incompleteReceipts,1)
  await end(multi.id,2,'approved',409)
  await post(multi.id,damaged,200,'manual','无法识读，须向经办人索取完整清晰原件。')
  assert.equal((await check(multi.id)).history.length,2)
  await end(multi.id,2,'rejected')
  console.log('PASS two separate receipt records, unreadable evidence routed to manual review, return allowed')
  // Wait for a deterministic failed receipt, record a manual inspection, and retry it only
  // after stage 2 (or archive). The test should never have to outrun an OCR worker.
  const signedWithFailure=async()=>{
    const receiptId=(await raw('teacher','attachments',badForm)).id
    const claim=await api.submitClaim(await make(policy.version,[await upload('invoice'),receiptId],codes))
    await end(claim.id,1)
    const report=await settled(claim.id)
    assert.ok(report.items.some(item=>item.attachmentId===receiptId && item.messages.some(m=>m.includes('人工核对'))))
    await review(claim.id)
    await end(claim.id,2)
    return claim
  }
  const retried=async id=>{
    await raw('finance','claims/'+id+'/review',{})
    const more=await settled(id)
    assert.ok(more.late && more.items.some(i=>i.key==='followup'))
    return more
  }
  const late=await signedWithFailure()
  const more=await retried(late.id)
  await end(late.id,3,'approved',409)
  assert.ok((await raw('leader','claims/'+late.id+'/brief')).late)
  for(const file of ['formal-clearance-ui.cjs','phone-finance-ui.cjs'])
    execFileSync(process.execPath,['scripts/'+file],{input:JSON.stringify({port,id:late.id,claimNo:late.claimNo,
      token:tokens.leader,late:true,readOnly:true}),stdio:['pipe','inherit','inherit'],windowsHide:true})
  let found=false
  for(let i=0;i<14;i++){
    const notices=await raw('finance','notifications')
    if(notices.items.some(n=>n.claimId===late.id && n.title==='财务复核跟进' && !n.read)){found=true;break}
    await pause(550)
  }
  assert.ok(found,'missing finance follow-up notice')
  const center='admin/approval-center',handover=center+'/finance-handover'
  const find=(board,id=late.id)=>board.tasks.find(row=>row.revisionId===id)
  const task=async(id=late.id)=>find(await raw('root',handover),id)
  const {users}=await raw('root','admin/directory')
  const person=u=>users.find(p=>p.username===u)
  const unitId=person('finance').unitId
  const create=async (login,name)=>{
   const username='qa'+key().slice(0,10),password=key()
   const user=await raw('root','admin/users',{username,password,name,unitId,roles:['finance','school_leader'],enabled:true})
   tokens[login]=(await raw(null,'auth/login',{username,password})).token
   return user
  }
  const disable=user=>raw('root','admin/users/'+user.id,{name:user.name,roles:user.roles,unitId,enabled:false},200,'PUT')
  const request=(row,toId)=>({revisionId:row.revisionId,version:row.version,toId,reason:'财务轮岗，交接本版迟到识别结果'})
  const temp=await create('tempFinance','临时复核人'),target=await create('newFinance','接手复核人')
  const pendingMessage=async(user,id=late.id)=>(await raw(user,'messages')).items
   .find(m=>m.module==='claim' && m.objectId===id && m.title==='财务复核跟进' && m.openable)
  const historyPage=(who,state='')=>raw(who,'claims/archive/page?scope=processed&keyword='+
    encodeURIComponent(late.claimNo)+(state?'&state='+state:''))
  // Finance can see the archive, but 'my processed' needs a signature or a current handover.
  assert.equal((await historyPage('newFinance')).total,0)
  await raw('finance',handover,undefined,403)
  await raw('admin',handover,undefined,403)
  const original=await task()
  assert.ok(original.available && original.needsReview && original.ownerId===person('finance').id)
  assert.ok(!/amount|token|note|opinion|attachment|description/i.test(Object.keys(original).join(',')))
  await raw('teacher',handover,request(original,target.id),403)
  await raw('root',handover,{...request(original,target.id),reason:' '},400)
  for(const u of ['teacher','head','finance','leader','principal'])await raw('root',handover,request(original,person(u).id),409)
  await raw('root',handover,request(original,person('other').id),400)
  await raw('newFinance','claims/'+late.id+'/clearance',undefined,403)
  const moved=find(await raw('root',handover,request(original,temp.id)))
  assert.ok(moved.ownerId===temp.id && moved.signer===original.signer && moved.version!==original.version)
  assert.ok(await pendingMessage('tempFinance'))
  assert.ok(!await pendingMessage('finance'))
  assert.ok(!(await check(late.id)).canReview)
  await post(late.id,more.items.find(i=>i.key==='followup'),403,'followed')
  await raw('root',handover,request(original,target.id),409)
  await disable(temp)
  await raw('tempFinance','claims/'+late.id+'/clearance',undefined,401)
  const departed=await task()
  assert.equal(departed.available,false)
  await raw('root',handover,request(moved,target.id),409)
  const submit=request(departed,target.id)
  const reassigned=await raw('root',handover,submit)
  cases.push(['SubmitFinanceHandover',submit],['FinanceHandover',reassigned])
  const active=find(reassigned)
  assert.ok(active.available && active.ownerId===target.id && active.signer===original.signer)
  assert.deepEqual((await historyPage('newFinance','in_review')).items.map(r=>r.id),[late.id])
  assert.equal((await historyPage('newFinance','archived')).total,0)
  assert.deepEqual((await historyPage('finance')).items.map(r=>r.id),[late.id])
  await raw('root',handover,request(active,temp.id),400)
  const history=await raw('root',center)
  assert.ok(history.history.some(h=>h.action==='财务风险交接' && h.detail.includes(target.username)))
  const fourth=history.tasks.find(t=>t.module==='claim' && t.objectId===late.id && t.stage===4)
  await raw('root',center+'/handover',{keys:[fourth.key],toId:target.id,reason:'禁止财务跟进人同时承担终审'},409)
  assert.ok((await raw('newFinance','notifications')).items.some(n=>n.claimId===late.id && n.title==='财务复核跟进' && !n.read))
  assert.ok(await pendingMessage('newFinance'))
  assert.equal((await raw('newFinance','claims/'+late.id)).canDecide,false)
  await raw('newFinance','claims/'+late.id+'/decisions',{stage:3,decision:'approved'},403)
  await end(late.id,3,'approved',409)
  await review(late.id,true,'newFinance')
  const final=await check(late.id)
  assert.ok(!final.late && final.history.some(e=>e.decision==='followed' && e.actor===target.name))
  assert.ok(!await pendingMessage('newFinance'))
  assert.ok(!await task())
  await raw('root',handover,request(active,original.ownerId),409)
  assert.equal((await raw('leader','claims/'+late.id+'/brief')).late,false)
  await end(late.id,3)
  const frozen=await end(late.id,4)
  assert.equal(frozen.records.find(r=>r.stage===2).actorName,original.signer)
  assert.equal(frozen.budget.state,'spent')
  assert.deepEqual((await historyPage('newFinance','archived')).items.map(r=>r.id),[late.id])
  assert.equal((await historyPage('newFinance','in_review')).total,0)
  console.log('PASS processed ledger, signer and current handover visibility before and after archive')
  console.log('PASS late result, disabled finance handover, stale/role/self/dual-stage denials, reminder redirect, original signatures and settlement')
  const retry=await signedWithFailure()
  await end(retry.id,3)
  const before=await end(retry.id,4)
  const evidence='claims/'+retry.id+'/archive-evidence'
  const sealed=await raw('newFinance',evidence)
  assert.equal(sealed.state,'sealed')
  await retried(retry.id)
  // A failed retry can pass through two notifications (waiting and terminal). Wait for the
  // terminal fingerprint, otherwise opening the form can race the follow-up worker's next poll.
  let previous,ready
  for(let i=0;i<40;i++){
    const row=await task(retry.id)
    if(row?.needsReview && row.state==='archived'){
      const detail=await check(retry.id)
      if(!detail.waiting && detail.late && row.version===previous?.version){ ready=row; break }
      if(!previous || row.version!==previous.version)previous=row
      await pause(3600)
    }else{
      previous=undefined
      await pause(500)
    }
  }
  assert.ok(ready,'follow-up version did not settle')
  execFileSync(process.execPath,['scripts/formal-clearance-ui.cjs'],{input:JSON.stringify({
    port,token:tokens.root,id:retry.id,claimNo:retry.claimNo,handoverTo:target.id
  }),stdio:['pipe','inherit','inherit'],windowsHide:true})
  assert.equal((await check(retry.id)).canReview,false)
  assert.equal((await check(retry.id,'newFinance')).canReview,true)
  await review(retry.id,true,'newFinance')
  const linked=await raw('newFinance',evidence)
  assert.equal(linked.sha256,sealed.sha256)
  assert.deepEqual(linked.reviews,sealed.reviews)
  assert.ok(linked.followups>sealed.followups)
  assert.equal(linked.followupDetails.at(-1).actor,target.name)
  assert.ok(!await task(retry.id))
  const after=await api.getClaim(retry.id)
  assert.equal(after.archiveNo,before.archiveNo)
  assert.deepEqual(after.records,before.records)
  assert.deepEqual(after.budget,before.budget)
  await disable(target)
  console.log('PASS archive follow-up after failed receipt retry, immutable archive, approvals and budget')
 }
 if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
   const schema=`import json,sys,jsonschema
with open("contracts/campus-api.openapi.json",encoding="utf8") as f: components=json.load(f)["components"]
for name,data in json.load(sys.stdin.buffer):
    v=jsonschema.Draft202012Validator({"$ref":"#/components/schemas/"+name,"components":components})
    for e in v.iter_errors(data): raise AssertionError((name,e.json_path,e.validator))
print("PASS clearance and resubmission OpenAPI responses")`
   execFileSync('python',['-B','-c',schema],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
 }
}
