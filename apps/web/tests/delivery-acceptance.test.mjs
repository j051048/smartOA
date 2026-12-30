import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {checkDelivery} from '../src/delivery-acceptance.ts'
import {digest,encode,parseAcceptance} from '../../../scripts/delivery-format.mjs'
import {issueLicense,planGrant,verifyLicense} from '../../../scripts/school-license.mjs'

const school='webtest',month='2026-12',schoolName='交付测试学校'
const clock=()=>new Date('2026-12-15T04:00:00Z')
const blob=obj=>new Blob([encode(obj)])
function fixture(mode='files_only'){
  const pair=generateKeyPairSync('ed25519')
  const grant=planGrant({schoolCode:school,month,contract:'HT-1',plan:'交付套餐',priceVersion:'price',amount:60,
    inputPrice:5,outputPrice:1,guide:2,invoice:0,receipt:0,contractPrice:4})
  const target={school,sequence:3,revision:'f'.repeat(40),id:'a'.repeat(64),release:'1.0.0-rc.3',schema:47}
  const action=mode==='docker'?'upgrade':'install'
  const dispatch={format:'campus-dispatch-v1',id:randomUUID(),schoolCode:school,schoolName,month,contract:grant.contract,
    serial:grant.serial,license:issueLicense(grant,pair.privateKey),target,action,mode}
  const sha256=digest(encode(dispatch))
  const proof={format:'campus-deployment-v1',dispatchId:dispatch.id,sha256,mode,action,target,
    backup:action==='upgrade'?'20261201T100000Z-'+'a'.repeat(32):'',deployedAt:'2026-12-15T03:55:00.000Z'}
  const files={school,handoff:blob(dispatch),proof:blob(proof),sha256}
  const profile={schoolCode:school,schoolName,month,currentMonth:month,configured:true,plans:[],grants:[],active:false}
  const unit={teachers:2,ready:true,coverage:{total:10,passed:10,eligible:2,complete:true},name:'不应回传'}
  const report={school:schoolName,formal:true,bands:4,confirmed:4,budgetEnabled:true,budgetPublished:true,units:[unit],requiredStages:[1,2,3,4]}
  const web={version:target.release,revision:target.revision}
  const path='admin/commercial/license'
  const services={'version.json':web,status:{...web,service:'campus-office',mode:'school',status:'ok',rulesReady:true},
    'admin/delivery':{migration:'verified',expectedSchema:47},'admin/onboarding':report,[path]:profile}
  const calls=[]
  const api=async(key,input)=>{
    calls.push(key)
    if(key===path+'/preview'||key===path+'/import'){
      assert.deepEqual(Object.keys(input),['file'])
      const parsed=verifyLicense(input.file,pair.publicKey)
      if(key.endsWith('/import')){
        profile.active=true
        profile.grants=profile.plans=[{...parsed,importedAt:clock().toISOString()}]
      }
      return profile.grants[0]||{...parsed,importedAt:''}
    }
    return services[key]
  }
  const confirm={confirm:school,isolated:mode==='files_only',expectedImported:false}
  const run=approval=>checkDelivery(files,api,approval,clock)
  return {run,files,dispatch,proof,web,profile,report,calls,confirm}
}

test('学校网页演练验收独立核对身份，回执可被公司导入且仅包含必要字段',async()=>{
  const {run,dispatch,proof,calls,confirm}=fixture()
  assert.equal((await run()).imported,false)
  await assert.rejects(run({...confirm,isolated:false}),/隔离/)
  await assert.rejects(run({...confirm,confirm:'other'}),/校码/)
  assert.ok(!calls.some(c=>c.endsWith('/import')))
  const accepted=await run(confirm)
  const data=parseAcceptance(accepted.receipt,accepted.sha256,dispatch,proof.sha256,proof.deployedAt,clock())
  assert.equal(data.versionVerified,false)
  assert.ok(!accepted.receipt.includes('不应回传')&&!accepted.receipt.includes('交付套餐'))
  await assert.rejects(run(confirm),/状态已改变/)
  assert.equal((await run()).imported,true)
  assert.equal((await run({...confirm,expectedImported:true})).result,'rehearsed')
  assert.equal(calls.filter(c=>c.endsWith('/import')).length,1)
})
test('正式升级必须核对独立摘要、学校部署证明、迁移、备份和双端版本',async()=>{
  const {files,proof,web,report,calls,run,confirm}=fixture('docker')
  files.sha256='0'.repeat(64)
  await assert.rejects(run(),/摘要/)
  files.sha256=proof.sha256
  files.proof=blob({...proof,backup:''})
  await assert.rejects(run(),/备份/)
  files.proof=blob({...proof,contact:'不允许携带额外数据'})
  await assert.rejects(run(),/字段/)
  files.proof=blob({...proof,target:{...proof.target,id:'b'.repeat(64)}})
  await assert.rejects(run(),/不匹配/)
  assert.equal(calls.length,0)
  files.proof=blob(proof)
  web.revision='bad'
  await assert.rejects(run(confirm),/发布版本/)
  web.revision=proof.target.revision
  report.confirmed=2
  await assert.rejects(run(confirm),/制度/)
  report.confirmed=report.bands
  assert.equal((await run(confirm)).result,'accepted')
})
test('确认时复核服务器预览原件，跨月和错价均不可导入',async()=>{
  const {files,confirm,dispatch,profile,calls,run}=fixture()
  await assert.rejects(checkDelivery(files,async()=>assert.fail(),confirm,()=>new Date('2026-12-31T16:00:00Z')),/当月/)
  const signed=JSON.parse(Buffer.from(JSON.parse(dispatch.license).payload,'base64url'))
  profile.grants.push({...signed,amount:999})
  await assert.rejects(run(confirm),/原件不符/)
  assert.ok(!calls.some(c=>c.endsWith('/import')))
})
