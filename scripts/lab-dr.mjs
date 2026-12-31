#!/usr/bin/env node
// Transfer only a signed release, a freshly encrypted snapshot and a sealed test fixture.
// Both hosts execute trusted local scripts. Neither host runs code from the exchange directory.
import {createCipheriv,createDecipheriv,createPublicKey,generateKeyPairSync,privateDecrypt,
  publicEncrypt,randomBytes,sign,verify} from 'node:crypto'
import {chmodSync,chownSync,constants,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,
  readFileSync,readdirSync,realpathSync,rmSync,unlinkSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as same,parseArgs} from 'node:util'
import {digest,encode} from './delivery-format.mjs'
import {labContext} from './lab-context.mjs'
import {labJourney} from './lab-journey.mjs'
import {certificates,docker,identity,inspectVolume,reopen} from './lab-recovery.mjs'
import {archive} from './school-backup-plan.mjs'
import {installationOptions} from './school-install.mjs'
import {scripts} from './school-migrate.mjs'
import {external,guard,hash,imageId,inside,read,Refusal} from './school-release.mjs'
import {currentBuild,sameCounts} from './school-restore-drill.mjs'

const {school,project,site,company,network,dbHost,restorePort}=labContext()
const home='/srv/smartoa-dr',format='smartoa-lab-dr-v1',fresh={flag:'wx',mode:0o600}
const hex=/^[0-9a-f]{64}$/,nonce=/^[0-9a-f]{24}$/,snapshotId=/^\d{8}T\d{6}Z-[a-f0-9]{32}$/
const bundle=['manifest.json','manifest.sig','compose.school.yml','compose.ca.yml','compose.license.yml',
  'version-baseline.json','api.tar','web.tar','backup.tar','migrate.tar']
const usage='node scripts/lab-dr.mjs prepare|export|restore|verify --dir 交换目录绝对路径 --confirm schooltest\n'+
  '仅限隔离演练校。export 另传 --request 请求摘要，restore 另传 --package 密封包摘要。'
const secret=()=>randomBytes(32).toString('base64')
const put=(file,data)=>writeFileSync(file,data,fresh)
const load=(file,max=16384)=>JSON.parse(read(file,max))
const folder=dir=>mkdirSync(dir,{mode:0o700})
const forMysql=file=>chownSync(file,999,999)
const pub=key=>key.export({format:'pem',type:'spki'})
const un64=str=>Buffer.from(str,'base64')
const b64=buf=>buf.toString('base64')
const fields=(obj,keys)=>same(Object.keys(obj).sort(),keys.split(' ').sort())

export function options([action,...args]){
  const {values:v,tokens}=parseArgs({args,tokens:true,options:Object.fromEntries(
    ['dir','confirm','request','package'].map(k=>[k,{type:'string'}]))})
  const dig=action==='export'?'request':action==='restore'?'package':''
  guard(['prepare','export','restore','verify'].includes(action)&&v.confirm==='schooltest'&&tokens.length===Object.keys(v).length&&
    fields(v,'confirm dir'+(dig?' '+dig:''))&&(!dig||hex.test(v[dig]))&&v.dir&&isAbsolute(v.dir)&&resolve(v.dir)===v.dir&&
    !/\p{C}/u.test(v.dir)&&[home,site,company].every(p=>!inside(p,v.dir)&&!inside(v.dir,p)),usage)
  return {action,dir:v.dir,expected:v[dig]}
}

function engine(target){
  const wsl=target?'SmartOA-DR2404':'SmartOA-Lab2404'
  guard(process.platform==='linux'&&process.arch==='x64'&&process.getuid()===0&&
    (!/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease','utf8'))||process.env.WSL_DISTRO_NAME===wsl)&&
    /^ID=ubuntu$/m.test(readFileSync('/etc/os-release','utf8'))&&
    /^VERSION_ID="24\.04"$/m.test(readFileSync('/etc/os-release','utf8')),'仅限 Ubuntu 24.04 x86_64 隔离验收机')
  guard(lstatSync('/var/run/docker.sock').isSocket()&&docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'])==='unix:///var/run/docker.sock'&&
    docker(['info','--format','{{.DockerRootDir}}'])==='/var/lib/docker','只能使用本机 Docker 引擎')
  const id=docker(['info','--format','{{.ID}}'])
  guard(/^[a-z0-9:-]{20,128}$/i.test(id),'不能确认本机引擎身份')
  if(target)guard(!existsSync(site)&&!existsSync(company)&&!docker(['ps','-aq']),'目标须为专用空闲演练机')
  return digest(id)
}

function exchange(dir,action){
  if(action==='prepare'&&!existsSync(dir))folder(dir)
  guard(realpathSync(dir)===dir&&lstatSync(dir).isDirectory(),'交换目录不能为链接')
  const names=readdirSync(dir).sort()
  const request=['request.json'],packed=[...request,'snapshot.campus','capsule.json','bundle']
  guard(same(names,({prepare:[],export:request,restore:packed.slice().sort(),verify:[...packed,'receipt.json'].sort()})[action]),
    '交换目录必须为本次演练专用，文件集不符')
  return (...parts)=>join(dir,...parts)
}
function privateDir(dir,create=false){
  if(create)folder(external(dir))
  const s=lstatSync(external(dir))
  guard(s.isDirectory()&&s.uid===0&&!(s.mode&0o077),'演练状态目录必须为 root 私有目录')
  return (...parts)=>external(join(dir,...parts))
}
function copy(from,to){
  const s=lstatSync(from)
  guard(s.isFile()&&s.size>0&&s.nlink===1,'传输对象必须是独立常规文件')
  copyFileSync(from,to,constants.COPYFILE_EXCL)
}
function copyRelease(from,to){
  guard(realpathSync(from)===from&&same(readdirSync(from).sort(),[...bundle].sort()),'只接收完整签名发行包')
  folder(to)
  for(const name of bundle)copy(join(from,name),join(to,name))
}

export function challenge(targetEngine){
  const recipient=generateKeyPairSync('rsa',{modulusLength:3072})
  const signer=generateKeyPairSync('ed25519')
  const request=encode({format,school,id:randomBytes(12).toString('hex'),targetEngine,
    recipient:pub(recipient.publicKey),signer:pub(signer.publicKey)})
  const pem=k=>k.privateKey.export({format:'pem',type:'pkcs8'})
  return {request,recipient:pem(recipient),signer:pem(signer)}
}
export function parseRequest(bytes,pinned){
  guard(digest(bytes)===pinned,'灾备请求与独立传递的指纹不符')
  const q=JSON.parse(bytes)
  guard(fields(q,'format school id targetEngine recipient signer')&&q.format===format&&q.school===school&&nonce.test(q.id)&&
    hex.test(q.targetEngine)&&[q.recipient,q.signer].every(s=>pub(createPublicKey(s))===s)&&
    createPublicKey(q.recipient).asymmetricKeyType==='rsa'&&createPublicKey(q.recipient).asymmetricKeyDetails.modulusLength===3072&&
    createPublicKey(q.signer).asymmetricKeyType==='ed25519','目标机器请求或密钥不符')
  return q
}

// One-use envelope. The normal school backup key never enters the transfer or restore job.
export function seal(payload,requestSha256,recipient){
  const key=randomBytes(32),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from(format+'\n'+requestSha256))
  const data=Buffer.concat([cipher.update(encode(payload)),cipher.final()])
  return encode({iv:b64(iv),key:b64(publicEncrypt({key:recipient,oaepHash:'sha256'},key)),data:b64(data),tag:b64(cipher.getAuthTag())})
}
export function unseal(bytes,pinned,requestSha256,recipient){
  guard(digest(bytes)===pinned,'密封包与独立传递的指纹不符')
  const x=JSON.parse(bytes)
  const key=privateDecrypt({key:recipient,oaepHash:'sha256'},un64(x.key))
  const decipher=createDecipheriv('aes-256-gcm',key,un64(x.iv),{authTagLength:16})
  decipher.setAAD(Buffer.from(format+'\n'+requestSha256))
  decipher.setAuthTag(un64(x.tag))
  return JSON.parse(Buffer.concat([decipher.update(un64(x.data)),decipher.final()]))
}

function prepare(media,targetEngine){
  const {request,recipient,signer}=challenge(targetEngine)
  const local=privateDir(join(home,JSON.parse(request).id),true)
  put(local('request.json'),request)
  put(local('recipient.pem'),recipient)
  put(local('signer.pem'),signer)
  put(media('request.json'),request)
  return {result:'target_ready',school,requestSha256:digest(request),targetEngine}
}

const snapMount=(dir,readonly)=>['--mount','type=bind,src='+dir+',dst=/backups'+(readonly?',readonly':'')]
const imageArgs=['run','--rm','--pull','never','--init','--no-healthcheck','--read-only','--tmpfs','/tmp',
  '--cap-drop','ALL','--security-opt','no-new-privileges:true']
const keyEnv=key=>'CAMPUS_SCHOOL_CODE='+school+'\nCAMPUS_SCHOOL_BACKUP_KEY='+key+'\n'
function snapshot(o,path,image,key){
  const env=read(o.path('config','runtime.env'),65536).toString()
  const user=env.match(/^CAMPUS_SCHOOL_BACKUP_USER=(oa_[a-f0-9]{12}_bk)$/m)?.[1]
  const password=env.match(/^CAMPUS_SCHOOL_BACKUP_PASSWORD=(Ax7![0-9a-f]{48})$/m)?.[1]
  guard(user&&password,'仅接受向导生成的独立备份账号')
  const root=path('snapshots')
  folder(root)
  forMysql(root)
  put(path('source.env'),keyEnv(key)+['CAMPUS_SCHOOL_DB_HOST='+dbHost,'CAMPUS_SCHOOL_DB_PORT=3306',
    'CAMPUS_SCHOOL_DB_CA=/run/ca.pem','CAMPUS_SCHOOL_DB_TLS=VERIFY_IDENTITY',
    'CAMPUS_SCHOOL_BACKUP_USER='+user,'CAMPUS_SCHOOL_BACKUP_PASSWORD='+password,''].join('\n'))
  const b=JSON.parse(docker([...imageArgs,'--network',network,'--env-file',path('source.env'),
    '--mount','type=bind,src='+o.caFile+',dst=/run/ca.pem,readonly',...snapMount(root,false),image,'backup']))
  unlinkSync(path('source.env'))
  validateSnapshot(b)
  put(path('verify.env'),keyEnv(key))
  const checked=JSON.parse(docker([...imageArgs,'--network','none','--env-file',path('verify.env'),
    ...snapMount(root,true),image,'verify',b.id]))
  guard(checked.id===b.id&&checked.code===school&&checked.hash===b.hash&&checked.protectedBytes===b.protectedBytes,
    '独立备份校验未通过')
  return b
}
function validateSnapshot(b){
  guard(b.code===school&&snapshotId.test(b.id)&&hex.test(b.hash)&&b.counts&&Object.keys(b.counts).length&&
    Number.isSafeInteger(b.protectedBytes)&&b.protectedBytes>36,'备份身份或对象清单不符')
}

// No traversal of the installation directory. Project only the fields labJourney.verify reads.
function fixture(o,{state,target,expected}){
  const initial=target.sequence===1,accounts=load(o.path('lab','accounts.json'),1024)
  guard(fields(accounts,'admin staff')&&/^[0-9a-f]{48}$/.test(accounts.admin)&&hex.test(accounts.staff)&&
    fields(expected,'id previous digest archive leave meetings pointsMonth bytes')&&
    fields(expected.archive,'manifest reprint originals reviews')&&[expected.leave,expected.meetings].every(x=>fields(x,'id digest bytes')),
    '只允许演练专用账号及试办摘要，禁止附加其他配置')
  return {plan:o.p,expected,dispatch:state.dispatch,release:read(o.path('trust','release.pub'),16384).toString(),
    license:read(o.path('trust','license.pub'),16384).toString(),accounts,
    handoff:read(o.path(initial?'incoming':'update-'+state.dispatch,'handoff.json'),32768).toString(),
    proof:load(o.path('receipts',initial?'deployment.json':'upgrade-'+state.dispatch+'.json'))}
}
function reference({target,expected},{id,targetEngine},sourceEngine,requestSha256,b,snapshotSha256){
  guard(sourceEngine!==targetEngine&&hex.test(sourceEngine),'源和目标必须使用两个独立 Docker 引擎')
  return {format,id,school,requestSha256,sourceEngine,targetEngine,releaseId:target.id,revision:target.revision,
    sequence:target.sequence,schema:target.schema,backup:b.id,hash:b.hash,protectedBytes:b.protectedBytes,snapshotSha256,
    digest:expected.digest,manifest:expected.archive.manifest,bytes:expected.bytes}
}
async function withSource(fn){
  const o=installationOptions(['check','--plan',site+'/site.json'])
  const lock=o.path('.delivery-running')
  put(lock,String(process.pid))
  try{return await fn(o,await identity(o))}finally{unlinkSync(lock)}
}
async function withWork(local,fn){
  const dir=mkdtempSync(local('work-'))
  try{return await fn((...parts)=>join(dir,...parts))}
  finally{rmSync(dir,{recursive:true,force:true})}
}

async function pack({local,media,q,request,requestSha256,engine:sourceEngine,step}){
  guard(sourceEngine!==q.targetEngine,'禁止将备份发回同一 Docker 引擎')
  put(local('request.json'),request)
  return withSource((o,before)=>withWork(local,async path=>{
    step('临时备份密钥和独立快照')
    const synthetic=fixture(o,before),key=secret(),b=snapshot(o,path,before.images.backup,key)
    const input=archive(path('snapshots',school),b.id)
    const ref=reference(before,q,sourceEngine,requestSha256,b,await hash(input))
    step('复制密文及已验签的发行包')
    copy(input,media('snapshot.campus'))
    copyRelease(o.path('live',before.target.id),media('bundle'))
    guard(await hash(media('snapshot.campus'))===ref.snapshotSha256&&same(await identity(o),before),
      '备份传输不完整或演练期间版本发生变化')
    const bytes=seal({key,b,ref,fixture:synthetic},requestSha256,q.recipient)
    const packageSha256=digest(bytes)
    put(local('expected.json'),encode({...ref,packageSha256}))
    put(media('capsule.json'),bytes)
    return {result:'encrypted_package_ready',school,sourceEngine,packageSha256,backup:b.id,sequence:ref.sequence}
  }))
}

export async function stage(media,path,{ref,fixture:f}){
  guard(hex.test(ref.releaseId)&&hex.test(f.dispatch)&&f.plan.school===school&&[1,2].includes(ref.sequence)&&
    fields(f.accounts,'admin staff')&&digest(f.handoff)===f.dispatch,'演练校交付数据不符')
  const at=(...parts)=>path(school,...parts),initial=ref.sequence===1
  const order=initial?'incoming':'update-'+f.dispatch
  for(const dir of ['',order,'trust','lab','receipts','live'])folder(at(dir))
  for(const k of ['release','license'])put(at('trust',k+'.pub'),f[k])
  chmodSync(at('trust','license.pub'),0o644)
  put(at('site.json'),encode(f.plan))
  put(at('lab','accounts.json'),encode(f.accounts))
  put(at('lab','baseline.json'),encode(f.expected))
  put(at('live','state.json'),encode({mode:'docker',school,current:ref.releaseId,dispatch:f.dispatch}))
  put(at(order,'handoff.json'),f.handoff)
  put(at('receipts',initial?'deployment.json':'upgrade-'+f.dispatch+'.json'),encode(f.proof))
  copyRelease(media('bundle'),at('live',ref.releaseId))
  const o=installationOptions(['check','--plan',at('site.json')])
  const build=await currentBuild(o)
  guard(same(Object.fromEntries(scripts().map(s=>[s.name,s.sha])),load(join(build.dir,'version-baseline.json')).database.migrations),
    '目标机可信脚本和签名包数据库版本不一致')
  return {...build,expected:f.expected,labSite:at()}
}

export function loadImages(run,{target,images,dir}){
  for(const role of ['backup','api','web']){
    const tag=project+'-'+role+':'+target.revision
    const id=run(['image','ls','--no-trunc','--format','{{.ID}}',tag])
    guard(!id||id===images[role],'目标存在同标签的其他镜像，拒绝覆盖')
    if(!id)run(['image','load','--input',join(dir,role+'.tar')])
    guard(imageId(run,tag)===images[role],'加载镜像与签名不符')
  }
}
export function importSnapshot(run,{root,envFile,volume,image,b}){
  validateSnapshot(b)
  guard(new RegExp('^'+project+'-recovery-[a-f0-9]{24}$').test(volume)&&
    !run(['volume','ls','--format','{{.Name}}']).split(/\r?\n/).includes(volume),'必须使用新恢复卷')
  guard(run(['volume','create','--driver','local','--label','com.docker.compose.project='+project,
    '--label','com.docker.compose.volume=recovery',volume])===volume,'不能确认新建卷')
  inspectVolume(run,volume)
  const result=JSON.parse(run([...imageArgs,'--network','none','--env-file',envFile,...snapMount(root,true),
    '--mount','type=volume,src='+volume+',dst=/recovery',image,'restore',b.id]))
  guard(result.code===school&&result.id===b.id&&result.hash===b.hash&&result.protectedBytes===b.protectedBytes&&
    sameCounts(school,b.counts,result.counts),'恢复点、原件或业务数据清单不一致')
  inspectVolume(run,volume)
}
async function restore({local,media,q,requestSha256,engine:targetEngine,expected:packageSha256,step}){
  guard(q.targetEngine===targetEngine&&!existsSync(local('receipt.json')),'必须由原请求机首次恢复')
  const started=Date.now()
  step('验证密封包和目标身份')
  const payload=unseal(read(media('capsule.json'),262144),packageSha256,requestSha256,read(local('recipient.pem'),4096))
  const {key,b,ref}=payload
  validateSnapshot(b)
  guard(un64(key).length===32&&b64(un64(key))===key&&ref.sourceEngine!==targetEngine&&ref.school===school&&
    ref.requestSha256===requestSha256&&ref.id===q.id,'恢复快照身份不符')
  const volume=project+'-recovery-'+randomBytes(12).toString('hex')
  const lock=join(home,'.restoring')
  put(lock,q.id)
  try{
    await withWork(local,async path=>{
      step('目标机发行验签和快照核验')
      const build=await stage(media,path,payload)
      const root=path('snapshots'),sub=join(root,school),file=join(sub,b.id+'.campus')
      folder(root)
      folder(sub)
      copy(media('snapshot.campus'),file)
      chmodSync(file,0o600)
      for(const p of [root,sub,file])forMysql(p)
      guard(lstatSync(file).size===b.protectedBytes&&same(ref,reference(build,q,ref.sourceEngine,requestSha256,b,await hash(file))),
        '目标机版本、业务摘要或备份文件不符')
      step('导入离线镜像')
      loadImages(docker,build)
      const password=secret(),envFile=path('restore.env')
      put(envFile,keyEnv(key)+'CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD='+password+'\n')
      step('目标机新卷禁网恢复')
      importSnapshot(docker,{root,envFile,volume,image:build.images.backup,b})
      unlinkSync(envFile)
      put(path('root.cnf'),'[client]\nuser=root\npassword='+password+'\n')
      certificates(path)
      const result=await reopen({...build,run:docker,path,volume,pause:sleep,step,verify:args=>labJourney(args,step)})
      inspectVolume(docker,volume)
      guard(result.digest===ref.digest&&result.manifest===ref.manifest&&result.bytes===ref.bytes&&!docker(['ps','-aq']),
        '目标机试办对照或临时服务清理不符')
    })
    step('签署目标机回执')
    const evidence={...ref,packageSha256,volume,elapsedMs:Date.now()-started,port:restorePort,temporaryServicesRemoved:true}
    const receipt=signed(evidence,read(local('signer.pem'),4096))
    put(local('receipt.json'),receipt)
    unlinkSync(local('signer.pem'))
    unlinkSync(local('recipient.pem'))
    put(media('receipt.json'),receipt)
    return {result:'second_engine_restored',...evidence}
  }finally{unlinkSync(lock)}
}

export function signed(evidence,signer){
  return encode({evidence,signature:b64(sign(null,encode(evidence),signer))})
}
export function validateReceipt(bytes,pinned,signer){
  const value=JSON.parse(bytes)
  guard(fields(value,'evidence signature')&&verify(null,encode(value.evidence),signer,un64(value.signature)),
    '目标机验收签名无效')
  const {volume,elapsedMs,port,temporaryServicesRemoved,...ref}=value.evidence
  guard(same(ref,pinned)&&ref.sourceEngine!==ref.targetEngine&&ref.school===school&&temporaryServicesRemoved===true&&
    Number.isSafeInteger(elapsedMs)&&elapsedMs>0&&port===restorePort&&
    new RegExp('^'+project+'-recovery-[a-f0-9]{24}$').test(volume),'目标回执与本次演练不符')
  return value.evidence
}
async function check({local,media,q,engine:sourceEngine}){
  const pinned=load(local('expected.json'))
  guard(pinned.sourceEngine===sourceEngine&&pinned.targetEngine===q.targetEngine,'验收机器不符')
  const bytes=read(media('receipt.json'),16384)
  const evidence=validateReceipt(bytes,pinned,q.signer)
  return withSource((o,before)=>{
    guard(before.target.id===pinned.releaseId&&before.expected.digest===pinned.digest&&
      before.expected.archive.manifest===pinned.manifest&&before.expected.bytes===pinned.bytes,'源机版本或试办基线变化')
    put(o.path('receipts','dr-'+q.id+'.json'),bytes)
    return {result:'second_engine_verified',...evidence}
  })
}

export async function labDr(args,step=()=>{}){
  const {action,dir,expected}=options(args)
  const id=engine(['prepare','restore'].includes(action))
  if(!existsSync(home))folder(external(home))
  privateDir(home)
  const media=exchange(dir,action)
  if(action==='prepare')return prepare(media,id)
  const request=read(media('request.json'),16384),requestSha256=digest(request)
  const q=parseRequest(request,action==='export'?expected:requestSha256)
  const local=privateDir(join(home,q.id),action==='export')
  if(action!=='export')guard(read(local('request.json'),16384).equals(request),'与本机留存请求不符')
  return ({export:pack,restore,verify:check})[action]({local,media,q,request,requestSha256,expected,engine:id,step})
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  let phase='演练主机和请求校验'
  if(same(process.argv.slice(2),['--help']))console.log(usage)
  else try{console.log(JSON.stringify(await labDr(process.argv.slice(2),s=>{phase=s})))}
  catch(e){
    const line=e.stack?.match(/(?:lab-dr|lab-recovery|lab-journey|school-journey)\.mjs:\d+/)?.[0]??''
    console.error('跨机灾备未通过',phase,line,e instanceof Refusal?e.message:'请检查本机配置和运行状态')
    process.exitCode=1
  }
}
