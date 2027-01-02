#!/usr/bin/env node
// The Windows coordinator only exchanges fingerprints, sealed media and redacted proofs.
import assert from 'node:assert/strict'
import {spawn,execFile} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,writeFileSync,realpathSync,renameSync,statfsSync,unlinkSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {parseArgs,promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {labContext} from './lab-context.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const source='SmartOA-Lab2404',target='SmartOA-DR2404'
const usage='node scripts/release-lab.mjs --confirm schooltest [--regional] [--workspace] [--resume 12位批号]'
const nonce=()=>randomBytes(6).toString('hex')
const now=()=>new Date().toISOString()
const options={cwd:root,windowsHide:true,env:{...process.env,WSL_UTF8:'1'}}
const execute=promisify(execFile)

export function parameters(args){
  const {values:v,tokens}=parseArgs({args,tokens:true,options:{confirm:{type:'string'},regional:{type:'boolean'},workspace:{type:'boolean'},resume:{type:'string'}}})
  assert.ok(v.confirm==='schooltest'&&tokens.length===Object.keys(v).length,usage)
  const run=v.resume??nonce()
  return {run,school:labContext(run).school,resume:v.resume!==undefined,regional:!!v.regional,workspace:!!v.workspace}
}

// Keep WSL alive while its peer is working. Releasing stdin also releases the flock on cancellation.
async function hold(distro){
  const proc=spawn('wsl.exe',['-d',distro,'-u','root','--exec','flock','-n','/run/lock/smartoa-release.lock',
    'sh','-c','echo locked && cat >/dev/null'],{...options,stdio:['pipe','pipe','inherit']})
  const closed=new Promise(done=>proc.once('close',done))
  const release=()=>{proc.stdin.end();return closed}
  try{
    await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('WSL lock timeout')),60000)
      proc.once('error',fail)
      proc.once('close',()=>{clearTimeout(timer);fail(Error('WSL unavailable or another run holds '+distro))})
      proc.stdout.setEncoding('utf8')
      proc.stdout.once('data',data=>{clearTimeout(timer);data.trim()==='locked'?ok():fail(Error('Unexpected WSL response'))})
    })
    return {release,alive:()=>proc.exitCode===null&&!proc.killed}
  }catch(e){release();throw e}
}

export function validate(p){
  const {run,school,sourceEngine,targetEngine,cold,warm,schema,start,accept,outage,journey,issuer,dr}=p
  assert.match(run,/^[0-9a-f]{12}$/)
  assert.equal(school,labContext(run).school)
  for(const id of [sourceEngine,targetEngine])assert.match(id,/^[a-f0-9]{64}$/)
  assert.notEqual(sourceEngine,targetEngine)
  assert.ok(cold.cold&&!warm.cold&&cold.regional===p.regional&&warm.regional===p.regional)
  assert.notEqual(cold.version.commit,warm.version.commit)
  assert.equal(warm.version.baseline,cold.version.baseline)
  assert.deepEqual(Object.keys(cold.roles).sort(),['api','backup','migrate','web'])
  for(const item of Object.values(cold.roles))assert.deepEqual(item.flags,['--no-cache','--pull'])
  assert.ok(schema.result==='schema_recovery_verified'&&schema.from<schema.to&&schema.to===cold.version.schema&&
    schema.imageId===cold.roles.backup.image&&schema.replayRejected&&schema.downgradeRejected&&schema.backup===schema.restored)
  const patch=p.patch
  assert.ok(patch.result==='mysql_patch_verified'&&patch.from!==patch.to&&patch.rollback===patch.from&&
    patch.incompatibleRejected===true&&patch.fromSchema===4&&patch.rollbackSchema===4&&
    patch.schema===schema.to&&patch.newWrite!==patch.before&&patch.before===patch.after&&patch.before===patch.restored&&patch.fromImage!==patch.toImage)
  assert.ok(start.accepted&&start.sequence===1&&start.revision===warm.version.commit&&accept.accepted&&accept.sequence===2)
  assert.ok(outage.rejected===3&&outage.restored===2&&outage.healthFailure&&outage.receiptPreserved)
  assert.ok(issuer.schoolCode===school&&issuer.acceptedSequence===2)
  assert.deepEqual(issuer.dispatches.map(d=>[d.sequence,d.state]).sort(),[[1,'accepted'],[2,'accepted'],[3,'cancelled']])
  assert.ok(dr.result==='second_engine_verified'&&dr.temporaryServicesRemoved&&dr.sourceEngine===sourceEngine&&
    dr.targetEngine===targetEngine&&dr.packageSha256===p.packageSha256&&dr.sequence===2&&dr.schema===schema.to)
  for(const value of [start.digest,start.manifest,dr.packageSha256,schema.backup,patch.before,patch.newWrite]){
    assert.match(value,/^[a-f0-9]{64}$/)
  }
  assert.ok(start.bytes>0&&dr.elapsedMs>0&&cold.version.clean&&warm.version.clean&&dr.port===labContext(run).restorePort)
  for(const item of [start,accept,journey,dr]){
    assert.ok(item.school===school&&item.digest===start.digest&&item.manifest===start.manifest&&item.bytes===start.bytes)
  }
  for(const item of [accept,journey,outage,dr])assert.equal(item.revision,cold.version.commit)
  assert.ok(journey.sequence===2&&p.gateway.simulated&&p.gateway.passed)
  return true
}

export async function trackedPatch(){
  // Scan the Windows working tree with native Git, never via WSL's cross-filesystem index.
  const inputs=['apps','services','infra','deploy','scripts','version-baseline.json','.dockerignore','contracts/campus-api.openapi.json']
  const {stdout}=await execute('git',['--no-optional-locks','diff','--no-ext-diff','--no-textconv','--binary','HEAD','--',...inputs],
    {...options,encoding:'buffer',maxBuffer:64*1024*1024})
  return stdout
}

// An interrupted host must not truncate the last readable step report.
export function saveReport(log,record){
  const bytes=JSON.stringify(record,null,2)+'\n'
  const next=log+'.'+nonce()+'.tmp'
  writeFileSync(next,bytes,{flag:'wx',mode:0o600,flush:true})
  try{renameSync(next,log)}
  catch(e){unlinkSync(next);throw e}
}

// WSL distributions can share the kernel's forwarding rules. Let the empty DR
// daemon finish initializing before the source restores its existing bridges.
export async function checkEngines(running,acquire,step,locks){
  const active=new Set(running.replaceAll('\0','').split(/\r?\n/).map(x=>x.trim()))
  if(active.has(source)&&!active.has(target)){
    throw Error('Source WSL is already active. Close idle lab clients and wait for SmartOA-Lab2404 to exit before starting DR. See contracts/linux-release-lab.md.')
  }
  locks.push(await acquire(target))
  const targetEngine=await step('check',target)
  locks.push(await acquire(source))
  const sourceEngine=await step('check',source)
  assert.notEqual(sourceEngine,targetEngine)
  return {sourceEngine,targetEngine}
}

export function spaceWatch(warn=console.warn){
  const alerted=new Set()
  return (volume,bytes)=>{
    if(bytes>=50*2**30){alerted.delete(volume);return}
    if(alerted.has(volume))return
    alerted.add(volume)
    warn('磁盘空间预警 '+volume+' 可用 '+(bytes/2**30).toFixed(2)+' GiB，低于 50 GiB。请检查构建、交付包和灾备空间。')
  }
}

async function runLab(o){
  assert.equal(process.platform,'win32','Run on the Windows host')
  const {run,resume,regional}=o
  const base=join(root,'.local','verification','release-lab',run)
  if(!resume)assert.ok(!existsSync(base))
  mkdirSync(base,{recursive:true})
  assert.equal(realpathSync.native(base).toLowerCase(),resolve(base).toLowerCase())
  const {bavail,bsize}=statfsSync(base)
  const available=bavail*bsize/2**30
  console.log('Host exchange drive free:',available.toFixed(1),'GiB')
  if(existsSync(join(base,'passed.json')))throw Error('Run already passed. Choose a fresh run.')
  const transfer=nonce(),log=join(base,transfer+'.json')
  const record={...o,started:now(),hostFreeBytes:bavail*bsize,result:'running',seconds:{}},locks=[]
  const save=()=>saveReport(log,record)
  const checkSpace=spaceWatch()
  function sampleHost(){
    try{
      const s=statfsSync(base)
      checkSpace('Windows '+base.slice(0,2),s.bavail*s.bsize)
    }catch{console.warn('无法读取本机交换盘剩余容量。')}
  }
  sampleHost()
  const timer=setInterval(sampleHost,30000).unref()
  function labWarnings(distro,stderr){
    for(const line of stderr.split(/\r?\n/)){
      if(/^LAB_LOW_SPACE \d+$/.test(line))checkSpace(distro,Number(line.split(' ')[1]))
      if(/^LAB_OVERDUE [a-f0-9]{12}$/.test(line))console.warn('演练失败已满七天，保留检查点，请人工复核 '+line.slice(-12))
      if(/^LAB_REVIEW [a-f0-9]{12}$/.test(line))console.warn('演练证据不完整，保留批次 '+line.slice(-12))
      if(line==='LAB_RETENTION_UNAVAILABLE')console.warn('本轮无法核对失败批次的保留期。')
    }
  }
  async function invoke(action,distro,...args){
    const {stdout,stderr}=await execute('wsl.exe',['-d',distro,'-u','root','--exec','bash','scripts/lab-run.sh',
      action,'--confirm','schooltest',run,...args],{...options,maxBuffer:1048576,timeout:7200000})
    labWarnings(distro,stderr)
    return stdout.trim()
  }
  const step=async(action,distro=source,...args)=>{
    assert.ok(locks.every(x=>x.alive()),'Lost release lock')
    const since=Date.now(),label=distro+' '+action
    record.step=label
    save()
    console.log(now(),label)
    const output=await invoke(action,distro,...args)
    record.seconds[label]=Math.round((Date.now()-since)/100)/10
    return output
  }
  const json=async(...args)=>JSON.parse(await step(...args))
  try{
    console.log('Run',run,'report',log)
    const {stdout:running}=await execute('wsl.exe',['--list','--running','--quiet'],options)
    Object.assign(record,await checkEngines(running,hold,step,locks))
    if(!resume){
      const patch=o.workspace?await trackedPatch():null
      if(patch?.length){
        const file=join(base,'worktree.patch')
        record.patchSha256=createHash('sha256').update(patch).digest('hex')
        writeFileSync(file,patch,{flag:'wx',mode:0o600})
        try{await step('checkout',source,'workspace',record.patchSha256)}finally{unlinkSync(file)}
      }else await step('checkout')
    }
    for(const key of ['cold','warm'])record[key]=await json(key,source,regional?'regional':'upstream')
    for(const key of ['schema','gateway','patch'])record[key]=await json(key)
    for(const key of ['init','pack1','install','start','pack2','upgrade','accept','pack3','outage']){
      const text=await step(key)
      if(['start','accept','outage'].includes(key))record[key]=JSON.parse(text)
    }
    record.journey=await json('journey')
    record.issuer=await json('issuer')
    const request=await json('prepare',target,transfer)
    assert.equal(request.targetEngine,record.targetEngine)
    const packed=await json('export',source,transfer,'--request',request.requestSha256)
    assert.equal(packed.sourceEngine,record.sourceEngine)
    record.packageSha256=packed.packageSha256
    const restored=await json('restore',target,transfer,'--package',packed.packageSha256)
    record.dr=await json('verify',source,transfer)
    assert.deepEqual(record.dr,{...restored,result:'second_engine_verified'})
    validate(record)
    await step('park')
    record.result='passed'
    record.ended=now()
    save()
    writeFileSync(join(base,'passed.json'),JSON.stringify({report:transfer+'.json',revision:record.dr.revision})+'\n',{flag:'wx',flush:true})
    // Keep DR awake and locked while the maintenance command acquires the same
    // source flock as a manual retirement. A busy or unsafe lab is left intact.
    try{
      assert.ok(locks.length===2&&locks.every(lock=>lock.alive()))
      await locks.pop().release()
      const {retired,review}=JSON.parse(await invoke('retention',source))
      if(retired.length)console.log('已回收旧演练的临时包和停止容器',retired.join(', '))
      if(review.length)console.warn('无法自动回收，请人工复核',review.join(', '))
    }catch{console.warn('本次验收已完成，旧批次清理未完成，请检查发布机保留记录。')}
    console.log('PASS',run,log)
  }catch(e){
    record.result='failed'
    if(e.stderr)console.error(e.stderr.trim().slice(-1000))
    throw Error('STOP '+(record.step??'WSL lock')+' '+(e.code??e.message)+' · '+log)
  }finally{
    clearInterval(timer)
    sampleHost()
    for(const lock of locks)lock.release()
    record.ended??=now()
    save()
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else try{await runLab(parameters(process.argv.slice(2)))}catch(e){console.error(e.message);process.exitCode=1}
}
