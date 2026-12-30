// Reuses approval-check's isolated users, compiled miniapp, budget and imported staff.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'

export async function flexible({api,teacherPassword,center,raw,tokens,find,create,decide,tasks,shift,batch,unitId,headId,agentId,financeId,rows}){
  const name='小额采购会签 · '+batch,ownerId=find('teacher').id,coId=find('head').id
  const write=(rule,code)=>center('/rules',{...rule,reason:'合成测试，按部门调整金额分档'},code)
  const requireStages=(version,stages,code)=>center('/required',{version,stages,reason:name},code)
  const ui=extra=>execFileSync(process.execPath,['scripts/flow-rule-ui.cjs'],{
    input:JSON.stringify({tokens:{root:tokens.root},unitId,ownerId,coId,name,...extra}),
    windowsHide:true,stdio:['pipe','inherit','inherit']})
  const preview=(amountCents,category='procurement')=>center('/preview',{ownerId,category,amountCents})
  const current=async doc=>tasks(await center(),doc)
  const endpoint=c=>'claims/'+c.id
  const signers=c=>endpoint(c)+'/signers'
  const vote=async(who,c,stage,decision='approved')=>{
    const latest=await raw(who,endpoint(c))
    return raw(who,endpoint(c)+'/decisions',{stage,decision,opinion:decision==='approved'?'复核同意':'请补充原单',version:latest.flow.version})
  }
  const stop=async()=>{
    const state=await center()
    for(const d of state.delegates) if(d.reason===name && ['active','scheduled'].includes(d.status))
      await center('/delegates/'+d.id+'/revoke',{reason:'结束本次验证'})
    for(const r of state.rules) if(r.enabled&&r.unitId===unitId&&r.name.startsWith(name))
      await write({...r,enabled:false})
  }
  const original=(await center()).required
  let archived
  try {
    const baseline=original.stages.length===2?original:(await requireStages(original.version,[1,2])).required
    const target={version:baseline.version,stages:[1,2,4],reason:name}
    for(const user of ['teacher','finance','admin'])
      await raw(user,'admin/approval-center/required',target,403)
    for(const stages of [[1,4],[1,2,4,3],[1,2,2],[1,2,5],[1,2]])
      await requireStages(baseline.version,stages,400)
    await center('/required',{...target,reason:' '},400)
    ui()
    const initial=(await center()).rules.find(r=>r.name===name)
    assert.ok(initial)
    const conflict=await center('/required',target,409)
    assert.ok(conflict.message.includes(name))
    assert.deepEqual((await center()).required,baseline)
    await raw('teacher','admin/approval-center/preview',{ownerId,category:'procurement',amountCents:12850},403)
    await raw('head','admin/approval-center/rules',{},403)
    await write({...initial,stages:[1,4]},400)
    await write({...initial,coSigners:[{stage:1,userId:headId}]},409)
    await write({...initial,coSigners:[{stage:2,userId:coId}]},400)
    await write({...initial,id:0,version:0,minCents:19999,maxCents:null},409)
    const fallback={...initial,id:0,version:0,category:'*',minCents:0,maxCents:null,name:name+' · 综合',
      stages:[1,2,4],coSigners:[{stage:2,userId:financeId}]}
    const wildcard=(await write(fallback)).rules.find(r=>r.name===fallback.name)
    for (const [amount,category,expected] of [[12849,'procurement',fallback],[12850,'service',fallback],
      [12850,'procurement',initial],[19999,'procurement',initial],[20000,'procurement',fallback]]){
      assert.equal((await preview(amount,category)).ruleName,expected.name)
    }
    console.log('PASS exact category over wildcard, amount boundaries, conflict rejection and admin-only changes')
    const a=await create(),b=await create()
    assert.equal(a.flow.ruleName,name)
    assert.deepEqual(Array.from(a.flow.steps,s=>s.stage),[1,1,2])
    assert.equal(a.budget.state,'held')
    const changed=await write({...initial,enabled:false})
    await write({...initial,enabled:false},409)
    const strict=await center('/required',target)
    assert.deepEqual(strict.required,{version:baseline.version+1,stages:target.stages})
    assert.ok(strict.history.some(h=>h.action==='调整必经岗位'&&h.reason===name))
    await requireStages(baseline.version,[1,2],409)
    await requireStages(strict.required.version,[1,2,3,4],409)
    await write({...initial,id:0,version:0},409)
    await write({...changed.rules.find(r=>r.id===initial.id),enabled:true},409)
    await write({...wildcard,stages:[1,2]},409)
    assert.deepEqual((await center()).required,strict.required)
    console.log('PASS school-wide required stages, authorization, stale version, existing conflicts and blocked reactivation')
    assert.equal((await preview(12850)).ruleName,wildcard.name)
    assert.equal((await raw('teacher',endpoint(a))).flow.ruleName,name)
    assert.equal((await raw('head','claims?scope=pending')).filter(c=>c.id===a.id).length,1)
    await raw('teacher',signers(a),null,403)
    await raw('finance',signers(a),null,403)
    const before=await current(a)
    assert.equal(before.filter(t=>t.current).length,2)
    const co=before.find(t=>t.kind==='co')
    await center('/handover',{keys:[co.key],toId:headId,reason:'同级主审不可重复'},409)
    const handed=await center('/handover',{keys:[co.key],toId:agentId,reason:'部门会签人轮岗'})
    await center('/handover',{keys:[co.key],toId:headId,reason:'旧版本不可交接'},409)
    assert.equal(tasks(handed,a).find(t=>t.kind==='co').userId,agentId)
    await decide('head',a,1,403)
    const version=(await raw('newhead',endpoint(a))).flow.version
    const add={stage:1,version,userId:coId,reason:'原件需要另一位负责人核对'}
    await raw('newhead',signers(a),{...add,version:a.flow.version},409)
    await raw('newhead',signers(a),{...add,userId:agentId},409)
    await api.login(rows[0][0],rows[0][4])
    assert.ok((await api.listSigners(a.id)).items.some(p=>p.id===coId))
    const augmented=await api.addSigner(a.id,add)
    assert.equal(augmented.flow.steps.filter(s=>s.state==='pending').length,3)
    assert.equal(augmented.canDecide,true)
    await raw('newhead',signers(a),add,409)
    await raw('newhead',endpoint(a)+'/decisions',{stage:1,version,decision:'approved'},409)
    const signed=await api.decide(a.id,1,'approved','主审同意',augmented.flow.version)
    assert.equal(signed.canDecide,false)
    assert.equal(signed.stage,1)
    assert.equal(signed.budget.state,'held')
    await decide('newhead',a,1,403)
    assert.equal((await current(a)).filter(t=>t.current).length,2)
    assert.equal((await raw('newhead','claims?scope=pending')).some(c=>c.id===a.id),false)
    for(const who of ['agent','head']){
      assert.equal((await raw(who,'messages')).items.filter(m=>m.module==='claim'&&m.objectId===a.id&&m.openable).length,1)
      assert.equal((await raw(who,'notifications')).items.filter(n=>n.claimId===a.id&&!n.read).length,1)
    }
    const votes=await Promise.all(['head','agent'].map(w=>raw(w,endpoint(a)+'/decisions',
      {stage:1,version:augmented.flow.version,decision:'approved',opinion:'并发通过'})))
    assert.deepEqual(votes.map(v=>v.stage).sort(),[1,2])
    await decide('finance',a,2,409) // A pre-RC2 client cannot silently complete a shortened route.
    archived=await vote('finance',a,2)
    assert.equal(archived.state,'archived')
    assert.equal(archived.stage,2)
    assert.equal(archived.budget.state,'spent')
    assert.equal(archived.records.length,4)
    assert.equal(archived.records.filter(r=>r.kind==='added').length,1)
    const doc=await raw('teacher',endpoint(a)+'/archive-document',{kind:'print'})
    assert.equal(doc.claim.archiveNo,archived.archiveNo)
    const print={tokens:{finance:tokens.finance},claimId:a.id,claimNo:a.claimNo,archiveNo:archived.archiveNo,ruleName:name}
    execFileSync(process.execPath,['scripts/flow-archive-ui.cjs'],{
      input:JSON.stringify(print),windowsHide:true,stdio:['pipe','inherit','inherit']})
    await decide('finance',a,2,409)
    console.log('PASS pinned two-level route, handover, miniapp add signer, convergent parallel approvals, budget and archive print',archived.archiveNo)
    // With --timer the same agent may have finished a delegation this minute.
    // Use the server's current minute so adjacent intervals touch without overlapping.
    const start=(await center()).now
    const proxy=await center('/delegates',{unitId,stage:1,userId:coId,agentId,
      start,end:shift(start,12),reason:name})
    const d=proxy.delegates.find(x=>x.reason===name)
    assert.equal(tasks(proxy,b).find(t=>t.kind==='co').effectiveId,agentId)
    await decide('head',b,1,403)
    const mobile={token:tokens.agent,port:Number(process.env.CAMPUS_PORT),id:b.id,head:true,flow:true}
    execFileSync(process.execPath,['scripts/phone-finance-ui.cjs'],{
      input:JSON.stringify(mobile),windowsHide:true,stdio:['pipe','inherit','inherit']})
    const partial=await raw('agent',endpoint(b))
    assert.equal(partial.records[0].actorName,rows[1][1])
    await center('/delegates/'+d.id+'/revoke',{reason:'代理期结束'})
    assert.equal((await current(b)).filter(t=>t.current).length,1)
    const rejected=await vote('newhead',b,1,'rejected')
    assert.equal(rejected.budget.state,'released')
    assert.equal(rejected.state,'rejected')
    assert.equal((await current(b)).length,0)
    await api.login('teacher',teacherPassword)
    await decide('agent',b,1,409)
    console.log('PASS co-sign proxy frozen after revocation, one return terminates all slots and releases once')
    const submit=await raw('teacher',endpoint(b))
    assert.ok(submit.canResubmit)
    const c=await create(submit)
    assert.equal(c.flow.ruleName,wildcard.name)
    assert.deepEqual(Array.from(c.flow.steps,s=>s.stage),[1,2,2,4])
    await write({...wildcard,enabled:false})
    ui({required:strict.required.version})
    const full=(await center()).required
    assert.deepEqual(full,{version:strict.required.version+1,stages:[1,2,3,4]})
    await write({...wildcard,id:0,version:0},409)
    assert.deepEqual((await preview(12850)).steps.map(s=>s.stage),full.stages)
    const primary=await vote('newhead',c,1)
    const voted=await vote('finance',primary,2)
    assert.equal(voted.stage,2)
    assert.equal(voted.canDecide,false)
    assert.equal((await current(voted)).filter(t=>t.current).length,1)
    const jump=await vote('newfinance',c,2)
    assert.equal(jump.stage,4)
    await decide('newleader',c,3,403)
    const message=(await raw('teacher','notifications')).items.find(n=>n.claimId===c.id && n.body.includes('校领导'))
    assert.ok(message)
    const closed=await vote('principal',c,4)
    assert.equal(closed.state,'archived')
    assert.equal(closed.budget.state,'spent')
    assert.equal(closed.records.length,6)
    assert.equal(closed.records.filter(r=>r.revision===2 && r.stage===3).length,0)
    assert.equal((await current(c)).length,0)
    console.log('PASS resubmission re-evaluated, parallel finance, supervisor skipped, principal archive and history',closed.archiveNo)
    const verify=`import sys,json,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: parts=json.load(f)['components']
for key,doc in json.load(sys.stdin.buffer):
    schema={'$ref':'#/components/schemas/'+key,'components':parts}
    for error in jsonschema.Draft202012Validator(schema).iter_errors(doc):
        raise AssertionError((key,error.json_path,error.validator))
print('PASS flexible claim and workflow response schemas')`
    execFileSync('python',['-B','-c',verify],{input:JSON.stringify([['ApprovalCenter',proxy],['Claim',archived],
      ['Claim',augmented],['Claim',closed]]),windowsHide:true,stdio:['pipe','inherit','inherit']})
  } finally {
    try { await stop() }
    finally {
      const latest=(await center()).required
      if(latest.stages.join()!==original.stages.join()) await requireStages(latest.version,original.stages)
    }
  }
  assert.deepEqual((await center()).required.stages,original.stages)
  assert.equal((await preview(12850)).steps.length,4)
  return archived
}
