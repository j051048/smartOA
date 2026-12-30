import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {schoolAcceptance,acceptSchool,licenseStatus} from './school-acceptance.mjs'
import {issueLicense,planGrant} from './school-license.mjs'
import {digest,encode,beijingMonth,parseAcceptance} from './delivery-format.mjs'

const school='qa_delivery',schoolName='交付验收测试学校',path='admin/commercial/license'
const month=beijingMonth(new Date()),revision='e'.repeat(40),release='1.2.3'
function setup(mode='docker'){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const grant=planGrant({schoolCode:school,month,contract:'qa-01',plan:'基础',priceVersion:'P1',amount:100,
    inputPrice:1,outputPrice:2,guide:3,invoice:4,receipt:5,contractPrice:6})
  const target={school,sequence:1,revision,release,schema:47,id:'f'.repeat(64)}
  const action='install',license=issueLicense(grant,privateKey)
  const dispatch={format:'campus-dispatch-v1',id:randomUUID(),schoolCode:school,schoolName,month,
    serial:grant.serial,contract:grant.contract,action,mode,target,license}
  const handoff=encode(dispatch),sha256=digest(handoff)
  const proof={format:'campus-deployment-v1',dispatchId:dispatch.id,sha256,mode,action,target,backup:'',deployedAt:new Date().toISOString()}
  const profile={schoolCode:school,schoolName,month,currentMonth:month,configured:true,active:false,plans:[],grants:[]}
  const unit={teachers:2,ready:true,coverage:{total:10,passed:10,eligible:2,complete:true},name:'个人信息不上报'}
  const onboard={school:schoolName,formal:true,bands:5,confirmed:5,budgetEnabled:true,budgetPublished:true,units:[unit],requiredStages:[1,2,3,4]}
  const web={version:release,revision},delivery={expectedSchema:47,migration:'verified'}
  const status={...web,service:'campus-office',mode:'school',status:'ok',rulesReady:true}
  const calls=[]
  const api=async(key,input)=>{
    calls.push(key)
    if(key===path+'/import'||key===path+'/preview'){
      assert.deepEqual(input,{file:license})
      if(key.endsWith('import')){
        profile.active=true
        profile.plans=profile.grants=[{...grant,importedAt:new Date().toISOString()}]
      }
      return profile.plans[0]||{...grant,importedAt:''}
    }
    return {status,'version.json':web,[path]:profile,'admin/onboarding':onboard,'admin/delivery':delivery}[key]
  }
  const opts={school,proof,handoff,sha256,publicKey,api}
  const apply={...opts,apply:true,confirm:school,isolated:mode==='files_only'}
  return {dispatch,profile,unit,onboard,web,status,delivery,opts,calls,apply}
}

test('验收先预检再导入，复验原件、版本与开校条件，重试不重复发放，不回传人员或环境数据',async()=>{
  const {opts,apply,dispatch,calls}=setup()
  const preview=await acceptSchool(opts)
  assert.equal(preview.result,'preview')
  assert.ok(!preview.receipt&&!calls.includes(path+'/import'))
  const result=await acceptSchool(apply)
  const decoded=parseAcceptance(result.receipt,result.sha256,dispatch,opts.sha256,opts.proof.deployedAt,new Date())
  assert.equal(decoded.versionVerified,true)
  assert.equal(result.result,'accepted')
  assert.doesNotMatch(result.receipt.toString(),/个人信息|单位|测试学校|qa-01|signature|payload|project|token|applicants/)
  assert.equal((await acceptSchool(opts)).imported,true)
  await acceptSchool(apply)
  assert.equal(calls.filter(k=>k===path+'/import').length,1)
})

test('错校、错版、未迁移、跨月和审批或预算遗漏均在入账前拒绝',async()=>{
  for(const change of [
    f=>{f.profile.schoolName+='分校'},f=>{f.profile.schoolCode='unknown'},f=>{f.status.mode='demo'},
    f=>{f.status.revision='other'},f=>{f.web.version=f.status.version='1.1.0'},f=>{f.delivery.migration='unrecorded'},
    f=>{f.delivery.expectedSchema++},f=>{f.onboard.confirmed--},f=>{f.onboard.budgetPublished=false},
    f=>{f.unit.coverage.eligible--},f=>{f.unit.coverage.complete=false},f=>{f.onboard.requiredStages=[1,2,4]},
    f=>{f.onboard.units.push({...f.unit,ready:false})},f=>{f.apply.proof.dispatchId=randomUUID()},
    f=>{f.apply.sha256='0'.repeat(64)},f=>{f.apply.confirm='other'},f=>{f.apply.isolated=true},
    f=>{f.apply.clock=()=>new Date('2111-01-01T00:00:00Z')}
  ]){
    const f=setup()
    change(f)
    await assert.rejects(acceptSchool(f.apply))
    assert.ok(!f.calls.includes(path+'/import'))
  }
})

test('文件演练须显式确认隔离，回执不能冒充生产上线',async()=>{
  const {apply,dispatch}=setup('files_only')
  await assert.rejects(acceptSchool({...apply,isolated:false}),/隔离/)
  const result=await acceptSchool(apply)
  assert.equal(result.result,'rehearsed')
  const raw=JSON.parse(result.receipt)
  assert.equal(raw.versionVerified,false)
  const fake=encode({...raw,versionVerified:true})
  assert.throws(()=>parseAcceptance(fake,digest(fake),dispatch,apply.sha256,apply.proof.deployedAt,new Date()))
})

test('学校预览金额与授权不符不发放，入账后台账不符或版本切换不能出具回执',async()=>{
  const f=setup()
  await assert.rejects(acceptSchool({...f.apply,api:async(...args)=>{
    const g=await f.opts.api(...args)
    return args[0]===path+'/preview'?{...g,amount:g.amount+1}:g
  }}),/预览/)
  assert.equal(f.profile.active,false)
  await assert.rejects(acceptSchool({...f.apply,api:async(...args)=>{
    const g=await f.opts.api(...args)
    return args[0]===path&&g.active?{...g,grants:[]}:g
  }}),/台账/)
  assert.equal(f.profile.active,true)
  f.status.revision='other'
  await assert.rejects(acceptSchool(f.apply),/构建/)
})

test('授权按北京时间连续覆盖至最后一个已导入月份，跳月、到期和未配置需要提示',()=>{
  const time=new Date('2027-12-31T15:59:59Z'),base={schoolCode:school,month:'2027-12',currentMonth:'2027-12',active:true,configured:true}
  const check=(months,extra={},when=time)=>licenseStatus({...base,...extra,
    plans:months.map(month=>({kind:'plan',month,schoolCode:school,importedAt:'2027-11-01'}))},school,when)
  assert.equal(check(['2027-12']).status,'expiring')
  assert.equal(check(['2027-12','2028-01','2028-02']).through,'2028-02-29')
  const gap=check(['2027-12','2028-02'])
  assert.equal(gap.daysLeft,0)
  assert.equal(gap.firstMissing,'2028-01')
  assert.equal(gap.laterPlan,true)
  const next=new Date('2027-12-31T16:00:00Z')
  assert.throws(()=>check(['2027-12'],{},next))
  assert.equal(check(['2027-12','2028-02'],{month:'2028-01',currentMonth:'2028-01',active:false},next).status,'expired')
  assert.equal(check([],{configured:false}).status,'unconfigured')
  assert.equal(check([]).status,'missing')
  assert.equal(check(['2028-02']).status,'future')
})

test('临时回环站点实际使用校方凭据，仅对后台接口发送，生成独立摘要，不覆盖旧回执',async t=>{
  const {opts,apply}=setup()
  const dir=mkdtempSync(join(tmpdir(),'school-acceptance-')),token='r'.repeat(43)
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=(name,bytes)=>{
    const output=join(dir,name)
    writeFileSync(output,bytes,{mode:0o600})
    return output
  }
  const server=createServer(async(req,res)=>{
    const key=req.url==='/version.json'?'version.json':req.url.slice('/api/v1/'.length)
    assert.equal(req.headers.authorization,key.startsWith('admin/')?'Bearer '+token:undefined)
    let raw=''
    for await(const chunk of req)raw+=chunk
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify(await opts.api(key,raw?JSON.parse(raw):undefined)))
  })
  server.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const auth=['--school',school,'--site','http://127.0.0.1:'+server.address().port,'--token-file',file('token',token)]
  const check=['check',...auth]
  await assert.rejects(schoolAcceptance(check.map(s=>s.startsWith('http')?'http://school.example.edu':s)),/HTTPS/)
  assert.equal((await schoolAcceptance(check)).status,'missing')
  const args=['accept',...auth,'--handoff',file('handoff.json',opts.handoff),'--proof',file('proof.json',encode(opts.proof)),
    '--license-public',file('license.pub',opts.publicKey.export({type:'spki',format:'pem'})),'--sha256',apply.sha256]
  assert.equal((await schoolAcceptance(args)).result,'preview')
  const output=join(dir,'receipt.json')
  const command=[...args,'--apply','--confirm',school,'--out',output]
  const result=await schoolAcceptance(command)
  assert.equal(result.sha256,digest(readFileSync(output)))
  assert.equal((await schoolAcceptance(check)).valid,true)
  await assert.rejects(schoolAcceptance(command),/回执路径/)
})
