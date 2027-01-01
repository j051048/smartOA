import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {createWriteStream,copyFileSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {rehearsal} from './company-package-fixture.mjs'
import {preparePackage} from './company-school-package.mjs'
import {linux} from './school-linux.mjs'
import {issue} from './school-issue.mjs'
import {deliveryFixture,digest,baseline} from './school-delivery-fixture.mjs'
import {verifyMysql} from './school-mysql-image.mjs'

test('发布端清洁检出、合成构建配置、五份镜像签名和原子入库',async t=>{
  const f=await deliveryFixture('zx01',t)
  const root=join(f.dir,'library')
  const args=['--school','zx01','--sequence','1','--root',root,'--private',f.priv,'--public',f.pub,'--build','--with-mysql']
  const src={clean:true,commit:'a'.repeat(40),release:JSON.parse(baseline).release,
    baseline:digest(baseline.replaceAll('\\r\\n','\\n')),schema:JSON.parse(baseline).database.version}
  const tasks=[]
  const run=(args,rev)=>{
    if(args[0]==='compose'){
      assert.equal(rev,src.commit)
      assert.equal(args[args.length-5],'build')
      const data=readFileSync(args[args.indexOf('--env-file')+1],'utf8')
      assert.ok(data.includes('CAMPUS_SCHOOL_DB_PASSWORD=build_only')&&!data.includes('ADMIN'))
      if(process.env.SMARTOA_TEST_COMPOSE)execFileSync(process.env.SMARTOA_TEST_COMPOSE,
        [...args.slice(1,-5),'config','--quiet'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,CAMPUS_RELEASE:rev,CAMPUS_BUILD_REVISION:rev}})
      tasks.push('build')
      return ''
    }
    if(args[1]==='pull'){tasks.push('pull');return ''}
    return f.run(args,rev)
  }
  await assert.rejects(issue(args,{run,version:()=>({...src,clean:false})}),/干净/)
  const result=await issue(args,{run,version:()=>src})
  assert.equal(result.revision,src.commit)
  assert.deepEqual(tasks,['build','pull'])
  assert.ok(existsSync(join(root,'zx01',result.id,'web.tar')))
  assert.equal((await verifyMysql(join(root,'mysql'),f.pub)).ref,'mysql:8.4')
})

async function setup(t){
  const a=await rehearsal()
  t.after(a.close)
  t.mock.timers.enable({apis:['Date'],now:a.clock()})
  const {schoolCode:school,order,f}=a
  const path=(...parts)=>join(f.dir,school,...parts)
  mkdirSync(path(),{mode:0o700})
  mkdirSync(path('trust'),{mode:0o700})
  copyFileSync(f.pub,path('trust','release.pub'))
  f.mock.license=path('trust','license.pub')
  f.mock.name='知行演示学校'
  writeFileSync(f.mock.license,a.publicKey.export({format:'pem',type:'spki'}))
  const plan=path('site.json')
  writeFileSync(plan,JSON.stringify({format:1,school,mode:'compose',dbHost:'mysql.internal',dbPort:3306,port:18080,
    network:'campus-private',admin:'school_admin',sha256:order.sha256}))
  async function archive(order){
    const pkg=await preparePackage(a.settings,a.app.dispatch(order.id,'ops'))
    const file=join(f.dir,pkg.filename)
    await pipeline(pkg.stream(),createWriteStream(file,{flags:'wx'}))
    return file
  }
  const file=await archive(order)
  const install=['install','--archive',file,'--name','林老师']
  const run=(args,rev)=>{
    const cmd=args.join(' ')
    if(process.env.SMARTOA_TEST_COMPOSE&&args[0]==='compose'&&cmd.endsWith('config --format json')){
      return execFileSync(process.env.SMARTOA_TEST_COMPOSE,args.slice(1),{encoding:'utf8',
        env:{PATH:process.env.PATH,HOME:process.env.HOME,CAMPUS_RELEASE:rev,CAMPUS_BUILD_REVISION:rev}})
    }
    if(cmd.includes('image ls'))return ''
    if(cmd.includes('image load')&&cmd.includes('mysql.tar'))return ''
    if(cmd.includes('compose.restore.yml')){
      const project='school-'+school
      const id=readFileSync(args[args.lastIndexOf('--env-file')+1],'utf8').trim().split('=')[1]
      if(cmd.endsWith('config --format json'))return JSON.stringify({
        services:{restore:{network_mode:'none',image:project+'-backup:'+rev,
          environment:{CAMPUS_SCHOOL_CODE:school,CAMPUS_SCHOOL_BACKUP_KEY:'fixture'},
          volumes:[{source:'snapshots',target:'/backups',read_only:true},{source:'recovery',target:'/recovery'}]}},
        volumes:{snapshots:{name:project+'-snapshots'},recovery:{name:project+'-recovery-'+id}}})
      return JSON.stringify({...f.okBackup,counts:{tables:f.mock.wrongRestore?1:JSON.parse(baseline).database.tables}})
    }
    if(cmd.endsWith('backup backup'))return JSON.stringify({...f.okBackup,counts:{tables:JSON.parse(baseline).database.tables}})
    return f.run(args,rev)
  }
  let created=0
  const deps={run,health:f.health,now:new Date(a.clock()),inspect:async()=>({checks:[{id:'docker',status:'pass'}]}),
    provision:async argv=>{
      created++
      assert.ok(argv.includes('--image')&&argv.includes('--apply'))
      writeFileSync(path('trust','db-ca.pem'),'test-ca')
      const jobs=path('config','jobs.env')
      const fill={DB_ADMIN_USER:'operator',DB_ADMIN_PASSWORD:'Fake_only!',DB_ACCOUNT_HOST:'172.19.0.0/16'}
      writeFileSync(jobs,readFileSync(jobs,'utf8').replace(/^CAMPUS_SCHOOL_(\w+)=$/gm,(line,key)=>line+fill[key]))
    }}
  const perform=(args,apply=true)=>linux([...args,'--plan',plan,...(apply?['--apply','--confirm',school]:[])],deps)
  const state=()=>JSON.parse(readFileSync(path('live','state.json')))
  async function upgrade(){
    const deployment=JSON.parse(readFileSync(path('receipts','deployment.json')))
    const {month,serial}=JSON.parse(a.app.dispatch(order.id,'ops'))
    const receipt=JSON.stringify({format:'campus-acceptance-v1',deployment,schoolCode:school,month,serial,
      acceptedAt:new Date(a.clock()).toISOString(),licenseImported:true,onboardingReady:true,versionVerified:true})+'\n'
    a.ops('acceptDispatch',{id:order.id,receipt,sha256:digest(receipt)})
    const root=a.settings.root
    const target=await issue(['--root',root,'--school',school,'--private',f.priv,'--public',f.pub,'--sequence','2'],{
      run,version:()=>({clean:true,commit:'a'.repeat(39)+'2',release:JSON.parse(baseline).release,
        baseline:digest(baseline.replaceAll('\r\n','\n')),schema:JSON.parse(baseline).database.version})})
    const next=a.ops('dispatch',{mode:'docker',action:'upgrade',target})
    return ['upgrade','--archive',await archive(next),'--sha256',next.sha256]
  }
  return {a,perform,install,file,path,state,upgrade,created:()=>created}
}

test('公司流式离线交付到校端验签、建校、升级、回退与禁网灾备',async t=>{
  const {perform,install,path,state,upgrade,created,a}=await setup(t)
  assert.equal((await perform(install,false)).result,'verified_only')
  assert.ok(!existsSync(path('incoming')))
  assert.equal((await perform(install)).result,'installed')
  assert.equal(created(),1)
  assert.ok(existsSync(path('receipts','deployment.json')))
  assert.equal(state().current,a.data.target.id)
  await assert.rejects(perform(install),/重新建校/)
  assert.equal((await perform(['drill'])).result,'isolated_restore_verified')
  a.f.mock.wrongRestore=true
  await assert.rejects(perform(['drill']),/清单不一致/)
  const update=await upgrade()
  const proof=await perform(update)
  assert.equal(proof.action,'upgrade')
  assert.equal(proof.backup,a.f.okBackup.id)
  assert.equal(state().highest,2)
  assert.equal((await perform(['rollback'])).result,'verified_running')
  assert.equal(state().current,a.data.target.id)
  await assert.rejects(perform(update),/重复|倒退/)
  assert.equal(created(),1)
})
test('健康检查失败后原单恢复，不重复初始化。失败升级可撤回',async t=>{
  const {perform,install,upgrade,created,state,a}=await setup(t)
  a.f.mock.badHealth=true
  await assert.rejects(perform(install),/health/)
  a.f.mock.badHealth=false
  await perform([...install,'--resume'])
  assert.equal(created(),1)
  const update=await upgrade()
  a.f.mock.badHealth=true
  await assert.rejects(perform(update),/health/)
  a.f.mock.badHealth=false
  await perform(['rollback','--cancel-upgrade'])
  assert.equal(state().current,a.data.target.id)
  assert.ok(!state().pending)
})
test('缺件、改写签名镜像、归档路径异常和离线证书请求一律中止',async t=>{
  const {perform,install,path,file,created,a}=await setup(t)
  const source=readFileSync(file)
  const changed=Buffer.from(source)
  const i=changed.indexOf('fixture:mysql:8.4')
  assert.ok(i>=0)
  changed[i]^=1
  const traversal=Buffer.from(source)
  traversal.write('../outside',0)
  traversal.fill(32,148,156)
  traversal.write(traversal.subarray(0,512).reduce((a,b)=>a+b,0).toString(8).padStart(6,'0'),148)
  for(const bad of [source.subarray(0,source.length-512),traversal,changed]){
    writeFileSync(file,bad)
    await assert.rejects(perform(install),/交付包|镜像/)
  }
  assert.equal(created(),0)
  assert.ok(!existsSync(path('incoming')))
  await assert.rejects(perform([...install,'--domain','oa.school.example','--email','ops@school.example','--offline','--accept-terms']),/公网证书/)
  writeFileSync(join(a.mysql,'mysql.tar'),'modified')
  await assert.rejects(verifyMysql(a.mysql,a.f.pub),/镜像/)
})
