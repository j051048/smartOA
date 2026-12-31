#!/usr/bin/env node
// The Windows coordinator only exchanges fingerprints, sealed media and redacted proofs.
import assert from 'node:assert/strict'
import {spawn,execFile} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,writeFileSync,realpathSync,unlinkSync} from 'node:fs'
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
  const release=()=>proc.stdin.end()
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

async function runLab(o){
  assert.equal(process.platform,'win32','Run on the Windows host')
  const {run,resume,regional}=o
  const base=join(root,'.local','verification','release-lab',run)
  if(!resume)assert.ok(!existsSync(base))
  mkdirSync(base,{recursive:true})
  assert.equal(realpathSync.native(base).toLowerCase(),resolve(base).toLowerCase())
  if(existsSync(join(base,'passed.json')))throw Error('Run already passed. Choose a fresh run.')
  const transfer=nonce(),log=join(base,transfer+'.json')
  const record={...o,started:now(),result:'running',seconds:{}},locks=[]
  const save=()=>writeFileSync(log,JSON.stringify(record,null,2)+'\n')
  const step=async(action,distro=source,...args)=>{
    assert.ok(locks.every(x=>x.alive()),'Lost release lock')
    const since=Date.now(),label=distro+' '+action
    record.step=label
    save()
    console.log(now(),label)
    const {stdout}=await execute('wsl.exe',['-d',distro,'-u','root','--exec','bash','scripts/lab-run.sh',
      action,'--confirm','schooltest',run,...args],{...options,maxBuffer:1048576,timeout:7200000})
    record.seconds[label]=Math.round((Date.now()-since)/100)/10
    return stdout.trim()
  }
  const json=async(...args)=>JSON.parse(await step(...args))
  try{
    console.log('Run',run,'report',log)
    locks.push(await hold(source))
    locks.push(await hold(target))
    record.sourceEngine=await step('check')
    record.targetEngine=await step('check',target)
    assert.notEqual(record.sourceEngine,record.targetEngine)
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
    writeFileSync(join(base,'passed.json'),JSON.stringify({report:transfer+'.json',revision:record.dr.revision})+'\n',{flag:'wx'})
    console.log('PASS',run,log)
  }catch(e){
    record.result='failed'
    if(e.stderr)console.error(e.stderr.trim().slice(-1000))
    throw Error('STOP '+(record.step??'WSL lock')+' '+(e.code??e.message)+' · '+log)
  }finally{
    for(const lock of locks)lock.release()
    record.ended=now()
    save()
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else try{await runLab(parameters(process.argv.slice(2)))}catch(e){console.error(e.message);process.exitCode=1}
}
