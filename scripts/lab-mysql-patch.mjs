#!/usr/bin/env node
// WSL lab only. Exercise an engine patch independently of the schema upgrade.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {chownSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {digest} from './delivery-format.mjs'
import {docker} from './lab-recovery.mjs'
import {Refusal,run,scripts,session} from './school-migrate.mjs'
import {imageId} from './school-release.mjs'

const usage='node scripts/lab-mysql-patch.mjs --confirm schooltest'
const socket='unix:///var/run/docker.sock',db='campus_schooltest'
const key='cn.smartoa.lab.mysql-patch',mount='/var/lib/mysql'
const server=['--no-defaults','--datadir='+mount,'--secure-file-priv=NULL','--skip-log-bin','--mysqlx=OFF',
  '--skip-networking','--require-secure-transport=ON','--innodb-buffer-pool-size=96M','--innodb-fast-shutdown=0']
const client=['--no-login-paths','--protocol=socket','--socket=/tmp/patch.sock','--user=root','--skip-reconnect',
  '--batch','--unbuffered','--binary-mode','--skip-column-names','--raw','--default-character-set=utf8mb4','--local-infile=0']
let phase='arguments'

export function isolated(id,work,slot,image){
  assert.match(id,/^[a-f0-9-]{36}$/)
  assert.match(work,/^\/tmp\/smartoa-patch-[A-Za-z0-9]{6}$/)
  assert.ok(['active','cold'].includes(slot))
  assert.match(image,/^sha256:[0-9a-f]{64}$/)
  return ['--pull','never','--network','none','--label',key+'='+id,'--user','mysql','--cap-drop','ALL',
    '--security-opt','no-new-privileges:true','--read-only','--no-healthcheck','--memory','2g','--pids-limit','256',
    '--tmpfs','/tmp:rw,noexec,nodev,nosuid,uid=999,gid=999,mode=0700,size=256m',
    '--mount','type=bind,src='+join(work,slot)+',dst='+mount,
    '--mount','type=bind,src='+join(work,'client.cnf')+',dst=/run/patch.cnf,readonly',
    '--entrypoint','/usr/sbin/mysqld',image,...server]
}

// Only the private Unix socket exists. Each server must stop cleanly before the next step.
async function boot(id,opts,initial,fn){
  const cid=docker(['create',...opts,'--socket=/tmp/patch.sock','--pid-file=/tmp/patch.pid'])
  assert.match(cid,/^[0-9a-f]{64}$/)
  const inspect=()=>assert.equal(docker(['inspect','--type','container','--format',
    '{{.Id}} {{index .Config.Labels "'+key+'"}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}}',cid]),cid+' '+id+' none true')
  const exec=['exec','-i',cid,'mysql',initial?'--no-defaults':'--defaults-extra-file=/run/patch.cnf',...client]
  try{
    inspect()
    docker(['start',cid])
    const deadline=Date.now()+90000
    for(;;){
      assert.ok(Date.now()<deadline&&docker(['inspect','--format','{{.State.Running}}',cid])==='true')
      try{if(docker(exec,undefined,'SELECT 1;\n')==='1')break}catch{/* waiting for the socket */}
      await sleep(350)
    }
    const connect=()=>session({client:'/usr/bin/docker',args:['--host',socket,...exec]})
    let c=connect()
    async function reconnect(){
      await c.close()
      exec[4]='--defaults-extra-file=/run/patch.cnf'
      c=connect()
      return c.query
    }
    try{return await fn(c.query,reconnect)}finally{await c.close()}
  }finally{
    inspect()
    docker(['stop','--time','90',cid])
    const code=docker(['inspect','--format','{{.State.ExitCode}}',cid])
    docker(['rm',cid])
    assert.equal(code,'0')
  }
}

const content="SELECT s.code,u.staff_code,u.display_name,LOWER(HEX(f.content_sha256)),LOWER(SHA2(f.payload,256)) FROM campus_school s JOIN campus_user u ON u.school_id=s.id JOIN campus_upload f ON f.school_id=s.id AND f.owner_id=u.id;"
async function inspectSchool(query,reconnect,bundle,bytes,step,password){
  const initial=step==='before'
  const [version]=await query('SELECT @@version,@@skip_networking,@@require_secure_transport;')
  assert.match(version,/^8\.4\.[0-9]+\t1\t1$/)
  const mysql=version.split('\t')[0]
  if(step==='after')assert.ok(Number(mysql.split('.')[2])>7)
  else assert.equal(mysql,'8.4.7')
  if(initial)await query("ALTER USER 'root'@'localhost' IDENTIFIED BY '"+password+"'; CREATE DATABASE "+db+' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;')
  await query('USE '+db+';')
  const cfg={code:'schooltest',db,baseline:0},old=bundle.slice(0,4)
  if(initial){
    phase='reject incompatible clean install before any DDL'
    await assert.rejects(run({...cfg,action:'apply'},bundle,query),
      e=>e instanceof Refusal&&e.message.startsWith('MySQL parser incompatible with migration 005'))
    query=await reconnect()
    await query('USE '+db+';')
    assert.deepEqual(await query('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();'),['0'])
    phase='apply legacy schema'
    const migrated=await run({...cfg,action:'apply'},old,query)
    assert.equal(migrated.applied,old.length)
    // Same business rows as lab-schema-worker, with a random binary attachment.
    phase='insert synthetic school'
    await query([
      "INSERT INTO campus_school(id,code,name) VALUES(1,'schooltest','Patch rehearsal');",
      "INSERT INTO campus_org_unit(id,school_id,code,name) VALUES(1,1,'LAB','Lab');",
      "INSERT INTO campus_user(id,school_id,home_unit_id,staff_code,display_name) VALUES(1,1,1,'LAB001','Teacher');",
      "INSERT INTO campus_upload(school_id,owner_id,object_key,file_name,media_type,file_size,content_sha256,payload) VALUES(1,1,'lab-proof','lab.bin','application/octet-stream',"+bytes.length+",UNHEX('"+digest(bytes)+"'),UNHEX('"+bytes.toString('hex')+"'));"
    ].join('\n'))
  }
  phase=step+' schema and original'
  const checked=await run({...cfg,action:'check'},old,query)
  assert.equal(checked.initial,old.length)
  const rows=await query(content)
  assert.deepEqual(rows,[['schooltest','LAB001','Teacher',digest(bytes),digest(bytes)].join('\t')])
  const summary={mysql,proof:digest(rows[0]),history:old.length}
  if(step==='after'){
    phase='complete release schema'
    const migrated=await run({...cfg,action:'apply'},bundle,query)
    assert.equal(migrated.initial,old.length)
    assert.equal(migrated.applied,bundle.length-old.length)
    assert.equal((await run({...cfg,action:'check'},bundle,query)).initial,bundle.length)
    assert.deepEqual(await query(content),rows)
    // Commit a new-version-only change. The separately booted cold copy must lack it.
    await query("UPDATE campus_user SET display_name='AfterPatch' WHERE id=1;")
    const [changed]=await query(content)
    assert.equal(changed,rows[0].replace('Teacher','AfterPatch'))
    summary.newWrite=digest(changed)
  }
  return summary
}

export async function mysqlPatch(args){
  assert.deepEqual(args,['--confirm','schooltest'])
  phase='local WSL engine'
  assert.ok(process.platform==='linux'&&process.arch==='x64'&&process.getuid()===0&&
    process.env.WSL_DISTRO_NAME==='SmartOA-Lab2404'&&/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease','utf8'))&&
    /^VERSION_ID="24\.04"$/m.test(readFileSync('/etc/os-release','utf8'))&&lstatSync('/var/run/docker.sock').isSocket())
  assert.equal(docker(['context','inspect','--format','{{.Endpoints.docker.Host}}']),socket)
  assert.equal(docker(['info','--format','{{.DockerRootDir}}']),'/var/lib/docker')
  phase='preload mysql:8.4.7 and mysql:8.4'
  const fromImage=imageId(docker,'mysql:8.4.7'),toImage=imageId(docker,'mysql:8.4')
  assert.notEqual(fromImage,toImage)
  const bundle=scripts(),baseline=JSON.parse(readFileSync(new URL('../version-baseline.json',import.meta.url))).database
  assert.equal(bundle.length,baseline.version)
  assert.deepEqual(Object.fromEntries(bundle.map(s=>[s.name,s.sha])),baseline.migrations)
  const id=randomUUID(),bytes=randomBytes(1024),password=randomBytes(32).toString('hex'),started=Date.now()
  const work=mkdtempSync('/tmp/smartoa-patch-'),active=join(work,'active'),cold=join(work,'cold')
  try{
    mkdirSync(active,{mode:0o700})
    writeFileSync(join(work,'client.cnf'),'[client]\npassword='+password+'\n',{mode:0o400,flag:'wx'})
    for(const path of [active,join(work,'client.cnf')])chownSync(path,999,999)
    phase='initialize old patch'
    const old=isolated(id,work,'active',fromImage)
    docker(['run','--rm',...old,'--initialize-insecure'])
    const verify=(step,opts)=>boot(id,opts,step==='before',(q,reconnect)=>inspectSchool(q,reconnect,bundle,bytes,step,password))
    const first=await verify('before',old)
    phase='offline cold copy'
    execFileSync('/usr/bin/cp',['-a','--reflink=auto','--',active,cold],{timeout:120000,stdio:'ignore'})
    phase='in-place engine upgrade'
    const current=await verify('after',isolated(id,work,'active',toImage))
    phase='restart unmodified cold copy with old patch'
    const rollback=await verify('restored',isolated(id,work,'cold',fromImage))
    assert.equal(current.proof,first.proof)
    assert.equal(rollback.proof,first.proof)
    return {result:'mysql_patch_verified',from:first.mysql,to:current.mysql,rollback:rollback.mysql,schema:bundle.length,
      fromImage,toImage,fromSchema:first.history,rollbackSchema:rollback.history,incompatibleRejected:true,
      before:first.proof,after:current.proof,restored:rollback.proof,newWrite:current.newWrite,
      original:digest(bytes),elapsedMs:Date.now()-started}
  }finally{
    if(realpathSync(work)===work&&!docker(['ps','-aq','--filter','label='+key+'='+id]))rmSync(work,{recursive:true,force:true})
    else throw Error('isolated resource needs inspection')
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else{
    // The migration library emits a line per script. Keep only the final structured result.
    const print=console.log
    console.log=s=>{if(/^Applying [a-z0-9_]+\.sql$/.test(s))phase=s}
    try{print(JSON.stringify(await mysqlPatch(process.argv.slice(2))))}
    catch(e){
      console.error('MySQL 补丁演练未通过',phase,e instanceof Refusal?e.message:'',e.stack?.match(/lab-mysql-patch\.mjs:\d+/)?.[0]??'')
      process.exitCode=1
    }finally{console.log=print}
  }
}
