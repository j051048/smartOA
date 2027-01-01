import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {deliveryFixture,baseline} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'
import {remoteOnce,collectHealth,remoteOptions} from './school-remote.mjs'
import {issueLicense,planGrant} from './school-license.mjs'
import {digest,encode} from './delivery-format.mjs'

const school='test_remotesite',secret='sk_ops_'+'x'.repeat(43)
const put=(file,data)=>writeFileSync(file,JSON.stringify(data),{mode:0o600})
const initial=Date.parse('2027-03-05T03:00:00.000Z')
async function fixture(t,mode='files_only',migrate=false){
  const f=await deliveryFixture(school,t)
  let now=initial
  const clock=()=>new Date(now)
  const opts={school,origin:'https://support.test',secretFile:join(f.dir,'token'),state:join(f.dir,'client'),
    public:f.pub,root:f.root,licensePublic:join(f.dir,'school.pub'),permit:join(f.dir,'permission.json')}
  mkdirSync(opts.state,{mode:0o700})
  writeFileSync(opts.secretFile,secret,{mode:0o600})
  const pair=generateKeyPairSync('ed25519')
  writeFileSync(opts.licensePublic,pair.publicKey.export({type:'spki',format:'pem'}))
  f.mock.license=opts.licensePublic
  writeFileSync(join(f.config,'runtime.env'),'CAMPUS_LICENSE_PUBLIC_KEY_FILE='+opts.licensePublic+'\n')
  const grant=planGrant({schoolCode:school,month:'2027-03',contract:'REHEARSAL',plan:'演练',priceVersion:'P1',
    amount:10,inputPrice:2,outputPrice:1,guide:1,invoice:1,receipt:1,contractPrice:1})
  const v1=(await f.apply('install',f.bundle,f.execute,mode==='files_only')).target
  const bundle=await f.pack(2)
  if(migrate){
    const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json'))),db=JSON.parse(baseline)
    db.database.version++
    db.database.migrations['999_new.sql']=digest('test')
    const json=JSON.stringify(db)
    writeFileSync(join(bundle,'version-baseline.json'),json)
    manifest.schema++
    manifest.files['version-baseline.json']=digest(json)
    const bytes=JSON.stringify(manifest)
    writeFileSync(join(bundle,'manifest.json'),bytes)
    writeFileSync(join(bundle,'manifest.sig'),sign(null,Buffer.from('smartoa.school.release.v1\n'+bytes),readFileSync(f.priv)))
  }
  const {result,...target}=await release(['verify',...f.flags,'--bundle',bundle])
  assert.equal(result,'verified')
  const dispatchId=randomUUID(),handoff=join(f.dir,'dispatch.json'),expiresAt=new Date(now+300000).toISOString()
  const d={format:'campus-dispatch-v1',id:dispatchId,schoolCode:school,schoolName:'隔离学校',month:grant.month,
    contract:grant.contract,serial:grant.serial,license:issueLicense(grant,pair.privateKey),action:'upgrade',mode,target}
  const bytes=encode(d),sha256=digest(bytes),operator='support_alice'
  writeFileSync(handoff,bytes)
  const job={id:randomUUID(),token:randomUUID(),dispatchId,sha256,mode,target,operator,expiresAt}
  const permission={school,dispatchId,sha256,mode,targetId:target.id,operator,expiresAt,bundle,handoff,
    ...(mode==='docker'?{config:f.config}:{})}
  put(opts.permit,permission)
  f.calls.length=0
  const sent=[]
  let serve=body=>({ok:true,job:body.allowUpgrade?job:null,ack:body.result?'accepted':'none'})
  const exchange=(auth,body)=>{
    assert.equal(auth,secret)
    assert.equal(body.sequence,sent.length+1)
    assert.equal(body.schoolCode,school)
    sent.push(body)
    return serve(body)
  }
  const execute=async(reply,options={})=>{
    if(reply)serve=reply
    return remoteOnce(opts,{exchange,clock,run:f.run,health:f.health,...options})
  }
  return {...f,execute,permission,opts,v1,job,sent,clock,advance:()=>{now+=301000}}
}
const ack={ok:true,job:null,ack:'accepted'}
const dispatch=job=>({ok:true,job,ack:'none'})

test('监控仅回传校码和健康枚举，缺少授权时拒绝运维指令，陈旧样本不报健康',async t=>{
  const {execute,permission,opts,v1,sent,clock,job,dir,calls}=await fixture(t)
  opts.site='http://127.0.0.1:18181'
  opts.runtime=dir
  opts.backup=dir
  const heartbeat=join(dir,'runtime-health.json')
  put(heartbeat,{at:initial,alerts:['database','risk'],sensitive:'example'})
  put(opts.permit,{...permission,expiresAt:clock().toISOString()})
  const fetchImpl=async()=>Response.json({mode:'school',service:'campus-office',status:'ok',version:v1.release,revision:v1.revision,extra:'example'})
  const snapshot=await execute(null,{fetchImpl})
  assert.equal(snapshot.status,'idle')
  assert.equal(sent[0].allowUpgrade,false)
  assert.equal(snapshot.health.api,'ok')
  assert.equal(snapshot.health.database,'down')
  assert.equal(snapshot.health.ai,'down')
  assert.equal(snapshot.health.backup,'warn')
  assert.ok(Number.isInteger(snapshot.health.diskFreePercent))
  assert.ok(!JSON.stringify(sent).includes('example'))
  assert.ok(!JSON.stringify(sent).includes(secret))
  const performance={requests:10,serverErrors:1,meanMs:18,cpuPercent:null,memoryPercent:64}
  put(heartbeat,{at:initial,alerts:[],performance,forms:{attempts:8}})
  for(const flag of [false,undefined,1,'true']) assert.equal((await collectHealth({...opts,performance:flag},{clock,fetchImpl})).performance,undefined)
  opts.performance=true
  const telemetry=await collectHealth(opts,{clock,fetchImpl})
  assert.deepEqual(telemetry.performance,performance)
  assert.ok(!Object.hasOwn(telemetry,'forms'))
  put(heartbeat,{at:initial,alerts:[],performance:{...performance,name:'private'}})
  assert.equal((await collectHealth(opts,{clock,fetchImpl})).performance,undefined)
  put(heartbeat,{at:initial-200000,alerts:[],performance})
  assert.equal((await collectHealth(opts,{clock,fetchImpl})).performance,undefined)
  assert.equal((await collectHealth(opts,{clock,fetchImpl})).database,'warn')
  await assert.rejects(execute(()=>dispatch(job),{fetchImpl}),/响应异常/)
  assert.deepEqual(calls,[])
})

test('真实文件切换、回执断线重报与持久序号，重复触发不再执行',async t=>{
  const {execute,state,opts,job,sent,calls}=await fixture(t)
  let drop=true
  const response=body=>{
    if(body.result?.status==='success'&&drop){
      drop=false
      throw Error('network down')
    }
    return body.allowUpgrade?dispatch(job):ack
  }
  await assert.rejects(execute(response),/network down/)
  assert.equal(state().current,job.target.id)
  assert.equal(sent[1].result.status,'started')
  assert.equal(sent[2].result.proof.sha256,job.sha256)
  assert.equal((await execute()).status,'success')
  assert.deepEqual(sent[2].result,sent[3].result)
  assert.equal((await execute()).status,'idle')
  assert.ok(existsSync(join(opts.state,job.dispatchId+'.proof.json')))
  assert.ok(!readFileSync(join(opts.state,'sync.json'),'utf8').includes(job.token))
  assert.ok(sent.slice(1).every(x=>!x.allowUpgrade))
  assert.deepEqual(calls,[])
})

test('运维操作员、学校、交付摘要及发行签名均必须核实，禁止远端提供路径',async t=>{
  const {execute,job,permission,v1,state,calls}=await fixture(t)
  for(const extra of [{operator:'other'},{sha256:'b'.repeat(64)},{target:{...job.target,school:'another'}}]){
    const result=await execute(b=>b.allowUpgrade?dispatch({...job,...extra}):ack)
    assert.equal(result.status,'failed')
  }
  await assert.rejects(execute(()=>dispatch({...job,bundle:permission.bundle})),/任务不合法/)
  writeFileSync(join(permission.bundle,'manifest.sig'),Buffer.alloc(64))
  const rejected=await execute(b=>b.allowUpgrade?dispatch(job):ack)
  assert.equal(rejected.code,'preflight')
  assert.equal(state().current,v1.id)
  assert.deepEqual(calls,[])
})

test('撤权、签发超时与开工确认断线都不切换版本',async t=>{
  const {execute,job,state,v1,advance,sent}=await fixture(t)
  const run=reply=>execute(b=>b.allowUpgrade?dispatch(job):b.result?.status==='started'?reply():ack)
  assert.equal((await run(()=>({...ack,ack:'rejected'}))).status,'rejected')
  assert.equal((await execute()).status,'manual')
  await assert.rejects(run(()=>{throw Error('lost confirmation')}),/lost confirmation/)
  assert.equal((await execute()).code,'interrupted')
  assert.equal(sent.at(-1).allowUpgrade,false)
  assert.equal((await run(()=>{advance();return ack})).status,'manual')
  assert.equal(state().current,v1.id)
})

test('受信镜像命令演练，旧备份先验真，新版本健康失败自动撤销到同结构版本',async t=>{
  const {execute,v1,state,health,calls,sent}=await fixture(t,'docker')
  let probes=0
  const result=await execute(null,{health:async()=>++probes===1?{revision:'bad'}:health()})
  assert.equal(result.status,'rolled_back')
  assert.equal(sent.at(-1).result.code,'restored')
  assert.equal(state().current,v1.id)
  assert.equal(state().pending,undefined)
  assert.equal(probes,2)
  assert.ok(calls.findIndex(s=>s.includes('backup verify'))<calls.findIndex(s=>s.endsWith('migrate apply')))
  assert.equal(calls.filter(s=>s.endsWith('migrate apply')).length,1)
  assert.ok(!calls.some(s=>s.includes(' down ')||s.includes(' volume rm ')))
})

test('数据库结构变化后失败仅上报人工处理，不降库或重复迁移',async t=>{
  const {execute,v1,state,mock,calls}=await fixture(t,'docker',true)
  mock.badHealth=true
  const result=await execute()
  assert.equal(result.status,'manual')
  assert.equal(result.code,'incompatible')
  assert.equal(state().current,v1.id)
  assert.equal(state().pending.action,'upgrade')
  assert.equal((await execute()).status,'idle')
  assert.equal(calls.filter(s=>s.endsWith('migrate apply')).length,1)
  assert.equal(calls.filter(s=>s.includes(' up ')).length,1)
})

test('备份状态探测仅上报状态，不发送摘要、目录与原始内容',async t=>{
  const {opts,dir,clock,v1}=await fixture(t)
  const backup=join(dir,school)
  mkdirSync(backup)
  const run=join(backup,'.last-run.json'),id='20270305T030000Z-'+'e'.repeat(32)
  opts.backup=dir
  put(run,{failed:true,at:initial})
  assert.equal((await collectHealth(opts,{clock})).backup,'down')
  writeFileSync(join(backup,id+'.campus'),'x'.repeat(55))
  put(run,{id,at:initial,hash:'a'.repeat(64),bytes:55})
  const health=await collectHealth(opts,{clock})
  assert.equal(health.backup,'ok')
  assert.equal(health.revision,v1.revision)
  for(const s of [id,dir,'a'.repeat(64)])assert.ok(!JSON.stringify(health).includes(s))
})

test('同一监控目录不并发抢单，本地损坏的待重报文件不会外传',async t=>{
  const {execute,opts,sent,job}=await fixture(t)
  const current=await execute(async body=>{
    assert.ok(body.allowUpgrade)
    await assert.rejects(remoteOnce(opts,{exchange:()=>{throw Error('should not post')}}),/locked/)
    return ack
  })
  assert.equal(current.status,'idle')
  const path=join(opts.state,'sync.json')
  put(path,{school,sequence:1,pending:{jobId:job.id,token:job.token,status:'failed',code:'preflight',private:'local-only'}})
  await assert.rejects(execute(),/回执字段/)
  assert.equal(sent.length,1)
})

test('同结构恢复也须通过健康检查，失败保留人工处理状态和待恢复指针',async t=>{
  const {execute,v1,state,mock,sent}=await fixture(t,'docker')
  mock.badHealth=true
  const result=await execute()
  assert.equal(result.status,'manual')
  assert.equal(result.code,'rollback_failed')
  assert.equal(state().current,v1.id)
  assert.equal(state().pending.cancel,true)
  assert.equal(sent.at(-1).result.proof,undefined)
})

test('定时监控使用 systemd 凭据目录，拒绝混入临时交付许可和重复密钥路径',async t=>{
  const {dir,opts}=await fixture(t)
  const path=join(dir,'client.json')
  const config={school,origin:opts.origin,state:opts.state}
  put(path,config)
  const o=remoteOptions(['--systemd'],dir)
  assert.equal(o.secretFile,opts.secretFile)
  assert.equal((await remoteOnce(o,{exchange:(key,body)=>{
    assert.equal(key,secret)
    assert.equal(body.allowUpgrade,false)
    return {ok:true,job:null,ack:'none'}
  }})).status,'idle')
  put(path,{...config,secretFile:opts.secretFile})
  assert.throws(()=>remoteOptions(['--systemd'],dir),/凭据位置/)
  put(path,{...config,permit:opts.permit})
  assert.throws(()=>remoteOptions(['--systemd'],dir),/定时监控/)
  const unit=ext=>readFileSync(new URL('../deploy/company/smartoa-school-remote.'+ext,import.meta.url),'utf8')
  assert.match(unit('service'),/scripts\/school-remote.mjs --systemd/)
  assert.match(unit('timer'),/OnUnitInactiveSec=60s/)
  assert.match(unit('timer'),/Unit=smartoa-school-remote\.service/)
})
