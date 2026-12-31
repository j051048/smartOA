import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {deliveryFixture} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'
import {deliver} from './school-delivery.mjs'
import {issueLicense,planGrant} from './school-license.mjs'
import {digest,encode,checkDeployment} from './delivery-format.mjs'

const school='test_xyz'
const now=new Date('2026-12-31T15:59:59Z')
async function fixture(t){
  const f=await deliveryFixture(school,t)
  const pair=generateKeyPairSync('ed25519')
  const key=join(f.dir,'license.pub')
  writeFileSync(key,pair.publicKey.export({type:'spki',format:'pem'}))
  f.mock.name='测试学校'
  f.mock.license=key
  writeFileSync(join(f.config,'runtime.env'),'CAMPUS_LICENSE_PUBLIC_KEY_FILE='+key+'\n')
  const grant=planGrant({schoolCode:school,month:'2026-12',contract:'TEST',plan:'演练',priceVersion:'P1',
    amount:20,inputPrice:1,outputPrice:2,guide:1,invoice:1,receipt:1,contractPrice:1})
  const license=issueLicense(grant,pair.privateKey)
  const run=(args,time=now)=>deliver(args,{run:f.run,health:f.health,now:time})
  async function dispatch(action='install',mode='files_only',bundle=f.bundle,override={}){
    const {result,...target}=await release(['verify',...f.flags,'--bundle',bundle])
    assert.equal(result,'verified')
    const id=randomUUID()
    const d={format:'campus-dispatch-v1',id,schoolCode:school,schoolName:'测试学校',month:grant.month,
      contract:grant.contract,serial:grant.serial,license,action,mode,target,...override}
    const handoff=join(f.dir,id+'.json'),proof=join(f.dir,id+'.proof')
    const bytes=encode(d),hash=digest(bytes)
    writeFileSync(handoff,bytes)
    const identity=['--school',school,'--sha256',hash,'--license-public',key,'--handoff',handoff]
    const plan=['deploy',...identity,'--public',f.pub,'--bundle',bundle,'--root',f.root,
      ...(mode==='files_only'?['--files-only']:['--config',f.config])]
    const apply=[...plan,...f.execute,'--proof',proof]
    return {plan,apply,identity,d,hash,handoff,proof}
  }
  return {...f,run,dispatch,key}
}

test('交付单预检不写盘，安装、授权原件导出、证明重建和升级保持一致',async t=>{
  const f=await fixture(t)
  const p=await f.dispatch()
  f.calls.length=0
  assert.equal((await f.run(p.plan)).result,'plan_only')
  assert.ok(!existsSync(f.root)&&!existsSync(p.proof))
  const out=join(f.dir,'plan.license.json')
  const extract=['extract',...p.identity,'--out',out]
  assert.equal((await f.run(extract)).serial,p.d.serial)
  assert.equal(readFileSync(out,'utf8'),p.d.license)
  await assert.rejects(f.run(extract),/新.*路径/)
  const first=checkDeployment(await f.run(p.apply),p.d,p.hash)
  assert.equal(first.mode,'files_only')
  assert.deepEqual(encode(first),readFileSync(p.proof))
  assert.deepEqual(await f.run(p.apply),first)
  assert.deepEqual(await f.run([...p.apply.slice(0,-1),join(f.dir,'copy.json')]),first)
  const next=await f.dispatch('upgrade','files_only',await f.pack(2))
  f.calls.length=0
  const proof=checkDeployment(await f.run(next.apply),next.d,next.hash)
  assert.equal(proof.backup,'')
  assert.equal(f.state().previous,p.d.target.id)
  assert.equal(f.state().current,next.d.target.id)
  assert.deepEqual(f.calls,[])
  await assert.rejects(f.run(p.apply),/新的部署证明|倒退|首次/)
})

test('校方独立校验交付单、账期、信任来源和目标版本，拒绝错误模式和错包',async t=>{
  const f=await fixture(t)
  const p=await f.dispatch()
  const replace=(key,value)=>p.plan.map(v=>v===key?value:v)
  await assert.rejects(f.run(replace(p.hash,'f'.repeat(64))),/摘要/)
  await assert.rejects(f.run(replace(school,'other')),/学校/)
  await assert.rejects(f.run(replace(f.key,f.pub)),/公钥/)
  await assert.rejects(f.run(replace(f.pub,f.key)),/独立/)
  await assert.rejects(f.run(p.plan,new Date('2026-12-31T16:00:00Z')),/当月/)
  await assert.rejects(f.run([...p.plan.slice(0,-1),'--config',f.config]),/模式/)
  await assert.rejects(f.run([...p.plan,'--apply']),/confirm/)
  await assert.rejects(f.run([...p.apply,'--public',f.pub]),/重复/)
  await assert.rejects(f.run(replace(f.bundle,await f.pack(2))),/清单摘要/)
  const wrong=await f.dispatch('install','files_only',f.bundle,{target:{...p.d.target,id:'a'.repeat(64)}})
  await assert.rejects(f.run(wrong.plan),/清单摘要/)
  assert.ok(!existsSync(f.root))
  writeFileSync(p.proof,'原有文件')
  await assert.rejects(f.run(p.apply),/已有证明/)
  assert.equal(readFileSync(p.proof,'utf8'),'原有文件')
  await assert.rejects(f.run([...p.apply.slice(0,-1),join(f.bundle,'proof')]),/独立/)
  assert.ok(!existsSync(f.root))
})

test('新校配置按模板生成，预检不落盘，不写入账号口令，不覆盖现有目录',async t=>{
  const f=await fixture(t)
  const p=await f.dispatch('install','docker')
  const config=join(f.dir,'draft')
  const argv=['prepare',...p.identity,...f.flags.slice(0,2),'--bundle',f.bundle,'--config',config]
  const plan=await f.run(argv)
  assert.equal(plan.result,'plan_only')
  assert.ok(plan.missing.includes('CAMPUS_SCHOOL_BACKUP_KEY'))
  assert.ok(!existsSync(config))
  await assert.rejects(f.run([...argv,'--apply']))
  assert.equal((await f.run([...argv,...f.execute])).result,'templates_created')
  const runtime=readFileSync(join(config,'runtime.env'),'utf8')
  assert.match(runtime,/CAMPUS_SCHOOL_CODE=test_xyz\n/)
  assert.match(runtime,/CAMPUS_LICENSE_PUBLIC_KEY_FILE='/)
  assert.doesNotMatch(runtime,/INITIAL_PASSWORD|SCHOOL_ADMIN|MIGRATION|DB_ADMIN/)
  assert.match(readFileSync(join(config,'jobs.env'),'utf8'),/CAMPUS_SCHOOL_NAME='测试学校'\n/)
  await assert.rejects(f.run([...argv,...f.execute]),/不存在/)
})

test('模拟正式开校检查校名和实际挂载密钥，升级失败不签收，续办绑定原交付单与验真备份',async t=>{
  const f=await fixture(t)
  const start=await f.dispatch('install','docker')
  f.mock.name='其他学校'
  await assert.rejects(f.run(start.plan),/校名/)
  f.mock.name=start.d.schoolName
  f.mock.license=join(f.dir,'other.pub')
  writeFileSync(f.mock.license,generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'}))
  await assert.rejects(f.run(start.plan),/挂载/)
  f.mock.license=f.key
  const env=join(f.config,'runtime.env'),cfg=readFileSync(env)
  writeFileSync(env,'CAMPUS_SCHOOL_CODE='+school+'\n')
  await assert.rejects(f.run(start.plan),/必须挂载/)
  writeFileSync(env,cfg)
  const first=await f.run(start.apply)
  assert.equal(first.mode,'docker')
  assert.ok(f.calls.some(command=>command.endsWith('--initialize-school')))
  const second=await f.pack(2)
  const next=await f.dispatch('upgrade','docker',second)
  f.mock.badBackup=true
  await assert.rejects(f.run(next.apply),/backup/)
  assert.ok(!existsSync(next.proof))
  const duplicate=await f.dispatch('upgrade','docker',second)
  await assert.rejects(f.apply('upgrade',second,[...f.execute,'--resume'],false),/原交付单/)
  await assert.rejects(f.run([...duplicate.apply,'--resume']),/原交付单/)
  f.mock.badBackup=false
  const receipt=await f.run([...next.apply,'--resume'])
  assert.equal(receipt.backup,f.okBackup.id)
  assert.deepEqual(await f.run(next.apply),receipt)
  await assert.rejects(f.run(duplicate.apply),/不属于/)
  assert.equal(f.calls.filter(command=>command.endsWith('--initialize-school')).length,1)
})

test('存量校交付登记不重复建校或执行迁移',async t=>{
  const f=await fixture(t)
  const adoption=await f.dispatch('adopt','docker')
  const proof=await f.run(adoption.apply)
  assert.equal(proof.action,'adopt')
  assert.ok(!f.calls.some(c=>c.endsWith('--initialize-school')||c.endsWith('migrate apply')))
})

test('撤销升级中断后续办保留在用交付单、时间和备份，失败序号不可重放，后续升级仍可回退复验',async t=>{
  const f=await fixture(t)
  const rollback=(...extra)=>f.apply('rollback',null,[...f.execute,...extra],false)
  const upgrade=async n=>f.dispatch('upgrade','docker',await f.pack(n))
  await f.run((await f.dispatch('install','docker')).apply)
  const active=await upgrade(2),proof=await f.run(active.apply),before=f.state()
  const broken=await upgrade(4)
  f.okBackup.id='20261202T100000Z-'+'e'.repeat(32)
  f.mock.badHealth=true
  await assert.rejects(f.run(broken.apply),/health/)
  assert.ok(!existsSync(broken.proof))
  const pending=f.state()
  assert.equal((await f.apply('rollback',null,['--cancel-upgrade'],false)).result,'plan_only')
  assert.deepEqual(f.state(),pending)
  await assert.rejects(rollback('--cancel-upgrade'),/health/)
  assert.equal(f.state().highest,4)
  assert.ok(f.state().pending.cancel)
  await assert.rejects(f.run([...broken.apply,'--resume']),/resume/)
  f.mock.badHealth=false
  const restored=await rollback('--resume')
  assert.equal(restored.backup,f.okBackup.id)
  assert.deepEqual(f.state(),{...before,highest:4})
  assert.deepEqual(await f.run(active.apply),proof)
  await assert.rejects(f.run(broken.apply),/倒退/)
  await assert.rejects(f.run((await upgrade(3)).apply),/倒退/)
  await f.run((await upgrade(5)).apply)
  assert.equal((await rollback()).target.id,before.current)
  assert.deepEqual(await f.run(active.apply),proof)
  assert.equal(f.state().highest,5)
})
