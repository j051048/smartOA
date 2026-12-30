// Offline recovery for company ledgers. No network, automatic promotion, service control or account export.
import {parseArgs,isDeepStrictEqual} from 'node:util'
import {createHash,randomBytes,createCipheriv,createDecipheriv,createPublicKey} from 'node:crypto'
import {openSync,closeSync,fsyncSync,lstatSync,readFileSync,writeFileSync,readSync,
  unlinkSync,createReadStream,createWriteStream,mkdirSync,mkdtempSync,renameSync,readdirSync,realpathSync,rmSync} from 'node:fs'
import {join,resolve,isAbsolute,relative,dirname,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {pipeline} from 'node:stream/promises'
import {operate} from './company-server.mjs'
import {issuerKey,verifyLicense} from './school-license.mjs'

const home=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const magic=Buffer.from('CO-DR-01'),headerSize=68,tagSize=16
const common=['source','sha256','vault-key','work']
const commands={
  keygen:['vault-key'],
  export:['data','work','vault-key','out'],
  transfer:['source','sha256','out'],
  verify:common,
  restore:[...common,'data','key','pass-file','passwords']
}
const requireOk=(ok,msg)=>{if(!ok)throw new Error(msg)}
const sha=()=>createHash('sha256')
function apart(parent,child){
  const rel=relative(parent,child)
  return isAbsolute(rel)||rel.startsWith('..'+sep)||rel==='..'
}
function restricted(name,type='file'){
  requireOk(isAbsolute(name)&&!name.split(/[\\/]/).includes('..'),'absolute path')
  const full=resolve(name)
  requireOk(apart(home,full)&&full!==dirname(full),'external path')
  for(let at=full;at!==dirname(at);at=dirname(at)){
    const s=lstatSync(at,{throwIfNoEntry:false})
    if(at===full&&type==='new'){
      requireOk(!s,'destination exists')
      continue
    }
    requireOk(s&&!s.isSymbolicLink(),'missing or linked path')
    if(at!==full)continue
    requireOk(type==='dir'?s.isDirectory():s.isFile()&&s.nlink===1&&s.size>0,'unsafe file')
    requireOk(process.platform==='win32'||!(s.mode&0o077),'permissions')
  }
  if(type==='new')restricted(dirname(full),'dir')
  return full
}
function options(argv){
  const [action,...args]=argv
  requireOk(Object.hasOwn(commands,action),'command')
  const needed=commands[action]
  const fields=['verify','restore'].includes(action)?[...needed,'max-age-hours']:needed
  const {values:v,tokens}=parseArgs({args,tokens:true,options:Object.fromEntries(fields.map(k=>[k,{type:'string'}]))})
  requireOk(needed.every(k=>v[k])&&tokens.length===Object.keys(v).length,'options')
  const dirs=[]
  for(const [name,p] of Object.entries(v)){
    if(name==='sha256'){requireOk(/^[a-f0-9]{64}$/.test(p),'checksum');continue}
    if(name==='max-age-hours'){requireOk(/^[1-9]\d{0,5}$/.test(p),'age limit');continue}
    const fresh=name==='out'||action==='keygen'||name==='data'&&action==='restore'
    const dir=name==='work'||name==='data'
    v[name]=restricted(p,fresh?'new':dir?'dir':'file')
    dirs.push([name,dir?v[name]:dirname(v[name])])
  }
  // A removable volume only needs ciphertext. Do not place private inputs or SQL staging there.
  const secret=k=>['vault-key','key','pass-file','passwords'].includes(k)
  for(const [k,a] of dirs)for(const [j,b] of dirs)
    if(k!==j&&!(secret(k)&&secret(j)))requireOk(apart(a,b),'separate directories required')
  if(action==='restore')requireOk(new Set(['vault-key','key','pass-file','passwords'].map(k=>v[k])).size===4,'separate credentials')
  return {action,v}
}
function loadKey(file){
  requireOk(lstatSync(file).size===32,'vault key length')
  return readFileSync(file)
}
async function temporary(parent,fn){
  const path=mkdtempSync(join(parent,'company-dr-'))
  try{return await fn(path)}
  finally{
    requireOk(dirname(resolve(path))===parent&&!lstatSync(path).isSymbolicLink(),'staging directory changed')
    rmSync(path,{recursive:true})
  }
}
async function digest(file){
  const hash=sha()
  for await(const chunk of createReadStream(file))hash.update(chunk)
  return hash.digest('hex')
}
// Only create a new file. Publish a receipt after fsync and an independent read-back.
async function save(file,parts,expected){
  const fd=openSync(file,'wx',0o600)
  let ok=false
  try{
    const hash=sha()
    for await(const chunk of parts){
      hash.update(chunk)
      writeFileSync(fd,chunk)
    }
    fsyncSync(fd)
    const sum=hash.digest('hex')
    requireOk(!expected||sum===expected,'transfer checksum')
    requireOk(await digest(file)===sum,'read-back failed')
    ok=true
    return sum
  }finally{
    closeSync(fd)
    if(!ok)unlinkSync(file)
  }
}
async function* seal(file,key,stamp,checksum){
  const h=Buffer.alloc(headerSize)
  magic.copy(h)
  randomBytes(12).copy(h,8)
  h.writeBigUInt64BE(BigInt(stamp),20)
  h.writeBigUInt64BE(BigInt(lstatSync(file).size),28)
  Buffer.from(checksum,'hex').copy(h,36)
  const cipher=createCipheriv('aes-256-gcm',key,h.subarray(8,20))
  cipher.setAAD(h)
  yield h
  for await(const chunk of createReadStream(file))yield cipher.update(chunk)
  yield cipher.final()
  yield cipher.getAuthTag()
}
function metadata(file){
  const fd=openSync(file,'r')
  try{
    const h=Buffer.alloc(headerSize),tag=Buffer.alloc(tagSize)
    requireOk(readSync(fd,h,0,h.length,0)===h.length&&h.subarray(0,8).equals(magic),'archive header')
    const length=Number(h.readBigUInt64BE(28))
    requireOk(Number.isSafeInteger(length)&&length>0&&lstatSync(file).size===headerSize+length+tagSize,'archive size')
    requireOk(readSync(fd,tag,0,tag.length,headerSize+length)===tag.length,'archive tag')
    return {h,tag,length,stamp:Number(h.readBigUInt64BE(20))}
  }finally{closeSync(fd)}
}
async function unseal(file,key,out,expected,maxHours){
  // Even with a private source a changing file must match the independent receipt, including header and tag.
  const {h,tag,length,stamp}=metadata(file)
  const encrypted=sha().update(h),plain=sha()
  const decipher=createDecipheriv('aes-256-gcm',key,h.subarray(8,20),{authTagLength:tagSize})
  decipher.setAAD(h)
  decipher.setAuthTag(tag)
  await pipeline(createReadStream(file,{start:headerSize,end:headerSize+length-1}),
    async function*(input){for await(const data of input){encrypted.update(data);yield data}},
    decipher,async function*(input){for await(const data of input){plain.update(data);yield data}},
    createWriteStream(out,{flags:'wx',mode:0o600}))
  const checksum=plain.digest('hex')
  requireOk(encrypted.update(tag).digest('hex')===expected&&checksum===h.subarray(36).toString('hex'),'archive checksum')
  const age=Date.now()-stamp
  requireOk(Number.isSafeInteger(stamp)&&stamp>0&&age>=-120000&&(!maxHours||age<=Number(maxHours)*3600000),'recovery point age')
  return {stamp,checksum}
}
// Only after authentication. Count unchanged business records, and check signed and frozen originals.
function inventory(path,publicKey,restored=false){
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;')
    const first=sql=>db.prepare(sql).get()
    requireOk(first('PRAGMA integrity_check').integrity_check==='ok'&&!first('PRAGMA foreign_key_check'),'ledger consistency')
    const identity=first('SELECT version,issuer FROM company_identity WHERE id=1')
    requireOk(identity?.version===1,'identity')
    // Fail closed if an older restore routine left credentials, jobs or approvals live on the replacement host.
    if(restored){
      for(const predicate of ['employee_factors','company_factor_key','employees WHERE enabled=1 AND mustChange=0',
        'remote_sites WHERE keyHash IS NOT NULL','service_accounts WHERE keyHash IS NOT NULL',
        'gateway_accounts WHERE keyHash IS NOT NULL OR enabled=1',"gateway_calls WHERE state='running'",
        "remote_grants WHERE state IN ('pending','active')","remote_jobs WHERE state IN ('queued','offered','running')",
        "signing_reviews WHERE state='pending'","wecom_queue WHERE state IN ('queued','retry','sending')"]){
        requireOk(!first('SELECT 1 FROM '+predicate+' LIMIT 1'),'live permissions after recovery')
      }
    }
    if(publicKey)requireOk(sha().update(publicKey.export({type:'spki',format:'der'})).digest('hex')===identity.issuer,'issuer mismatch')
    const counts={}
    for(const name of ['customers','agreements','issuer_license','issuer_payment','issuer_statement','gateway_calls','cases','service_messages']){
      counts[name]=first('SELECT count(*) n FROM '+name).n
    }
    for(const name of ['issuer_license','issuer_statement']){
      for(const r of db.prepare('SELECT file,sha256'+(name==='issuer_license'?',serial,schoolCode,month':'')+' FROM '+name).iterate()){
        requireOk(sha().update(r.file).digest('hex')===r.sha256,'original checksum')
        if(publicKey&&r.serial){
          const original=verifyLicense(r.file,publicKey)
          requireOk(original.serial===r.serial&&original.schoolCode===r.schoolCode&&original.month===r.month,'signed license identity')
        }
      }
    }
    return counts
  }finally{db.close()}
}
async function install(v,source,checksum,counts,publicKey){
  const parent=dirname(v.data)
  return temporary(parent,async stage=>{
    const candidate=join(stage,'candidate')
    await operate(['restore','--data',candidate,'--source',source,'--sha256',checksum,
      '--key',v.key,'--pass-file',v['pass-file'],'--passwords',v.passwords])
    const ledger=join(candidate,'operations.sqlite')
    requireOk(isDeepStrictEqual(counts,inventory(ledger,publicKey,true)),'recovery inventory mismatch')
    requireOk(isDeepStrictEqual(readdirSync(candidate),['operations.sqlite']),'unexpected sidecar')
    // mkdir, rather than rename of an entire folder, prevents replacing even an empty destination.
    mkdirSync(v.data,{mode:0o700})
    renameSync(ledger,join(v.data,'operations.sqlite'))
  })
}
export async function recoverCompany(argv){
  const started=Date.now(),{action,v}=options(argv)
  const finish=fields=>({action,...fields,completedAt:new Date().toISOString(),elapsedMs:Date.now()-started})
  if(action==='keygen'){
    writeFileSync(v['vault-key'],randomBytes(32),{flag:'wx',mode:0o600,flush:true})
    return finish({})
  }
  if(action==='transfer'){
    metadata(v.source)
    const sha256=await save(v.out,createReadStream(v.source),v.sha256)
    return finish({sha256,bytes:lstatSync(v.out).size})
  }
  const key=loadKey(v['vault-key'])
  try{
    const receipt=await temporary(v.work,async work=>{
      const file=join(work,'snapshot.sqlite')
      if(action==='export'){
        const snapshot=await operate(['backup','--data',v.data,'--out',file])
        const records=inventory(file)
        const sha256=await save(v.out,seal(file,key,started,snapshot.sha256))
        return {sha256,bytes:lstatSync(v.out).size,recoveryPoint:new Date(started).toISOString(),records}
      }
      const {stamp,checksum}=await unseal(v.source,key,file,v.sha256,v['max-age-hours'])
      const pub=action==='restore'?createPublicKey(issuerKey(v.key,v['pass-file'])):undefined
      const records=inventory(file,pub)
      if(action==='restore')await install(v,file,checksum,records,pub)
      return {sha256:v.sha256,bytes:lstatSync(v.source).size,recoveryPoint:new Date(stamp).toISOString(),
        ageAtStartMs:Math.max(0,started-stamp),records}
    })
    return finish(receipt)
  }finally{key.fill(0)}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help')){
    for(const [name,fields] of Object.entries(commands)){
      console.log('node scripts/company-recovery.mjs '+name+' '+fields.map(k=>'--'+k+' <'+k+'>').join(' ')+
        (['verify','restore'].includes(name)?' [--max-age-hours N]':''))
    }
  }else try{
    process.umask(0o077)
    console.log(JSON.stringify(await recoverCompany(args)))
  }catch{
    console.error('Company recovery failed. Check isolated paths, permissions, free space, snapshot age, receipt, issuer, vault key and fresh staff credentials.')
    process.exitCode=1
  }
}
