// Only the source WSL owns these runs. Windows reports alone cannot grant ownership.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {read} from './school-release.mjs'
import {labContext} from './lab-context.mjs'
import {validate} from './release-lab.mjs'

const week=7*24*60*60*1000
const runId=/^[0-9a-f]{12}$/
const reportId=/^[0-9a-f]{12}\.json$/
const json=file=>JSON.parse(read(file,262144))

// An incomplete attempt may still be active or resumable. It never authorizes removal.
export function managedBatch(lab,reports,run,now=Date.now()){
  assert.match(run,runId)
  const work=join(lab,run),dir=join(reports,run)
  assert.equal(realpathSync(work),work)
  const marker=join(work,'retention.owner')
  const stat=lstatSync(marker,{throwIfNoEntry:false})
  if(!stat||lstatSync(join(work,'retired.json'),{throwIfNoEntry:false}))return
  assert.equal(read(marker,128).toString(),'campus-release-lab-v1 '+run+'\n')
  assert.equal(realpathSync(dir),dir)
  const school=labContext(run).school
  const attempts=readdirSync(dir).filter(f=>reportId.test(f))
  const passed=lstatSync(join(dir,'passed.json'),{throwIfNoEntry:false})
  if(!attempts.length)return
  let lastFailure=0
  for(const name of attempts){
    const record=json(join(dir,name))
    assert.ok(record.run===run&&record.school===school)
    if(record.result==='running')return
    const ended=Date.parse(record.ended)
    assert.ok(ended>=Date.parse(record.started)&&ended<=now)
    if(record.result==='failed')lastFailure=Math.max(lastFailure,ended)
    else assert.ok(record.result==='passed'&&passed)
  }
  if(!passed)return lastFailure&&now-lastFailure>=week?{run,overdue:true}:undefined
  const {report,revision}=json(join(dir,'passed.json'))
  assert.ok(attempts.includes(report)&&/^[a-f0-9]{40}$/.test(revision))
  const record=json(join(dir,report))
  assert.ok(record.result==='passed'&&record.step==='SmartOA-Lab2404 park'&&record.dr.revision===revision)
  validate(record)
  // Use the Linux stop receipt, never directory timestamps or a Windows cleanup manifest.
  const parked=Date.parse(read(join(work,'park.ok'),128).toString().trim())
  assert.ok(parked<=now&&parked>=Date.parse(record.started)-1000&&
    Math.abs(parked-Date.parse(record.ended))<=120000&&lastFailure<=parked)
  return {run,parked,source:record.sourceEngine,target:record.targetEngine}
}

function inventory(lab,reports){
  if(!lstatSync(lab,{throwIfNoEntry:false}))return []
  const batches=[]
  for(const entry of readdirSync(lab,{withFileTypes:true})){
    if(!entry.isDirectory()||!runId.test(entry.name))continue
    try{
      const batch=managedBatch(lab,reports,entry.name)
      if(batch)batches.push(batch)
    }catch{console.error('LAB_REVIEW '+entry.name)}
  }
  return batches
}

// Running the existing validator in a fresh process binds all imported modules,
// including the receipt checks, to the exact historical school.
function retire(run,apply){
  const args=['scripts/lab-retire.mjs']
  if(apply)args.push('--apply',labContext(run).school)
  return JSON.parse(execFileSync(process.execPath,args,{
    encoding:'utf8',env:{...process.env,SMARTOA_LAB_RUN:run},stdio:['ignore','pipe','pipe']
  }))
}

export function rotateBatches(batches,current,invoke){
  const result={retired:[],review:[]}
  const latest=batches.find(b=>b.run===current&&!b.overdue)
  if(!latest)return result
  const ready=batches.filter(b=>!b.overdue&&b.source===latest.source&&b.target===latest.target)
    .sort((a,b)=>b.parked-a.parked)
  assert.equal(new Set(ready.map(b=>b.run)).size,ready.length)
  if(ready[0].parked!==latest.parked)return {retired:[],review:[current]}
  const verified=[]
  function inspect(run,apply){
    assert.match(run,runId)
    const value=invoke(run,apply)
    assert.ok(value.applied===apply&&value.school===labContext(run).school&&value.packages===41&&
      value.containers===4&&value.networks===2&&Number.isSafeInteger(value.bytes)&&value.bytes>0)
  }
  for(const {run,parked} of ready){
    try{
      inspect(run,false)
      if(verified.length<3||run===current||parked>=verified[2]){
        verified.push(parked)
        continue
      }
      inspect(run,true)
      result.retired.push(run)
    }catch{
      result.review.push(run)
      if(run===current)break
    }
  }
  return result
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const run=process.env.SMARTOA_LAB_RUN
  assert.ok(process.platform==='linux'&&process.getuid()===0&&process.env.WSL_DISTRO_NAME==='SmartOA-Lab2404')
  assert.match(run,runId)
  assert.ok(process.argv.length===3&&['overdue','rotate'].includes(process.argv[2]))
  const batches=inventory('/opt/smartoa-release',resolve('.local/verification/release-lab'))
  if(process.argv[2]==='overdue'){
    for(const batch of batches)if(batch.overdue)console.log('LAB_OVERDUE '+batch.run)
  }else console.log(JSON.stringify(rotateBatches(batches,run,retire)))
}
