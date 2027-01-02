import {test} from 'node:test'
import assert from 'node:assert/strict'
import {retireTargets} from './lab-retire.mjs'
import {checkEngines,parameters,saveReport,validate} from './release-lab.mjs'
import {mkdtempSync,readFileSync,readdirSync,rmdirSync,unlinkSync} from 'node:fs'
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
