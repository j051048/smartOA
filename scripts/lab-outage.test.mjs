import assert from 'node:assert/strict'
import {test} from 'node:test'
import {generateKeyPairSync} from 'node:crypto'
import {join} from 'node:path'
import {writeFileSync} from 'node:fs'
import {exercise,labOutage,webId,waitForOriginal} from './lab-outage.mjs'
import {deliveryFixture,digest} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'

const ref=r=>'school-schooltest-web:'+r
const web=r=>'sha256:'+digest(ref(r))
const id=r=>digest('container-'+r)
test('WSL 恢复只等待原版本的启动中状态，遇到错误镜像或失败立即停止',async()=>{
  const rev='e'.repeat(40)
  let count=0
  const check=state=>args=>{
    assert.equal(args[0],'inspect')
    const service=args.at(-1).endsWith('-web-1')?'web':'api'
    return 'school-schooltest-'+service+':'+rev+' true '+(service==='api'?'healthy':state())
  }
  await waitForOriginal(check(()=>count?'healthy':'starting'),rev,async()=>{count++})
  assert.equal(count,1)
  await assert.rejects(waitForOriginal(check(()=>'healthy'),'a'.repeat(40)),/不符/)
  await assert.rejects(waitForOriginal(check(()=>'unhealthy'),rev),/不符/)
  await assert.rejects(waitForOriginal(check(()=>'starting'),rev,async()=>{}),/超时/)
})
const info=r=>[id(r),'true','healthy',web(r),ref(r),'school-schooltest','web',
  '[{"HostIp":"127.0.0.1","HostPort":"18080"}]'].join(' ')

test('缺少固定确认或指定其他目标时拒绝运行',async()=>{
  for(const args of [[],['--confirm','other'],['--confirm','schooltest','--site','elsewhere']])
    await assert.rejects(labOutage(args),/SmartOA-Lab2404/)
})

test('只接受唯一全长容器号、匹配的镜像、版本、运行状态、项目、服务和回环端口',()=>{
  const r='a'.repeat(40)
  const select=(result,idList=id(r))=>webId(args=>args[0]==='ps'?idList:result,{revision:r},web(r))
  assert.equal(select(info(r)),id(r))
  for(const ids of ['',id(r).slice(0,12),id(r)+'\n'+id(r)])assert.throws(()=>select(info(r),ids))
  for(const [key,value] of [[id(r),digest('other')],['true','false'],['healthy','starting'],[web(r),web('other')],
    [ref(r),ref('other')],[' school-schooltest ',' other '],[' web ',' api '],['127.0.0.1','0.0.0.0'],['18080','18081']])
    assert.throws(()=>select(info(r).replace(key,value)))
})

// Use real signed release packages, real checkpoint writes and cancellation. No Docker subprocess or network.
async function lab(t){
  const f=await deliveryFixture('schooltest',t)
  await f.apply('install',f.bundle,f.execute,false)
  const key=generateKeyPairSync('ed25519').publicKey
  f.mock.license=join(f.dir,'license.pub')
  writeFileSync(f.mock.license,key.export({type:'spki',format:'pem'}))
  writeFileSync(join(f.config,'runtime.env'),'CAMPUS_LICENSE_PUBLIC_KEY_FILE='+f.mock.license+'\n')
  const pack=async n=>{
    const bundle=await f.pack(n)
    const {result,...target}=await release(['verify',...f.flags,'--bundle',bundle])
    assert.equal(result,'verified')
    return {...target,bundle,sha256:digest('handoff-'+n)}
  }
  const upgrade=(target,health)=>release(['upgrade',...f.flags,'--root',f.root,'--config',f.config,'--bundle',target.bundle,
    ...f.execute],{run:f.run,health,dispatch:{target,sha256:target.sha256,licenseKey:key}})
  const old=await pack(2),next=await pack(3)
  const installed=await upgrade(old,f.health)
  const proof={deployedAt:installed.at,backup:installed.backup}
  const before=f.state(),stops=[]
  f.okBackup.id='20261202T100000Z-'+'d'.repeat(32)
  const deploy=(args,deps)=>{
    assert.ok(args.includes('--offline')&&args.includes('--apply')&&args.includes('schooltest'))
    if(args[0]==='upgrade'){
      assert.ok(args.includes('/srv/lab-company/3.tar')&&args.includes(next.sha256))
      return upgrade(next,deps.health)
    }
    assert.equal(args[0],'rollback')
    assert.ok(args.includes('--cancel-upgrade'))
    return f.apply('rollback',null,[...f.execute,'--cancel-upgrade'],false)
  }
  const run=args=>{
    const r=f.mock.revision
    if(args[0]==='ps')return id(r)
    if(args[0]==='inspect')return stops.includes(id(r))?id(r)+' false':info(r)
    assert.deepEqual(args,['stop',id(next.revision)])
    stops.push(args[1])
  }
  const health=async url=>{
    assert.equal(url,'http://127.0.0.1:18080')
    if(stops.includes(id(f.mock.revision)))throw Error('unavailable')
    return f.health()
  }
  return {old,next,proof,state:f.state,deploy,health,run,image:target=>web(target.revision),inspectLab:()=>{},
    before,stops,mock:f.mock}
}

test('升级到 3 后模拟 Web 停止、探活失败，撤销升级完整保留版本 2 证据并封存序号 3',async t=>{
  const f=await lab(t)
  const result=await exercise(f)
  assert.ok(result.healthFailure&&result.receiptPreserved&&result.revision===f.old.revision)
  assert.notEqual(result.backup,f.proof.backup)
  assert.deepEqual(f.stops,[id(f.next.revision)])
  assert.deepEqual(f.state(),{...f.before,highest:3})
})

test('新版本镜像不匹配时不发停止命令',async t=>{
  const f=await lab(t)
  await assert.rejects(exercise({...f,image:()=>web(f.old.revision)}),/health/)
  assert.deepEqual(f.stops,[])
  assert.equal(f.state().current,f.before.current)
})

test('探活仍成功时执行回退但拒绝记录为成功故障演练',async t=>{
  const f=await lab(t)
  await assert.rejects(exercise({...f,health:async()=>({revision:f.mock.revision,version:f.old.release})}),/未证实/)
  assert.deepEqual(f.state(),{...f.before,highest:3})
})
