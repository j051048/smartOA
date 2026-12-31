// Does not require MySQL, an existing school, production credentials or network access.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createCipheriv,createHash,randomBytes} from 'node:crypto'
import {chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'
import {archive,backupId,checkHealth,lastBackup,mysqlConnection,privateDirectory,school,settings,slot,tick,tlsWarning,waitForBackupDatabase} from './school-backup-plan.mjs'

const start=Date.parse('2027-01-01T18:00:00Z'),day=86400000
const config=settings({})
function directory(t){
  const root=realpathSync(tmpdir())
  const folder=mkdtempSync(join(root,'campus-backup-check-'))
  t.after(()=>{
    assert.equal(dirname(realpathSync(folder)),root)
    rmSync(folder,{recursive:true,force:true})
  })
  return privateDirectory(folder)
}
function fake(folder){
  return async (action,id)=>{
    assert.ok(['verify','backup'].includes(action))
    if(action==='backup')writeFileSync(join(folder,id+'.campus'),Buffer.alloc(64),{flag:'wx'})
    else archive(folder,id)
    return {protectedBytes:64,hash:'a'.repeat(64)}
  }
}
test('calendar boundaries, catch-up and restart use Shanghai hours without a local timezone',async t=>{
  assert.equal(slot(start-1,2),'2027-01-01')
  assert.equal(slot(start,2),'2027-01-02')
  assert.equal(slot(start-2*3600000,0),'2027-01-02')
  assert.deepEqual(config,{hour:2,keep:7})
  for(const v of ['00','-1','3660','3.1','NaN'])assert.throws(()=>settings({CAMPUS_BACKUP_RETENTION_DAYS:v}))
  for(const h of ['-1','24',' 1'])assert.throws(()=>settings({CAMPUS_BACKUP_HOUR:h}))
  const folder=directory(t),run=fake(folder)
  assert.equal(checkHealth(folder,start),false)
  const first=await tick(folder,config,run,start-1)
  assert.equal(await tick(folder,config,run,start-1),undefined)
  const next=await tick(folder,config,run,start)
  assert.notEqual(first.id,next.id)
  assert.equal(checkHealth(folder,start),true)
  assert.equal(checkHealth(folder,start+27*3600000),false)
  assert.equal((await tick(folder,config,run,start+4*day)).slot,'2027-01-06')
})
test('failure marks unhealthy; only verified, scheduled, expired files can be pruned',async t=>{
  const folder=directory(t),run=fake(folder)
  const manual=backupId(start)
  await run('backup',manual)
  const first=await tick(folder,config,run,start)
  const failed=async()=>{throw Error('injected failure')}
  await assert.rejects(tick(folder,config,failed,start+7*day))
  assert.equal(checkHealth(folder,start+7*day),false)
  assert.ok(archive(folder,first.id))
  const result=await tick(folder,config,run,start+7*day)
  assert.equal(checkHealth(folder,start+7*day),true)
  assert.equal(lastBackup(folder,start+7*day).id,result.id)
  assert.equal(result.removed,1)
  assert.ok(!existsSync(join(folder,first.id+'.campus')))
  assert.ok(archive(folder,manual) && archive(folder,result.id))
  assert.equal((await tick(folder,{hour:2,keep:0},run,start+20*day)).removed,0)
  assert.ok(archive(folder,result.id))
})
test('scheduled backup waits for MySQL after a simultaneous restart without weakening TLS',async t=>{
  const ca=join(directory(t),'ca.pem'),delays=[]
  writeFileSync(ca,'test')
  const env={CAMPUS_SCHOOL_CODE:'schooltest',CAMPUS_SCHOOL_DB_HOST:'mysql.school.lan',CAMPUS_SCHOOL_DB_PORT:'3306',
    CAMPUS_SCHOOL_BACKUP_USER:'backup_user',CAMPUS_SCHOOL_BACKUP_PASSWORD:'test-only',CAMPUS_SCHOOL_DB_CA:ca}
  let calls=0
  const run=async(bin,args,options)=>{
    assert.equal(bin,'/usr/bin/mysql')
    assert.ok(args.includes('--ssl-mode=VERIFY_IDENTITY')&&args.includes('--ssl-ca='+ca))
    assert.ok(args.includes('--database=campus_schooltest')&&args.includes('--user=backup_user'))
    assert.deepEqual(args.slice(-2),['--execute','SELECT 1'])
    assert.ok(!args.join(' ').includes('test-only'))
    assert.deepEqual(options.env,{LANG:'C',MYSQL_PWD:'test-only'})
    assert.ok(options.timeout<=5000)
    const code=[2005,2003,2013][calls++]
    if(code)throw {stderr:'ERROR '+code+' (HY000): startup'}
    return {stdout:'1\n'}
  }
  await waitForBackupDatabase(env,run,ms=>delays.push(ms))
  assert.equal(calls,4)
  assert.deepEqual(delays,[1000,2000,4000])
})
test('outage marks backup unhealthy and authentication, TLS or access failures fail immediately',async t=>{
  const folder=directory(t),env={CAMPUS_SCHOOL_CODE:'schooltest',CAMPUS_SCHOOL_DB_HOST:'127.0.0.1',
    CAMPUS_SCHOOL_DB_PORT:'3306',CAMPUS_SCHOOL_BACKUP_USER:'backup_user',CAMPUS_SCHOOL_BACKUP_PASSWORD:'test-only'}
  for(const code of [2003,1045,1044,1049,2026,1142,0]){
    let calls=0
    const delays=[]
    const run=async()=>{
      calls++
      if(!code)return {stdout:'0'}
      throw {stderr:'ERROR '+code+' (HY000): test-only'}
    }
    const check=()=>waitForBackupDatabase(env,run,ms=>delays.push(ms))
    await assert.rejects(tick(folder,config,check,start),{message:'school backup database unavailable'})
    assert.equal(checkHealth(folder,start),false)
    assert.equal(calls,code===2003?5:1)
    assert.deepEqual(delays,code===2003?[1000,2000,4000,8000]:[])
  }
})
test('one-shot Windows scheduler retries failures, respects current slot and checks health without a key',
  {skip:process.platform!=='win32'},async t=>{
  const root=directory(t),code='test_only',folder=join(root,code)
  mkdirSync(folder)
  const entry=fileURLToPath(new URL('./school-backup.mjs',import.meta.url))
  const secret=randomBytes(32).toString('base64')
  const hour=String((new Date().getUTCHours()+14)%24)
  function invoke(command,schoolCode=code){
    const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,CAMPUS_SCHOOL_CODE:schoolCode}
    if(command==='scheduled')Object.assign(env,{CAMPUS_BACKUP_HOUR:hour,CAMPUS_SCHOOL_BACKUP_KEY:secret})
    // The empty tools directory cannot start a database client.
    const r=spawnSync(process.execPath,[entry,command,root,root],{env,encoding:'utf8',windowsHide:true,timeout:12000})
    assert.ok(!(r.stdout+r.stderr).includes(secret))
    return r
  }
  assert.equal(invoke('health').status,1)
  assert.equal(invoke('scheduled').status,1)
  assert.equal(checkHealth(folder),false)
  const first=await tick(folder,{...config,hour:+hour},fake(folder))
  const again=JSON.parse(invoke('scheduled').stdout)
  assert.ok(!again.created && again.id===first.id)
  const health=JSON.parse(invoke('health').stdout)
  assert.ok(health.healthy && health.hash===first.hash && health.id===first.id)
  assert.equal(invoke('health','other').status,1)
  writeFileSync(archive(folder,first.id),Buffer.alloc(50))
  assert.equal(invoke('health').status,1)
})
test('retention refuses unauthenticated files, keeps success, and exposes degraded health',async t=>{
  const folder=directory(t),run=fake(folder)
  const first=await tick(folder,config,run,start)
  const broken=async (action,id)=>action==='backup'?run(action,id):{hash:'b'.repeat(64)}
  const result=await tick(folder,config,broken,start+8*day)
  assert.ok(result.retentionFailed)
  assert.ok(archive(folder,first.id) && archive(folder,result.id))
  assert.ok(!checkHealth(folder,start+8*day))
  assert.equal(await tick(folder,config,run,start+8*day+60000),undefined)
})
test('folder, school and artifact identity fail closed',t=>{
  const folder=directory(t)
  for(const code of ['pilot','office','campus_pilot','../abc','test;'])assert.throws(()=>school(code))
  for(const id of ['../test',backupId()+'/','',undefined])assert.throws(()=>archive(folder,id))
  const id=backupId(),path=join(folder,id+'.campus')
  writeFileSync(path,Buffer.alloc(80))
  linkSync(path,join(folder,'alias'))
  assert.throws(()=>archive(folder,id))
  if(process.platform==='linux'){
    chmodSync(folder,0o755)
    assert.throws(()=>privateDirectory(folder))
    chmodSync(folder,0o700)
  }
})
test('TLS required for network, restore cannot override the loopback endpoint or select root',t=>{
  const env={CAMPUS_SCHOOL_DB_HOST:'mysql-school',CAMPUS_SCHOOL_DB_PORT:'3306',
    CAMPUS_SCHOOL_BACKUP_USER:'backup_user',CAMPUS_SCHOOL_BACKUP_PASSWORD:'test-only'}
  assert.throws(()=>mysqlConnection(env,true,false))
  assert.throws(()=>mysqlConnection({...env,CAMPUS_ALLOW_TEST_DB_TLS:'true'},true,false))
  const args=mysqlConnection({...env,CAMPUS_ALLOW_TEST_DB_TLS:'1'},true,false)
  assert.ok(args.includes('--host=mysql-school') && args.includes('--ssl-mode=REQUIRED'))
  assert.ok(!args.join(' ').includes('test-only'))
  assert.ok(mysqlConnection(env,false,false).includes('--host=127.0.0.1'))
  const ca=join(directory(t),'ca.pem')
  writeFileSync(ca,'test')
  const verified=mysqlConnection({...env,CAMPUS_SCHOOL_DB_CA:ca},true,false)
  assert.ok(verified.includes('--ssl-mode=VERIFY_IDENTITY') && verified.includes('--ssl-ca='+ca))
  const restored=mysqlConnection({...env,CAMPUS_SCHOOL_DB_CA:'invalid'},true,true)
  assert.ok(restored.includes('--host=127.0.0.1') && restored.includes('--port=13396') && restored.includes('--user=campus_app'))
  for(const overrides of [{CAMPUS_SCHOOL_BACKUP_USER:'Root'},{CAMPUS_SCHOOL_DB_PORT:'13396'},{CAMPUS_SCHOOL_DB_PORT:'13416'},
    {CAMPUS_SCHOOL_DB_TLS:'DISABLED'},{CAMPUS_SCHOOL_DB_TLS:'VERIFY_IDENTITY'},
    {CAMPUS_SCHOOL_DB_PORT:'13386',CAMPUS_SCHOOL_CODE:'schooltest'},
    {CAMPUS_SCHOOL_DB_HOST:'host/other'},{CAMPUS_SCHOOL_DB_HOST:'mysql:3306'},{CAMPUS_SCHOOL_DB_CA:'missing'}])
    assert.throws(()=>mysqlConnection({...env,CAMPUS_ALLOW_TEST_DB_TLS:'1',...overrides},true,false))
  const legacy=mysqlConnection({...env,CAMPUS_SCHOOL_DB_CA:ca,CAMPUS_SCHOOL_DB_TLS:'REQUIRED'},true,false)
  assert.ok(legacy.includes('--ssl-mode=VERIFY_IDENTITY') && legacy.includes('--ssl-ca='+ca))
  assert.match(tlsWarning({CAMPUS_SCHOOL_DB_CA:ca,CAMPUS_SCHOOL_DB_TLS:'REQUIRED'}),/deprecated/)
  assert.equal(tlsWarning({CAMPUS_SCHOOL_DB_CA:ca,CAMPUS_SCHOOL_DB_TLS:'VERIFY_IDENTITY'}),'')
  assert.equal(tlsWarning({CAMPUS_SCHOOL_DB_CA:ca}),'')
})
test('CAMPUS01 compatibility and fail-closed authentication without logging secrets',t=>{
  const folder=directory(t),id=backupId(start),plain=Buffer.from("SELECT 'fixture';\n")
  const key=randomBytes(32),nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,nonce).setAAD(Buffer.from('CAMPUS01/mysql8.4/unit_test/'+id))
  const blob=Buffer.concat([Buffer.from('CAMPUS01'),nonce,cipher.update(gzipSync(plain)),cipher.final(),cipher.getAuthTag()])
  const file=join(folder,id+'.campus')
  writeFileSync(file,blob)
  function verify(code='unit_test',secret=key,which=id){
    const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,CAMPUS_SCHOOL_CODE:code,
      CAMPUS_SCHOOL_BACKUP_KEY:secret.toString('base64')}
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('./school-snapshot.mjs',import.meta.url)),
      'verify',folder,which,'unused'],{env,encoding:'utf8',windowsHide:true,timeout:12000})
    assert.ok(!(r.stdout+r.stderr).includes(env.CAMPUS_SCHOOL_BACKUP_KEY))
    assert.ok(!(r.stdout+r.stderr).includes('fixture'))
    return r
  }
  assert.equal(JSON.parse(verify().stdout).hash,createHash('sha256').update(plain).digest('hex'))
  const second=backupId()
  writeFileSync(join(folder,second+'.campus'),blob)
  for(const r of [verify('other'),verify('unit_test',randomBytes(32)),verify('unit_test',key,second)])
    assert.ok(r.status===1 && r.stderr.includes('backup authentication'))
  blob[blob.length-1]^=1
  writeFileSync(file,blob)
  assert.equal(verify().status,1)
})
