// One-way replication of the latest verified scheduled snapshot to a separately mounted volume.
// No SQL, credentials, scheduler-owned prune markers or source directory contents are mirrored.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {constants,copyFileSync,existsSync,lstatSync,realpathSync} from 'node:fs'
import {isAbsolute,join,resolve,relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {archive,lastBackup,privateDirectory,school,save} from './school-backup-plan.mjs'

const helper=fileURLToPath(new URL('./school-snapshot.mjs',import.meta.url))
export async function replicate(env,now=Date.now()){
  const code=school(env.CAMPUS_SCHOOL_CODE)
  const input=env.CAMPUS_BACKUP_ROOT,output=env.CAMPUS_REPLICA_ROOT
  assert.ok(isAbsolute(input) && isAbsolute(output))
  const source=privateDirectory(join(privateDirectory(input),code))
  const root=privateDirectory(output)
  const distinct=(a,b)=>{const p=relative(realpathSync(a),realpathSync(b));return isAbsolute(p) || p.split(/[\\/]/)[0]==='..'}
  assert.ok(distinct(input,root) && distinct(root,input))
  const target=privateDirectory(join(root,code),true)
  assert.ok(!existsSync(join(target,'.last-run.json')))
  try{return await transfer(env,code,source,target,now)}
  catch(error){
    save(target,'.replica.json',{at:now,failed:true})
    throw error
  }
}

async function transfer(env,code,source,target,now){
  const {id,at,hash,protectedBytes:bytes}=lastBackup(source,now)
  const verify=async folder=>{
    assert.equal(lstatSync(archive(folder,id)).size,bytes)
    const {stdout}=await promisify(execFile)(process.execPath,[helper,'verify',folder,id,'unused'],{
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,CAMPUS_SCHOOL_CODE:code,
        CAMPUS_SCHOOL_BACKUP_KEY:env.CAMPUS_SCHOOL_BACKUP_KEY},
      windowsHide:true,timeout:3600000,maxBuffer:16384
    })
    const checked=JSON.parse(stdout)
    assert.ok(checked.id===id && checked.hash===hash && checked.code===code && checked.protectedBytes===bytes)
  }
  // Authenticate first. Existing replicas are checked again but never overwritten or pruned.
  await verify(source)
  const dest=join(target,id+'.campus')
  const created=!existsSync(dest)
  if(created)copyFileSync(archive(source,id),dest,constants.COPYFILE_EXCL)
  await verify(target)
  save(target,'.replica.json',{id,at,bytes,hash})
  return {event:'school_replica_verified',id,at,bytes,created}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  try{
    assert.equal(process.argv.length,2)
    console.log(JSON.stringify(await replicate(process.env)))
  }catch{
    console.error('{"event":"school_replica_failed"}')
    process.exitCode=1
  }
}
