// Shared by Linux and Windows school backups. All times in persisted state are UTC.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {isAbsolute,join} from 'node:path'
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs'

const HOUR=3600000
const DAY=24*HOUR
const idPattern=/^\d{8}T\d{6}Z-[a-f0-9]{32}$/
const stateFile='.last-run.json'

export function backupId(time=Date.now()){
  return new Date(time).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')+'-'+randomUUID().replaceAll('-','')
}
export function school(code){
  assert.match(code,/^[a-z][a-z0-9_]{2,31}$/)
  assert.ok(!['office','pilot','campus_pilot'].includes(code))
  return code
}
export function tlsWarning(env){
  return env.CAMPUS_SCHOOL_DB_CA && env.CAMPUS_SCHOOL_DB_TLS==='REQUIRED'
    ?'CAMPUS_SCHOOL_DB_TLS=REQUIRED with CAMPUS_SCHOOL_DB_CA is deprecated; using VERIFY_IDENTITY' : ''
}
export function mysqlConnection(env,linux,restoring){
  const host=linux && !restoring?env.CAMPUS_SCHOOL_DB_HOST:'127.0.0.1'
  const port=restoring?'13396':env.CAMPUS_SCHOOL_DB_PORT
  const user=restoring?'campus_app':env.CAMPUS_SCHOOL_BACKUP_USER
  const ca=restoring?undefined:env.CAMPUS_SCHOOL_DB_CA
  const tls=ca?'VERIFY_IDENTITY':'REQUIRED'
  if(host!=='127.0.0.1' && !ca)assert.equal(env.CAMPUS_ALLOW_TEST_DB_TLS,'1')
  if(!restoring && env.CAMPUS_SCHOOL_DB_TLS!==undefined)
    assert.ok(env.CAMPUS_SCHOOL_DB_TLS===tls || (ca && env.CAMPUS_SCHOOL_DB_TLS==='REQUIRED'))
  assert.match(user,/^[a-zA-Z][a-zA-Z0-9_]{2,31}$/)
  assert.notEqual(user.toLowerCase(),'root')
  assert.match(port,/^[1-9][0-9]{0,4}$/)
  assert.ok(+port<=65535 && (restoring || !['13306','13316','13326','13336','13346','13356','13366','13376','13396','13406','13416'].includes(port)))
  if(port==='13386')assert.ok(env.CAMPUS_SCHOOL_CODE==='schooltest' && host==='127.0.0.1')
  assert.ok(host && host.length<=253 && host.split('.').every(part=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part)))
  if(ca)assert.ok(isAbsolute(ca) && statSync(ca).isFile())
  return ['--no-defaults','--no-login-paths','--host='+host,'--protocol=TCP','--port='+port,
    '--user='+user,'--ssl-mode='+tls,...(ca?['--ssl-ca='+ca]:[]),
    '--default-character-set=utf8mb4','--max-allowed-packet=64M']
}
// Docker can restart the timer and MySQL together. Probe the real database using
// the same read-only account and TLS policy, before any snapshot work starts.
export async function waitForBackupDatabase(env,run,delay){
  const password=env.CAMPUS_SCHOOL_BACKUP_PASSWORD
  assert.ok(password)
  const args=[...mysqlConnection(env,true,false),'--connect-timeout=3','--batch','--skip-column-names',
    '--local-infile=0','--database=campus_'+school(env.CAMPUS_SCHOOL_CODE),'--execute','SELECT 1']
  const options={env:{LANG:'C',MYSQL_PWD:password},timeout:5000,maxBuffer:4096}
  const backoff=[1000,2000,4000,8000]
  for(let attempt=0;;attempt++){
    try{
      const {stdout}=await run('/usr/bin/mysql',args,options)
      assert.equal(stdout.trim(),'1')
      return
    }catch(error){
      // Retry connection refusal, DNS startup and interrupted handshakes only.
      // Authentication, TLS, privileges and database selection fail immediately.
      if(attempt===backoff.length || !/^ERROR (?:2003|2005|2013) \(/.test(error.stderr))
        throw Error('school backup database unavailable')
      await delay(backoff[attempt])
    }
  }
}
export function archive(folder,id){
  assert.match(id,idPattern)
  const path=join(folder,id+'.campus')
  const f=lstatSync(path)
  assert.ok(f.isFile() && f.nlink===1 && f.size>36)
  return path
}
export function privateDirectory(folder,create=false){
  if(create && !existsSync(folder))mkdirSync(folder,{mode:0o700})
  const f=lstatSync(folder)
  assert.ok(f.isDirectory())
  if(process.platform==='linux')assert.ok(f.uid===process.getuid() && !(f.mode & 0o077))
  return folder
}
export function settings(env){
  const hour=env.CAMPUS_BACKUP_HOUR??'2', keep=env.CAMPUS_BACKUP_RETENTION_DAYS??'7'
  assert.match(hour,/^(?:[01]?\d|2[0-3])$/)
  assert.match(keep,/^(?:0|[1-9]\d{0,3})$/)
  assert.ok(+keep<=3650)
  return {hour:+hour,keep:+keep}
}
// The date of the most recent scheduled run. A fresh deployment immediately takes a baseline.
export function slot(time,hour){return new Date(time+(8-hour)*HOUR).toISOString().slice(0,10)}

export function save(folder,file,data){
  const dest=join(folder,file)
  const tmp=dest+'.'+randomUUID()+'.partial'
  writeFileSync(tmp,JSON.stringify(data)+'\n',{mode:0o600,flag:'wx',flush:true})
  renameSync(tmp,dest)
}
export function read(folder,file){
  const path=join(folder,file)
  if(!existsSync(path))return
  const f=lstatSync(path)
  assert.ok(f.isFile() && f.nlink===1 && f.size<=2048)
  return JSON.parse(readFileSync(path,'utf8'))
}
function valid(folder,record,now){
  return record && !record.failed && Number.isSafeInteger(record.at) && record.at<=now &&
    now-record.at<27*HOUR && /^[a-f0-9]{64}$/.test(record.hash) &&
    lstatSync(archive(folder,record.id)).size===record.bytes
}
export function healthy(folder,now=Date.now()){
  try{return !!valid(folder,read(folder,stateFile),now)}
  catch{return false}
}

async function prune(folder,record,now,keep,verify){
  // Never delete a manual backup. Only the scheduler gives a file an ownership marker.
  if(!keep)return 0
  let removed=0
  for(const file of readdirSync(folder)){
    const id=file.slice(0,-5)
    if(!file.endsWith('.auto') || !idPattern.test(id) || id===record.id)continue
    const owned=read(folder,file)
    if(owned?.id!==id || !Number.isSafeInteger(owned.at) || now-owned.at<keep*DAY)continue
    const path=archive(folder,id)
    const before=lstatSync(path)
    assert.equal(before.size,owned.bytes)
    // Lost/rotated keys or corrupt archives require operator attention, never silent deletion.
    const checked=await verify(id)
    assert.equal(checked.hash,owned.hash)
    const after=lstatSync(path)
    assert.ok(before.ino===after.ino && before.mtimeMs===after.mtimeMs && before.size===after.size)
    unlinkSync(path)
    unlinkSync(join(folder,file))
    removed++
  }
  return removed
}

export async function tick(folder,config,run,now=Date.now()){
  const due=slot(now,config.hour)
  let previous
  try{previous=read(folder,stateFile)}catch{/* a new verified backup replaces untrusted state */}
  const usable=healthy(folder,now)
  if(usable && previous?.slot===due)return
  try{
    const id=backupId(now)
    const result=await run('backup',id)
    const bytes=lstatSync(archive(folder,id)).size
    assert.equal(bytes,result.protectedBytes)
    assert.match(result.hash,/^[a-f0-9]{64}$/)
    const record={at:now,slot:due,id,bytes,hash:result.hash}
    save(folder,id+'.auto',record)
    // Keep the new snapshot even if retention fails. Retry pruning only after the next backup.
    save(folder,stateFile,record)
    try{
      return {...record,removed:await prune(folder,record,now,config.keep,id=>run('verify',id))}
    }catch{
      save(folder,stateFile,{...record,retentionFailed:true})
      return {...record,retentionFailed:true}
    }
  }catch(error){
    save(folder,stateFile,{at:now,failed:true})
    throw error
  }
}

export function lastBackup(folder,now=Date.now()){
  const record=read(folder,stateFile)
  assert.ok(valid(folder,record,now) && !record.retentionFailed)
  return {id:record.id,hash:record.hash,protectedBytes:record.bytes,at:record.at}
}
export function checkHealth(folder,now=Date.now()){
  try{lastBackup(folder,now);return true}catch{return false}
}
export function replicaHealth(folder,now=Date.now()){
  try{return !!valid(folder,read(folder,'.replica.json'),now)}catch{return false}
}
