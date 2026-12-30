// Used only inside school-check.ps1. The temporary signing key is provided via the test runner's private pipe.
import {strict as assert} from 'node:assert'
import {createPrivateKey,randomUUID,generateKeyPairSync} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {creditGrant,issueLicense} from './school-license.mjs'
import {historicalSql,verifyHistorical,previousMonth} from './statement-fixture.mjs'

export async function verifyCommercial({api,tokens,ids,step,screen,expected,fixture,finishTransfer}){
  if(!fixture){
    // The live Docker rehearsal has no issuer or host MySQL client. Retain its original simulation checks.
    const path='admin/commercial',initial=await api('root',path),month=initial.month
    assert.ok(!initial.managed && !initial.enabled)
    await api('root',path,{month,requestId:randomUUID(),action:'plan',version:0,amount:100,
      inputPrice:5,outputPrice:15,guide:7,invoice:2,receipt:3,contract:4,reason:'隔离试算'})
    const guide=(await api('teacher','agents')).agents.find(a=>a.code==='guide')
    const body={agent:'guide',price:guide.price,text:'采购实验用品合计 1260 元',requestId:randomUUID()}
    const run=await api('teacher','agents/runs',body)
    assert.equal(run.call.state,'success')
    assert.equal((await api('teacher','agents/runs',body)).call.id,run.call.id)
    const result=await api('root',path,{month,requestId:randomUUID(),action:'add',version:1,amount:15,reason:'追加演练'})
    const usage=await api('root',path+'/usage?group=event&month='+month)
    assert.equal(result.totals.available,'108')
    assert.equal(usage.total,1)
    assert.equal(usage.events[0].userId,ids.teacher)
    assert.equal(usage.events[0].version,1)
    assert.equal(usage.events[0].settled,'7')
    return {month,points:[month,result.version,result.history,result.totals,usage.events]}
  }
  step('company database')
  // Only load the separate issuer in the Windows fixture. No issuer or signing keys in a school image.
  const {openCompany}=await import('./company-journey.mjs')
  const privateKey=createPrivateKey(fixture.signer)
  const company=openCompany(privateKey,!!expected,step,fixture.gateway)
  try{
    return await licensed({api,tokens,ids,step,screen,expected,fixture,privateKey,company,finishTransfer})
  }finally{company.close()}
}

async function licensed({api,tokens,ids,step,screen,expected,fixture,privateKey,company,finishTransfer}){
  const pool='admin/commercial',licenses=pool+'/license',preview=licenses+'/preview',apply=licenses+'/import'
  const approvals='commercial/approvals'
  const profile=await api('root',licenses)
  const schoolCode='schooltest',month=expected?.pointsMonth??profile.currentMonth
  assert.equal(profile.schoolCode,schoolCode)
  assert.equal(profile.configured,true)
  const prior=previousMonth(month)
  const file=g=>({file:issueLicense(g,privateKey)})
  if(!expected){
    const {grant,initial,history}=await company.enroll(schoolCode,profile.schoolName,month,prior)
    step('untrusted files')
    assert.equal(profile.managed,false)
    await api('teacher',apply,initial,403)
    await api('principal',preview,initial,403)
    await api('root',apply,file({...grant,schoolCode:'other_school'}),400)
    await api('root',apply,{file:issueLicense(grant,generateKeyPairSync('ed25519').privateKey)},400)
    const tampered=JSON.parse(initial.file)
    tampered.payload=Buffer.from(JSON.stringify({...grant,amount:99})).toString('base64url')
    await api('root',apply,{file:JSON.stringify(tampered)},400)
    await api('root',apply,file({...grant,month:'2020-01'}),409)
    step('activation and concurrent replay')
    assert.equal((await api('root',preview,initial)).importedAt,'')
    assert.equal((await api('root',pool)).enabled,false)
    let imports=0
    await company.deliver(schoolCode,async(path,data)=>{
      if(path!==apply)return api('root',path,data)
      assert.deepEqual(data,initial)
      assert.equal(++imports,1)
      const [first,repeat]=await Promise.all([api('root',apply,initial),api('root',apply,initial)])
      assert.deepEqual(first,repeat)
      assert.equal(first.version,1)
      return first
    },finishTransfer,screen?data=>screen('deliveryAcceptance',tokens.root,data):null)
    assert.equal(imports,1)
    await api('root',apply,file({...grant,serial:'another-license'}),409)
    await api('root',pool,{action:'add',version:1,requestId:randomUUID(),month,amount:20,reason:'direct grant'},409)

    step('paid service limits')
    const guide=(await api('teacher','agents')).agents.find(a=>a.code==='guide')
    const input={agent:'guide',text:'采购实验用品合计 1260 元',price:guide.price,requestId:randomUUID()}
    const run=await api('teacher','agents/runs',input)
    assert.equal(run.call.state,'success')
    assert.equal((await api('teacher','agents/runs',input)).call.id,run.call.id)
    await api('teacher','agents/runs',{...input,requestId:randomUUID()},409)
    assert.equal((await api('root',pool)).totals.available,'0')
    assert.ok((await api('teacher','workbench')).pending)

    step('order and approval')
    const spec={month,amount:15,amountCents:1000,requestId:randomUUID(),reason:'本月增加材料审核'}
    const order=await api('root',pool+'/orders',spec)
    assert.equal((await api('root',pool+'/orders',spec)).orderNo,order.orderNo)
    await api('root',pool+'/orders',{...spec,amount:100},409)
    const review={orderNo:order.orderNo,action:'approve',note:'同意本月追加'}
    const approved={schoolCode,month,orderNo:order.orderNo,amount:spec.amount,amountCents:spec.amountCents,serial:grant.serial}
    await api('root',apply,file(creditGrant(grant,approved,'UNAPPROVED')),409)
    await api('teacher',approvals,review,403)
    await api('root',approvals,review,403)
    const rejected=await api('root',pool+'/orders',{...spec,requestId:randomUUID()})
    await api('principal',approvals,{...review,orderNo:rejected.orderNo,action:'reject',note:'重复申请'})
    await api('root',apply,file(creditGrant(grant,{...approved,orderNo:rejected.orderNo},'REF-02')),409)
    const a=await api('principal',approvals,review)
    assert.equal(a.state,'approved')
    assert.deepEqual(await api('principal',approvals,review),a)
    await api('principal',approvals,{...review,action:'reject'},409)
    assert.equal((await api('root',pool)).totals.available,'0')
    const {top,signed}=await company.recharge(schoolCode,a,approved)
    step('signed credit and idempotency')
    await api('root',apply,file({...top,amount:16}),409)
    await api('root',apply,file({...top,amountCents:900}),409)
    await api('root',apply,file({...top,guide:1}),409)
    assert.equal((await api('root',preview,signed)).version,2)
    const added=await Promise.all([api('root',apply,signed),api('root',apply,signed)])
    assert.equal(added[0].version,2)
    assert.deepEqual(added[0],added[1])
    await api('root',apply,file(creditGrant(grant,approved,'REF-03')),409)
    const other=await api('root',pool+'/orders',{...spec,requestId:randomUUID()})
    await api('principal',approvals,{...review,orderNo:other.orderNo})
    await api('root',apply,file(creditGrant(grant,{...approved,orderNo:other.orderNo},top.paymentRef)),409)
    if(fixture.gateway)await company.runModels(api,month)
    step('historical fixture')
    const seeded=spawnSync(fileURLToPath(new URL('../.local/mysql-8.4.13.1-winx64/bin/mysql.exe',import.meta.url)),
      ['--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1','--port=13386','--user=school_service',
       '--database=campus_schooltest','--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--local-infile=0'],
      {input:historicalSql(history),env:{...process.env,MYSQL_PWD:fixture.password},windowsHide:true,timeout:15000})
    if(seeded.status!==0)step('historical SQL '+(seeded.stderr?.toString().match(/ERROR (\d+)/)?.[1]??'unavailable'))
    assert.equal(seeded.status,0)
  }
  step('historical settlement')
  const digest=await verifyHistorical({api,privateKey,expected,company,month:prior,current:month})
  const state=await api('root',licenses+'?month='+month)
  const account=await api('root',pool+'?month='+month)
  const usage=await api('root',pool+'/usage?group=event&month='+month)
  assert.equal(account.totals.available,fixture.gateway?'14.9992':'15')
  assert.ok(account.licensed && account.managed)
  assert.equal(usage.total,fixture.gateway?3:1)
  const agent=usage.events.find(e=>e.source==='agent')
  assert.equal(agent.version,1)
  assert.equal(agent.settled,'7')
  assert.equal(agent.userId,ids.teacher)
  if(fixture.gateway)company.checkModels(usage,month)
  assert.equal(state.grants.length,2)
  const order=state.orders.find(o=>o.state==='granted')
  assert.equal(order.paymentRef,'BANK-REF-01')
  company.checkSchool(state.grants,order,digest)
  if(screen)await screen('commercial',tokens.root,{leader:tokens.principal,month,orderNo:order.orderNo,
      frozenMonth:prior})
  return {month,points:[digest,month,account.version,account.history,account.totals,usage.events,state.grants,state.orders]}
}
