// Only used by lab-schema.mjs inside a fresh, networkless instance of the release backup image.
import assert from 'node:assert/strict'
import {spawnSync,spawn} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {networkInterfaces} from 'node:os'
import {setTimeout as pause} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {options,run,scripts,session} from './school-migrate.mjs'
import {grants,setup} from './school-grants.mjs'

const code='schooltest',db='campus_'+code
const system={PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8'}
const socket='/tmp/schema.sock'
const password=()=>randomBytes(32).toString('base64')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const backupKey=password(),restoreKey=password()
let phase='isolation'

function execute(bin,args,env,input){
  const r=spawnSync(bin,args,{input,env:{...system,...env},encoding:'utf8',timeout:180000})
  if(r.status!==0){
    const code=/ERROR (\d+)/.exec(r.stderr||'')?.[1]
    const part=/"phase":"([a-zA-Z -]+)"/.exec(r.stderr||'')?.[1]
    throw Error('command failed'+(code?' '+code:'')+(part?' '+part:''))
  }
  return r.stdout.trim()
}

const client=['--no-defaults','--no-login-paths','--batch','--raw','--skip-column-names','--default-character-set=utf8mb4','--local-infile=0']
const admin=(sql,root)=>execute('/usr/bin/mysql',[...client,'--protocol=socket','--socket='+socket,'--user=root'],root?{MYSQL_PWD:root}:{},sql+'\n')
const query=(env,role,sql)=>execute('/usr/bin/mysql',[...client,'--protocol=tcp','--host=127.0.0.1','--port=3306','--ssl-mode=REQUIRED',
  '--user='+env['CAMPUS_SCHOOL_'+role+'_USER'],'--database='+db],{MYSQL_PWD:env['CAMPUS_SCHOOL_'+role+'_PASSWORD']},sql+'\n')

async function server(restored,work){
  const data=restored?'/recovery/data':'/tmp/fresh'
  const opts=['--no-defaults','--datadir='+data,'--skip-log-bin','--secure-file-priv=NULL','--mysqlx=OFF','--innodb-buffer-pool-size=96M']
  if(!restored)execute('/usr/sbin/mysqld',[...opts,'--initialize-insecure'])
  const mysql=spawn('/usr/sbin/mysqld',[...opts,'--socket='+socket,'--pid-file=/tmp/schema.pid','--skip-name-resolve',
    '--bind-address=127.0.0.1','--port=3306','--require-secure-transport=ON'],{stdio:'ignore',env:system})
  const stopped=once(mysql,'close')
  const root=restored?restoreKey:undefined
  try{
    const deadline=Date.now()+90000
    for(;;){
      assert.ok(mysql.exitCode===null&&Date.now()<deadline)
      try{if(admin('SELECT 1;',root)==='1')break}catch{/* wait for local socket */}
      await pause(250)
    }
    const version=admin('SELECT @@version,@@require_secure_transport,@@partial_revokes;',root)
    assert.match(version,/^8\.4\.[^\t]+\t1\t0$/)
    const env={
      CAMPUS_SCHOOL_CODE:code,CAMPUS_SCHOOL_DB_HOST:'127.0.0.1',CAMPUS_SCHOOL_DB_PORT:'3306',
      CAMPUS_SCHOOL_DB_ADMIN_USER:'schema_installer',CAMPUS_SCHOOL_DB_ADMIN_PASSWORD:password(),
      CAMPUS_SCHOOL_DB_USER:'schema_writer',CAMPUS_SCHOOL_DB_PASSWORD:password(),
      CAMPUS_SCHOOL_MIGRATION_USER:'schema_migrate',CAMPUS_SCHOOL_MIGRATION_PASSWORD:password(),
      CAMPUS_SCHOOL_BACKUP_USER:'schema_reader',CAMPUS_SCHOOL_BACKUP_PASSWORD:password()
    }
    // Re-provision separate accounts after a restore. The snapshot contains only school data.
    const installer="'schema_installer'@'127.0.0.1'"
    const scope=String.fromCharCode(96)+db.replaceAll('_','\\_')+String.fromCharCode(96)+'.*'
    const setupSql=["ALTER USER 'root'@'localhost' IDENTIFIED BY '"+password()+"';",
      ...(restored?[]:['CREATE DATABASE '+db+' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;']),
      'CREATE USER '+installer+" IDENTIFIED BY '"+env.CAMPUS_SCHOOL_DB_ADMIN_PASSWORD+"' REQUIRE SSL;",
      'GRANT CREATE USER ON *.* TO '+installer+';',
      'GRANT SELECT ON mysql.* TO '+installer+';',
      'GRANT CREATE,SELECT,INSERT,UPDATE,DELETE,REFERENCES,CREATE VIEW,DROP,SHOW VIEW,INDEX,ALTER ON '+scope+' TO '+installer+' WITH GRANT OPTION;']
    admin(setupSql.join('\n'),root)
    return await work(env,version.split('\t')[0])
  }finally{
    if(mysql.exitCode===null)mysql.kill('SIGTERM')
    const timer=setTimeout(()=>mysql.kill('SIGKILL'),60000)
    try{assert.equal((await stopped)[0],0)}finally{clearTimeout(timer)}
  }
}

async function migrate(env,bundle,action,breakAfter){
  const config=options([action],env)
  const connection=session(config)
  try{
    return await run(config,bundle,async sql=>{
      const rows=await connection.query(sql)
      // MySQL has committed actual 047 DDL, but the migrator has not yet marked the journal complete.
      if(breakAfter&&sql===breakAfter.sql)throw Error('planned interruption')
      return rows
    })
  }finally{await connection.close()}
}

function snapshot(action,id,env){
  const params={CAMPUS_SCHOOL_CODE:code,CAMPUS_SCHOOL_BACKUP_KEY:backupKey}
  if(action==='backup')Object.assign(params,{
    CAMPUS_SCHOOL_DB_HOST:'127.0.0.1',CAMPUS_SCHOOL_DB_PORT:'3306',
    CAMPUS_SCHOOL_BACKUP_USER:env.CAMPUS_SCHOOL_BACKUP_USER,
    CAMPUS_SCHOOL_BACKUP_PASSWORD:env.CAMPUS_SCHOOL_BACKUP_PASSWORD
  })
  if(action==='restore')params.CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD=restoreKey
  return JSON.parse(execute(process.execPath,['/app/scripts/school-backup.mjs',action,...(id?[id]:[])],params))
}

function provision(env,action,old){
  const settings=setup([action],env)
  return query(env,'DB_ADMIN',grants(settings,old,false).join('\n'))
}

const contents="SELECT s.code,u.staff_code,p.request_id,p.base_points,p.extra_points,LOWER(HEX(f.content_sha256)),LOWER(SHA2(f.payload,256)) FROM campus_school s JOIN campus_user u ON u.school_id=s.id JOIN campus_point_plan p ON p.school_id=s.id AND p.actor_id=u.id JOIN campus_upload f ON f.school_id=s.id AND f.owner_id=u.id;"
function seed(env){
  const bytes=randomBytes(180)
  query(env,'DB',[
    "INSERT INTO campus_school (id,code,name) VALUES(1,'schooltest','Migration rehearsal');",
    "INSERT INTO campus_org_unit (id,school_id,code,name) VALUES(1,1,'LAB','Lab');",
    "INSERT INTO campus_user (id,school_id,home_unit_id,staff_code,display_name) VALUES(1,1,1,'LAB001','Teacher');",
    "INSERT INTO campus_point_plan(school_id,month_start,version_no,actor_id,actor_name,request_id,action_code,amount,base_points,extra_points,input_price,output_price,guide_price,invoice_price,receipt_price,contract_price,reason) VALUES(1,'2026-12-01',1,1,'Teacher','legacy-plan','plan',1285,1285,0,1,2,1,2,3,4,'Pre-license test');",
    "INSERT INTO campus_upload(school_id,owner_id,object_key,file_name,media_type,file_size,content_sha256,payload) VALUES(1,1,'lab-proof','lab.bin','application/octet-stream',"+bytes.length+",UNHEX('"+hash(bytes)+"'),UNHEX('"+bytes.toString('hex')+"'));"
  ].join('\n'))
  const expected=[code,'LAB001','legacy-plan','1285','0',hash(bytes),hash(bytes)].join('\t')
  assert.equal(query(env,'DB',contents),expected)
  return {proof:hash(expected),attachment:hash(bytes)}
}

const countSql="SELECT COUNT(*) FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('campus_credit_order','campus_credit_review','campus_license_grant','campus_point_statement');"
async function exercise(){
  const started=Date.now()
  assert.equal(fileURLToPath(import.meta.url),'/lab/scripts/lab-schema-worker.mjs')
  assert.ok(process.getuid()===999&&existsSync('/.dockerenv')&&Object.values(networkInterfaces()).flat().every(i=>i.internal))
  const mounts=readFileSync('/proc/self/mountinfo','utf8').split('\n')
  for(const p of ['/tmp','/recovery','/backups'])assert.ok(mounts.some(line=>line.split(' ')[4]===p&&line.includes(' - tmpfs '))&&!readdirSync(p).length)
  const all=scripts(),old=all.slice(0,46),delta=all[46]
  const broken=await server(false,async(env,version)=>{
    phase='install 046'
    provision(env,'prepare',old)
    assert.equal((await migrate(env,old,'apply')).applied,46)
    await migrate(env,old,'check')
    provision(env,'activate',old)
    phase='seed legacy data'
    const data=seed(env)
    assert.equal(query(env,'BACKUP',countSql),'0')
    const plan=await migrate(env,all,'plan')
    assert.equal(plan.initial,46)
    assert.equal(plan.pending[0],delta.name)
    phase='encrypted snapshot'
    const backup=snapshot('backup',null,env)
    assert.equal(backup.counts.migrationVersion,46)
    assert.equal(backup.counts.pointPlans,1)
    assert.equal(backup.counts.uploads,1)
    assert.equal(snapshot('verify',backup.id).hash,backup.hash)
    phase='interrupt 047'
    await assert.rejects(migrate(env,all,'apply',delta),/planned interruption/)
    assert.equal(query(env,'MIGRATION',countSql),'4')
    assert.equal(query(env,'MIGRATION','SELECT state FROM campus_schema_history WHERE version_no=47;'),'running')
    await assert.rejects(migrate(env,all,'apply'),/incomplete migration 047 requires recovery/)
    await assert.rejects(migrate(env,old,'apply'),/database newer than migration bundle/)
    return {version,data,backup}
  })
  phase='restore 046'
  const {backup,data}=broken
  const recovered=snapshot('restore',backup.id)
  assert.equal(recovered.hash,backup.hash)
  assert.equal(recovered.counts.migrationVersion,46)
  assert.equal(recovered.counts.original,data.attachment)
  const result=await server(true,async env=>{
    phase='verify restored 046'
    provision(env,'prepare',old)
    await migrate(env,old,'check')
    provision(env,'activate',old)
    assert.equal(hash(query(env,'DB',contents)),data.proof)
    assert.equal(query(env,'MIGRATION',countSql),'0')
    phase='clean upgrade'
    const applied=await migrate(env,all,'apply')
    assert.equal(applied.initial,46)
    assert.equal(applied.applied,all.length-46)
    await migrate(env,all,'check')
    phase='regrant and audit'
    const cli=(...args)=>JSON.parse(execute(process.execPath,['/lab/scripts/school-grants.mjs',...args],env))
    const regrant=()=>cli('regrant','--confirm='+db).grantsAdded
    const added=regrant()
    assert.ok(added>=4)
    assert.equal(cli('audit').tablesHardened,0)
    assert.equal(regrant(),0)
    phase='verify data and permissions'
    const statement="INSERT INTO campus_credit_order(school_id,order_no,request_id,month_start,base_serial,amount,amount_cents,reason,actor_id,actor_name) VALUES(1,'test-1','request-1','2026-12-01','simulated',1,100,'test',1,'Teacher');"
    assert.throws(()=>query(env,'BACKUP',statement),/command failed 1142/)
    query(env,'DB',statement)
    assert.throws(()=>query(env,'DB','DELETE FROM campus_credit_order;'),/command failed 1142/)
    assert.throws(()=>query(env,'DB','UPDATE campus_audit SET school_id=1 WHERE 1=0;'),/command failed 1142/)
    assert.equal(query(env,'DB','SELECT COUNT(*) FROM campus_license_grant;'),'0')
    assert.equal(query(env,'DB','SELECT COUNT(*) FROM campus_credit_order;'),'1')
    assert.equal(hash(query(env,'DB',contents)),data.proof)
    assert.equal((await migrate(env,all,'apply')).applied,0)
    await assert.rejects(migrate(env,old,'apply'),/database newer than migration bundle/)
    assert.equal((await migrate(env,all,'check')).initial,all.length)
    const after=snapshot('backup',null,env)
    assert.equal(after.counts.migrationVersion,all.length)
    assert.equal(after.counts.original,data.attachment)
    return {grantsAdded:added,after:after.hash}
  })
  return {result:'schema_recovery_verified',mysql:broken.version,from:46,to:all.length,migration47:delta.sha,
    interrupted:'running',replayRejected:true,downgradeRejected:true,backup:backup.hash,restored:recovered.hash,
    ...result,oldBusiness:data.proof,original:data.attachment,reapplied:0,regranted:0,licenseGrants:0,elapsedMs:Date.now()-started}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{console.log(JSON.stringify(await exercise()))}
  catch(error){
    const info=error.message.match(/^(?:command failed|MySQL client stopped)[A-Za-z0-9 ()-]*/)?.[0]??''
    const line=error.stack?.match(/lab-schema-worker\.mjs:(\d+)/)?.[1]
    console.error('SCHEMA_FAILURE '+phase+' line '+(line||0)+' '+info)
    process.exitCode=1
  }
}
