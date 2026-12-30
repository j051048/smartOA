// Runs via material-preview-check.mjs --advice only. Transport lives in Maven's test-classes.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

import {prepareModels,verifyModels,verifyFeedback} from './model-center-check.mjs'
const path='ai/advice'
const guide=category=>({scene:'guide',category,amountCents:200000,materials:[]})
async function wait(raw,user,body,expected='ready') {
  for(let attempt=0;attempt<64;attempt++) {
    const value=await raw(user,path,body)
    assert.ok(value.items.length && value.scene===body.scene && value.manualReview)
    if(value.state!=='pending') {
      assert.equal(value.state,expected,'unexpected advice outcome '+body.scene+' '+(body.category||''))
      assert.equal(value.source,expected==='ready'?'llm':'rule')
      assert.equal(value.items.some(i=>i.action.includes('模型建议')),expected==='ready')
      return value
    }
    assert.equal(value.source,'rule')
    await delay(250)
  }
  throw Error('Advice worker timed out, scene '+body.scene)
}

// Pause the guide in the isolated QA database between a transport failure and its retry.
async function verifyDisabledBeforeRetry(raw,dir) {
  const route='admin/agents'
  const config=await raw('root',route)
  const agent=config.agents.find(a=>a.code==='guide')
  assert.ok(agent.enabled)
  const toggle=(enabled,version)=>raw('root',route,{action:'price',agent:'guide',enabled,points:agent.price,
    reason:'合成材料 · 核验在途任务关闭后不再调用',version})
  const query={...guide('rental'),materials:['voucher']}
  const emitted=status=>readFileSync(dir+'/api.log','utf8').split(/\r?\n/)
    .filter(s=>s.includes('event=ai_advice scene=guide status='+status+' ')).length
  const before=emitted('UNAVAILABLE')
  assert.equal((await raw('teacher',path,query)).state,'pending')
  for(let i=0;i<80 && emitted('UNAVAILABLE')===before;i++)await delay(70)
  assert.equal(emitted('UNAVAILABLE'),before+1)
  const paused=await toggle(false,config.version)
  try{
    assert.equal((await raw('teacher',path,query)).state,'fallback')
    for(let i=0;i<80 && !emitted('DISABLED');i++)await delay(100)
    assert.equal(emitted('DISABLED'),1)
    assert.equal(emitted('UNAVAILABLE'),before+1)
  }finally{await toggle(true,paused.version)}
  console.log('PASS agent disabled while queued prevents outbound retry, previous switch and price restored')
}

export async function verifyAdvice({raw,claimId,contractId,port,tokens,schemaCases,dir}) {
  const actor='teacher', finance='finance', base={claimId,revision:1}
  const form=guide('procurement'),contract={scene:'contract',...base,attachmentId:contractId}
  const voucher={scene:'voucher',...base}, supplement={scene:'supplement',...base}
  const wallet=async()=>(await raw(actor,'agents')).wallet
  const pool='admin/commercial',prior=await raw('root',pool)
  const trial=await raw('root',pool,{requestId:randomUUID(),action:'plan',month:prior.month,version:prior.version,
    amount:2,inputPrice:5,outputPrice:15,guide:7,invoice:3,receipt:4,contract:5,reason:'隔离库 · 模型试算联调'})
  const user=(await raw(actor,'auth/me')).id
  await prepareModels(raw,schemaCases)
  assert.equal((await raw('root',pool)).totals.calls,trial.totals.calls,'configuration must not create school charges')
  const before=await wallet()
  await raw(null,path,form,401)
  for(const user of ['root','admin','vendor','finance'])await raw(user,path,form,403)
  for(const user of ['teacher','head','other','otherhead','root','admin','vendor']){
    await raw(user,path,contract,403)
    await raw(user,path,voucher,403)
    await raw(user,path,supplement,403)
  }
  await raw(actor,path,{...form,text:'do not send raw input'},400)
  await raw(actor,path,{...form,materials:['not a code']},400)
  await raw(actor,path,{...form,amountCents:0.01},400)
  await raw(finance,path,{...contract,revision:99},409)
  await raw(finance,path,{...contract,attachmentId:9999999999},403)
  console.log('PASS scene role boundaries, ownership, raw-text rejection, attachment and revision checks')

  const malformed=await wait(raw,actor,guide('travel'),'fallback')
  const requests=await Promise.all(Array.from({length:6},()=>raw(actor,path,form)))
  assert.ok(requests.some(v=>v.state==='pending' && v.source==='rule'))
  const guidance=await wait(raw,actor,form)
  assert.ok(guidance.items.some(i=>i.detail.includes('本档')))
  assert.deepEqual(await raw(actor,path,form),guidance)
  await wait(raw,actor,guide('rental'),'fallback')
  const bill=await wait(raw,finance,voucher)
  await verifyDisabledBeforeRetry(raw,dir)
  await wait(raw,actor,guide('repair'),'fallback')
  const cross=await wait(raw,finance,supplement)
  const analysis=await wait(raw,finance,contract)
  assert.ok(analysis.items.some(i=>i.level==='warning' && i.page>0))
  assert.ok(analysis.items.some(i=>i.title.includes('高风险')))
  for(const data of [malformed,requests[0],guidance,bill,cross,analysis])schemaCases.push(['AiAdviceReport',data])
  for(const body of [form,voucher,supplement,contract])schemaCases.push(['AiAdviceRequest',body])
  const {events}=await raw('root',pool+'/usage?group=event&userId='+user)
  assert.equal(events.length,5,'one snapshot per logical request, including cached reads and 503 retries')
  assert.ok(events.every(e=>e.source==='model'&&e.service==='guide'&&e.version===trial.version&&e.reserved==='0'))
  const successful=events.filter(e=>e.state==='success')
  assert.deepEqual(successful.map(e=>[e.inputTokens,e.outputTokens,e.settled]),[[137,11,'0.00085']])
  assert.equal(events.filter(e=>e.state==='released'&&e.settled==='0').length,4)
  console.log('PASS model shadow fees, exact token settlement, retry deduplication and release')
  await verifyFeedback({raw,form,guidance,voucher,bill,contract,analysis,schemaCases})
  const current=await raw(finance,'claims/'+claimId)
  assert.ok(current.canDecide && current.stage===2 && current.state==='in_review')
  assert.equal((await raw(finance,'claims/'+claimId+'/contracts')).complete,false)
  assert.equal((await raw(finance,'claims/'+claimId+'/review')).editVersion,0)
  assert.deepEqual(before,await wallet())
  console.log('PASS instant rule result, four model scenes, replays, invalid JSON, bounded 503 retry, timeout, manual review still required, unchanged credits')
  execFileSync(process.execPath,['scripts/ai-advice-ui.cjs'],{input:JSON.stringify({
    port,id:claimId,claimNo:current.claimNo,token:tokens.finance,teacherToken:tokens.teacher,attachmentId:contractId
  }),stdio:['pipe','inherit','inherit'],windowsHide:true})
}

export async function verifyRecovery({raw,claimId,dir,port,tokens,schemaCases}) {
  const voucher={scene:'voucher',claimId,revision:1}
  await wait(raw,'finance',voucher)

  // Inspect only sanitized worker event counts. No session or prompt content in test output.
  await delay(300)
  const events=readFileSync(dir+'/api.log','utf8').split(/\r?\n/).filter(line=>line.includes('event=ai_advice scene='))
  const count=(scene,status)=>events.filter(line=>line.includes('scene='+scene+' status='+status+' ')).length
  assert.equal(count('guide','OK'),1,'concurrent replays must share one inference')
  assert.equal(count('guide','INVALID'),1)
  assert.equal(count('guide','UNAVAILABLE'),3)
  assert.equal(count('guide','DISABLED'),1)
  assert.equal(count('guide','TIMEOUT'),1)
  assert.equal(count('guide','BUSY'),0)
  assert.equal(count('contract','OK'),1)
  assert.equal(count('supplement','OK'),1)
  assert.equal(count('voucher','OK'),2)
  assert.ok(events.filter(v=>v.includes('status=OK ')).every(v=>v.includes('input_tokens=137 output_tokens=11')))
  const totals=async()=>(await raw('root','admin/commercial')).totals
  const before=await totals()
  await verifyModels({raw,wait,guide,port,tokens,schemaCases})
  const after=await totals()
  assert.deepEqual(['calls','success','released','inputTokens','outputTokens'].map(k=>after[k]-before[k]),[2,1,1,137,11])
  console.log('PASS quality runs, probes and budget denials excluded from school simulation, invalid output released')
  // Deliberately open the primary's circuit only after both paired comparisons are finished.
  await wait(raw,'teacher',guide('service'),'fallback')
  const cached=await raw('finance',path,voucher)
  assert.equal(cached.source,'llm','breaker must not discard a valid cached result')
  const fallback=await raw('teacher',path,{...guide('procurement'),materials:['voucher']})
  assert.equal(fallback.state,'fallback','a new task must not start while circuit is open')
  assert.equal((readFileSync(dir+'/api.log','utf8').match(/event=ai_advice scene=guide status=BUSY /g)||[]).length,1)
  console.log('PASS exactly one run per projection, new run after correction, token metering, 429 breaker and cached reads')
}
