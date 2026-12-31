// Internal stream helper. Use school-backup.ps1 (Windows) or school-backup.mjs (Linux).
// The wrappers exclusively control the destination and protect the recovery input.
import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createReadStream, createWriteStream, openSync, readSync, closeSync, statSync, renameSync, appendFileSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {mysqlConnection,school} from './school-backup-plan.mjs'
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
const linux=process.platform==='linux'
const secret=restoring?env.CAMPUS_RECOVERY_PASSWORD:env.CAMPUS_SCHOOL_BACKUP_PASSWORD
const key=Buffer.from(env.CAMPUS_SCHOOL_BACKUP_KEY??'','base64')
const aad=Buffer.from('CAMPUS01/mysql8.4/'+code+'/'+id)
let phase='configuration'

function client(mode,sql){
  assert.ok(secret)
  const args=mysqlConnection(env,linux,restoring)
  if(mode==='dump') args.push('--single-transaction','--quick','--no-tablespaces','--skip-lock-tables','--skip-add-locks',
    '--hex-blob','--skip-comments','--skip-column-statistics','--order-by-primary','--set-gtid-purged=OFF',name)
  else {
    args.push('--batch','--binary-mode','--skip-column-names','--local-infile=0','--connect-timeout=5','--database='+name)
    if(mode==='read'){assert.match(sql,/^SELECT /); args.push('--execute',sql)}
    else assert.ok(mode==='import' && restoring && port==='13396')
  }
  const tool=(mode==='dump'?'mysqldump':'mysql')+(linux?'':'.exe')
  const child=spawn(join(linux?'/usr/bin':bin,tool),args,{
    windowsHide:true,stdio:[mode==='import'?'pipe':'ignore','pipe','ignore'],timeout:900000,
    env:{SystemRoot:env.SystemRoot,WINDIR:env.WINDIR,MYSQL_PWD:secret,MYSQL_TEST_LOGIN_FILE:join(folder,'no-login-file')}
  })
  return {child,done:once(child,'close').catch(()=>[-1])}
}
async function read(sql){
  const {child,done}=client('read',sql)
  let output=''
  for await(const part of child.stdout)output+=part
  assert.equal((await done)[0],0)
  return output.trim()
}
// Compare both sides of the dump with the migrator's advisory lock and monotone journal.
// Windows installations created without the migrator legitimately have no journal.
async function migrationVersion(){
  const info=await read("SELECT IS_FREE_LOCK('school-migrate:"+name+"'),"+
    "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='campus_schema_history')")
  const [idle,tracked]=info.split('\t')
  assert.equal(idle,'1')
  if(tracked==='0')return null
  assert.equal(tracked,'1')
  const history=await read("SELECT COUNT(*),MIN(version_no),MAX(version_no),"+
    "SUM(state IN ('baseline','applied') AND finished_at IS NOT NULL) FROM campus_schema_history")
  const [count,first,last,complete]=history.split('\t').map(Number)
  assert.ok(count>=32 && first===1 && last===count && complete===count)
  return last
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
  // Preserve the ability to recover a pre-upgrade snapshot. A current school rehearsal also
  // requires the current approval and financial routing tables before starting the recovered API.
  const deliverySchema=await read("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND "+
    "((table_type='BASE TABLE' AND table_name IN ('campus_finance_handover','campus_maintenance_run','campus_flow_rule','campus_flow_snapshot')) "+
    "OR (table_type='VIEW' AND table_name IN ('campus_finance_responsibility','campus_flow_assignment')))")==='6'
  const schemaVersion=await migrationVersion()
  const pointTables=Number(await read("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND "+
    "table_type='BASE TABLE' AND table_name IN ('campus_point_plan','campus_point_event')"))
  assert.ok(pointTables===2 || (pointTables===0 && (!schemaVersion || schemaVersion<46)))
  let pointPlans=0,pointEvents=0
  if(pointTables){
    const sql=readFileSync(new URL('./point-integrity.sql',import.meta.url),'utf8').trim()
    assert.ok(!sql.includes(';'))
    const problems=(await read(sql)).split(/\r?\n/)
    assert.ok(problems.length===4 && problems.every(row=>/^bad_point_\w+\t0$/.test(row)), 'School point reconciliation failed')
    const sizes=await read("SELECT (SELECT COUNT(*) FROM campus_point_plan),(SELECT COUNT(*) FROM campus_point_event)")
    ;[pointPlans,pointEvents]=sizes.split('\t').map(Number)
  }
  if(schemaVersion>=48){
    const sql=readFileSync(new URL('./dispatch-integrity.sql',import.meta.url),'utf8').trim()
    assert.ok(!sql.includes(';'))
    const problems=(await read(sql)).split(/\r?\n/)
    assert.ok(problems.length===2 && problems.every(row=>/^bad_dispatch_\w+\t0$/.test(row)), 'Payment dispatch reconciliation failed')
  }
  if(schemaVersion>=47){
    const problems=await read(`SELECT (SELECT COUNT(*) FROM campus_license_grant g JOIN campus_point_plan p USING(school_id,month_start,version_no)
        LEFT JOIN campus_credit_order o ON o.school_id=g.school_id AND o.order_no=g.order_no
        LEFT JOIN campus_credit_review r ON r.school_id=o.school_id AND r.order_no=o.order_no
        WHERE NOT JSON_VALID(g.signed_file) OR g.amount<>p.amount OR p.action_code<>IF(g.kind='credit','add','plan')
         OR (g.kind='credit' AND (o.order_no IS NULL OR r.decision IS NULL OR r.decision<>'approve'
            OR g.amount<>o.amount OR g.amount_cents<>o.amount_cents OR g.month_start<>o.month_start OR r.actor_id=o.actor_id)))
      +(SELECT COUNT(*) FROM campus_point_statement s WHERE SHA2(snapshot,256)<>s.sha256
        OR NOT JSON_VALID(CONVERT(snapshot USING utf8mb4))
        OR EXISTS (SELECT 1 FROM campus_point_plan p WHERE p.school_id=s.school_id AND p.month_start=s.month_start AND p.version_no>s.version_no))`)
    assert.equal(problems,'0','Commercial ledger reconciliation failed')
  }
  if(schemaVersion>=45){
    const sql=readFileSync(new URL('./travel-integrity.sql',import.meta.url),'utf8').trim()
    assert.ok(!sql.includes(';'))
    const problems=(await read(sql)).split(/\r?\n/)
    assert.ok(problems.length===8 && problems.every(row=>/^bad_travel_\w+\t0$/.test(row)), 'Travel reconciliation failed')
  }
  if(schemaVersion>=44){
    const sql=readFileSync(new URL('./purchase-integrity.sql',import.meta.url),'utf8').trim()
    assert.ok(!sql.includes(';'))
    const problems=(await read(sql)).split(/\r?\n/)
    assert.ok(problems.length===8 && problems.every(row=>/^bad_proc\w*\t0$/.test(row)), 'Purchase or stock reconciliation failed')
  }
  const evidenceSchema=await read("SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() "+
    "AND table_type='BASE TABLE' AND table_name IN ('campus_archive_evidence','campus_archive_part'))+"+
    "(SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='campus_archive' AND column_name='evidence_version')")
  assert.ok(evidenceSchema==='3' || (evidenceSchema==='0' && (!schemaVersion || schemaVersion<41)))
  let evidenceRecords=0,evidenceParts=0
  if(evidenceSchema==='3'){
    const sql=readFileSync(new URL('./archive-integrity.sql',import.meta.url),'utf8').trim()
    assert.ok(!sql.includes(';'))
    const problems=(await read(sql)).split(/\r?\n/)
    assert.ok(problems.length===4 && problems.every(row=>/^bad_evidence\w*\t0$/.test(row)))
    const sizes=await read("SELECT (SELECT COUNT(*) FROM campus_archive_evidence),(SELECT COUNT(*) FROM campus_archive_part)")
    ;[evidenceRecords,evidenceParts]=sizes.split('\t').map(Number)
  }
  const routeVersioned=await read("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND "+
    "((table_name='campus_flow_requirement' AND column_name IN ('school_id','version_no','stages_json')) OR "+
    "(table_name='campus_flow_snapshot' AND column_name='required_version'))")==='4'
  if(schemaVersion>=40) assert.ok(routeVersioned)
  if(routeVersioned) assert.equal(await read("SELECT COUNT(*) FROM campus_flow_snapshot s LEFT JOIN campus_flow_requirement r "+
    "ON r.school_id=s.school_id AND r.version_no=s.required_version WHERE s.required_version>0 AND "+
    "(r.version_no IS NULL OR NOT JSON_CONTAINS(s.stages_json,r.stages_json))"),'0')
  const paymentTables=Number(await read("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND "+
    "table_type='BASE TABLE' AND table_name IN ('campus_pay_batch','campus_pay_item','campus_pay_reference',"+
    "'campus_pay_receipt','campus_pay_voucher','campus_pay_event')"))
  assert.ok(paymentTables===6 || (paymentTables===0 && (!schemaVersion || schemaVersion<39)))
  let paymentItems=0,paymentReceipts=0,paymentVouchers=0
  if(paymentTables){
    const values=await read("SELECT (SELECT COUNT(*) FROM campus_pay_item),(SELECT COUNT(*) FROM campus_pay_receipt),"+
      "(SELECT COUNT(*) FROM campus_pay_voucher),(SELECT COUNT(*) FROM campus_pay_receipt WHERE content_sha256<>UNHEX(SHA2(payload,256)))")
    const [items,receipts,vouchers,damaged]=values.split('\t').map(Number)
    assert.equal(damaged,0)
    paymentItems=items;paymentReceipts=receipts;paymentVouchers=vouchers
  }
  // Report the single-fixture digest on both sides of a schooltest rehearsal.
  const original=code==='schooltest' && uploads===1
    ? await read('SELECT LOWER(HEX(content_sha256)) FROM campus_upload LIMIT 1'):undefined
  return {objects:+objects,uploads,bytes,attachments,archives,ledger,purchases,agents,modules,original,
    paymentItems,paymentReceipts,paymentVouchers,evidenceRecords,evidenceParts,pointPlans,pointEvents,
    deliverySchema:deliverySchema && routeVersioned && paymentTables===6 && evidenceSchema==='3' && pointTables===2,
    migrationVersion:schemaVersion}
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
  const dest=save?createWriteStream(partial,{flags:'wx',flush:true,mode:0o600}):sink()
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
  school(code)
  assert.match(id,/^\d{8}T\d{6}Z-[a-f0-9]{32}$/)
  assert.ok(key.length===32 && key.toString('base64')===env.CAMPUS_SCHOOL_BACKUP_KEY)
  if(action==='backup'){
    phase='school and original checks'
    const counts=await check()
    phase='database export'
    const hash=await dump(true)
    phase='migration consistency'
    assert.equal(await migrationVersion(),counts.migrationVersion)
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
