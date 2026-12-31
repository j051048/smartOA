#!/usr/bin/env node
// Dedicated local runner. No existing database URL, credential, port, network or volume can be supplied.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {labContext} from './lab-context.mjs'
import {scripts} from './school-migrate.mjs'

const usage='node scripts/lab-schema.mjs --confirm schooltest --image school-schooltest-backup:<40位构建号>'
const socket='/var/run/docker.sock'
const root=fileURLToPath(new URL('../',import.meta.url))
const descriptor=/^linux\/amd64 mysql (sha256:[0-9a-f]{64})$/

export function parameters(args){
  const {values,tokens}=parseArgs({args,tokens:true,options:{confirm:{type:'string'},image:{type:'string'}}})
  const prefix=labContext().project+'-backup:'
  assert.ok(tokens.length===2&&values.confirm==='schooltest'&&values.image?.startsWith(prefix)&&/^[a-f0-9]{40}$/.test(values.image.slice(prefix.length)))
  return values.image
}

export function schemaInputs(bundle,baseline){
  const migrations=Object.fromEntries(bundle.map(s=>[s.name,s.sha]))
  assert.deepEqual(migrations,baseline.database.migrations)
  assert.ok(baseline.database.version===bundle.length&&bundle.length>=47)
  assert.equal(bundle[45].name,'046_school_points.sql')
  assert.equal(bundle[46].name,'047_commercial.sql')
  return {start:46,end:bundle.length,migrations}
}

export function isolation(image,dir,uuid){
  assert.match(image,/^sha256:[a-f0-9]{64}$/)
  assert.match(dir,/^\/tmp\/smartoa-schema-[a-zA-Z0-9]+$/)
  assert.match(uuid,/^[a-f0-9-]{36}$/)
  return ['run','--rm','--init','--name','smartoa-schema-'+uuid,'--pull','never',
    '--network','none','--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--read-only','--no-healthcheck','--pids-limit','256','--memory','2g',
    ...['/tmp','/recovery','/backups','/var/lib/mysql'].flatMap(p=>['--tmpfs',p+':rw,noexec,nodev,nosuid,uid=999,gid=999,mode=0700,size=768m']),
    '--mount','type=bind,src='+dir+',dst=/lab,readonly',
    '--entrypoint','/usr/local/bin/node',image,'/lab/scripts/lab-schema-worker.mjs']
}

export function evidence(proof,inputs){
  const required={result:'schema_recovery_verified',from:inputs.start,to:inputs.end,
    migration47:inputs.migrations['047_commercial.sql'],interrupted:'running',replayRejected:true,
    downgradeRejected:true,reapplied:0,regranted:0,licenseGrants:0}
  for(const [key,value] of Object.entries(required))assert.equal(proof[key],value)
  assert.match(proof.mysql,/^8\.4\.\d+$/)
  assert.ok(Number.isSafeInteger(proof.grantsAdded)&&proof.grantsAdded>=4)
  assert.ok(Number.isSafeInteger(proof.elapsedMs)&&proof.elapsedMs>0)
  for(const key of ['backup','restored','after','oldBusiness','original'])assert.match(proof[key],/^[0-9a-f]{64}$/)
  assert.equal(proof.backup,proof.restored)
  assert.notEqual(proof.backup,proof.after)
  const {mysql,backup,restored,grantsAdded,after,oldBusiness,original,elapsedMs}=proof
  return {...required,mysql,backup,restored,grantsAdded,after,oldBusiness,original,elapsedMs}
}

function stage(dir,bundle){
  // Copy only the reviewed SQL and helpers. A mount of the repository could disclose local secrets.
  const write=(file,bytes)=>{
    const dest=join(dir,file)
    writeFileSync(dest,bytes,{flag:'wx'})
    chmodSync(dest,0o444)
  }
  const dirs=['infra','infra/mysql','infra/mysql/init','scripts']
  for(const name of dirs)mkdirSync(join(dir,name))
  for(const script of bundle)write('infra/mysql/init/'+script.name,script.sql)
  for(const file of ['lab-schema-worker.mjs','school-migrate.mjs','school-grants.mjs']){
    const path=join(root,'scripts',file)
    assert.ok(lstatSync(path).isFile())
    write('scripts/'+file,readFileSync(path))
  }
  // The worker runs as mysql, not host root. No confidential files are present.
  for(const name of dirs)chmodSync(join(dir,name),0o755)
  chmodSync(dir,0o755)
}

export function labSchema(args){
  const image=parameters(args)
  assert.ok(process.platform==='linux'&&process.arch==='x64'&&lstatSync(socket).isSocket())
  const docker=argv=>spawnSync('/usr/bin/docker',['--host','unix://'+socket,...argv],
    {env:{HOME:'/tmp',PATH:'/usr/local/bin:/usr/bin:/bin'},encoding:'utf8',maxBuffer:1024*1024,timeout:900000})
  const info=docker(['image','inspect','--format','{{.Os}}/{{.Architecture}} {{.Config.User}} {{.Id}}',image])
  const match=descriptor.exec(info.stdout?.trim())
  assert.ok(info.status===0&&match)
  const bundle=scripts()
  const inputs=schemaInputs(bundle,JSON.parse(readFileSync(join(root,'version-baseline.json'))))
  const dir=mkdtempSync('/tmp/smartoa-schema-')
  try{
    stage(dir,bundle)
    const result=docker(isolation(match[1],dir,randomUUID()))
    if(result.status!==0){
      const phase=/SCHEMA_FAILURE [A-Za-z0-9 _:\-]+/.exec(result.stderr||'')?.[0]
      throw Error(phase??'SCHEMA_FAILURE isolated container')
    }
    const proof=JSON.parse(result.stdout.trim().split('\n').at(-1))
    return {...evidence(proof,inputs),image,imageId:match[1]}
  }finally{rmSync(dir,{recursive:true,force:true})}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(labSchema(process.argv.slice(2))))}
  catch(error){
    console.error(error.message.startsWith('SCHEMA_FAILURE ')?error.message:'跨版本演练未通过，请核对本机引擎、备份镜像、迁移基线及参数。'+usage)
    process.exitCode=1
  }
}
