#!/usr/bin/env node
// School runs this one-shot client on its own timer. No listener, shell, remote URLs or caller-selected paths.
import {request} from 'node:https'
import {existsSync,lstatSync,statfsSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {school as validateSchool,privateDirectory,save,read as readSmall,checkHealth} from './school-backup-plan.mjs'
import {endpoint,fetchVersions} from './version-check.mjs'
import {read,external,inside,release,trust,guard} from './school-release.mjs'
import {checkDeployment,checkTarget,digest,parseDispatch,validPerformance} from './delivery-format.mjs'
import {deliver} from './school-delivery.mjs'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const hex=/^[a-f0-9]{64}$/
const valid=(pattern,value)=>typeof value==='string'&&pattern.test(value)
const fresh=(value,now)=>typeof value==='string'&&Date.parse(value)>now.getTime()&&new Date(value).toISOString()===value
const shape=(d,keys)=>d&&typeof d==='object'&&isDeepStrictEqual(Object.keys(d).sort(),keys.split(' ').sort())
function local(path){
  guard(typeof path==='string'&&isAbsolute(path),'只允许本机绝对路径')
  return external(path)
}
function privateFile(path,limit=8192){
  const bytes=read(local(path),limit)
  guard(process.platform==='win32'||!(lstatSync(path).mode&0o077),'本机文件权限过宽')
  return bytes
}
function url(origin){
  guard(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&typeof origin==='string'&&
    new URL(origin).origin===origin&&origin.startsWith('https://'),'请配置公司运维入口的 HTTPS 根地址')
  return origin+'/remote/v1/sync'
}
function post(origin,secret,payload){
  return new Promise((resolve,reject)=>{
    const req=request(url(origin),{agent:false,method:'POST',rejectUnauthorized:true,signal:AbortSignal.timeout(12000),
      headers:{authorization:'Bearer '+secret,'content-type':'application/json'}},res=>{
      const chunks=[]
      let n=0
      res.on('error',reject)
      res.on('data',part=>{
        n+=part.length
        if(n>16384)res.destroy(Error('同步响应过大'))
        else chunks.push(part)
      })
      res.on('end',()=>{
        try{
          guard(res.statusCode===200&&/^application\/json(?:;|$)/i.test(res.headers['content-type']??''),'运维入口未确认')
          resolve(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))))
        }catch(e){reject(e)}
      })
    })
    req.once('error',reject)
    req.end(JSON.stringify(payload))
  })
}
function installed(o){
  const root=local(o.root),state=JSON.parse(read(join(root,'state.json')))
  guard(state.school===o.school&&valid(hex,state.current),'部署目录与学校不匹配')
  const manifest=read(join(root,state.current,'manifest.json'),16384)
  guard(digest(manifest)===state.current,'本机版本摘要错误')
  const {school,release,revision,sequence,schema}=JSON.parse(manifest)
  return {state,target:checkTarget({school,release,revision,sequence,schema,id:state.current},o.school)}
}

// A damaged outbox must not turn an arbitrary local JSON object into a monitoring payload.
const finalCodes={success:['applied'],rolled_back:['restored'],failed:['preflight','not_staged'],
  manual:['interrupted','incompatible','upgrade_failed','rollback_failed']}
function checkPending(result,school){
  const success=result?.status==='success'
  guard(shape(result,success?'jobId token status code proof':'jobId token status code')&&
    valid(uuid,result.jobId)&&valid(uuid,result.token)&&typeof result.status==='string'&&
    Object.hasOwn(finalCodes,result.status)&&finalCodes[result.status].includes(result.code),'校方运维回执字段异常')
  if(success){
    const p=result.proof
    guard(valid(uuid,p?.dispatchId)&&valid(hex,p.sha256)&&['files_only','docker'].includes(p.mode),'部署回执异常')
    const target=checkTarget(p.target,school)
    checkDeployment(p,{id:p.dispatchId,mode:p.mode,action:'upgrade',target},p.sha256)
  }
}

// Project just fixed enums and build metadata. No raw health object, paths, backup IDs, staff or exception text.
export async function collectHealth(o,{clock=()=>new Date(),fetchImpl=fetch}={}){
  const result={api:'unknown',database:'unknown',backup:'unknown',ai:'unknown',diskFreePercent:null,release:'',revision:'',schema:0}
  const now=clock().getTime()
  try{
    const disk=statfsSync(local(o.root||o.state),{bigint:true})
    if(disk.blocks>0n)result.diskFreePercent=Number(disk.bavail*100n/disk.blocks)
  }catch{}
  let mismatch=false
  if(o.root)try{
    const {state,target}=installed(o)
    mismatch=!!state.pending
    if(!mismatch)Object.assign(result,{release:target.release,revision:target.revision,schema:target.schema})
  }catch{mismatch=true}
  if(o.site)try{
    const versions=await fetchVersions(o.site,o.site,{timeoutMs:4000,fetchImpl:async(url,options)=>{
      const r=await fetchImpl(url,options)
      if(url===endpoint(o.site,'/api/v1/status')){
        const status=await r.clone().json()
        guard(status.mode==='school'&&status.status==='ok','学校入口异常')
      }
      return r
    }})
    guard(valid(/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-rc\.\d{1,6})?$/,versions.version)&&
      valid(/^[a-f0-9]{40}$/,versions.revision),'版本信息不完整')
    if(result.revision&&(result.revision!==versions.revision||result.release!==versions.version)){
      mismatch=true
      result.schema=0
    }
    Object.assign(result,{api:mismatch?'warn':'ok',release:versions.version,revision:versions.revision})
  }catch{result.api='down'}
  if(o.runtime)try{
    const {at,alerts,performance}=readSmall(local(o.runtime),'runtime-health.json')
    guard(Number.isSafeInteger(at)&&now-at<180000&&at<=now+60000&&Array.isArray(alerts)&&
      alerts.every(code=>valid(/^(?:database|risk|ocr|(?:preview|finance|joint|contract)_(?:slow|failures))$/,code)),'心跳不可用')
    // Only the school's explicit boolean opt-in permits this extension.
    if(o.performance===true && validPerformance(performance)){
      const {requests,serverErrors,meanMs,cpuPercent,memoryPercent}=performance
      result.performance={requests,serverErrors,meanMs,cpuPercent,memoryPercent}
    }
    result.database=alerts.includes('database')?'down':'ok'
    result.ai=alerts.some(a=>a==='risk'||a==='ocr')?'down':alerts.some(a=>a!=='database')?'warn':'ok'
  }catch{result.database=result.ai='warn'}
  if(o.backup)try{
    const dir=join(local(o.backup),o.school)
    result.backup=checkHealth(dir,now)?'ok':readSmall(dir,'.last-run.json')?.failed?'down':'warn'
  }catch{result.backup='warn'}
  if(o.ai)try{
    const gateway=new URL(o.ai)
    guard(gateway.origin+'/gateway/v1/health'===o.ai&&gateway.protocol==='https:','需要公司模型网关健康地址')
    const body=await new Promise((resolve,reject)=>{
      const req=request(gateway,{agent:false,signal:AbortSignal.timeout(4000),rejectUnauthorized:true},res=>{
        let b=''
        res.on('error',reject)
        res.on('data',chunk=>{b+=chunk;if(b.length>1024)res.destroy(Error('健康响应过大'))})
        res.on('end',()=>resolve(res.statusCode===200?b:''))
      })
      req.on('error',reject)
      req.end()
    })
    const g=JSON.parse(body)
    guard(g.status==='ok'&&g.mode==='gateway','公司网关未就绪')
    if(result.ai==='unknown')result.ai='ok'
  }catch{result.ai='down'}
  return result
}

function permission(o,now){
  if(!o.permit||!o.root||!o.public||!o.licensePublic)return null
  try{
    const p=JSON.parse(privateFile(o.permit))
    guard(shape(p,'school dispatchId sha256 targetId mode expiresAt operator handoff bundle'+(p.mode==='docker'?' config':''))&&
      p.school===o.school&&valid(uuid,p.dispatchId)&&valid(hex,p.sha256)&&valid(hex,p.targetId)&&
      valid(/^[a-z][a-z0-9_.-]{2,31}$/,p.operator)&&['files_only','docker'].includes(p.mode)&&
      fresh(p.expiresAt,now)&&Date.parse(p.expiresAt)-now<=86400000,'授权不适用')
    if(existsSync(join(o.state,p.dispatchId+'.used')))return null
    const dirs=[local(o.root),local(p.bundle),...(p.mode==='docker'?[local(p.config)]:[])]
    for(const d of dirs)guard(!inside(d,o.state)&&!inside(o.state,d),'凭据目录必须独立')
    for(const f of [o.public,o.licensePublic,o.permit,o.secretFile,p.handoff])local(f)
    return p
  }catch{return null}
}

async function preflight(o,job,p,deps){
  const d=parseDispatch(read(p.handoff,32768),{school:o.school,sha256:p.sha256,publicKey:trust(o.licensePublic),now:deps.clock()})
  guard(d.action==='upgrade'&&d.id===job.dispatchId&&d.mode===job.mode&&isDeepStrictEqual(d.target,job.target),'交付不一致')
  const flags=['--school',o.school,'--public',o.public,'--root',o.root,...(p.mode==='docker'?['--config',p.config]:['--files-only'])]
  const args=['deploy',...flags,'--license-public',o.licensePublic,'--handoff',p.handoff,'--sha256',p.sha256,'--bundle',p.bundle]
  const plan=await deliver(args,{...deps,now:deps.clock()})
  guard(plan.result==='plan_only'&&plan.action==='upgrade'&&plan.current&&plan.mode===p.mode,'只接受新升级')
  return {args,flags,plan}
}
async function upgrade(o,job,p,{args,flags,plan},deps){
  const apply=['--apply','--confirm',o.school],proofFile=join(o.state,p.dispatchId+'.proof.json')
  try{
    const proof=await deliver([...args,...apply,'--proof',proofFile],{...deps,now:deps.clock()})
    return {status:'success',code:'applied',proof}
  }catch{
    // The old release tool rechecks both signatures, equal migration histories, backup and health.
    // Never run a general rollback after a pointer switch, or against another interrupted upgrade.
    try{
      const {state}=installed(o)
      if(state.current!==plan.current.id||state.pending?.action!=='upgrade'||state.pending.target!==job.target.id||
        state.pending.dispatch!==p.sha256)return {status:'manual',code:'upgrade_failed'}
      if(plan.current.schema!==job.target.schema)return {status:'manual',code:'incompatible'}
      const restored=await release(['rollback',...flags,'--cancel-upgrade',...apply],deps)
      guard(restored.cancel&&restored.target.id===plan.current.id&&installed(o).state.current===plan.current.id,'回退未确认')
      return {status:'rolled_back',code:'restored'}
    }catch{return {status:'manual',code:'rollback_failed'}}
  }
}

export async function remoteOnce(o,{exchange,run,health,clock=()=>new Date(),fetchImpl,expectedPermit}={}){
  validateSchool(o.school)
  url(o.origin)
  const secret=privateFile(o.secretFile,256).toString().trim()
  guard(valid(/^sk_ops_[A-Za-z0-9_-]{43}$/,secret),'运维凭据无效')
  const dir=privateDirectory(local(o.state)),path=join(dir,'sync.lock.sqlite')
  // An OS-managed SQLite lock also releases on a power loss. The outbox is persisted independently.
  const lock=new DatabaseSync(external(path))
  try{
    lock.exec('BEGIN IMMEDIATE')
    const file='sync.json',fp=join(dir,file)
    const state=existsSync(fp)?JSON.parse(read(fp,32768)):{school:o.school,sequence:0}
    guard(state.school===o.school&&Number.isSafeInteger(state.sequence)&&state.sequence>=0,'请核查学校和心跳顺序')
    const store=()=>save(dir,file,state)
    let snapshot=await collectHealth(o,{clock,fetchImpl})
    const view=(status,code)=>({sequence:state.sequence,health:snapshot,status,...(code?{code}:{})})
    async function sync(allowUpgrade,result){
      guard(Number.isSafeInteger(++state.sequence),'序号溢出')
      store()
      const payload={schoolCode:o.school,sequence:state.sequence,observedAt:clock().toISOString(),health:snapshot,allowUpgrade,
        ...(result?{result}:{})}
      const reply=exchange?await exchange(secret,payload):await post(o.origin,secret,payload)
      guard(reply?.ok===true&&['none','accepted','rejected'].includes(reply.ack)&&(!reply.job||allowUpgrade),'运维响应异常')
      return reply
    }
    async function report(){
      const result=state.pending
      checkPending(result,o.school)
      const reply=await sync(false,result)
      if(reply.ack!=='accepted')return view('rejected')
      delete state.pending
      store()
      return view(result.status,result.code)
    }
    if(state.pending)return await report()
    const p=permission(o,clock())
    if(expectedPermit&&!isDeepStrictEqual(p,expectedPermit)){
      await sync(false)
      return view('window_closed')
    }
    const {job}=await sync(!!p)
    if(!job)return view('idle')
    guard(shape(job,'id token dispatchId sha256 mode target expiresAt operator')&&valid(uuid,job.id)&&valid(uuid,job.token),'任务不合法')
    const ref={jobId:job.id,token:job.token}
    state.pending={...ref,status:'manual',code:'interrupted'}
    store()
    const matches=p&&job.sha256===p.sha256&&job.dispatchId===p.dispatchId&&job.operator===p.operator&&
      job.mode===p.mode&&job.target?.id===p.targetId&&fresh(job.expiresAt,clock())
    if(!matches){
      state.pending={...ref,status:'failed',code:'not_staged'}
      return await report()
    }
    const deps={run,health,clock}
    let checked
    try{checked=await preflight(o,job,p,deps)}
    catch{
      state.pending={...ref,status:'failed',code:'preflight'}
      return await report()
    }
    const allowed=()=>fresh(job.expiresAt,clock())&&isDeepStrictEqual(permission(o,clock()),p)
    if(!allowed())return await report()
    const ready=await sync(false,{...ref,status:'started',code:'ready'})
    if(ready.ack!=='accepted')return view('rejected')
    if(!allowed())return await report()
    // Consume the local permission before the first mutation. Recovery only resends the outbox.
    writeFileSync(join(dir,p.dispatchId+'.used'),job.id,{mode:0o600,flag:'wx',flush:true})
    state.pending={...ref,...await upgrade(o,job,p,checked,deps)}
    store()
    snapshot=await collectHealth(o,{clock,fetchImpl})
    return await report()
  }finally{lock.close()}
}

// Optional attended window. Pin the school's exact initial permission across all polls.
// Only a fresh invocation can enter a different window or switch the dispatch.
export async function waitForUpgrade(o,deps={}){
  const clock=deps.clock??(()=>new Date())
  const sleep=deps.sleep??(ms=>new Promise(done=>setTimeout(done,ms)))
  const expectedPermit=permission(o,clock())
  guard(expectedPermit,'请先由校方出具有效的限时升级许可')
  const until=Date.parse(expectedPermit.expiresAt)
  for(;;){
    const out=await remoteOnce(o,{...deps,expectedPermit})
    if(out.status!=='idle')return out
    const remaining=until-clock().getTime()
    if(remaining>0)await sleep(Math.min(15000,remaining))
  }
}

export function remoteOptions(args,credentials=process.env.CREDENTIALS_DIRECTORY){
  const monitor=args.length===1&&args[0]==='--systemd'
  if(monitor){
    // Resolve the unit's actual credential directory. Older unit parsers reject the %d specifier.
    const dir=local(credentials)
    args=['--config',join(dir,'client.json'),'--secret-file',join(dir,'token')]
  }
  guard(args[0]==='--config'&&(args.length===2||args.length===4&&args[2]==='--secret-file'),'参数不符')
  const o=JSON.parse(privateFile(args[1]))
  guard(!monitor||!Object.hasOwn(o,'permit'),'定时监控配置中不能包含升级授权')
  if(args.length===4){
    guard(!Object.hasOwn(o,'secretFile'),'请只选择一个凭据位置')
    o.secretFile=args[3]
  }
  return o
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(args.length===1&&args[0]==='--help')console.log('node scripts/school-remote.mjs [--wait] --config <校方私有配置 JSON 绝对路径> [--secret-file <本机凭据文件绝对路径>] 或 --systemd')
  else try{
    process.umask(0o077)
    const waiting=args[0]==='--wait'
    if(waiting){
      guard(args[1]==='--config','限时等待仅限校方手工授权窗口')
      args.shift()
    }
    const o=remoteOptions(args)
    const out=await (waiting?waitForUpgrade(o):remoteOnce(o))
    console.log(JSON.stringify(out))
    if(!['idle','success'].includes(out.status))process.exitCode=2
  }catch{
    console.error('运维同步未完成，请核对本地授权、学校凭据、交付状态和网络。原有结果将在下一次同步时重报。')
    process.exitCode=1
  }
}
