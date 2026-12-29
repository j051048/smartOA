// Only invoked inside the isolated preview scenario with the in-memory transport.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {verifyQuality} from './quality-check.mjs'

const endpoint='admin/models', advice='ai/advice', feedback=advice+'/feedback'
const current=raw=>raw('root',endpoint)
const body=c=>({version:c.version,reason:'模型管理联调 · 合成材料',monthlyCents:c.monthlyCents,providers:c.providers,
  routes:c.routes.map(({scene,slot,enabled})=>({scene,slot,enabled}))})
const get=async(raw,filters='')=>raw('root',endpoint+'/usage'+(filters?'?'+filters:''))
const probe=(raw,version,slot,status=200)=>raw('root',endpoint+'/probe',{slot,version},status)
const save=(raw,c,expected=200)=>raw('root',endpoint,body(c),expected)
const units=value=>Math.round(Number(value)*1e8)
const rate=(slot,model,name)=>({slot,model,name,enabled:true,inputPrice:120,outputPrice:360})

export async function prepareModels(raw,schemaCases) {
  await raw(null,endpoint,undefined,401)
  for(const u of ['admin','finance','teacher','principal','vendor']){
    await raw(u,endpoint,undefined,403)
    await raw(u,endpoint,{},403)
    await raw(u,endpoint+'/probe',{},403)
    await raw(u,endpoint+'/usage',undefined,403)
  }
  let c=await current(raw)
  assert.equal(c.enabled,true)
  const [primary,a,b,absent]=c.slots
  assert.deepEqual(c.slots.map(s=>s.code),['default','a','b','c'])
  assert.deepEqual(a.models,['fixture-a','fixture-a-alt',primary.models[0]])
  assert.equal(b.configured,true)
  assert.equal(absent.configured,false)
  assert.ok(!/fixture-a-key|fixture-b-key|hidden-a|Bearer|https:|API_KEY/.test(JSON.stringify(c)))
  // The preview database persists. Each synthetic run has a fresh primary model identity.
  c.monthlyCents=null
  c.providers=[rate('default',primary.models[0],'测试 · 校内主线')]
  c.routes=c.routes.map(r=>({...r,slot:'default',enabled:true}))
  const config=await save(raw,c)
  assert.equal(config.monthlyCents,null)
  schemaCases.push(['ModelConfig',config],['ModelSave',body(c)])
  await raw('root',endpoint,{...body(config),apiKey:'forbidden'},400)
  await save(raw,{...config,monthlyCents:0.02},400)
  await save(raw,{...config,providers:[{...config.providers[0],model:'not-listed'}]},400)
  await save(raw,{...config,routes:config.routes.slice(1)},400)
  await save(raw,{...config,providers:[...config.providers,rate('c','ignored','未配置')]},400)
  await raw('root',endpoint+'/probe',{version:config.version,slot:'default',text:'not allowed'},400)
  await raw('root',endpoint+'/usage?month=2026-13',undefined,400)
  await raw('root',endpoint+'/usage?scene=invalid',undefined,400)
  console.log('PASS super-admin scope, no runtime credentials, allow-listed routes, strict pricing, no arbitrary probe payloads')
}

let firstBill
export async function verifyFeedback({raw,form,guidance,voucher,bill,contract,analysis,schemaCases}) {
  const before=await get(raw)
  const id=guidance.adviceId
  assert.ok(id>0 && bill.adviceId>0 && analysis.adviceId>0)
  const vote={input:form,adviceId:id,rating:'partial',reason:'material'}
  await raw('other',feedback,vote,409)
  await raw('teacher',feedback,{...vote,reason:'arbitrary text'},400)
  await raw('teacher',feedback,{...vote,rating:'approved'},400)
  await raw('teacher',feedback,{...vote,input:contract,adviceId:analysis.adviceId},403)
  const saved=await raw('teacher',feedback,vote)
  assert.equal(saved.rating,'partial')
  firstBill={input:voucher,adviceId:bill.adviceId,rating:'wrong',reason:'amount'}
  await raw('finance',feedback,firstBill)
  const corrected={...vote,rating:'accurate',reason:null}
  await Promise.all([raw('teacher',feedback,corrected),raw('teacher',feedback,corrected)])
  assert.equal((await raw('teacher',advice,form)).rating,'accurate')
  assert.equal((await raw('finance',advice,voucher)).rating,'wrong')
  await raw('finance',feedback,{input:contract,adviceId:analysis.adviceId,rating:'partial',reason:'logic'})
  const after=await get(raw)
  for(const key of ['rated','wrong','accurate','partial','calls','inputTokens','outputTokens'])
    assert.equal(after.summary[key]-before.summary[key],({rated:3,wrong:1,accurate:1,partial:1})[key]??0)
  assert.equal(after.summary.cost,before.summary.cost)
  assert.equal((await get(raw,'scene=voucher&rating=wrong')).logs[0].reason,'amount')
  assert.ok((await get(raw,'rating=unrated')).logs.every(i=>i.status==='OK' && !i.rating && i.scene!=='probe'))
  schemaCases.push(['AiAdviceFeedbackRequest',vote],['AiAdviceFeedback',saved],['ModelUsage',after])
  console.log('PASS owner and revision scoped ratings, edits and concurrent repeats, no extra token charge')
}

export async function verifyModels({raw,wait,guide,port,tokens,schemaCases}) {
  await raw('finance',feedback,firstBill,409)
  const previous=await current(raw)
  try{
    const draft={...previous,providers:[...previous.providers,rate('a',previous.slots[1].models[2],'测试 · 备用线路'),rate('b','fixture-b','测试 · 故障线路')],
      routes:previous.routes.map(r=>r.scene==='guide'?{...r,slot:'a',enabled:false}:r)}
    const tested=await verifyQuality({raw,previous,upgrade:body({...draft,routes:draft.routes.map(r=>({...r,enabled:true}))}),schemaCases,port,tokens})
    let c=await save(raw,{...draft,version:tested.version})
    assert.equal(c.version,tested.version+1)
    await save(raw,draft,409)
    await probe(raw,previous.version,'a',409)
    const query=guide('procurement')
    const old=await get(raw,'slot=a')
    assert.equal((await raw('teacher',advice,query)).source,'rule')
    assert.equal((await get(raw,'slot=a')).summary.calls,old.summary.calls)
    const test=await probe(raw,c.version,'a')
    assert.equal(test.status,'OK')
    assert.equal(test.model,c.slots[1].models[2])
    assert.deepEqual([test.inputTokens,test.outputTokens,test.cost],[137,11,'0.000204'])
    schemaCases.push(['ModelProbeRequest',{version:c.version,slot:'a'}],['ModelProbe',test])
    const failed=await probe(raw,c.version,'b')
    assert.equal(failed.status,'UNAVAILABLE')
    assert.equal(failed.cost,'0')
    assert.equal((await get(raw,'slot=b&status=UNAVAILABLE')).logs[0].id,failed.id)
    const changed={...c,monthlyCents:0,routes:c.routes.map(r=>({...r,enabled:true}))}
    c=await save(raw,changed)
    const center=endpoint+'/quality'
    const quality=await raw('root',center)
    const capped={dataset:quality.dataset.digest,version:c.version,scene:'guide',slot:'default',model:c.providers[0].model}
    const attempt=await raw('root',center+'/run',capped)
    const duplicate=await raw('root',center+'/run',capped)
    assert.equal(duplicate.id,attempt.id,'simultaneous evaluation jobs must share a ticket')
    let result=attempt
    for(let n=0;n<60 && ['QUEUED','RUNNING'].includes(result.state);n++){
      await new Promise(resolve=>setTimeout(resolve,100))
      result=await raw('root',center+'/run?id='+attempt.id)
    }
    assert.equal(result.state,'FAILED')
    assert.equal(result.baseline.failed,1)
    assert.equal(result.baseline.accuracy,null)
    assert.equal(result.candidate.cost,'0')
    assert.equal(result.items[0].baseline.status,'BUDGET')
    schemaCases.push(['QualityRun',result])
    console.log('PASS evaluation budget stop, duplicate requests share a run, failed requests are not false negatives')
    const blocked=await wait(raw,'teacher',query,'fallback')
    assert.match(blocked.message,/预算/)
    assert.equal((await probe(raw,c.version,'a')).status,'BUDGET')
    assert.equal((await current(raw)).reserved,'0')
    console.log('PASS probes with synthetic data, stale version, disabled scene, zero budget and local fallback')
    // One admission requires 168.96 fen, one completed call costs 1.48 fen. Two must never fit.
    const limited={...c,monthlyCents:Math.ceil((units(c.spent)+168960000)/1000000),
      providers:c.providers.map(p=>p.slot==='a'?{...p,inputPrice:10000,outputPrice:10000}:p)}
    c=await save(raw,limited)
    const two=await Promise.all([probe(raw,c.version,'a'),probe(raw,c.version,'a')])
    assert.deepEqual(two.map(t=>t.status).sort(),['BUDGET','OK'])
    const paid=await current(raw)
    assert.equal(units(paid.spent)-units(c.spent),1480000)
    assert.equal(paid.reserved,'0')
    c=await save(raw,{...paid,monthlyCents:Math.ceil(Number(paid.spent)*100)+10000,
      providers:paid.providers.map(p=>p.slot==='a'?{...p,inputPrice:120,outputPrice:360}:p)})
    const fresh=await wait(raw,'teacher',query)
    assert.equal(fresh.rating,null)
    assert.equal((await raw('teacher',advice,query)).adviceId,fresh.adviceId)
    const report=await get(raw,'slot=a')
    assert.equal(report.summary.success-old.summary.success,3)
    assert.equal(report.summary.eligible-old.summary.eligible,1)
    assert.equal(report.summary.inputTokens-old.summary.inputTokens,411)
    assert.equal(report.summary.outputTokens-old.summary.outputTokens,33)
    assert.equal(units(report.summary.cost)-units(old.summary.cost),1520800)
    assert.equal(report.logs[0].scene,'guide')
    assert.equal(report.logs[0].model,c.slots[1].models[2])
    assert.equal(report.logs[0].provider,'测试 · 备用线路')
    const changedPrice=await save(raw,{...c,providers:c.providers.map(p=>p.slot==='b'?{...p,name:'测试 · 异常线路'}:p)})
    assert.equal(changedPrice.version,c.version+1)
    assert.equal((await raw('teacher',advice,query)).adviceId,fresh.adviceId)
    assert.equal((await get(raw,'slot=a')).total,report.total)
    const rejected=await wait(raw,'teacher',guide('travel'),'fallback')
    assert.equal(rejected.adviceId,null)
    const invalid=(await get(raw,'slot=a&status=INVALID')).logs[0]
    assert.deepEqual([invalid.inputTokens,invalid.outputTokens,invalid.cost],[137,11,'0.000204'])
    console.log('PASS unrelated changes preserve paid caches, rejected content still settles verifiable token usage')
    await raw('teacher',feedback,{input:query,adviceId:fresh.adviceId,rating:'partial',reason:'material'})
    const all=await get(raw)
    for(const group of [all.byScene,all.byProvider]) {
      for(const field of ['calls','success','inputTokens','outputTokens','eligible','rated'])
        assert.equal(group.reduce((n,g)=>n+g[field],0),all.summary[field])
      assert.equal(group.reduce((n,g)=>n+units(g.cost),0),units(all.summary.cost))
    }
    const next=await get(raw,'page=2')
    assert.ok(next.logs.every(e=>all.logs.every(a=>a.id>e.id)))
    assert.equal(next.logs.length,Math.min(20,Math.max(0,all.total-20)))
    assert.equal((await get(raw,'month=2001-01')).summary.cost,'0')
    assert.ok(!/fixture-a-key|hidden-a|Bearer|request_json|actions_json|claimId|attachmentId/.test(JSON.stringify(all)))
    schemaCases.push(['ModelUsage',all],['ModelUsage',report],['ModelConfig',c])
    console.log('PASS concurrent school cap, exact settlement, historical prices, route change, cached inference, filters and pagination')
    execFileSync(process.execPath,['scripts/model-center-ui.cjs'],{input:JSON.stringify({port,token:tokens.root,teacherToken:tokens.teacher}),
      stdio:['pipe','inherit','inherit'],windowsHide:true})
    assert.equal((await raw('teacher',advice,query)).source,'rule')
  }finally{
    let live=await current(raw)
    if(live.version!==previous.version && JSON.stringify(live.providers)!==JSON.stringify(previous.providers)) {
      live=await raw('root',endpoint+'/quality/rollback',{version:live.version,target:previous.version,reason:'恢复本轮验收前的原始模型配置'})
    }
    const restored=await save(raw,{...previous,version:live.version})
    assert.deepEqual(restored.providers,previous.providers)
    assert.deepEqual(restored.routes,previous.routes)
    assert.equal(restored.monthlyCents,previous.monthlyCents)
  }
}
