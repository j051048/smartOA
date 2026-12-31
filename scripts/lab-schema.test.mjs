import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {evidence,isolation,parameters,schemaInputs} from './lab-schema.mjs'
import {scripts} from './school-migrate.mjs'

const tag='a'.repeat(40)
const args=image=>['--image',image,'--confirm','schooltest']
const legacy='school-schooltest-backup:'+tag
const rctag='school-rc0123456789ab-backup:'+tag
const bundle=scripts()
const baseline=JSON.parse(readFileSync(new URL('../version-baseline.json',import.meta.url),'utf8'))

test('schema rehearsal accepts only local synthetic school images and explicit confirmation',()=>{
  const previous=process.env.SMARTOA_LAB_RUN
  try{
    delete process.env.SMARTOA_LAB_RUN
    assert.equal(parameters(args(legacy)),legacy)
    for(const invalid of [
      [],['--image',legacy],['--image',legacy,'--confirm','other'],[...args(legacy),'--image',legacy],
      [...args(legacy),'--host','server'],args('example.org/'+legacy),args(legacy+'1'),args(legacy.slice(0,-1)),
      args('school-schooltest-backup:latest'),args(rctag)
    ])assert.throws(()=>parameters(invalid))
    process.env.SMARTOA_LAB_RUN='0123456789ab'
    assert.equal(parameters(args(rctag)),rctag)
    assert.throws(()=>parameters(args(legacy)))
    assert.throws(()=>parameters(args(rctag.replace('89ab','89ac'))))
    process.env.SMARTOA_LAB_RUN='../../prod'
    assert.throws(()=>parameters(args(legacy)))
  }finally{
    if(previous===undefined)delete process.env.SMARTOA_LAB_RUN
    else process.env.SMARTOA_LAB_RUN=previous
  }
})

test('schema worker has no network, persistent volume, project files or inherited DB settings',()=>{
  const id='sha256:'+'a'.repeat(64),dir='/tmp/smartoa-schema-9abC1f',uuid=randomUUID()
  const argv=isolation(id,dir,uuid)
  const value=key=>argv[argv.indexOf(key)+1]
  assert.equal(value('--name'),'smartoa-schema-'+uuid)
  assert.equal(value('--network'),'none')
  assert.equal(value('--pull'),'never')
  assert.equal(value('--cap-drop'),'ALL')
  assert.ok(argv.includes('--rm')&&argv.includes('--read-only'))
  assert.equal(argv.filter(v=>v==='--mount').length,1)
  assert.equal(value('--mount'),'type=bind,src='+dir+',dst=/lab,readonly')
  assert.ok(!argv.some(v=>['-e','--env','--env-file','-p','--publish','-v','--volume','--privileged'].includes(v)))
  assert.deepEqual(argv.flatMap((v,i)=>v==='--tmpfs'?[argv[i+1].split(':')[0]]:[]),['/tmp','/recovery','/backups','/var/lib/mysql'])
  assert.deepEqual(argv.slice(-2),[id,'/lab/scripts/lab-schema-worker.mjs'])
  assert.throws(()=>isolation(legacy,dir,uuid))
  for(const badDir of ['/srv','/tmp/smartoa-schema-abc/..',dir+',rw'])assert.throws(()=>isolation(id,badDir,uuid))
  assert.throws(()=>isolation(id,dir,'schooltest'))
})

test('existing 046 and 047 are pinned along with the complete checksum baseline',()=>{
  const {start,end,migrations}=schemaInputs(bundle,baseline)
  assert.equal(start,46)
  assert.equal(end,baseline.database.version)
  assert.equal(migrations['046_school_points.sql'],bundle[45].sha)
  assert.equal(migrations['047_commercial.sql'],bundle[46].sha)
  for(const index of [0,45,46]){
    const changed=bundle.map((script,i)=>i===index?{...script,sha:'0'.repeat(64)}:script)
    assert.throws(()=>schemaInputs(changed,baseline))
  }
  assert.throws(()=>schemaInputs(bundle.slice(0,46),baseline))
  assert.throws(()=>schemaInputs(bundle.toReversed(),baseline))
})

test('only complete matching recovery evidence is reported and extra fields are discarded',()=>{
  const inputs=schemaInputs(bundle,baseline)
  const proof={result:'schema_recovery_verified',mysql:'8.4.13',from:46,to:inputs.end,migration47:bundle[46].sha,
    interrupted:'running',replayRejected:true,downgradeRejected:true,backup:'0'.repeat(64),restored:'0'.repeat(64),
    after:'a'.repeat(64),grantsAdded:4,oldBusiness:'b'.repeat(64),original:'c'.repeat(64),
    reapplied:0,regranted:0,licenseGrants:0,elapsedMs:12000}
  assert.deepEqual(evidence({...proof,extra:'private'},inputs),proof)
  for(const mismatch of [
    {result:'OK'},{mysql:'8.0.33'},{from:45},{to:46},{migration47:'0'.repeat(64)},{interrupted:'done'},
    {replayRejected:false},{downgradeRejected:false},{restored:proof.after},{after:proof.backup},
    {grantsAdded:0},{oldBusiness:null},{original:'missing'},{reapplied:1},{regranted:1},{licenseGrants:1},{elapsedMs:0}
  ])assert.throws(()=>evidence({...proof,...mismatch},inputs))
})
