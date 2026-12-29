// Internal stream helper. Invoke via school-backup.ps1, which verifies the local MySQL binaries,
// protects backup paths and holds a deny-write file handle through verification and recovery.
import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createReadStream, createWriteStream, openSync, readSync, closeSync, statSync, renameSync, appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {Transform, Writable} from 'node:stream'
import {createGzip,createGunzip} from 'node:zlib'
import assert from 'node:assert/strict'

const {env}=process
const [action,folder,id,bin]=process.argv.slice(2)
const code=env.CAMPUS_SCHOOL_CODE
const magic=Buffer.from('CAMPUS01')
const size=magic.length+12
const digest=()=>createHash('sha256')
const name='campus_'+code
const file=join(folder,id+'.campus')
const restoring=action==='recover'
const port=restoring?'13396':env.CAMPUS_SCHOOL_DB_PORT
const user=restoring?'campus_app':env.CAMPUS_SCHOOL_BACKUP_USER
const secret=restoring?env.CAMPUS_RECOVERY_PASSWORD:env.CAMPUS_SCHOOL_BACKUP_PASSWORD
const key=Buffer.from(env.CAMPUS_SCHOOL_BACKUP_KEY??'','base64')
const aad=Buffer.from('CAMPUS01/mysql8.4/'+code+'/'+id)
let phase='configuration'

function client(mode,sql){
  assert.match(user,/^[a-zA-Z][a-zA-Z0-9_]{2,31}$/)
  assert.ok(secret && user.toLowerCase()!=='root')
  assert.match(port,/^[1-9][0-9]{0,4}$/)
  assert.ok(+port<=65535 && (restoring || !['13306','13316','13326','13336','13346','13356','13366','13376','13396'].includes(port)))
  if(port==='13386')assert.equal(code,'schooltest')
  const args=['--no-defaults','--no-login-paths','--host=127.0.0.1','--protocol=TCP','--port='+port,
    '--user='+user,'--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--max-allowed-packet=64M']
  if(mode==='dump') args.push('--single-transaction','--quick','--no-tablespaces','--skip-lock-tables','--skip-add-locks',
    '--hex-blob','--skip-comments','--skip-column-statistics','--order-by-primary','--set-gtid-purged=OFF',name)
  else {
    args.push('--batch','--binary-mode','--skip-column-names','--local-infile=0','--connect-timeout=5','--database='+name)
    if(mode==='read'){assert.match(sql,/^SELECT /); args.push('--execute',sql)}
    else assert.ok(mode==='import' && restoring && port==='13396')
  }
  const child=spawn(join(bin,mode==='dump'?'mysqldump.exe':'mysql.exe'),args,{
    windowsHide:true,stdio:[mode==='import'?'pipe':'ignore','pipe','ignore'],timeout:900000,
    env:{SystemRoot:env.SystemRoot,WINDIR:env.WINDIR,MYSQL_PWD:secret,MYSQL_TEST_LOGIN_FILE:join(folder,'no-login-file')}
  })
  return {child,done:once(child,'close')}
}
async function read(sql){
  const {child,done}=client('read',sql)
  let output=''
  for await(const part of child.stdout)output+=part
  assert.equal((await done)[0],0)
  return output.trim()
}
async function check(empty=false){
  const info=await read('SELECT DATABASE(),@@port,@@version,(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE())')
  const [db,dbPort,version,objects]=info.split('\t')
  assert.equal(db,name);assert.equal(dbPort,port);assert.match(version,/^8\.4\./)
  if(empty){assert.equal(objects,'0');return}
  const counts=await read("SELECT (SELECT COUNT(*) FROM campus_school),"+
    "(SELECT COUNT(*) FROM campus_school WHERE id=1 AND code='"+code+"'),"+
    "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND engine<>'InnoDB'),"+
    "(SELECT COUNT(*) FROM campus_upload WHERE file_size<>OCTET_LENGTH(payload) OR content_sha256<>UNHEX(SHA2(payload,256))),"+
    "(SELECT COUNT(*) FROM campus_attachment a LEFT JOIN campus_upload u USING(school_id,object_key) WHERE u.id IS NULL OR a.content_sha256<>u.content_sha256),"+
    "(SELECT COUNT(*) FROM campus_upload),(SELECT COALESCE(SUM(file_size),0) FROM campus_upload),"+
    "(SELECT COUNT(*) FROM campus_attachment),(SELECT COUNT(*) FROM campus_archive),(SELECT COUNT(*) FROM campus_budget_journal),"+
    "(SELECT COUNT(*) FROM campus_purchase_current),(SELECT COUNT(*) FROM campus_agent_run),"+
    "(SELECT COUNT(*) FROM campus_school_modules)")
  const [schools,match,nonTransactional,broken,missing,uploads,bytes,attachments,archives,ledger,purchases,agents,modules]=counts.split('\t').map(Number)
  assert.ok(+objects>=98 && schools===1 && match===1 && nonTransactional===0 && broken===0 && missing===0)
  const original=restoring && code==='schooltest' && uploads===1
    ? await read('SELECT LOWER(HEX(content_sha256)) FROM campus_upload LIMIT 1'):undefined
  return {objects:+objects,uploads,bytes,attachments,archives,ledger,purchases,agents,modules,original}
}

// Preserve the original view SQL and security mode, while allowing a fresh server to own views.
// Only mysqldump's view metadata line is normalized. Data and hex-encoded BLOBs stay byte-exact.
async function* portableViews(source){
  let tail=''
  for await(const bytes of source){
    const text=tail+bytes.toString('latin1')
    const n=text.lastIndexOf('\n')+1
    tail=text.slice(n)
    if(n)yield Buffer.from(text.slice(0,n).replace(/^\/\*!50013 DEFINER=.*? SQL SECURITY (DEFINER|INVOKER) \*\/\r?$/gm,
      '/*!50013 DEFINER=CURRENT_USER SQL SECURITY $1 */'),'latin1')
    // Large BLOB INSERT lines contain only escaped payload, so keep the metadata look-ahead bounded.
    if(tail.length>4096){yield Buffer.from(tail,'latin1');tail=''}
  }
  if(tail)yield Buffer.from(tail,'latin1')
}
const sink=()=>new Writable({write(_data,_enc,next){next()}})
const tap=hash=>new Transform({transform(bytes,_enc,next){hash.update(bytes);next(null,bytes)}})
async function dump(save){
  const hash=digest()
  const header=Buffer.concat([magic,randomBytes(12)])
  const cipher=createCipheriv('aes-256-gcm',key,header.subarray(magic.length)).setAAD(aad)
  const partial=file+'.partial'
  const {child,done}=client('dump')
  const dest=save?createWriteStream(partial,{flags:'wx',flush:true}):sink()
  if(save)dest.write(header)
  try{
    const steps=save?[createGzip(),cipher]:[]
    await pipeline(child.stdout,portableViews,tap(hash),...steps,dest)
    assert.equal((await done)[0],0)
    if(save)appendFileSync(partial,cipher.getAuthTag(),{flush:true})
    return hash.digest('hex')
  }finally{if(child.exitCode===null)child.kill()}
}

async function openBackup(path,load=false){
  const total=statSync(path).size
  assert.ok(total>size+16)
  const header=Buffer.alloc(size),tag=Buffer.alloc(16)
  const fd=openSync(path,'r')
  try{
    assert.equal(readSync(fd,header,0,size,0),size)
    assert.equal(readSync(fd,tag,0,16,total-16),16)
  }finally{closeSync(fd)}
  assert.ok(header.subarray(0,magic.length).equals(magic))
  const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(magic.length)).setAAD(aad).setAuthTag(tag)
  const hash=digest()
  const db=load?client('import'):null
  if(db)db.child.stdout.resume()
  try{
    await pipeline(createReadStream(path,{start:size,end:total-17}),decipher,createGunzip(),tap(hash),db?.child.stdin??sink())
    if(db)assert.equal((await db.done)[0],0)
    return hash.digest('hex')
  }finally{if(db && db.child.exitCode===null)db.child.kill()}
}
async function main(){
  assert.match(code,/^[a-z][a-z0-9_]{2,31}$/)
  assert.ok(!['office','pilot','campus_pilot'].includes(code))
  assert.match(id,/^\d{8}T\d{6}Z-[a-f0-9]{32}$/)
  assert.ok(key.length===32 && key.toString('base64')===env.CAMPUS_SCHOOL_BACKUP_KEY)
  if(action==='backup'){
    phase='school and original checks'
    const counts=await check()
    phase='database export'
    const hash=await dump(true)
    phase='encrypted read-back'
    assert.equal(await openBackup(file+'.partial'),hash)
    renameSync(file+'.partial',file)
    return {hash,counts}
  }
  // Complete a separate authentication pass before creating the import process.
  phase='backup authentication'
  const hash=await openBackup(file)
  if(action==='verify')return {hash}
  assert.ok(restoring)
  phase='empty recovery database'
  await check(true)
  phase='database import'
  assert.equal(await openBackup(file,true),hash)
  phase='recovered originals and SQL comparison'
  const counts=await check()
  assert.equal(await dump(false),hash)
  return {hash,counts}
}
try{
  const result=await main()
  console.log(JSON.stringify({code,id,...result,protectedBytes:statSync(file).size}))
}catch{
  console.error('School snapshot failed during '+phase+'.')
  process.exitCode=1
}finally{key.fill(0)}
