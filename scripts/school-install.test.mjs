import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {copyFileSync,cpSync,existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {deliveryFixture} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'
import {issueLicense,planGrant} from './school-license.mjs'
import {digest,encode,checkDeployment} from './delivery-format.mjs'
import {installation} from './school-install.mjs'

const school='test_xyz',now=new Date('2026-12-31T15:59:59Z')
const pending={DB_ACCOUNT_HOST:'172.19.0.0/24',DB_ADMIN_USER:'hidden_admin',DB_ADMIN_PASSWORD:'HiddenOnly8!FakeValue',ADMIN_NAME:'校方演练人员'}
const read=path=>readFileSync(path,'utf8')
const status=(r,id)=>r.checks.find(c=>c.id===id)?.status

// Only Docker and host probes are simulated. Verify signatures, copy artifacts and persist real install receipts.
async function fixture(t,mode='compose'){
  const f=await deliveryFixture(school,t)
  const at=(...parts)=>join(f.dir,school,...parts)
  mkdirSync(at(),{mode:0o700})
  const pair=generateKeyPairSync('ed25519')
  const grant=planGrant({schoolCode:school,month:'2026-12',contract:'TEST',plan:'演练',priceVersion:'P1',
    amount:20,inputPrice:1,outputPrice:2,guide:1,invoice:1,receipt:1,contractPrice:1})
  const license=issueLicense(grant,pair.privateKey)
  const {result,...target}=await release(['verify',...f.flags,'--bundle',f.bundle])
  assert.equal(result,'verified')
  const dispatch={format:'campus-dispatch-v1',id:randomUUID(),schoolCode:school,schoolName:'测试学校',month:grant.month,
    contract:grant.contract,serial:grant.serial,license,action:'install',mode:'docker',target}
  const bytes=encode(dispatch)
  const p={format:1,mode,school,admin:'school_admin',dbHost:'db-hidden',dbPort:3306,port:18080,
    network:'campus-private',sha256:mode==='compose'?digest(bytes):''}
  const plan=at('site.json'),runtime=at('config','runtime.env'),jobs=at('config','jobs.env')
  const save=(overrides={})=>writeFileSync(plan,JSON.stringify({...p,...overrides}),{mode:0o600})
  save()
  f.mock.name=dispatch.schoolName
  f.mock.license=at('trust','license.pub')
  const inspections=[]
  const deps={run:f.run,health:f.health,now,inspect:async args=>{
    inspections.push(args)
    return {checks:[{id:'docker',label:'引擎',status:f.mock.blocked?'fail':'pass',detail:'离线演练'}]}
  }}
  const run=(action,...extra)=>installation([action,'--plan',plan,...(action==='check'?[]:['--confirm',school]),...extra],deps)
  async function stage(){
    await run('init')
    copyFileSync(f.pub,at('trust','release.pub'))
    writeFileSync(f.mock.license,pair.publicKey.export({type:'spki',format:'pem'}))
    writeFileSync(at('trust','db-ca.pem'),'fixture-ca')
    writeFileSync(at('incoming','handoff.json'),bytes)
    cpSync(f.bundle,at('incoming','bundle'),{recursive:true})
  }
  function complete(values={}){
    const data={...pending,...values}
    const text=read(jobs).replace(/^CAMPUS_SCHOOL_(\w+)=$/gm,(line,k)=>Object.hasOwn(data,k)?line+data[k]:line)
    writeFileSync(jobs,text)
  }
  f.calls.length=0
  return {...f,plan,at,p,run,stage,dispatch,save,runtime,jobs,complete,inspections,deps}
}

test('首次安装真实验签、分离凭据、只读预演和生成校方回执，禁止覆盖',async t=>{
  const f=await fixture(t)
  await f.stage()
  assert.equal((await f.run('init')).result,'initialized')
  const prepared=await f.run('prepare')
  assert.deepEqual(prepared.missing.sort(),Object.keys(pending).map(k=>'CAMPUS_SCHOOL_'+k).sort())
  const before=read(f.runtime)
  assert.match(before,/^CAMPUS_SCHOOL_DB_HOST=db-hidden$/m)
  assert.match(before,/^CAMPUS_AI_ENABLED=0$/m)
  assert.doesNotMatch(before,/DB_ADMIN|INITIAL_PASSWORD|MIGRATION_PASSWORD/)
  assert.match(read(f.jobs),/^CAMPUS_SCHOOL_NAME='测试学校'$/m)
  await assert.rejects(f.run('prepare'),/配置已存在/)
  assert.equal(read(f.runtime),before)
  f.complete()
  const secrets=[...new Set((before+'\n'+read(f.jobs)).split('\n').filter(s=>/(?:PASSWORD|BACKUP_KEY)=/.test(s)).map(s=>s.slice(s.indexOf('=')+1)))]
  assert.equal(secrets.length,6)
  assert.ok(secrets.every(s=>s.length>=16))
  const files=readdirSync(f.at())
  const check=await f.run('check')
  assert.deepEqual(readdirSync(f.at()),files)
  assert.equal(check.ready,true,JSON.stringify(check))
  assert.equal(status(check,'signature'),'pass')
  assert.equal(status(check,'dryRun'),'pass')
  assert.equal(f.inspections[0].root,f.at('live'))
  assert.equal(f.inspections[0].caFile,f.at('trust','db-ca.pem'))
  assert.equal(f.inspections[0].network,f.p.network)
  assert.ok(!existsSync(f.at('live')))
  assert.ok(!f.calls.some(cmd=>cmd.includes('image load')||cmd.includes(' up ')))
  const report=await f.run('check','--report')
  const reportText=read(f.at(report.report))
  assert.equal(JSON.parse(reportText).ready,true)
  for(const value of [...secrets,f.dir,f.p.dbHost,f.p.network,...Object.values(pending),f.dispatch.license]){
    assert.ok(!reportText.includes(value)&&!JSON.stringify(prepared).includes(value),'安装结果不得含路径、凭据、网络信息或授权原文')
  }
  const result=await f.run('install')
  assert.equal(result.result,'installed')
  assert.equal(JSON.parse(read(f.at('live','state.json'))).current,f.dispatch.target.id)
  const proof=read(f.at('receipts','deployment.json'))
  assert.equal(checkDeployment(JSON.parse(proof),f.dispatch,f.p.sha256).mode,'docker')
  assert.equal(read(f.at('receipts','license.json')),f.dispatch.license)
  await assert.rejects(f.run('install'))
  assert.equal(read(f.at('receipts','deployment.json')),proof)
})

test('只接受工程外专属目录及唯一计划，必须显式确认本校校码',async t=>{
  const f=await fixture(t)
  const init=(...args)=>installation(['init','--plan',f.plan,...args],f.deps)
  await assert.rejects(init(),/确认/)
  await assert.rejects(init('--confirm','another'),/确认/)
  await assert.rejects(init('--confirm',school,'--plan',f.plan))
  await assert.rejects(installation(['check','--plan',resolve('site.json')],f.deps),/工程之外/)
  for(const bad of [{school:'other_xyz'},{network:'bridge'},{dbHost:'127.0.0.1'},{password:'forbidden'},{port:0}]){
    f.save(bad)
    await assert.rejects(f.run('init'),/计划字段|学校目录/)
  }
  assert.deepEqual(readdirSync(f.at()),['site.json'])
})

test('材料缺失、错校交付、摘要不符或篡改发行包均不得生成配置或启动',async t=>{
  const f=await fixture(t)
  await f.run('init')
  const missing=await f.run('check')
  assert.equal(missing.ready,false)
  assert.equal(status(missing,'delivery'),'fail')
  await assert.rejects(f.run('install'),/阻断/)
  await f.stage()
  f.save({sha256:'0'.repeat(64)})
  await assert.rejects(f.run('prepare'),/交付单/)
  const wrong=encode({...f.dispatch,schoolCode:'other_xyz'})
  writeFileSync(f.at('incoming','handoff.json'),wrong)
  f.save({sha256:digest(wrong)})
  await assert.rejects(f.run('prepare'),/交付单/)
  f.save()
  writeFileSync(f.at('incoming','handoff.json'),encode(f.dispatch))
  writeFileSync(f.at('incoming','bundle','api.tar'),'invalid archive')
  await assert.rejects(f.run('prepare'))
  assert.equal(status(await f.run('check'),'delivery'),'fail')
  assert.ok(!existsSync(f.at('config'))&&!existsSync(f.at('live')))
  assert.deepEqual(f.calls,[])
})

test('缺少校方设置或主机检查失败时禁止安装，旧报告不可替代复查',async t=>{
  const f=await fixture(t)
  await f.stage()
  await f.run('prepare')
  const incomplete=await f.run('check')
  assert.equal(status(incomplete,'settings'),'fail')
  assert.equal(status(incomplete,'dryRun'),'warn')
  await assert.rejects(f.run('install'),/阻断/)
  const pendingText=read(f.jobs)
  f.complete({DB_ACCOUNT_HOST:'%'})
  assert.equal(status(await f.run('check'),'settings'),'fail')
  writeFileSync(f.jobs,pendingText)
  f.complete()
  assert.equal((await f.run('check','--report')).ready,true)
  f.calls.length=0
  f.mock.blocked=true
  await assert.rejects(f.run('install'),/阻断/)
  assert.deepEqual(f.calls,[])
  assert.ok(!existsSync(f.at('live')))
  assert.deepEqual(readdirSync(f.at('receipts')),[])
  f.mock.blocked=false
  writeFileSync(f.runtime,read(f.runtime).replace('CAMPUS_AI_ENABLED=0','CAMPUS_AI_ENABLED=1'))
  assert.equal(status(await f.run('check'),'settings'),'fail')
  await assert.rejects(f.run('install'),/阻断/)
})

test('Coolify 仅生成常驻应用草稿与人工核对项，不创建安装证明',async t=>{
  const f=await fixture(t,'coolify')
  await f.run('init')
  const prepared=await f.run('prepare')
  assert.deepEqual(prepared.missing,['CAMPUS_SCHOOL_DB_PASSWORD'])
  const config=f.at('config','api.env.example')
  const text=read(config)
  assert.match(text,/^CAMPUS_SCHOOL_CODE=test_xyz\r?$/m)
  assert.ok(text.includes('\nCAMPUS_LICENSE_PUBLIC_KEY_FILE=/run/secrets/campus-license-public'))
  assert.match(text,/^CAMPUS_SCHOOL_DB_PASSWORD=\r?$/m)
  assert.doesNotMatch(text,/^CAMPUS_SCHOOL_(?:DB_ADMIN|INITIAL_PASSWORD|MIGRATION_PASSWORD)/m)
  await assert.rejects(f.run('prepare'))
  assert.equal(read(config),text)
  const report=await f.run('check')
  assert.equal(report.ready,false)
  assert.equal(status(report,'manual'),'warn')
  await assert.rejects(f.run('install'),/Coolify/)
  assert.deepEqual(f.calls,[])
  assert.deepEqual(readdirSync(f.at('receipts')),[])
})
