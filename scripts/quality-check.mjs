// Only imported under --advice with the classpath-only model transport.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

export async function verifyQuality({raw,previous,upgrade,schemaCases}) {
  const path='admin/models', q=path+'/quality'
  const call=(suffix='',body,status=200)=>raw('root',q+suffix,body,status)
  const usage=()=>raw('root',path+'/usage?scene=evaluation')
  for(const user of ['finance','teacher','admin','vendor']) {
    await raw(user,q,undefined,403)
    for(const action of ['sample','run','publish','rollback','ack']) await raw(user,q+'/'+action,{},403)
  }
  let c=await call()
  assert.equal(c.dataset.samples.filter(s=>s.source==='builtin').length,10)
  assert.ok(c.dataset.samples.some(s=>s.source==='advice'&&s.scene==='contract'))
  assert.ok(c.dataset.samples.some(s=>s.source==='voucher'))
  assert.ok(!/claimId|attachmentId|invoiceCode|display_name|request_json|fixture-a-key|hidden-a|Bearer/.test(JSON.stringify(c)))
  await call('/sample',{id:1,active:false,version:1,expected:false},400)
  await call('/sample',{scene:'contract',field:'LIABILITY',fact:'WARNING',expected:true,signals:['raw']},400)
  const edit=async body=>{
    const next=await call('/sample',body)
    schemaCases.push(['QualityEdit',body])
    assert.notEqual(next.dataset.digest,c.dataset.digest)
    c=next
  }
  // Tests reuse an isolated school. Return only this synthetic sample to its initial inactive state.
  const manual={scene:'contract',field:'LIABILITY',fact:'WARNING',expected:true}
  const find=()=>c.dataset.samples.find(s=>s.source==='manual'&&s.field==='LIABILITY'&&s.request.facts.LIABILITY==='WARNING')
  const toggle=(s,active)=>({id:s.id,version:s.version,expected:true,active})
  if(!find()) await edit(manual)
  else if(!find().active) await edit(toggle(find(),true))
  const stop=toggle(find(),false)
  await edit(stop)
  await call('/sample',stop,409)
  const captured=c.dataset.samples.find(s=>s.source==='voucher')
  if(!captured.active) {
    await edit(toggle(captured,true))
    await edit(toggle(c.dataset.samples.find(s=>s.id===captured.id),false))
  } else await edit(toggle(captured,false))
  assert.ok(c.dataset.samples.every(s=>s.source==='builtin'||!s.active))
  schemaCases.push(['QualityCenter',c])
  console.log('PASS quality roles, anonymized finance corrections, human labels, immutable seed set and stale sample protection')
  const version=previous.version
  const run=async(body,state)=>{
    schemaCases.push(['QualityStart',body])
    let j=await call('/run',body)
    assert.ok(['QUEUED','RUNNING'].includes(j.state))
    for(let i=0;i<200 && ['QUEUED','RUNNING'].includes(j.state);i++){
      await delay(120)
      j=await call('/run?id='+j.id)
    }
    assert.equal(j.state,state,'expected '+state+' got '+j.state+' '+j.message+' '+j.items.map(x=>(x.baseline?.status||'')+'/'+(x.candidate?.status||'')).join(' '))
    schemaCases.push(['QualityRun',j])
    return j
  }
  await raw('root',path,upgrade,409)
  await call('/run',{dataset:'0'.repeat(64),config:upgrade},409)
  const draft={...upgrade,providers:upgrade.providers.map(p=>p.slot==='a'?{...p,model:'fixture-a-alt'}:p)}
  const costs=await usage()
  const bad=await run({dataset:c.dataset.digest,config:draft},'ALERT')
  assert.deepEqual([bad.candidate.fp,bad.candidate.fn,bad.candidate.accuracy,bad.candidate.falseRate,bad.candidate.missRate],[1,1,0,100,100])
  assert.deepEqual([bad.baseline.accuracy,bad.baseline.cost,bad.candidate.cost],[100,'0.000408','0.000408'])
  await call('/publish',{id:bad.id,version},409)
  const ack={id:bad.id,reason:'合成模型误报、漏报各一条，保留现有版本'}
  c=await call('/ack',ack)
  schemaCases.push(['QualityAck',ack])
  assert.ok(c.runs.find(r=>r.id===bad.id).acknowledged)
  await call('/ack',ack,409)
  await call('/publish',{id:bad.id,version},409)
  const aged=await run({dataset:c.dataset.digest,config:{...upgrade,reason:'过期标准集拦截演练'}},'PASSED')
  await edit(toggle(find(),true))
  await call('/publish',{id:aged.id,version},409)
  await edit(toggle(find(),false))
  assert.equal((await raw('root',path)).version,version)
  const ok=await run({dataset:c.dataset.digest,config:upgrade},'PASSED')
  const publish={id:ok.id,version}
  const next=await call('/publish',publish)
  schemaCases.push(['QualityPublish',publish])
  assert.equal(next.version,version+1)
  assert.equal(next.routes.find(r=>r.scene==='guide').slot,'a')
  await call('/publish',publish,409)
  const compared=await run({dataset:c.dataset.digest,version:next.version,scene:'all',slot:'a',model:'fixture-a'},'PASSED')
  assert.equal(compared.total,20)
  assert.equal(compared.candidate.accuracy,100)
  assert.equal(compared.baseline.tp,5)
  assert.equal(compared.baseline.tn,5)
  await call('/publish',{id:compared.id,version:next.version},409)
  const after=await usage()
  assert.equal(after.total-costs.total,32)
  assert.equal(after.summary.inputTokens-costs.summary.inputTokens,32*137)
  assert.equal(after.summary.outputTokens-costs.summary.outputTokens,32*11)
  assert.equal(after.summary.eligible,0)
  assert.ok(Math.abs(Number(after.summary.cost)-Number(costs.summary.cost)-32*0.000204)<1e-7)
  assert.equal(next.reserved,'0')
  schemaCases.push(['ModelUsage',after])
  assert.equal((await call('/run?id='+ok.id)).state,'PUBLISHED')
  const rollback={version:next.version,target:previous.version,reason:'演练按版本回退'}
  await call('/rollback',{...rollback,version:previous.version},409)
  const restored=await call('/rollback',rollback)
  schemaCases.push(['QualityRollback',rollback])
  assert.deepEqual(restored.providers,previous.providers)
  assert.deepEqual(restored.routes,previous.routes)
  assert.equal(restored.version,next.version+1)
  const again=await run({dataset:c.dataset.digest,config:{...upgrade,version:restored.version}},'PASSED')
  console.log('PASS paired comparisons across 4 scenes, exact metrics and costs, gated upgrade, alerts, stale dataset, rollback and ledger reconciliation')
  return call('/publish',{id:again.id,version:restored.version})
}
