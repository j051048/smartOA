import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {deliveryFixture,digest} from './school-delivery-fixture.mjs'
import {labRecovery,matchesRelease,reopen,restoreLab} from './lab-recovery.mjs'

import {labContext} from './lab-context.mjs'
const {school,project,site,network}=labContext(),token='a'.repeat(24)
const volume=project+'-recovery-'+token
const images=Object.fromEntries(['api','web','backup'].map(k=>[k,'sha256:'+digest(k)]))
const target={school,sequence:2,revision:'b'.repeat(40)}
const read=file=>readFileSync(file,'utf8')
const privateFile=file=>{if(process.platform!=='win32')assert.equal(statSync(file).mode&0o077,0)}

test('恢复命令拒绝可变学校、主机、端口和重复参数',async()=>{
  for(const args of [[],['--confirm','another'],['--confirm',school,'--port','18080'],
    ['--confirm',school,'--site','/tmp'],['--confirm',school,'--confirm',school]])
    await assert.rejects(labRecovery(args),/SmartOA-Lab2404/)
})

test('恢复时单独核实验签状态，校码、序号、版本、结构和摘要必须完整匹配',()=>{
  const order={...target,id:digest('manifest'),release:'1.0.0-rc.3',schema:47}
  const verified={result:'verified',...order}
  assert.equal(matchesRelease(verified,order),true)
  for(const change of [{result:'signed'},{school:'other'},{sequence:3},{id:digest('other')},{untrusted:true}]){
    assert.equal(matchesRelease({...verified,...change},order),false)
  }
})

// Real signed releases and real restore checks. Only the Docker CLI is replaced.
test('禁网恢复只向 restore 注入私密凭据，拒绝复用现有卷及不一致的清单',async t=>{
  const f=await deliveryFixture(school,t)
  await f.apply('install',f.bundle,f.execute,false)
  await f.apply('upgrade',await f.pack(2),f.execute,false)
  const path=(...p)=>join(f.dir,...p)
  mkdirSync(path('receipts'))
  const o={p:{school},path:(k,...p)=>k==='trust'?f.pub:join(k==='live'?f.root:k==='config'?f.config:path(k),...p)}
  const password=Buffer.alloc(32,7).toString('base64')
  let busy=false,wrong=false,restores=0
  const run=(args,rev)=>{
    assert.ok(!args.join(' ').includes(password))
    const cmd=args.join(' ')
    if(args[0]==='volume')return busy?busy:''
    if(!cmd.includes('compose.restore.yml')){
      assert.ok(!args.includes(path('restore.env')))
      if(cmd.endsWith('backup backup'))return JSON.stringify({...f.okBackup,counts:school==='schooltest'?{uploads:1}:{uploads:1,original:digest('original')}})
      return f.run(args,rev)
    }
    const file=args[args.lastIndexOf('--env-file')+1]
    assert.equal(file,path('restore.env'))
    privateFile(file)
    assert.equal(read(file),'CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD='+password+'\n')
    const id=read(args[args.indexOf('--env-file',5)+1]).trim().split('=')[1]
    const name=project+'-recovery-'+id
    if(busy)busy=name
    if(cmd.endsWith('config --format json'))return JSON.stringify({
      services:{restore:{network_mode:'none',image:project+'-backup:'+rev,
        environment:{CAMPUS_SCHOOL_CODE:school,CAMPUS_SCHOOL_BACKUP_KEY:'fixture',CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD:password},
        volumes:[{source:'snapshots',target:'/backups',read_only:true},{source:'recovery',target:'/recovery'}]}},
      volumes:{snapshots:{name:project+'-snapshots'},recovery:{name}}})
    restores++
    return JSON.stringify({...f.okBackup,counts:{uploads:wrong?2:1,original:digest('original')}})
  }
  const restore=()=>restoreLab(o,run,path,password)
  const result=await restore()
  assert.equal(result.result,'isolated_restore_verified')
  assert.ok(!JSON.stringify(result).includes(password)&&!existsSync(path('restore.env')))
  busy=true
  await assert.rejects(restore(),/全新恢复卷/)
  assert.equal(restores,1)
  busy=false
  wrong=true
  await assert.rejects(restore(),/清单不一致/)
  assert.equal(restores,2)
  assert.ok(!existsSync(path('restore.env')))
})

async function fixture(t){
  const f=await deliveryFixture(school,t)
  const path=k=>join(f.dir,k),calls=[],granted=[],stopped=[],removed=[],transient=[]
  const ids=Object.fromEntries(['net','front','web','api','backup'].map(k=>[k,digest(k+'-instance')]))
  const bad={}
  function run(a,rev,input){
    calls.push(a)
    const id=a.at(-1),fmt=a.at(-2)
    if(a[0]==='volume'&&a[1]==='inspect')return JSON.stringify({Name:volume,Driver:'local',Labels:{
      'com.docker.compose.project':bad.volume?'outside':project,'com.docker.compose.volume':'recovery'}})
    if(a[0]==='ps')return ''
    if(a[0]==='network'&&a[1]==='create')return a.includes('--internal')?ids.net:ids.front
    if(a[1]==='inspect'){
      if(fmt.includes('Labels'))return id+' '+(bad.label&&id===ids.api?'other':token)
      if(fmt==='{{json .}}')return JSON.stringify({Id:id,Internal:id===ids.net,Driver:'bridge',
        IPAM:{Config:[{Subnet:'172.31.0.0/16'}]}})
      if(fmt.includes('Containers'))return JSON.stringify(id===ids.net?{[ids.api]:{},[ids.web]:{},[ids.backup]:{}}:{[ids.web]:{}})
      if(fmt.includes('PortBindings'))return JSON.stringify({'80/tcp':[{HostIp:bad.port?'0.0.0.0':'127.0.0.1',HostPort:'18081'}]})
      if(fmt==='{{.State.Running}}')return 'true'
      return bad.exit?'exited unhealthy':'running healthy'
    }
    if(a[0]==='create'){
      for(const role of ['backup','api','web'])if(a.includes(images[role])){
        assert.equal(a[a.indexOf('--network')+1],role==='web'?ids.front:ids.net)
        assert.equal(a.includes('--publish'),role==='web')
        if(role==='backup'){
          assert.ok(a.includes('type=volume,src='+volume+',dst=/recovery,volume-nocopy'))
          assert.ok(a.includes('--require-secure-transport=ON')&&a.includes('--datadir=/recovery/data'))
        }
        if(role==='api'){
          const file=a[a.indexOf('--env-file')+1]
          privateFile(file)
          const env=read(file)
          assert.ok(env.includes('CAMPUS_SCHOOL_DB_TLS=VERIFY_IDENTITY'))
          assert.ok(!/BACKUP|RESTORE_ADMIN|INITIAL_PASSWORD/.test(env))
          transient.push(env.match(/DB_PASSWORD=(.+)/)[1])
        }
        return ids[role]
      }
    }
    if(a[0]==='exec'){
      assert.equal(a[2],ids.backup)
      if(input.startsWith('SELECT 1'))return '1'
      if(input.startsWith('SELECT code'))return school+'\t1\t0'
      if(input.startsWith('CREATE USER')){
        assert.ok(input.startsWith("CREATE USER 'lab_restored'@'172.31.0.0/255.255.0.0'"))
        assert.ok(!input.includes('ALL PRIVILEGES')&&!input.includes('WITH GRANT OPTION'))
        assert.ok(input.includes('GRANT INSERT ON '+String.fromCharCode(96)+'campus_'+school+String.fromCharCode(96)+'.'+String.fromCharCode(96)+'campus_audit'))
        transient.push(input.match(/IDENTIFIED BY '([^']+)'/)[1])
        granted.push(...input.trim().split('\n').slice(1).map(s=>s.replaceAll("'",String.fromCharCode(96)).replaceAll(',',', ').slice(0,-1)))
        return ''
      }
      if(input.startsWith('SHOW GRANTS'))return granted.join('\n')
      if(input.startsWith('ALTER USER'))return ''
    }
    if(a[0]==='stop'){stopped.push(id);return ''}
    if(a[0]==='rm'||a[1]==='rm'){removed.push(id);return ''}
    if(a[0]==='start'||a[1]==='connect')return ''
    assert.fail(a[0])
  }
  const verify=async args=>{
    assert.deepEqual(args,['verify','--site',site,'--confirm','schooltest','--port','18081'])
    return {...target,action:'verify'}
  }
  return {args:{run,path,images,target,volume,verify,step:()=>{},pause:async()=>assert.fail('unexpected wait')},calls,bad,
    transient,stopped,removed,ids}
}

test('只启动同版本镜像和独立网络，凭据不进命令行，保留恢复卷',async t=>{
  const {args,calls,ids,transient,stopped,removed}=await fixture(t)
  const result=await reopen(args)
  assert.equal(result.sequence,2)
  assert.equal(transient.length,2)
  assert.ok(transient[0]===transient[1]&&!JSON.stringify(calls).includes(transient[0]))
  assert.ok(!JSON.stringify(calls).includes(network)&&!/mysql.school.lan|volume","rm|1?8080\b|28080\b/.test(JSON.stringify(calls)))
  assert.deepEqual(stopped,[ids.web,ids.api,ids.backup])
  assert.deepEqual(removed,[...stopped,ids.front,ids.net])
})
test('首批恢复只向目标机本轮业务验证目录传递复核路径',async t=>{
  const {args,calls}=await fixture(t)
  const labSite='/srv/smartoa-dr/'+token+'/'+school
  const first={...target,sequence:1}
  const result=await reopen({...args,target:first,labSite,verify:async argv=>{
    assert.deepEqual(argv,['verify','--site',labSite,'--confirm','schooltest','--port','18081'])
    return {...first,action:'verify'}
  }})
  assert.equal(result.sequence,1)
  const commands=JSON.stringify(calls)
  assert.ok(commands.includes(labSite+'/trust/license.pub')&&!commands.includes(site+'/'))
})
test('拒绝错误版本、卷、端口和不属于本次演练的容器，启动失败也清理已建服务',async t=>{
  const f=await fixture(t)
  await assert.rejects(reopen({...f.args,target:{...target,sequence:3}}),/身份不符/)
  await assert.rejects(reopen({...f.args,volume:project+'-snapshots'}),/非演练/)
  f.bad.volume=true
  await assert.rejects(reopen(f.args),/标签/)
  assert.ok(!f.calls.some(a=>a.includes('create')))
  for(const flag of ['port','exit','label']){
    const {args,bad,ids,stopped}=await fixture(t)
    bad[flag]=true
    await assert.rejects(reopen(args),/端口不符|意外退出|清理未完成/)
    assert.ok(stopped.includes(ids.backup))
    assert.equal(stopped.includes(ids.api),flag!=='label')
  }
})
