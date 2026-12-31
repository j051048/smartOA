// Linux container entrypoint and Windows scheduler helper. No caller-supplied restore destinations.
import assert from 'node:assert/strict'
import {execFile,spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {constants,copyFileSync,mkdtempSync,readdirSync,unlinkSync} from 'node:fs'
import {networkInterfaces} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {archive,backupId,checkHealth,lastBackup,privateDirectory,school,settings,tick,tlsWarning,waitForBackupDatabase} from './school-backup-plan.mjs'

const [command='schedule',requested,...extra]=process.argv.slice(2)
const {env}=process
const run=promisify(execFile)
const helper=fileURLToPath(new URL('./school-snapshot.mjs',import.meta.url))
const mysql='/usr/bin/mysql',mysqld='/usr/sbin/mysqld'
const windows=process.platform==='win32'
const system=windows?{SystemRoot:env.SystemRoot,WINDIR:env.WINDIR,TEMP:env.TEMP,TMP:env.TMP}:
  {PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C'}
let code,folder,phase='configuration'
function fail(){
  console.error(JSON.stringify({level:'error',event:'school_backup_failed',phase,at:new Date().toISOString()}))
}
function key(value){
  assert.ok(value && Buffer.from(value,'base64').length===32 && Buffer.from(value,'base64').toString('base64')===value)
  return value
}
async function snapshot(action,id,dir=folder,password){
  phase=action
  if(action==='backup' && tlsWarning(env))console.error('School backup warning: '+tlsWarning(env))
  if(action!=='backup')archive(dir,id)
  const childEnv={...system,CAMPUS_SCHOOL_CODE:code,CAMPUS_SCHOOL_BACKUP_KEY:key(env.CAMPUS_SCHOOL_BACKUP_KEY)}
  if(action==='backup'){
    if(env.CAMPUS_ALLOW_TEST_DB_TLS==='1')childEnv.CAMPUS_ALLOW_TEST_DB_TLS='1'
    for(const name of ['DB_HOST','DB_PORT','BACKUP_USER','BACKUP_PASSWORD','DB_CA','DB_TLS']){
      const k='CAMPUS_SCHOOL_'+name
      if(env[k])childEnv[k]=env[k]
    }
    if(command==='schedule'){
      phase='database readiness'
      await waitForBackupDatabase(childEnv,run,delay)
      phase=action
    }
  }else if(action==='recover'){
    assert.ok(password && dir!==folder)
    childEnv.CAMPUS_RECOVERY_PASSWORD=password
  }else assert.equal(action,'verify')
  try{
    const {stdout}=await run(process.execPath,[helper,action,dir,id,windows?extra[0]:'/usr/bin'],{
      env:childEnv,timeout:3600000,maxBuffer:512*1024,windowsHide:true
    })
    const result=JSON.parse(stdout)
    assert.ok(result.code===code && result.id===id && /^[a-f0-9]{64}$/.test(result.hash))
    return result
  }catch(e){
    const reason=e.stderr?.match(/^School snapshot failed during ([A-Za-z -]+)\./)?.[1]
    if(reason)phase=reason
    throw Error('snapshot')
  }
}

// All administrative SQL is written to stdin of a local Unix-socket client in the new container.
// There is no source database credential, network route, or separately supplied target address.
async function local(socket,sql){
  const proc=spawn(mysql,['--no-defaults','--no-login-paths','--protocol=SOCKET','--socket='+socket,
    '--user=root','--connect-timeout=3','--batch','--local-infile=0'],{
    env:system,stdio:['pipe','ignore','ignore'],timeout:15000
  })
  const done=once(proc,'close')
  proc.stdin.on('error',()=>{})
  proc.stdin.end(sql+'\n')
  return (await done)[0]===0
}
async function recover(id){
  phase='recovery isolation'
  assert.ok(Object.values(networkInterfaces()).flat().every(i=>i.internal))
  assert.ok(!Object.keys(env).some(k=>/^CAMPUS_SCHOOL_(?:DB_|BACKUP_(?:USER|PASSWORD))/.test(k)))
  const target=privateDirectory('/recovery')
  assert.deepEqual(readdirSync(target),[])
  const source=archive(folder,id)
  const staging=mkdtempSync(join(target,'snapshot-'))
  const secured=join(staging,id+'.campus')
  // The scheduler cannot replace this private encrypted copy between both authentication passes.
  copyFileSync(source,secured,constants.COPYFILE_EXCL)
  try{
    const verified=await snapshot('verify',id,staging)
    phase='fresh recovery initialization'
    const root=env.CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD===undefined?
      randomBytes(32).toString('base64'):key(env.CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD)
    assert.notEqual(root,env.CAMPUS_SCHOOL_BACKUP_KEY)
    const pass=randomBytes(32).toString('base64')
    const dir=join(target,'data')
    const socket=join(target,'mysql.sock')
    const options=['--no-defaults','--datadir='+dir,'--secure-file-priv=NULL','--skip-log-bin','--mysqlx=OFF']
    await run(mysqld,[...options,'--initialize-insecure'],{env:system,timeout:180000})
    const proc=spawn(mysqld,[...options,'--socket='+socket,'--pid-file='+join(target,'mysql.pid'),
      '--skip-name-resolve','--bind-address=127.0.0.1','--port=13396','--require_secure_transport=ON'],{
      env:system,stdio:'ignore'
    })
    const done=once(proc,'close').catch(()=>[-1])
    try{
      phase='fresh recovery startup'
      const until=Date.now()+120000
      while(!await local(socket,'SELECT 1;')){
        assert.ok(proc.exitCode===null && proc.signalCode===null && Date.now()<until)
        await delay(500)
      }
      phase='fresh recovery account'
      const db='campus_'+code
      const dbGrant=db.replaceAll('_','\\_')
      const setup=[
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '"+root+"'",
        'CREATE DATABASE '+db+' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci',
        "CREATE USER 'campus_app'@'127.0.0.1' IDENTIFIED BY '"+pass+"' REQUIRE SSL",
        "GRANT ALL PRIVILEGES ON `"+dbGrant+"`.* TO 'campus_app'@'127.0.0.1'"
      ]
      assert.ok(await local(socket,setup.join(';\n')+';'))
      const restored=await snapshot('recover',id,staging,pass)
      assert.equal(verified.hash,restored.hash)
      phase='recovery shutdown'
      return restored
    }finally{
      if(proc.exitCode===null && proc.signalCode===null)proc.kill('SIGTERM')
      const timeout=setTimeout(()=>proc.kill('SIGKILL'),90000)
      try{assert.equal((await done)[0],0)}finally{clearTimeout(timeout)}
    }
  }finally{unlinkSync(secured)}
}

async function schedule(){
  const config=settings(env)
  key(env.CAMPUS_SCHOOL_BACKUP_KEY)
  for(;;){
    phase='schedule'
    let retry=false
    try{
      const result=await tick(folder,config,snapshot)
      if(result){
        if(result.retentionFailed){phase='retention';fail()}
        console.log(JSON.stringify({event:'school_backup_verified',...result}))
      }
    }catch{fail();retry=true}
    await delay((retry?15:1)*60000)
  }
}
async function main(){
  process.umask(0o077)
  code=school(env.CAMPUS_SCHOOL_CODE)
  if(windows){
    // PowerShell restricts ACLs on new directories and serializes scheduled invocations.
    assert.ok(['scheduled','health'].includes(command) && extra.length===1 && isAbsolute(requested))
    folder=privateDirectory(join(privateDirectory(requested),code))
    let result
    if(command==='scheduled'){
      assert.ok(isAbsolute(extra[0]))
      key(env.CAMPUS_SCHOOL_BACKUP_KEY)
      result=await tick(folder,settings(env),snapshot)
    }
    phase=result?.retentionFailed?'retention':'health'
    return {code,...lastBackup(folder),healthy:true,created:!!result,removed:result?.removed??0}
  }
  assert.ok(process.platform==='linux' && process.getuid()!==0 && !extra.length)
  const creating=command==='backup' || command==='schedule'
  folder=privateDirectory(join(privateDirectory('/backups'),code),creating)
  if(command==='health'){
    process.exitCode=checkHealth(folder)?0:1
    return
  }
  if(creating){
    assert.equal(requested,undefined)
    if(command==='schedule')return schedule()
    return snapshot('backup',backupId())
  }
  if(command==='verify')return snapshot('verify',requested)
  assert.equal(command,'restore')
  return recover(requested)
}

try{
  const result=await main()
  if(result)console.log(JSON.stringify(result))
}catch{
  fail()
  process.exitCode=1
}
