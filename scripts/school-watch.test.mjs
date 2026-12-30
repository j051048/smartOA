import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,realpathSync,readFileSync,writeFileSync,rmSync,readdirSync} from 'node:fs'
import {createServer} from 'node:http'
import {createCipheriv,createHash,randomBytes} from 'node:crypto'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {gzipSync} from 'node:zlib'
import {replicaHealth,save,tick} from './school-backup-plan.mjs'
import {watch,checkStatus} from './school-watch.mjs'
import {replicate} from './school-replica.mjs'

const start=Date.parse('2027-01-01T18:00:00Z'),minute=60000,hour=60*minute
const normal=JSON.stringify({service:'campus-office',status:'ok',mode:'school'})
const code='schooltest'
function directory(t){
  const base=realpathSync(tmpdir())
  const dir=mkdtempSync(join(base,'campus-watch-'))
  t.after(()=>{
    assert.equal(dirname(realpathSync(dir)),base)
    rmSync(dir,{recursive:true,force:true})
  })
  return dir
}
async function fixture(t){
  const config={outgoing:[],status:200,body:normal,ack:204}
  const secret=randomBytes(20).toString('hex')
  const srv=createServer(async(req,res)=>{
    if(req.url==='/api/v1/status'){
      assert.equal(req.headers.authorization,undefined)
      res.writeHead(config.status).end(config.body)
    }else{
      assert.equal(req.url,'/hook')
      assert.equal(req.method,'POST')
      assert.equal(req.headers.authorization,'Bearer '+secret)
      let text=''
      for await(const part of req)text+=part
      assert.ok(!text.includes(secret))
      config.outgoing.push(JSON.parse(text))
      res.writeHead(config.ack,{Location:'/never-follow'}).end()
    }
  })
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>srv.close())
  const url='http://127.0.0.1:'+srv.address().port
  const env={CAMPUS_SCHOOL_CODE:code,CAMPUS_WATCH_TOKEN:secret,CAMPUS_WATCH_URL:url,
    CAMPUS_WATCH_HOOK:url+'/hook',CAMPUS_WATCH_STATE:directory(t)}
  return {config,env,srv}
}

test('service outage, reminders, recovery and delivery acknowledgment persist across polls',async t=>{
  const {env,config,srv}=await fixture(t)
  assert.deepEqual((await watch(env,start)).alerts,[])
  config.body='{"status":"ok","service":"campus-office","mode":"local"}'
  assert.equal((await watch(env,start)).delivery,'acknowledged')
  assert.deepEqual(config.outgoing[0].alerts,['service_down'])
  config.status=503;config.body='private-school-data'
  await watch(env,start+14*minute)
  assert.equal(config.outgoing.length,1)
  await watch(env,start+15*minute)
  assert.equal(config.outgoing.length,2)
  assert.ok(!JSON.stringify(config.outgoing).includes('private-school-data'))
  config.status=200;config.body=normal
  assert.deepEqual((await watch(env,start+16*minute)).recovered,['service_down'])
  config.status=502;config.ack=302
  assert.equal((await watch(env,start+17*minute)).delivery,'failed')
  config.ack=204;config.status=200
  assert.deepEqual((await watch(env,start+18*minute)).recovered,['service_down','notification_failed'])
  srv.close()
  await once(srv,'close')
  delete env.CAMPUS_WATCH_HOOK
  assert.deepEqual((await watch(env,start+19*minute)).alerts,['service_down'])
})
test('optional delivery report exposes only public health fields and replaces stale alerts',async t=>{
  const {env,config}=await fixture(t)
  const health=directory(t),delivery=directory(t),backup=directory(t)
  env.CAMPUS_HEALTH_DIRECTORY=health
  save(health,'runtime-health.json',{at:start,alerts:['ocr'],details:'private-school-data'})
  assert.deepEqual((await watch(env,start)).alerts,['ocr'])
  assert.deepEqual(readdirSync(env.CAMPUS_WATCH_STATE),[code+'.watch.json'])
  env.CAMPUS_DELIVERY_DIRECTORY=delivery
  env.CAMPUS_BACKUP_ROOT=backup
  mkdirSync(join(backup,code),{mode:0o700})
  save(join(backup,code),'.last-run.json',{at:start,failed:true,hash:'private-hash'})
  config.status=503
  config.body='private-service-data'
  assert.deepEqual((await watch(env,start+minute)).alerts,['backup_failed','ocr','service_down'])
  assert.deepEqual(readdirSync(delivery),[code+'.delivery.json'])
  const report=()=>JSON.parse(readFileSync(join(delivery,code+'.delivery.json'),'utf8'))
  const expected={code,at:start+minute,certificateUntil:0,backupAt:0,freeMiB:-1,alerts:['backup_failed','service_down']}
  assert.deepEqual(report(),expected)
  config.status=200
  config.body=normal
  delete env.CAMPUS_BACKUP_ROOT
  await watch(env,start+2*minute)
  assert.deepEqual(report(),{...expected,at:start+2*minute,alerts:[]})
})
test('heartbeat, queues, file integrity, disk pressure and backups report fixed codes only',async t=>{
  const {env,config}=await fixture(t)
  const dir=directory(t),folder=join(dir,code)
  mkdirSync(folder,{mode:0o700})
  Object.assign(env,{CAMPUS_HEALTH_DIRECTORY:dir,CAMPUS_BACKUP_ROOT:dir,CAMPUS_REPLICA_ROOT:dir,
    CAMPUS_WATCH_DISK:dir,CAMPUS_WATCH_MIN_MIB:String(2**31)})
  const beat=alerts=>save(dir,'runtime-health.json',{at:start,alerts})
  beat(['ocr','finance_slow','joint_failures'])
  save(folder,'.last-run.json',{at:start,failed:true})
  assert.deepEqual((await watch(env,start)).alerts,[
    'backup_failed','disk_low','finance_slow','joint_failures','ocr','replica_unavailable'])
  beat(['database'])
  save(folder,'.last-run.json',{at:start,retentionFailed:true})
  const db=await watch(env,start+minute)
  assert.ok(db.alerts.includes('finance_slow') && db.alerts.includes('backup_retention'))
  assert.deepEqual(db.recovered,['backup_failed','ocr'])
  beat(['private-student-record'])
  assert.ok((await watch(env,start+2*minute)).alerts.includes('heartbeat_stale'))
  assert.ok(!JSON.stringify(config.outgoing).includes('private-student-record'))
  beat([])
  assert.ok((await watch(env,start+27*hour)).alerts.includes('backup_stale'))
  assert.ok((await watch(env,start+27*hour)).alerts.includes('heartbeat_stale'))
  save(dir,'runtime-health.json',{at:start+27*hour,alerts:[]})
  assert.ok((await watch(env,start+27*hour)).recovered.includes('finance_slow'))
})
test('TLS dates and endpoint restrictions',async t=>{
  const r={body:normal,status:200,expiry:start+24*hour}
  assert.deepEqual(checkStatus(r,start,14,true),['certificate_expiring'])
  assert.deepEqual(checkStatus(r,r.expiry,14,true),['certificate_invalid'])
  assert.deepEqual(checkStatus({...r,expiry:start+20*24*hour},start,14,true),[])
  const {env}=await fixture(t)
  for(const url of ['http://untrusted.invalid','https://user@example.invalid','https://example.invalid/?token=secret'])
    await assert.rejects(watch({...env,CAMPUS_WATCH_URL:url},start))
  await assert.rejects(watch({...env,CAMPUS_SCHOOL_CODE:'../example'},start))
  await assert.rejects(watch({...env,CAMPUS_WATCH_STATE:'relative'},start))
})
test('replica authenticates both copies, never overwrites or retains plaintext, stale copies are unhealthy',async t=>{
  const input=directory(t),output=directory(t),source=join(input,code),target=join(output,code)
  mkdirSync(source,{mode:0o700})
  const key=randomBytes(32)
  const env={CAMPUS_SCHOOL_CODE:code,CAMPUS_SCHOOL_BACKUP_KEY:key.toString('base64'),
    CAMPUS_BACKUP_ROOT:input,CAMPUS_REPLICA_ROOT:output}
  const saved=await tick(source,{hour:2,keep:0},async(action,id)=>{
    const plain=Buffer.from('private dummy SQL'),iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv).setAAD(Buffer.from('CAMPUS01/mysql8.4/'+code+'/'+id))
    const blob=Buffer.concat([Buffer.from('CAMPUS01'),iv,cipher.update(gzipSync(plain)),cipher.final(),cipher.getAuthTag()])
    writeFileSync(join(source,id+'.campus'),blob)
    return {hash:createHash('sha256').update(plain).digest('hex'),protectedBytes:blob.length}
  },start)
  await assert.rejects(replicate({...env,CAMPUS_REPLICA_ROOT:input},start))
  await assert.rejects(replicate({...env,CAMPUS_SCHOOL_BACKUP_KEY:randomBytes(32).toString('base64')},start))
  assert.ok(!readdirSync(target).some(x=>x.endsWith('.campus')))
  assert.equal((await replicate(env,start)).created,true)
  assert.equal((await replicate(env,start)).created,false)
  const name=saved.id+'.campus',file=join(target,name)
  assert.deepEqual(readdirSync(target).sort(),['.replica.json',name])
  assert.deepEqual(readFileSync(file),readFileSync(join(source,name)))
  assert.ok(replicaHealth(target,start) && !replicaHealth(target,start+27*hour))
  const damaged=readFileSync(file)
  damaged[damaged.length-1]^=1
  writeFileSync(file,damaged)
  await assert.rejects(replicate(env,start))
  assert.equal(replicaHealth(target,start),false)
  assert.deepEqual(readFileSync(file),damaged)
})
