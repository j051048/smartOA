import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {beijingMonth,digest,encode,parseAcceptance} from './delivery-format.mjs'
import {planGrant,issueLicense} from './school-license.mjs'
import {schoolGateway} from './container-journey.mjs'
import {deliveryFixture,labJourney} from './lab-journey.mjs'

test('演练只允许明确指定的隔离校码，恢复端口和回执不得混用',async()=>{
  for(const args of [['start','--confirm','others'],['upgrade','--confirm','schooltest','--port','18082'],
    ['verify','--confirm','schooltest','--out','x'],['verify','--confirm','schooltest','--port','https://remote.invalid']])
    await assert.rejects(labJourney(args),{code:'ERR_ASSERTION'})
  for(const port of [0,'18080',80,65536])await assert.rejects(schoolGateway(port),{code:'ERR_ASSERTION'})
})

test('真实回环 HTTP 适配器检查访问限制、缓存和响应头，不跟随跳转或转发虚拟来源',async t=>{
  const seen=[]
  const server=createServer((req,res)=>{
    seen.push([req.url,req.headers.origin,req.headers['x-forwarded-proto']])
    res.writeHead(req.url.endsWith('/directory')?401:req.url==='/redirect'?302:200,{
      'Strict-Transport-Security':'max-age=31536000','Cache-Control':'no-store',
      'Content-Security-Policy':"frame-ancestors 'none'",Location:'/other'})
    res.end()
  })
  server.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const {call}=await schoolGateway(server.address().port)
  assert.throws(()=>call('//remote.invalid'))
  assert.equal((await call('/redirect',{headers:{Origin:'https://school.test'}})).status,302)
  assert.deepEqual(seen,['/','/api/v1/status','/api/v1/admin/directory','/redirect'].map(path=>[path,undefined,'https']))
})

test('建校签发标准回执，升级与恢复只复验原授权，丢失或变更授权不能自动补发',async()=>{
  const school='schooltest',schoolName='隔离验收学校',month=beijingMonth(new Date()),license='admin/commercial/license'
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const grant=planGrant({schoolCode:school,month,contract:'LAB',plan:'试用',priceVersion:'P1',amount:100,
    inputPrice:1,outputPrice:2,guide:3,invoice:4,receipt:5,contractPrice:6})
  const profile={schoolCode:school,schoolName,month,currentMonth:month,configured:true,active:false,plans:[],grants:[]}
  const account={version:1,managed:true,licensed:true,history:[],totals:{available:'100'}}
  const unit={teachers:2,ready:true,coverage:{total:10,passed:10,eligible:2,complete:true}}
  const onboarding={school:schoolName,formal:true,bands:5,confirmed:5,units:[unit],requiredStages:[1,2,3,4]}
  let imports=0,transfers=0,points
  for(const action of ['start','upgrade','verify']){
    const upgrade=action==='upgrade',schema=47
    const target={school,sequence:upgrade?2:1,release:'1.0.0',revision:(upgrade?'c':'d').repeat(40),id:'a'.repeat(64),schema}
    const web={version:target.release,revision:target.revision}
    const status={...web,service:'campus-office',mode:'school',status:'ok',rulesReady:true}
    const dispatch={format:'campus-dispatch-v1',id:randomUUID(),schoolCode:school,schoolName,month,contract:grant.contract,
      serial:grant.serial,action:upgrade?'upgrade':'install',mode:'docker',target,license:issueLicense(grant,privateKey)}
    const handoff=encode(dispatch),sha256=digest(handoff)
    const proof={format:'campus-deployment-v1',dispatchId:dispatch.id,sha256,mode:'docker',action:dispatch.action,target,
      backup:upgrade?'20260101T000000Z-'+'e'.repeat(32):'',deployedAt:new Date().toISOString()}
    const api=async(who,path,data)=>{
      assert.equal(who,path==='status'?null:'root')
      if(path===license+'/preview'||path===license+'/import'){
        assert.equal(data.file,dispatch.license)
        if(path.endsWith('/import')){
          imports++
          profile.active=true
          profile.plans=profile.grants=[{...grant,importedAt:new Date().toISOString()}]
        }
        return profile.grants[0]??{...grant,importedAt:''}
      }
      return {status,[license]:profile,'admin/commercial':account,'admin/onboarding':onboarding,
        'admin/delivery':{migration:'verified',expectedSchema:schema}}[path]
    }
    const call=async path=>{
      assert.equal(path,'/version.json')
      return {status:200,headers:{'content-type':'application/json'},body:encode(web)}
    }
    let receipt
    const fixture=deliveryFixture({action,call,delivery:{proof,publicKey,handoff,sha256},dispatch,saveReceipt:v=>{receipt=v}})
    await fixture.checkIdentity(api)
    const args={api,step:()=>{},finishTransfer:()=>transfers++}
    const result=await fixture.verifyDelivery(args)
    if(action==='start')points=result.points
    else assert.deepEqual(result.points,points)
    if(action==='verify'){
      assert.equal(receipt,undefined)
      profile.grants[0].serial='changed'
      await assert.rejects(fixture.checkIdentity(api))
      profile.grants=[]
      await assert.rejects(fixture.verifyDelivery(args))
    }else assert.ok(parseAcceptance(receipt,digest(receipt),dispatch,sha256,proof.deployedAt,new Date()).versionVerified)
  }
  assert.deepEqual([imports,transfers],[1,1])
})
