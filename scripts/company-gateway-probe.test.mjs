import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {probe} from './company-gateway-probe.mjs'
import {planGrant,issueLicense} from './school-license.mjs'
import {beijingMonth} from './delivery-format.mjs'

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'probe-trial-'))
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const key='sk_oa_'+randomBytes(32).toString('base64url')
  const schoolCode='probe_fixture',month=beijingMonth(new Date()),origin='https://qa-gateway.invalid'
  const grant=planGrant({schoolCode,month,contract:'DEMO',plan:'AI_GATEWAY_PROBE',priceVersion:'P1',
    amount:10,inputPrice:5,outputPrice:15,guide:1,invoice:2,receipt:2,contractPrice:3})
  const files=new Set()
  function write(name,data){
    const path=join(root,name)
    writeFileSync(path,data,{mode:0o600})
    files.add(path)
    return path
  }
  t.after(()=>{for(const p of files)unlinkSync(p);rmdirSync(root)})
  const licenseFile=write('license',issueLicense(grant,privateKey))
  const publicFile=write('public',publicKey.export({type:'spki',format:'pem'}))
  const keyFile=write('key',key)
  const config={origin,schoolCode,keyFile,licenseFile,publicFile,task:'CONTRACT',requestId:'702',maxPoints:'0.0896'}
  const configure=extra=>['--config',write('probe.json',JSON.stringify({...config,...extra}))]
  const flags=['--live','--confirm-origin',origin]
  return {config,configure,flags,key,write,grant,privateKey}
}

test('网关联调仅显式授权后才有一次推理机会，受限凭据、验收校码、套餐和额度先行校验',async t=>{
  const {config,configure,flags,write,grant,privateKey}=fixture(t)
  let seen=0
  const blocked=async()=>{seen++;throw Error('Must not send')}
  const args=configure()
  assert.deepEqual(await probe(args,blocked),{mode:'preflight',month:grant.month,requestId:'702',ok:true,
    task:'CONTRACT',scene:'contract',maximum:'0.0896'})
  for(const bad of [[...args,'--live'],[...args,'--live','--confirm-origin','https://other.invalid'],
    [...args,...flags.slice(1)],[...args,...flags,'--live'],[...args,...flags,'--key','redacted']])
    await assert.rejects(probe(bad,blocked))
  for(const bad of [{origin:'http://gateway.invalid'},{origin:'https://qa-gateway.invalid/extra'},{task:'free_form'},
    {schoolCode:'other'}, {raw:'not allowed'}, {requestId:'007'}, {maxPoints:'0.089599'},
    {keyFile:'./local'}, {maxPoints:100}, {keyFile:write('wrong-key','sk_ops_'+'c'.repeat(43))}]){
    const args=configure(bad)
    await assert.rejects(probe([...args,...flags],blocked))
  }
  for(const changed of [{schoolCode:'real_school'},{plan:'STANDARD'},{month:grant.month==='2027-03'?'2027-02':'2027-03'}]){
    const value={...grant,...changed}
    const licenseFile=write('test-file',issueLicense(value,privateKey))
    await assert.rejects(probe([...configure({schoolCode:value.schoolCode,licenseFile}),...flags],blocked))
  }
  assert.equal(seen,0)
})

test('联调只发送固定证据，核对新请求与重放、认证范围、响应、结算，异常不泄露上游信息',async t=>{
  const {config,configure,flags,key,grant}=fixture(t)
  const args=[...configure(),...flags]
  let phase=0
  const health={status:200,body:{mode:'gateway',status:'ok'}}
  const run=change=>probe(args,async(origin,post)=>{
    assert.equal(origin,config.origin)
    if(!post)return health
    phase++
    assert.ok(post.secret===key)
    const {data}=post
    assert.deepEqual(data.evidence,{task:'CONTRACT',facts:{PAYMENT_TERMS:'WARNING'},signals:{PAYMENT_TERMS:['advance_payment']}})
    assert.equal(data.serial,grant.serial)
    const {evidence,...identity}=data
    const body={...identity,inputTokens:100,outputTokens:20,settled:'0.0008',advice:{PAYMENT_TERMS:'CLARIFY_PAYMENT'}}
    return {status:200,result:'fresh',body,...change(body)}
  })
  const result=await run(()=>({}))
  assert.equal(result.result,'fresh')
  assert.ok(result.ok)
  assert.equal(result.settled,'0.0008')
  assert.equal((await run(()=>({result:'replayed'}))).result,'replayed')
  const outcomes=[result]
  for(const fields of [{serial:'wrong'},{requestId:'1'},{inputTokens:0},{outputTokens:513},{schoolCode:'other'},
    {settled:'0.04'},{payload:key},{advice:{PAYMENT_TERMS:'VERIFY_AMOUNT'}}]){
    const failed=await run(b=>({body:{...b,...fields}}))
    assert.equal(failed.stage,'verify')
    assert.ok(!failed.ok&&failed.checkLedger)
    outcomes.push(failed)
  }
  const before=phase
  const error=await run(()=>{throw Error(key)})
  assert.equal(error.stage,'advice')
  assert.ok(error.checkLedger)
  assert.equal(phase,before+1)
  let calls=0
  const rejected=await probe(args,async()=>{calls++;return {status:302,body:key}})
  assert.equal(calls,1)
  assert.equal(rejected.stage,'health')
  assert.equal(rejected.checkLedger,false)
  const text=JSON.stringify([...outcomes,error,rejected])
  for(const secret of [key,grant.serial,grant.schoolCode,config.origin,config.keyFile,'CLARIFY_PAYMENT'])assert.ok(!text.includes(secret))
})

test('真实 TLS 回环与临时公司库通过全部场景、失败释放、计费和请求重放',async()=>{
  const row=await probe([])
  assert.deepEqual(row,{mode:'offline',ok:true,tasks:['CLAIM_GUIDE','CONTRACT','INVOICE','RECEIPT','SUPPLEMENT'],
    success:5,refunded:1,replay:true,settled:'0.004'})
})
