import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,sign} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,unlinkSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {release} from './school-release.mjs'

const baseline=readFileSync(new URL('../version-baseline.json',import.meta.url),'utf8')
const digest=s=>createHash('sha256').update(s).digest('hex')
const sha=seq=>String(seq).padStart(40,'a')
const tag=seq=>sha(seq)
const school='test_xyz'
const imageId=ref=>'sha256:'+digest(ref)
const okBackup={code:school,id:'20261201T100000Z-'+'c'.repeat(32),hash:'f'.repeat(64)}
const version=seq=>({clean:true,commit:sha(seq),release:JSON.parse(baseline).release,
  schema:JSON.parse(baseline).database.version,baseline:digest(baseline.replaceAll('\r\n','\n'))})

async function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'school-pack-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const priv=join(dir,'sign.pem'),pub=join(dir,'trusted.pem'),root=join(dir,'school')
  const config=join(dir,'secure'),ca=join(dir,'ca.pem')
  mkdirSync(config)
  writeFileSync(join(config,'runtime.env'),'CAMPUS_SCHOOL_CODE='+school+'\n')
  writeFileSync(join(config,'jobs.env'),'CAMPUS_SCHOOL_MIGRATION_USER=test\n')
  writeFileSync(ca,'fixture-cert')
  await release(['keys','--private',priv,'--public',pub])
  const calls=[]
  const mock={fail:'',wrong:false,badBackup:false,revision:tag(1)}
  // No subprocess or daemon. Simulate the four image exports and Compose replies, never the signature or pointer operations.
  const run=(a,rev)=>{
    const cmd=a.join(' ')
    calls.push(cmd)
    if(mock.fail&&cmd.endsWith(mock.fail))throw Error('fixture failure')
    if(a[0]==='context')return 'unix:///var/run/docker.sock'
    if(a[0]==='network')return '{}'
    if(a[0]==='image'){
      if(a[1]==='inspect')return 'linux/amd64 '+imageId(a.at(-1))
      if(a[1]==='save')writeFileSync(a[3],'fixture:'+a[4])
      else if(a[1]==='load')assert.ok(readFileSync(a[3],'utf8').startsWith('fixture:school-'))
      else assert.fail(cmd)
      return ''
    }
    if(a[0]==='inspect')return 'sha256:'+a.at(-1)
    assert.equal(a[0],'compose')
    if(cmd.includes(' ps -q '))return digest('school-'+school+'-'+a.at(-1)+':'+rev)
    if(cmd.endsWith('config --format json')){
      const env={CAMPUS_SCHOOL_DB_TLS:'VERIFY_IDENTITY',CAMPUS_SCHOOL_CODE:mock.wrong?'another':school}
      for(const field of ['DB_ADMIN_USER','DB_ADMIN_PASSWORD','DB_HOST','DB_USER','DB_PASSWORD','MIGRATION_USER',
        'MIGRATION_PASSWORD','NAME','ADMIN','ADMIN_NAME','INITIAL_PASSWORD','BACKUP_USER','BACKUP_PASSWORD','BACKUP_KEY'])
        env['CAMPUS_SCHOOL_'+field]='fixture'
      const service=role=>({environment:env,image:'school-'+school+'-'+role+':'+rev})
      if(cmd.includes('compose.license.yml'))env.CAMPUS_LICENSE_PUBLIC_KEY_FILE='/run/secrets/campus-license-public'
      return JSON.stringify({services:{api:service('api'),migrate:service('migrate'),backup:service('backup'),
        web:{...service('web'),ports:[{host_ip:'127.0.0.1',published:'18080'}]},grants:service('migrate'),initialize:service('api')},
        networks:{database:{name:'campus-private'}},volumes:{snapshots:{name:'vol'}},
        secrets:{'school-db-ca':{file:ca},'campus-license-public':{file:mock.license}}})
    }
    if(cmd.endsWith('backup backup'))return JSON.stringify(okBackup)
    if(cmd.includes('backup verify'))return JSON.stringify(mock.badBackup?{...okBackup,hash:'bad'}:okBackup)
    if(cmd.includes(' up '))mock.revision=rev
    return ''
  }
  const health=async()=>({version:JSON.parse(baseline).release,revision:mock.badHealth?'other':mock.revision})
  const pack=async n=>{
    const bundle=join(dir,'bundle'+n)
    await release(['pack','--school',school,'--sequence',String(n),'--private',priv,'--bundle',bundle],{run,version:()=>version(n)})
    return bundle
  }
  const bundle=await pack(1)
  const flags=['--public',pub,'--school',school]
  const execute=['--apply','--confirm',school]
  const apply=(action,b,extra=[],files=true)=>release([action,...flags,'--root',root,...(b?['--bundle',b]:[]),
    ...(files?['--files-only']:['--config',config]),...extra],{run,health})
  const state=()=>JSON.parse(readFileSync(join(root,'state.json')))
  return {dir,root,priv,pub,flags,apply,execute,bundle,pack,state,calls,mock,config}
}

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
  const {apply,execute,bundle,pack,state,mock,calls,config}=await fixture(t)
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
