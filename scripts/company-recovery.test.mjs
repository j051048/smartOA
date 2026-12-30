import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID,generateKeyPairSync,createHash} from 'node:crypto'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {recoverCompany} from './company-recovery.mjs'
import {createCompany} from './company-core.mjs'
import {demoStaff,approvedExample,month} from './company-sample.mjs'

const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const password=()=>randomBytes(20).toString('hex')
const write=(p,data)=>writeFileSync(p,data,{mode:0o600,flag:'wx'})
async function fixture(t,seed=false){
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'smartoa-dr-'))
  t.after(()=>{
    assert.equal(dirname(root),parent)
    assert.match(basename(root),/^smartoa-dr-[A-Za-z0-9]+$/)
    rmSync(root,{recursive:true})
  })
  const dir=(...names)=>{
    const path=join(root,...names)
    mkdirSync(path,{recursive:true,mode:0o700})
    return path
  }
  const data=dir('A','data'),a=dir('A','work'),b=dir('B','work'),target=join(root,'B','fresh')
  const source=join(dir('media'),'archive.co'),copy=join(dir('B','received'),'archive.co')
  const vault=dir('B','vault'),vaultA=join(dir('A','vault'),'recovery.bin'),vaultB=join(vault,'recovery.bin')
  await recoverCompany(['keygen','--vault-key',vaultA])
  copyFileSync(vaultA,vaultB)
  const {privateKey:key}=generateKeyPairSync('ed25519')
  const passphrase=password(),pass=join(vault,'secret'),issuer=join(vault,'issuer.pem'),accounts=join(vault,'staff')
  const encode=k=>k.export({format:'pem',type:'pkcs8',cipher:'aes-256-cbc',passphrase})
  write(pass,passphrase)
  write(issuer,encode(key))
  const admin={username:'admin',name:'恢复管理员',enabled:true,allSchools:true,schoolCodes:[],role:'admin',password:password()}
  write(accounts,JSON.stringify([admin]))
  const path=join(data,'operations.sqlite')
  write(path,'')
  const app=createCompany({path,key})
  let grant,original,secret,snapshot
  const schoolCode='firstschool',note='isolated QA'
  const save=['export','--data',data,'--work',a,'--vault-key',vaultA,'--out',source]
  try{
    if(seed){
      demoStaff(app)
      app.perform('ops','school',{schoolCode,name:'PRIVATE_DEMO_SCHOOL'})
      app.perform('ops','contract',{schoolCode,contract:'HT-FIRST',fromMonth:month,toMonth:month,priceVersion:'P1',
        amountCents:12000,amount:50,plan:'标准',inputPrice:5,outputPrice:10,guide:1,invoice:2,receipt:2,contractPrice:3})
      grant=approvedExample(app,'plan',{schoolCode,month})
      original=app.license(grant.serial,'ops')
      const order={schoolCode,month,serial:grant.serial,amount:50,amountCents:5000,orderNo:'DR-01'}
      app.perform('ops','order',{schoolCode,month,order})
      app.perform('finance','receive',{schoolCode,month,orderNo:order.orderNo,amountCents:order.amountCents,paymentRef:'PAID-01',note})
      app.perform('ops','credit',{schoolCode,month,orderNo:order.orderNo})
      app.startFactors(randomBytes(32),Date.now)
      app.issueFactor('admin')
      app.remoteAction('ops',{schoolCode,action:'issue',version:0,note})
      secret=app.serviceAction('ops',{schoolCode,action:'issue',version:0,note}).secret
      const school=(action,fields)=>app.schoolService(secret,{schoolCode,action,requestId:randomUUID(),...fields})
      const {id}=school('create',{title:'恢复测试',priority:'normal',text:'PRIVATE_TICKET_BODY'})
      app.serviceAction('support',{action:'resolve',schoolCode,id,version:1,text:'已处理'})
      school('rate',{id,rating:5,version:2,comment:'已核对'})
    }
    snapshot=await recoverCompany(save)
    if(seed)app.perform('ops','school',{schoolCode:'secondschool',name:'POST_SNAPSHOT'})
  }finally{app.close()}
  const transfer=['transfer','--source',source,'--out',copy,'--sha256',snapshot.sha256]
  const verify=['verify','--source',copy,'--sha256',snapshot.sha256,'--work',b,'--vault-key',vaultB,'--max-age-hours','24']
  const restore=['restore',...verify.slice(1),'--data',target,'--key',issuer,'--pass-file',pass,'--passwords',accounts]
  return {data,a,b,source,copy,vault,vaultA,vaultB,target,snapshot,schoolCode,key,original,grant,secret,admin,
    save,transfer,verify,restore,issuer,encode,accounts}
}
const replace=(args,value,other)=>args.map(k=>k===value?other:k)

test('双目录异机演练：独立保管、介质读回、原签发身份恢复、工单与原件保留、旧接入失效',async t=>{
  const f=await fixture(t,true)
  const archive=readFileSync(f.source)
  assert.equal(f.snapshot.sha256,digest(archive))
  assert.deepEqual(readdirSync(f.a),[])
  for(const val of ['SQLite format 3','PRIVATE_DEMO_SCHOOL','PRIVATE_TICKET_BODY',f.original,f.secret,readFileSync(f.vaultA)])
    assert.ok(!archive.includes(val))
  const moved=await recoverCompany(f.transfer),verified=await recoverCompany(f.verify)
  assert.equal(moved.sha256,f.snapshot.sha256)
  assert.equal(verified.recoveryPoint,f.snapshot.recoveryPoint)
  const restored=await recoverCompany(f.restore)
  assert.deepEqual(restored.records,f.snapshot.records)
  assert.equal(restored.ageAtStartMs>=0,true)
  assert.equal(restored.records.issuer_license,1)
  assert.equal(restored.records.issuer_payment,1)
  assert.equal(restored.records.customers,1)
  assert.equal(restored.records.service_messages,2)
  assert.deepEqual(readdirSync(f.b),[])
  const app=createCompany({path:join(f.target,'operations.sqlite'),key:f.key})
  try{
    assert.throws(()=>app.schoolService(f.secret,{action:'view',schoolCode:f.schoolCode,page:1}),{status:401})
    assert.throws(()=>app.view('ops'),{status:401})
    assert.equal(app.view('admin').me.mustChange,true)
    const admin=app.change('admin',f.admin.password,password())
    assert.equal(app.view(admin).staff.find(item=>item.username==='admin').factor,'pending')
    const initial=password()
    app.perform(admin,'staff',{username:'business',name:'新运营',role:'ops',version:0,allSchools:true,
      schoolCodes:[],enabled:true,password:initial})
    // The new owner must set a new password before reading business data.
    assert.equal(app.view('business').schools.length,0)
    const operator=app.change('business',initial,password())
    assert.equal(app.license(f.grant.serial,operator),f.original)
    assert.equal(app.view(operator).orders[0].paymentRef,'PAID-01')
    assert.equal(app.view(operator).reviews.find(r=>r.kind==='credit').state,'expired')
    const report=app.serviceReport(operator,f.schoolCode)
    assert.equal(report.tickets[0].rating,5)
    assert.equal(report.tickets[0].messages[0].text,'PRIVATE_TICKET_BODY')
    assert.equal(report.keyActive,false)
  }finally{app.close()}
  await assert.rejects(recoverCompany(f.restore))
  assert.deepEqual(readdirSync(f.target),['operations.sqlite'])
  assert.equal(digest(readFileSync(f.source)),f.snapshot.sha256)
  t.diagnostic(JSON.stringify({bytes:moved.bytes,exportMs:f.snapshot.elapsedMs,transferMs:moved.elapsedMs,
    verifyMs:verified.elapsedMs,restoreMs:restored.elapsedMs,ageAtStartMs:restored.ageAtStartMs,records:restored.records}))
})

test('介质损坏、错密钥、旧摘要、错签发身份、无效员工名单均不发布目标目录',async t=>{
  const f=await fixture(t)
  const original=readFileSync(f.source)
  const bad='0'.repeat(64)
  await assert.rejects(recoverCompany(replace(f.transfer,f.snapshot.sha256,bad)))
  assert.ok(!existsSync(f.copy))
  await recoverCompany(f.transfer)
  const wrong=join(f.vault,'other.bin')
  await recoverCompany(['keygen','--vault-key',wrong])
  await assert.rejects(recoverCompany(replace(f.restore,f.vaultB,wrong)))
  const wrongIssuer=join(f.vault,'other.pem'),wrongStaff=join(f.vault,'staff2')
  write(wrongIssuer,f.encode(generateKeyPairSync('ed25519').privateKey))
  write(wrongStaff,'[]')
  await assert.rejects(recoverCompany(replace(f.restore,f.issuer,wrongIssuer)))
  await assert.rejects(recoverCompany(replace(f.restore,f.accounts,wrongStaff)))
  await assert.rejects(recoverCompany(replace(f.verify,f.snapshot.sha256,bad)))
  await assert.rejects(recoverCompany(replace(f.verify,'24','0')))
  const later=Date.now()+25*3600000
  const clock=t.mock.method(Date,'now',()=>later)
  try{await assert.rejects(recoverCompany(f.verify),/age/)}
  finally{clock.mock.restore()}
  for(const i of [0,20,68,original.length-1]){
    const bytes=Buffer.from(original)
    bytes[i]^=1
    writeFileSync(f.copy,bytes)
    await assert.rejects(recoverCompany(replace(f.restore,f.snapshot.sha256,digest(bytes))))
    assert.ok(!existsSync(f.target))
    assert.deepEqual(readdirSync(f.b),[])
  }
  writeFileSync(f.copy,original.subarray(0,original.length-1))
  await assert.rejects(recoverCompany(f.verify))
})

test('拒绝覆写、目录嵌套、重复参数和仓库内路径',async t=>{
  const f=await fixture(t)
  await assert.rejects(recoverCompany(f.save))
  await assert.rejects(recoverCompany(['keygen','--vault-key',f.vaultA]))
  await assert.rejects(recoverCompany(replace(f.save,f.source,join(f.data,'export'))))
  await assert.rejects(recoverCompany([...f.transfer,'--sha256',f.snapshot.sha256]))
  await assert.rejects(recoverCompany(replace(f.transfer,f.copy,join(process.cwd(),'company-archive.co'))))
  await recoverCompany(f.transfer)
  await assert.rejects(recoverCompany(f.transfer))
  mkdirSync(f.target,{mode:0o700})
  await assert.rejects(recoverCompany(f.restore))
  assert.deepEqual(readdirSync(f.target),[])
})
