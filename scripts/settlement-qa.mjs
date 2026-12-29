// Run from project root after scripts/mysql.ps1 -Action start -WechatTest, one pilot process at a time.
// Uses only synthetic records, the compiled mini-program API, port 18080 and the port-13316 simulator.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {runWechatPilot} from './wechat-check.mjs'
import {reconcileBudgets} from './reconcile-budgets.mjs'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'

const roles=['head','finance','leader','principal']
const amountCents=12850
let step='startup'
async function verify({origin,login,call,compiledClient,passes,sessions}) {
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  for(const u of ['teacher','other','otherhead','admin','root','repairer','vendor',...roles])await login(u)
  const {api}=compiledClient(()=>samplePdf(Date.now()))
  await api.login('teacher',passes.get('teacher'))
  const rules=await api.precheck('procurement',amountCents)
  assert.ok(!rules.formal&&rules.requirements.some(r=>r.code==='voucher')&&
    rules.requirements.every(r=>r.code==='voucher'||r.min===0),'requires pilot voucher policy, no policy changes made')
  let options=await api.getBudgetOptions()
  if(!options.version) {
    await call('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'隔离测试预算',warningPercent:80,
      units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'TEST-01',name:'校园采购经费',limitCents:50000000}]}]})
    options=await api.getBudgetOptions()
  }
  const project=options.projects.find(p=>p.balance.availableCents>=amountCents&&p.balance.availableCents<=99999999999)
  assert.ok(project,'requires an available isolated project')
  const budget={budgetYear:options.year,budgetVersion:options.version,projectCode:project.code}
  const ledger='budgets/ledger?year='+options.year
  const baseline=project.balance,limit=baseline.availableCents
  const delta=async (held=0,spent=0)=>{
    const now=(await api.getBudgetOptions()).projects.find(p=>p.code===project.code).balance
    assert.equal(now.heldCents,baseline.heldCents+held,'unexpected change in holds')
    assert.equal(now.spentCents,baseline.spentCents+spent,'unexpected spending')
    assert.equal(now.availableCents,limit-held-spent,'unexpected available budget')
  }
  const post=async(user,path,body)=>{
    const res=await fetch(origin+path,{method:'POST',headers:{Authorization:'Bearer '+sessions[user],'Content-Type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify(body)})
    return {status:res.status,value:await res.json()}
  }
  const compete=async (user,path,bodies)=>{
    const results=await Promise.all(bodies.map(body=>post(user,path,body)))
    assert.deepEqual(results.map(r=>r.status).sort(),[200,...bodies.slice(1).map(()=>409)],'only one request may commit')
    return results.find(r=>r.status===200).value
  }
  step='authorization'
  await call(null,ledger,null,401)
  for(const u of ['teacher','other','head','admin','root','repairer','vendor','principal']){
    await call(u,ledger,null,403)
    await call(u,'budgets',{},403)
  }
  await call('finance','budgets/options',null,403)
  assert.ok(!(await call('other','budgets/options')).projects.some(p=>p.code===project.code))
  await reconcileBudgets(call)

  step='project exhaustion race'
  const purchase={...budget,title:'隔离验证 · 预算边界',reason:'仅验证并发占用，随后撤销',supplier:'合成供应商',amountCents:limit}
  await call('teacher','purchases',{...purchase,requestId:randomUUID(),budgetVersion:options.version+1},409)
  const winner=await compete('teacher','purchases',Array.from({length:4},()=>({...purchase,requestId:randomUUID()})))
  assert.ok(winner.warning && winner.heldCents===limit)
  await delta(limit)
  await call('teacher','purchases',{...purchase,amountCents:1,requestId:randomUUID()},409)
  const cancel={action:'cancel',version:winner.version,note:'并发验证完成，释放测试预占。'}
  await call('other','purchases/'+winner.id+'/actions',cancel,403)
  const cancelled=await compete('teacher','purchases/'+winner.id+'/actions',[cancel,cancel])
  assert.equal(cancelled.state,'cancelled')
  assert.deepEqual((await call('finance',ledger+'&q='+winner.no)).rows.map(e=>e.kind),['release','hold'])
  await delta()
  console.log('PASS restricted budgets, four attempts at exact balance, 1 hold, 1 cancellation, no residual hold')

  step='duplicate submission and read isolation'
  const file=(await api.uploadAttachment('settlement-test.pdf')).id
  const form={...budget,amountCents,requestId:randomUUID(),category:'procurement',title:'并发验证 · 合成耗材',
    description:'测试普通报账的审批和经费结算。',ruleVersion:rules.ruleVersion,materialCodes:['voucher'],attachmentIds:[file]}
  const duplicates=await Promise.all([api.submitClaim(form),api.submitClaim(form),api.submitClaim(form)])
  const original=duplicates[0]
  assert.ok(duplicates.every(c=>c.id===original.id && c.budget.state==='held' && c.revision===1))
  await call('teacher','claims',{...form,title:'相同请求号不同内容'},409)
  await delta(amountCents)
  const detail='claims/'+original.id
  const vote=(stage,decision='approved')=>({stage,decision,opinion:decision==='approved'?'已核对测试凭证及金额。':'退回补正核对说明。'})
  for(const u of ['other','otherhead','admin','root','vendor','repairer','finance','leader','principal']) {
    await call(u,detail,null,403)
    await call(u,detail+'/resubmissions',null,403)
    await call(u,'attachments/'+file,null,403)
    assert.ok(!(await call(u,'workbench')).pending.some(x=>x.id===original.id))
  }
  for(const u of ['other','teacher','otherhead','finance','root'])await call(u,detail+'/decisions',vote(1),403)
  await call('head',detail+'/decisions',vote(2),409)
  assert.equal((await call('teacher',detail)).records.length,0)
  console.log('PASS compiled triple-submit, request binding, privacy across nine accounts, self and out-of-turn decisions denied')

  step='same-stage approval vs rejection'
  let returned=await compete('head',detail+'/decisions',[vote(1),vote(1,'rejected')])
  assert.equal(returned.records.length,1)
  if(returned.state==='in_review') {
    assert.equal(returned.stage,2)
    await delta(amountCents)
    returned=await call('finance',detail+'/decisions',vote(2,'rejected'))
  }
  assert.equal(returned.state,'rejected')
  assert.equal(returned.budget.state,'released')
  assert.ok((await call('teacher',detail)).canResubmit)
  await delta()
  const correction={...form,requestId:randomUUID(),previousId:original.id,resubmissionNote:'已按退回意见核实凭证。'}
  const [again,replay]=await Promise.all([api.submitClaim(correction),api.submitClaim(correction)])
  assert.equal(again.id,replay.id)
  assert.notEqual(again.id,original.id)
  assert.equal(again.claimNo,original.claimNo)
  assert.equal(again.revision,2)
  assert.equal((await call('teacher',detail)).canResubmit,false)
  await call('teacher','claims',{...correction,requestId:randomUUID()},409)
  await delta(amountCents)
  console.log('PASS concurrent approve/reject, release exactly once, double resubmit, stale revision blocked')

  step='four rounds and terminal concurrency'
  const fresh='claims/'+again.id
  for(const [i,user] of roles.entries()) {
    const stage=i+1
    const tasks=(await call(user,'workbench')).pending.filter(t=>t.id===again.id)
    assert.equal(tasks.length,1)
    assert.equal(tasks[0].stage,stage)
    const response=await compete(user,fresh+'/decisions',Array.from({length:stage===4?6:2},()=>vote(stage)))
    assert.equal(response.records.filter(x=>x.revision===2).length,stage)
    assert.equal(response.budget.state,stage===4?'spent':'held')
    if(stage<4)await delta(amountCents)
  }
  const done=await call('teacher',fresh)
  assert.equal(done.state,'archived')
  assert.ok(done.archiveNo)
  assert.deepEqual(done.records.filter(x=>x.revision===2).map(x=>[x.stage,x.decision]),roles.map((_,i)=>[i+1,'approved']))
  await call('principal',fresh+'/decisions',vote(4,'rejected'),409)
  await call('other',fresh,null,403)
  const archives=(await call('finance','claims?scope=archive')).filter(c=>c.claimNo===done.claimNo)
  assert.deepEqual(archives.map(c=>c.archiveNo),[done.archiveNo])
  const events=(await call('finance',ledger+'&q='+done.claimNo)).rows
  assert.deepEqual(events.map(e=>[e.revision,e.kind,e.amountCents]),[
    [2,'spend',amountCents],[2,'hold',amountCents],[1,'release',amountCents],[1,'hold',amountCents]])
  assert.deepEqual(events.map(e=>e.availableAfterCents),[limit-amountCents,limit-amountCents,limit,limit-amountCents])
  const notices=(await call('teacher','notifications')).items.filter(n=>n.claimNo===done.claimNo)
  for(const kind of ['rejected','archived'])assert.equal(notices.filter(n=>n.kind===kind).length,1)
  await delta(0,amountCents)
  console.log('PASS concurrent approvals including 6 final attempts, 1 archive, 1 debit, 1 terminal notice',done.claimNo,done.archiveNo)
  step='post-test cross-check'
  await reconcileBudgets(call)
}

runWechatPilot({verify}).catch(e=>{
  console.error('FAIL',step,e.message,e.stack?.split('\n').filter(l=>l.includes('settlement-qa.mjs')||l.includes('reconcile-budgets.mjs')).slice(0,3))
  process.exitCode=1
})
