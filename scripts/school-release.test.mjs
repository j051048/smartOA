import assert from 'node:assert/strict'
import {test} from 'node:test'
import {sign} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,writeFileSync,unlinkSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {newerOrEqual,release} from './school-release.mjs'
import {baseline,digest,deliveryFixture} from './school-delivery-fixture.mjs'

const school='test_xyz'
const fixture=t=>deliveryFixture(school,t)

test('常规升级按数字比较 RC 补丁，禁止降回基础 RC 或越过正式版',()=>{
  const versions=['1.0.0-rc.4','1.0.0-rc.4.1','1.0.0-rc.4.2','1.0.0-rc.4.10','1.0.0-rc.5','1.0.0','1.0.1-rc.1']
  for(const [i,next] of versions.entries())for(const [j,prior] of versions.entries())
    assert.equal(newerOrEqual(next,prior),i>=j,prior+' -> '+next)
})

test('学校离线包真实验签，拒绝跨校、密钥替换、未签内容、篡改和路径穿越',async t=>{
  const f=await fixture(t)
  const verify=['verify',...f.flags,'--bundle',f.bundle]
  const script=fileURLToPath(new URL('./school-release.mjs',import.meta.url))
  const proof=JSON.parse(execFileSync(process.execPath,[script,...verify],{encoding:'utf8'}))
  assert.equal(proof.result,'verified')
  assert.equal(readdirSync(f.bundle).length,10)
  await assert.rejects(release(verify.map(v=>v===school?'other_school':v)),/校码/)
  const second=join(f.dir,'second.pem')
  await release(['keys','--public',second,'--private',join(f.dir,'priv2.pem')])
  await assert.rejects(release(verify.map(v=>v===f.pub?second:v)),/签名/)
  await assert.rejects(release(verify.map(v=>v===f.pub?f.priv:v)),/公钥/)
  await assert.rejects(release(verify.map(v=>v===f.bundle?v+'/../bundle1':v)),/路径/)
  const added=join(f.bundle,'password.env')
  writeFileSync(added,'not permitted')
  await assert.rejects(release(verify),/夹带/)
  unlinkSync(added)
  writeFileSync(join(f.bundle,'api.tar'),'tampered')
  await assert.rejects(release(verify),/内容校验/)
})

test('离线安装和升级保留旧文件，同结构可回退，重复执行不发起新任务，旧包不能重放',async t=>{
  const {apply,execute,root,bundle,pack,state,calls}=await fixture(t)
  const b=await pack(2)
  calls.length=0
  const plan=await apply('install',bundle)
  assert.equal(plan.result,'plan_only')
  assert.ok(plan.copyBytes>0)
  assert.ok(!existsSync(root))
  await assert.rejects(apply('install',bundle,['--apply']),/校码/)
  const first=await apply('install',bundle,execute)
  assert.equal(first.result,'files_switched')
  assert.equal((await apply('install',bundle,execute)).result,'already_current')
  const next=await apply('upgrade',b,execute)
  assert.equal(state().previous,first.target.id)
  assert.ok(existsSync(join(root,first.target.id,'api.tar')))
  assert.equal(state().current,next.target.id)
  await assert.rejects(apply('upgrade',bundle,execute),/倒退/)
  await apply('rollback',null,execute)
  assert.equal(state().current,first.target.id)
  await assert.rejects(apply('upgrade',b,execute),/倒退/)
  await assert.rejects(apply('upgrade',b,execute,false),/模式/)
  assert.deepEqual(calls,[])
})

test('数据库迁移后阻断旧包直接回退',async t=>{
  const {apply,execute,bundle,pack,state,priv}=await fixture(t)
  await apply('install',bundle,execute)
  const b=await pack(2)
  const m=JSON.parse(readFileSync(join(b,'manifest.json')))
  const cfg=JSON.parse(baseline)
  cfg.database.version++
  cfg.database.migrations['999_fixture.sql']=digest('test')
  const newer=JSON.stringify(cfg)
  writeFileSync(join(b,'version-baseline.json'),newer)
  m.schema++
  m.files['version-baseline.json']=digest(newer)
  const raw=JSON.stringify(m)
  writeFileSync(join(b,'manifest.json'),raw)
  writeFileSync(join(b,'manifest.sig'),sign(null,Buffer.from('smartoa.school.release.v1\n'+raw),readFileSync(priv)))
  const updated=await apply('upgrade',b,execute)
  await assert.rejects(apply('rollback',null,execute),/降级/)
  assert.equal(state().current,updated.target.id)
})

test('模拟 Compose 命令，备份验真失败即停，检查点续办，校验健康后才切换',async t=>{
  const {apply,execute,bundle,pack,state,mock,calls,config,okBackup}=await fixture(t)
  const second=await pack(2)
  mock.wrong=true
  await assert.rejects(apply('install',bundle,[],false),/学校/)
  mock.wrong=false
  const old=await apply('install',bundle,execute,false)
  assert.equal(old.result,'verified_running')
  assert.equal(calls.filter(c=>c.includes('image load')).length,4)
  calls.length=0
  mock.badBackup=true
  await assert.rejects(apply('upgrade',second,execute,false),/backup/)
  assert.equal(state().current,old.target.id)
  assert.ok(!calls.some(c=>c.endsWith('migrate apply')))
  await assert.rejects(apply('upgrade',second,execute,false),/resume/)
  const resume=[...execute,'--resume']
  mock.badBackup=false
  mock.fail='migrate check'
  await assert.rejects(apply('upgrade',second,resume,false),/check/)
  assert.equal(state().pending.backup,okBackup.id)
  mock.fail=''
  const updated=await apply('upgrade',second,resume,false)
  assert.equal(state().current,updated.target.id)
  assert.equal(calls.filter(c=>c.endsWith('migrate apply')).length,1)
  assert.ok(!calls.some(c=>c.includes('grants prepare')||c.includes('--initialize-school')))
  assert.ok(calls.filter(c=>c.includes(' run ')||c.includes(' up ')).every(c=>c.includes('--pull never')))
  assert.ok(calls.filter(c=>c.includes(' up ')).every(c=>!c.includes(join(config,'jobs.env'))))
  calls.length=0
  await apply('rollback',null,execute,false)
  assert.equal(state().current,old.target.id)
  assert.ok(!calls.some(c=>c.includes('migrate apply')||c.includes(' down ')||c.includes(' volume rm ')))
})

test('存量登记只读检查，拒绝误配授权公钥或交付密钥复用',async t=>{
  const {dir,bundle,priv,pub,mock,config,apply,execute,calls,pack}=await fixture(t)
  writeFileSync(join(config,'runtime.env'),'CAMPUS_LICENSE_PUBLIC_KEY_FILE=/example\n')
  mock.license=priv
  await assert.rejects(apply('install',bundle,[],false),/公钥/)
  mock.license=pub
  await assert.rejects(apply('install',bundle,[],false),/独立/)
  mock.license=join(dir,'license.pem')
  await release(['keys','--private',join(dir,'license.private.pem'),'--public',mock.license])
  calls.length=0
  assert.equal((await apply('adopt',bundle,execute,false)).result,'verified_running')
  assert.ok(calls.some(c=>c.endsWith('grants audit')))
  assert.ok(!calls.some(c=>c.includes('image load')||c.includes(' up ')||c.includes('migrate apply')||c.includes('grants prepare')))
  writeFileSync(mock.license,readFileSync(priv),{flag:'a'})
  await assert.rejects(apply('upgrade',await pack(2),[],false),/公钥/)
})

test('新镜像健康校验失败保留当前指针，可显式撤销同结构升级',async t=>{
  const {apply,bundle,execute,mock,pack,state}=await fixture(t)
  const active=await apply('install',bundle,execute,false)
  mock.badHealth=true
  await assert.rejects(apply('upgrade',await pack(2),execute,false),/health/)
  assert.equal(state().current,active.target.id)
  mock.badHealth=false
  const receipt=await apply('rollback',null,[...execute,'--cancel-upgrade'],false)
  assert.equal(receipt.target.id,active.target.id)
  assert.equal(state().pending,undefined)
})
