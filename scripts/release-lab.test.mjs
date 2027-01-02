import {test} from 'node:test'
import assert from 'node:assert/strict'
import {retireTargets} from './lab-retire.mjs'
import {checkEngines,parameters,saveReport,validate,spaceWatch} from './release-lab.mjs'
import {managedBatch,rotateBatches} from './lab-retention.mjs'
import {mkdtempSync,readFileSync,readdirSync,rmdirSync,unlinkSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {labContext} from './lab-context.mjs'

const id='0abc123456ef',sha='7'.repeat(64),newSha='6'.repeat(64),revision='c'.repeat(40),prior='a'.repeat(40)
const school='rc'+id,sourceEngine='b'.repeat(64),targetEngine='c'.repeat(64)
const args=['--confirm','schooltest']

test('WSL restores the school bridges last and never wakes an idle DR engine under a running source',async()=>{
  const dr='SmartOA-DR2404',lab='SmartOA-Lab2404',calls=[],locks=[]
  const acquire=async d=>{calls.push('hold '+d);return d}
  const probe=async (op,d)=>{calls.push(op+' '+d);return d===dr?targetEngine:sourceEngine}
  await assert.rejects(checkEngines(Buffer.from(lab+'\r\n','utf16le').toString(),acquire,probe,locks),/already active/)
  assert.deepEqual(calls,[])
  assert.deepEqual(await checkEngines('Ubuntu\n',acquire,probe,locks),{sourceEngine,targetEngine})
  assert.deepEqual(calls,['hold '+dr,'check '+dr,'hold '+lab,'check '+lab])
  assert.deepEqual(locks,[dr,lab])
  await assert.rejects(checkEngines(dr+'\r\n'+lab,acquire,async()=>sourceEngine,[]),{code:'ERR_ASSERTION'})
})

function success(){
  const version={baseline:sha,schema:47,clean:true}
  const roles=Object.fromEntries(['api','backup','migrate','web'].map(k=>[k,{image:sha,flags:['--no-cache','--pull']}]))
  const common={school,sequence:2,digest:sha,manifest:sha,bytes:82,revision}
  const dispatches=['accepted','accepted','cancelled'].map((state,i)=>({state,sequence:i+1}))
  return {run:id,school,regional:true,sourceEngine,targetEngine,packageSha256:sha,
    cold:{cold:true,regional:true,roles,version:{...version,commit:revision}},
    warm:{cold:false,regional:true,version:{...version,commit:prior}},
    schema:{result:'schema_recovery_verified',from:46,to:47,imageId:sha,replayRejected:true,downgradeRejected:true,backup:sha,restored:sha},
    patch:{result:'mysql_patch_verified',incompatibleRejected:true,from:'8.4.7',to:'8.4.13',rollback:'8.4.7',fromSchema:4,
      rollbackSchema:4,schema:47,before:sha,after:sha,restored:sha,newWrite:newSha,fromImage:sha,toImage:newSha},
    gateway:{simulated:true,passed:true},issuer:{schoolCode:school,acceptedSequence:2,dispatches},
    start:{...common,accepted:true,sequence:1,revision:prior},accept:{...common,accepted:true},
    outage:{rejected:3,restored:2,healthFailure:true,receiptPreserved:true,revision},journey:common,
    dr:{...common,result:'second_engine_verified',port:18081,elapsedMs:5300,sourceEngine,targetEngine,schema:47,packageSha256:sha,temporaryServicesRemoved:true}}
}

test('release runs use synthetic schools only, with explicit consent and no caller-selected paths or Docker hosts',()=>{
  const run=parameters([...args,'--regional','--workspace'])
  assert.ok(run.workspace&&run.regional&&!run.resume)
  assert.match(run.school,/^rc[a-f0-9]{12}$/)
  assert.equal(parameters([...args,'--resume',id]).school,school)
  for(const attempt of [[],['--confirm','school'],[...args,...args],[...args,'--resume','../schooltest'],[...args,'--dir','/tmp']])
    assert.throws(()=>parameters(attempt))
  const lab=labContext(id)
  assert.equal(lab.site,'/srv/smartoa-runs/'+school+'/'+school)
  assert.equal(lab.port,28080)
  assert.notEqual(lab.company,lab.site)
  assert.throws(()=>labContext(''))
})

test('interrupted lab writes preserve the last complete checkpoint report',t=>{
  const dir=mkdtempSync(join(tmpdir(),'campus-lab-log-'))
  const log=join(dir,'run.json')
  t.after(()=>{unlinkSync(log);rmdirSync(dir)})
  saveReport(log,{step:'cold'})
  assert.throws(()=>saveReport(log,{step:'bad',value:1n}))
  assert.deepEqual(JSON.parse(readFileSync(log)),{step:'cold'})
  saveReport(log,{step:'warm'})
  assert.deepEqual(JSON.parse(readFileSync(log)),{step:'warm'})
  assert.deepEqual(readdirSync(dir),['run.json'])
})

test('retirement can only name temporary release archives for the requested batch',()=>{
  const releases=[1,2,3].map(n=>String(n).repeat(64))
  const paths=retireTargets(id,releases,releases)
  assert.equal(new Set(paths).size,41)
  assert.ok(paths.every(p=>p.startsWith('/srv/smartoa-runs/'+school+'/')&&p.endsWith('.tar')))
  for(const run of ['','schooltest','../etc',id+'1'])assert.throws(()=>retireTargets(run,releases,releases))
  assert.throws(()=>retireTargets(id,[sha,sha,sha],releases))
  assert.throws(()=>retireTargets(id,releases,[sha,'..',sha]))
})

test('low space warns on each drive under 50 GiB and rearms only after recovery',()=>{
  const warnings=[],observe=spaceWatch(w=>warnings.push(w)),limit=50*2**30
  observe('host',limit)
  assert.equal(warnings.length,0)
  observe('host',limit-1)
  observe('host',1)
  observe('DR',0)
  assert.equal(warnings.length,2)
  observe('host',limit)
  observe('host',limit-1)
  assert.equal(warnings.length,3)
})

test('only a marked, parked, complete run can rotate; failures age from the last attempt',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'campus-retention-')))
  const labs=join(root,'lab'),reports=join(root,'reports'),lab=join(labs,id),folder=join(reports,id)
  mkdirSync(lab,{recursive:true})
  mkdirSync(folder,{recursive:true})
  t.after(()=>{
    for(const d of [lab,folder])for(const f of readdirSync(d))unlinkSync(join(d,f))
    for(const d of [lab,folder,labs,reports,root])rmdirSync(d)
  })
  const time=Date.UTC(2027,0,1),week=7*86400000
  const date=n=>new Date(time+n).toISOString()
  const read=delta=>managedBatch(labs,reports,id,time+delta)
  const attempt={school,run:id,started:date(-1),ended:date(0),result:'failed'}
  const report='111111111111.json',log=join(folder,report)
  saveReport(log,attempt)
  assert.equal(read(week),undefined)
  writeFileSync(join(lab,'retention.owner'),'campus-release-lab-v1 '+id+'\n')
  assert.equal(read(week-1),undefined)
  assert.deepEqual(read(week),{run:id,overdue:true})
  const retry=join(folder,'222222222222.json')
  saveReport(retry,{...attempt,ended:date(1)})
  assert.equal(read(week),undefined)
  saveReport(retry,{...attempt,result:'running'})
  assert.equal(read(week*2),undefined)
  unlinkSync(retry)
  saveReport(log,{...success(),...attempt,result:'passed',step:'SmartOA-Lab2404 park'})
  assert.throws(()=>read(0))
  saveReport(join(folder,'passed.json'),{report,revision})
  assert.throws(()=>read(0))
  writeFileSync(join(lab,'park.ok'),date(0))
  assert.deepEqual(read(0),{run:id,parked:time,source:sourceEngine,target:targetEngine})
  saveReport(join(folder,'passed.json'),{report:'../other.json',revision})
  assert.throws(()=>read(0))
  saveReport(join(lab,'retired.json'),{})
  assert.equal(read(0),undefined)
})

test('retirement requires three newer verified batches from the same engines and skips the active batch',()=>{
  const batches=[2,6,3,5,4,1].map(n=>({run:String(n).repeat(12),parked:n,source:sourceEngine,target:targetEngine}))
  batches.push({run:'7'.repeat(12),parked:7,source:sourceEngine,target:'x'},{run:'a'.repeat(12),overdue:true})
  const current='6'.repeat(12),removed=[]
  function mock(run,apply){
    assert.notEqual(run,'7'.repeat(12))
    assert.notEqual(run,'a'.repeat(12))
    if(run==='4'.repeat(12))throw Error('busy')
    if(apply)removed.push(run)
    return {school:'rc'+run,bytes:500,packages:41,containers:4,networks:2,applied:apply}
  }
  assert.deepEqual(rotateBatches(batches,'0'.repeat(12),mock),{retired:[],review:[]})
  assert.deepEqual(rotateBatches(batches,current,mock),{retired:['2'.repeat(12),'1'.repeat(12)],review:['4'.repeat(12)]})
  assert.deepEqual(removed,['2'.repeat(12),'1'.repeat(12)])
  removed.length=0
  batches[0].parked=3
  rotateBatches(batches.slice(0,5),current,mock)
  assert.deepEqual(removed,[])
  assert.deepEqual(rotateBatches(batches,'1'.repeat(12),mock),{retired:[],review:['1'.repeat(12)]})
  assert.deepEqual(rotateBatches(batches,current,()=>{throw Error('bad current receipt')}),{retired:[],review:[current]})
  assert.throws(()=>rotateBatches([...batches,batches[0]],current,mock))
})

test('gate joins build, schema, backup, patch upgrade, issuer, business and independent DR fingerprints',()=>{
  assert.equal(validate(success()),true)
  for(const breakProof of [
    r=>r.cold.roles.web.flags.pop(), r=>r.cold.version.clean=false, r=>r.cold.version.commit=prior,
    r=>r.schema.downgradeRejected=false, r=>r.schema.replayRejected=false, r=>r.schema.backup=newSha,
    r=>r.patch.incompatibleRejected=false, r=>r.patch.newWrite=sha, r=>r.patch.after=newSha, r=>r.patch.rollbackSchema=47,
    r=>r.issuer.dispatches[2].state='accepted',r=>r.outage.healthFailure=false,r=>r.outage.receiptPreserved=false,
    r=>r.accept.digest=newSha,r=>r.journey.bytes=0,r=>r.gateway.passed=false,r=>r.dr.manifest=newSha,
    r=>{r.targetEngine=r.dr.targetEngine=sourceEngine},r=>r.dr.temporaryServicesRemoved=false,
    r=>r.dr.revision=prior,r=>r.dr.packageSha256=newSha,r=>r.dr.schema=46,r=>r.dr.port=28080
  ]){
    const proof=success()
    breakProof(proof)
    assert.throws(()=>validate(proof),String(breakProof))
  }
})
