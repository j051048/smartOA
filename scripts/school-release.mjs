#!/usr/bin/env node
// Offline, single-school release tool. The school runs its trusted copy, never code from an incoming directory.
import {spawnSync} from 'node:child_process'
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from 'node:crypto'
import {closeSync,constants,copyFileSync,createReadStream,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,
  readFileSync,readdirSync,renameSync,statfsSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fetchVersions,VERSION} from './version-check.mjs'

const source=fileURLToPath(new URL('..',import.meta.url))
const roles=['api','web','migrate','backup']
const resources=['compose.school.yml','compose.ca.yml','compose.license.yml','version-baseline.json',...roles.map(x=>x+'.tar')]
const domain=Buffer.from('smartoa.school.release.v1\n')
const digest=data=>createHash('sha256').update(data).digest('hex')
const idPattern=/^[a-f0-9]{64}$/
const project=school=>'school-'+school
const image=(school,role,revision)=>project(school)+'-'+role+':'+revision
const permissions={mode:0o600,flag:'wx'}
const usage=[
  'node scripts/school-release.mjs keys --private FILE --public FILE',
  '  pack --school CODE --sequence N --private FILE --bundle DIR',
  '  verify --school CODE --public FILE --bundle DIR',
  '  install|adopt|upgrade|rollback --school CODE --public FILE --root DIR [--bundle DIR]',
  '    (--config DIR | --files-only) [--apply --confirm CODE [--resume]] [rollback 专用 --cancel-upgrade]',
  '默认只预检。rollback 自动选上一可兼容版本。--files-only 仅演练文件切换，不调用 Docker。'
].join('\n')

class Refusal extends Error {}
function guard(ok,message){if(!ok)throw new Refusal(message)}
const inside=(dir,p)=>{const s=relative(dir,p);return !isAbsolute(s)&&s!=='..'&&!s.startsWith('..'+sep)}
function location(path){
  guard(typeof path==='string'&&path.length&&!path.split(/[\\/]/).includes('..'),'目录或文件路径无效')
  const abs=resolve(path)
  for(let p=abs;p!==dirname(p);p=dirname(p)){
    try{guard(!lstatSync(p).isSymbolicLink(),'拒绝符号链接与目录连接')}
    catch(e){if(e.code!=='ENOENT')throw e}
  }
  return abs
}
function external(path){
  const p=location(path)
  guard(!inside(source,p)&&!inside(p,source),'密钥、交付目录和配置必须位于工程之外')
  return p
}
function regular(path,max=Number.MAX_SAFE_INTEGER){
  const s=lstatSync(location(path))
  guard(s.isFile()&&s.size>0&&s.size<=max&&s.nlink===1,'拒绝不安全文件或文件大小异常')
  return s
}
function read(path,max=1048576){regular(path,max);return readFileSync(path)}
async function hash(path){
  regular(path)
  const h=createHash('sha256')
  for await(const chunk of createReadStream(path))h.update(chunk)
  return h.digest('hex')
}
function trust(path,privatePart=false){
  const key=read(external(path),16384)
  if(!privatePart)guard(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\s*$/.test(key.toString()),'学校侧仅接受单个 PEM 公钥')
  if(privatePart&&process.platform!=='win32')guard(!(lstatSync(path).mode & 0o077),'签名私钥权限过宽')
  const result=privatePart?createPrivateKey(key):createPublicKey(key)
  guard(result.asymmetricKeyType==='ed25519','请使用独立的 Ed25519 交付密钥')
  return result
}
// The commercial handoff uses the same trusted-path and public-key rules.
export {Refusal,guard,inside,external,read,trust,local,docker,imageId,hash,schoolHealth}
function keygen(o){
  const priv=external(o.private),pub=external(o.public)
  guard(priv!==pub&&!existsSync(priv)&&!existsSync(pub),'禁止覆盖已有密钥')
  const keys=generateKeyPairSync('ed25519')
  writeFileSync(priv,keys.privateKey.export({format:'pem',type:'pkcs8'}),permissions)
  writeFileSync(pub,keys.publicKey.export({format:'pem',type:'spki'}),permissions)
  return {result:'keys_created',keyId:digest(readFileSync(pub))}
}
function docker(args,revision){
  // Avoid ambient Compose overrides and XML/JSON/env payloads in logs.
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(?:CAMPUS_|COMPOSE_|DOCKER_HOST|DOCKER_CONTEXT)/i.test(k)))
  if(revision){env.CAMPUS_RELEASE=revision;env.CAMPUS_BUILD_REVISION=revision}
  const r=spawnSync('docker',args,{encoding:'utf8',env,windowsHide:true,maxBuffer:4*1024*1024,timeout:4_000_000})
  guard(!r.error&&r.status===0,'Docker 操作未通过。请在受限终端核对当前步骤与运行日志。')
  return r.stdout.trim()
}
function local(run){
  const endpoint=run(['context','inspect','--format','{{.Endpoints.docker.Host}}'])
  guard(/^(?:unix:\/\/\/|npipe:\/\/)/.test(endpoint),'需要本机容器引擎')
}
async function schoolHealth(site){
  return fetchVersions(site,site,{fetchImpl:async(url,options)=>{
    const response=await fetch(url,options)
    if(url.endsWith('/api/v1/status')){
      const status=await response.clone().json()
      guard(status.status==='ok'&&status.mode==='school','目标服务未在学校模式运行')
    }
    return response
  }})
}
function imageId(run,ref){
  const value=run(['image','inspect','--format','{{.Os}}/{{.Architecture}} {{.Id}}',ref])
  guard(/^linux\/amd64 sha256:[0-9a-f]{64}$/.test(value),'镜像必须是 Linux x86-64')
  return value.split(' ')[1]
}
async function pack(o,run,version){
  const key=trust(o.private,true)
  const dir=external(o.bundle),school=o.school,sequence=Number(o.sequence)
  guard(Number.isSafeInteger(sequence)&&sequence>0&&String(sequence)===o.sequence,'序号必须是正整数')
  const proof=await version()
  guard(proof.clean&&/^[0-9a-f]{40}$/.test(proof.commit),'须使用已提交的干净构建目录')
  local(run)
  const m={format:1,school,sequence,revision:proof.commit,release:proof.release,schema:proof.schema,images:{},files:{}}
  mkdirSync(dir,{mode:0o700})
  for(const role of roles){
    const ref=image(school,role,m.revision)
    m.images[role]=imageId(run,ref)
    run(['image','save','--output',join(dir,role+'.tar'),ref])
    guard(imageId(run,ref)===m.images[role],'导出期间镜像标签已更改')
  }
  for(const name of resources){
    const out=join(dir,name)
    if(!name.endsWith('.tar'))copyFileSync(join(source,name.endsWith('.yml')?'deploy':'',name),out)
    m.files[name]=await hash(out)
  }
  guard(digest(read(join(dir,'version-baseline.json')).toString().replaceAll('\r\n','\n'))===proof.baseline,'构建基线漂移')
  const raw=Buffer.from(JSON.stringify(m)+'\n')
  writeFileSync(join(dir,'manifest.json'),raw,permissions)
  writeFileSync(join(dir,'manifest.sig'),sign(null,Buffer.concat([domain,raw]),key),permissions)
  return {result:'signed',...label(m,digest(raw))}
}
function label(m,id){return {school:m.school,sequence:m.sequence,revision:m.revision,release:m.release,schema:m.schema,id}}
async function inspect(dir,school,key){
  guard(lstatSync(location(dir)).isDirectory(),'交付包目录无效')
  const actual=readdirSync(dir)
  guard(actual.length===resources.length+2&&['manifest.json','manifest.sig',...resources].every(n=>actual.includes(n)),
    '交付文件缺失或夹带未授权文件')
  const raw=read(join(dir,'manifest.json'),16384)
  guard(verify(null,Buffer.concat([domain,raw]),key,read(join(dir,'manifest.sig'),64)),'交付签名无效')
  const m=JSON.parse(raw)
  guard(m.format===1&&m.school===school,'交付校码或格式不匹配')
  guard(Object.keys(m.files).length===resources.length&&Object.keys(m.images).length===roles.length
    &&Number.isSafeInteger(m.sequence)&&m.sequence>0&&/^[0-9a-f]{40}$/.test(m.revision)
    &&roles.every(role=>/^sha256:[a-f0-9]{64}$/.test(m.images[role])),'交付版本或镜像标识无效')
  // Only fixed filenames are read, copied and passed to Docker. Never unpack a tar on the host.
  for(const name of resources)guard(await hash(join(dir,name))===m.files[name],'内容校验失败 '+name)
  const baseline=JSON.parse(read(join(dir,'version-baseline.json')))
  const migrations=baseline.database.migrations
  guard(m.schema===baseline.database.version&&typeof m.release==='string'&&VERSION.test(m.release)&&m.release===baseline.release&&Number.isSafeInteger(m.schema)
    &&Object.keys(migrations).length===m.schema&&Object.values(migrations).every(v=>idPattern.test(v)),'版本基线不匹配')
  return {...label(m,digest(raw)),dir,images:m.images,migrations}
}
function writeState(path,state){
  const tmp=path+'.'+randomUUID()
  const fd=openSync(tmp,'wx',0o600)
  try{writeFileSync(fd,JSON.stringify(state)+'\n');fsyncSync(fd)}finally{closeSync(fd)}
  // A short-lived Windows reader can block replacement. Never unlink the last good checkpoint.
  for(let attempt=0;;attempt++){
    try{renameSync(tmp,path);return}
    catch(e){
      if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(e.code)||attempt>=12)throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40)
    }
  }
}

// One trusted runtime file plus a short-lived overlay. Compose passes each container only
// its own whitelisted keys. No database or signing secret enters command lines or receipts.
function runtime(run,target,config,opening,releaseKey,dispatch){
  const file=join(config,'runtime.env'),jobs=join(config,'jobs.env')
  const keys=path=>read(path).toString().replace(/^\uFEFF/,'').split(/\r?\n/).map(s=>s.trim())
    .filter(s=>s&&!s.startsWith('#')).map(line=>{
      const name=line.match(/^(CAMPUS_[A-Z0-9_]+)=/)?.[1]
      guard(name,'仅允许逐行 CAMPUS_ 环境变量')
      return name
    })
  const job=/^CAMPUS_SCHOOL_(?:DB_ADMIN_USER|DB_ADMIN_PASSWORD|DB_ACCOUNT_HOST|MIGRATION_USER|MIGRATION_PASSWORD|INITIAL_PASSWORD|NAME|ADMIN|ADMIN_NAME|HALLS)$/
  const settings=keys(file)
  const licensing=settings.includes('CAMPUS_LICENSE_PUBLIC_KEY_FILE')
  guard(!settings.some(k=>job.test(k)||k==='CAMPUS_ALLOW_TEST_DB_TLS'),'常驻配置包含一次性凭据或测试开关')
  guard(keys(jobs).every(k=>job.test(k)),'一次性配置包含非任务变量')
  const compose=(withJobs,...args)=>run(['compose','-p',project(target.school),'--env-file',file,
    ...(withJobs?['--env-file',jobs]:[]),'-f',join(target.dir,'compose.school.yml'),
    '-f',join(target.dir,'compose.ca.yml'),...(licensing?['-f',join(target.dir,'compose.license.yml')]:[]),
    '--profile',withJobs?'*':'ops',...args],target.revision)
  const cfg=JSON.parse(compose(true,'config','--format','json'))
  const {api,web,backup,grants,migrate,initialize}=cfg.services
  for(const [role,s] of Object.entries({api,web,backup,migrate,initialize,grants})){
    const kind=role==='initialize'?'api':role==='grants'?'migrate':role
    guard(s.image===image(target.school,kind,target.revision),'镜像标识与签名包不匹配')
    if(role!=='web')guard(s.environment.CAMPUS_SCHOOL_CODE===target.school&&
      s.environment.CAMPUS_SCHOOL_DB_TLS==='VERIFY_IDENTITY','学校或数据库证书模式不匹配')
  }
  const required=(service,fields)=>guard(fields.every(k=>service.environment['CAMPUS_SCHOOL_'+k]),
    '缺少学校数据库、备份或一次性任务参数')
  required(api,['DB_USER','DB_PASSWORD','DB_HOST'])
  required(grants,['DB_ADMIN_USER','DB_ADMIN_PASSWORD'])
  required(migrate,['MIGRATION_USER','MIGRATION_PASSWORD'])
  required(backup,['BACKUP_USER','BACKUP_PASSWORD','BACKUP_KEY'])
  if(opening)required(initialize,['NAME','ADMIN','ADMIN_NAME','INITIAL_PASSWORD'])
  if(dispatch){
    guard(licensing,'商业交付必须挂载独立授权公钥')
    if(opening)guard(initialize.environment.CAMPUS_SCHOOL_NAME===dispatch.schoolName,'初始化校名与交付单不一致')
  }
  const ca=external(cfg.secrets['school-db-ca'].file)
  regular(ca)
  if(licensing){
    const path=external(cfg.secrets['campus-license-public'].file)
    regular(path,4096)
    const publicKey=trust(path)
    guard(!inside(target.dir,path)&&!publicKey.equals(releaseKey),'授权公钥必须独立于交付签名密钥和安装包')
    if(dispatch)guard(publicKey.equals(dispatch.licenseKey),'挂载的授权公钥与交付单验签公钥不符')
    guard(api.environment.CAMPUS_LICENSE_PUBLIC_KEY_FILE==='/run/secrets/campus-license-public','授权公钥挂载位置不匹配')
  }
  const port=Number(web.ports[0].published)
  guard(web.ports[0].host_ip==='127.0.0.1'&&port>0&&port<65536,'Web 须绑定本机回环端口')
  const network=cfg.networks.database.name
  guard(/^[\w][\w.-]{0,127}$/.test(network)&&!['bridge','host','default','none'].includes(network),'数据库须接入专用网络')
  run(['network','inspect',network])
  const db=digest(JSON.stringify([target.school,network,api.environment.CAMPUS_SCHOOL_DB_HOST,
    api.environment.CAMPUS_SCHOOL_DB_PORT,cfg.volumes.snapshots.name]))
  const jobRun=(role,...args)=>compose(true,'run','--rm','--no-deps','--pull','never','-T',role,...args)
  return {db,port,compose,jobRun}
}

function sameSchema(old,next){
  return old.schema===next.schema&&Object.entries(old.migrations).every(([k,v])=>v===next.migrations[k])
}
export function newerOrEqual(next,prior){
  // A final release outranks every RC. Within an RC, the base precedes its patches.
  const tuple=v=>{
    const [major,minor,patch,rc=Infinity,fix=-1]=v.split(/\.|-rc\./).map(Number)
    return [major,minor,patch,rc,fix]
  }
  const a=tuple(next),b=tuple(prior)
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]>b[i]
  return true
}
const brief=r=>r?label(r,r.id):null
async function deploy(o,run,health,dispatch){
  const key=trust(o.public),school=o.school
  const verifyAt=async(dir,id)=>{
    guard(!inside(dir,location(o.public)),'必须使用独立可信公钥')
    const t=await inspect(dir,school,key)
    guard(!id||id===t.id,'交付状态与存档不一致')
    return t
  }
  if(o.action==='verify')return {result:'verified',...brief(await verifyAt(location(o.bundle)))}
  const root=external(o.root)
  const mode=o['files-only']?'files_only':'docker'
  const files=mode==='files_only'
  guard(files?!o.config:!!o.config,'请选择 --config 或 --files-only 之一')
  guard(!inside(root,location(o.public)),'可信公钥不能位于安装目录')
  guard(!o.apply||o.confirm===school,'执行必须指定 --apply --confirm 校码')
  guard(!o.resume||o.apply,'断点续办须显式执行')
  guard(!o.bundle||(!inside(root,location(o.bundle))&&!inside(location(o.bundle),root)),'来包与安装目录不得重叠')
  const config=files?null:external(o.config)
  if(config)guard(!inside(root,config)&&!inside(config,root)&&(!o.bundle||!inside(location(o.bundle),config)),'配置目录须独立存放')
  const statePath=join(root,'state.json'),lock=join(root,'.operation')
  if(o.apply){
    if(!existsSync(root))mkdirSync(root,{mode:0o700})
    writeFileSync(lock,String(process.pid),permissions)
  }
  try{
    const initial={mode,school,highest:0,current:null,previous:null}
    const state=existsSync(statePath)?JSON.parse(read(statePath)):initial
    guard(state.mode===mode&&state.school===school,'校码或安装模式不一致')
    if(state===initial&&existsSync(root))guard(readdirSync(root).every(f=>f==='.operation'),'安装目录中存在未登记的内容')
    const installed=async id=>{
      guard(typeof id==='string'&&idPattern.test(id),'缺少可用的已签名存档')
      return verifyAt(join(root,id),id)
    }
    const current=state.current?await installed(state.current):null
    const action=o.action,opening=action==='install',adopt=action==='adopt',rollback=action==='rollback'
    // A failed new image may never reach healthy. A deliberate same-schema cancellation
    // restarts the last verified build without applying DDL or losing the old slot.
    if(o['cancel-upgrade']){
      guard(state.pending?.action==='upgrade'&&!o.resume&&current,'只能撤销刚才未完成的升级')
      const abandoned=await installed(state.pending.target)
      guard(sameSchema(current,abandoned),'中断升级涉及结构变化，请先隔离恢复并核验增量')
      // Save the rejected sequence with the rollback intent. After that checkpoint
      // --resume refers to the active build and no longer has the rejected target.
      state.highest=Math.max(state.highest,abandoned.sequence)
    }
    const cancel=!!o['cancel-upgrade']||!!state.pending?.cancel
    const pending=o['cancel-upgrade']?null:state.pending
    if(pending?.dispatch)guard(pending.dispatch===dispatch?.sha256,'续办必须使用原交付单')
    guard(!!pending===!!o.resume&&(!pending||pending.action===action),'中断后请核对状态，用原命令加 --resume 续办')
    let target=cancel?current:rollback?await installed(state.previous):await verifyAt(location(o.bundle))
    guard(!pending||pending.target===target.id,'中断后必须使用同一交付包')
    // Check inside the operation lock, before trusting an already-current pointer or running Compose.
    if(dispatch){
      guard(Object.entries(brief(target)).every(([k,v])=>v===dispatch.target[k]),'已签名安装包版本或清单摘要与交付单不符')
      if(current?.id===target.id&&!pending){
        guard(state.dispatch===dispatch.sha256,'当前安装记录不属于此交付单')
        return {result:'already_current',mode,...brief(target),backup:state.backup,at:state.at}
      }
      guard(!dispatch.proofFound,'请使用新的部署证明文件路径')
    }
    if(current?.id===target.id&&!pending&&!cancel)return {result:'already_current',mode,...brief(target)}
    guard(!!current===!(opening||adopt),'新校安装或存量登记仅限首次，升级和回退须先完成登记')
    if(rollback)guard(sameSchema(current,target),'结构或迁移摘要已变化。禁止数据库降级，请先隔离恢复并核验增量。')
    else{
      guard(target.sequence>state.highest,'交付序号重复或倒退')
      if(current)guard(newerOrEqual(target.release,current.release)&&current.schema<=target.schema&&
        Object.entries(current.migrations).every(([k,v])=>v===target.migrations[k]),'发布版本倒退或迁移历史被改写')
    }
    if(!files)local(run)
    const pre=files?null:runtime(run,target,config,opening,key,dispatch)
    const previous=files||!current?null:runtime(run,current,config,false,key,dispatch)
    if(pre)guard((!state.db||state.db===pre.db)&&(!previous||previous.db===pre.db),'数据库、网络或快照卷与本校登记不一致')
    const packageFiles=[...resources,'manifest.json','manifest.sig']
    const required=rollback?0:packageFiles.reduce((sum,f)=>sum+(existsSync(join(root,target.id,f))?0:
      regular(join(target.dir,f)).size),0)
    const fs=statfsSync(existsSync(root)?root:dirname(root),{bigint:true})
    guard(fs.bavail*fs.bsize>=BigInt(required+1048576),'安装目录空间不足，请单独核验 Docker 存储')
    const plan={action,mode,cancel,copyBytes:required,target:brief(target),current:brief(current),resumeFrom:pending?.completed??null}
    if(!o.apply)return {result:'plan_only',...plan}

    // Commit the intent before copying. Only atomically switching state.current makes a directory active.
    state.db=pre?.db
    state.pending=pending??{action,target:target.id,completed:null,cancel,dispatch:dispatch?.sha256}
    writeState(statePath,state)
    if(!rollback){
      const destination=join(root,target.id)
      if(!existsSync(destination))mkdirSync(destination,{mode:0o700})
      for(const f of packageFiles){
        const copy=location(join(destination,f))
        if(!existsSync(copy))copyFileSync(join(target.dir,f),copy,constants.COPYFILE_EXCL)
      }
      target=await installed(target.id)
    }
    const todo=[]
    const step=(name,fn)=>todo.push({name,fn})
    if(!files){
      const {compose,jobRun,port,db}=runtime(run,target,config,opening,key,dispatch)
      guard(db===state.db,'复制期间运行配置发生变化')
      if(previous&&!cancel)guard(imageId(run,image(school,'backup',current.revision))===current.images.backup,'旧版备份镜像不匹配')
      if(!adopt){
        // Import immutable images before disrupting an existing deployment.
        for(const role of roles){
          run(['image','load','--input',join(target.dir,role+'.tar')])
          guard(imageId(run,image(school,role,target.revision))===target.images[role],'已加载镜像与签名清单不一致')
        }
      }else{
        for(const role of ['api','web','backup']){
          const id=compose(false,'ps','-q',role)
          guard(idPattern.test(id)&&run(['inspect','--format','{{.Image}}',id])===target.images[role],'存量运行镜像不匹配')
        }
        guard(imageId(run,image(school,'migrate',target.revision))===target.images.migrate,'迁移镜像不匹配')
      }
      if(opening)step('prepare',()=>jobRun('grants','prepare'))
      if(opening||action==='upgrade')step('plan',()=>jobRun('migrate','plan'))
      if(previous){
        step('stop',()=>previous.compose(false,'stop','web','api','backup'))
        step('backup',()=>{
          const result=JSON.parse(previous.jobRun('backup','backup'))
          guard(result.code===school&&/^\d{8}T\d{6}Z-[a-f0-9]{32}$/.test(result.id)&&idPattern.test(result.hash),'旧版本备份未通过')
          const verified=JSON.parse(previous.jobRun('backup','verify',result.id))
          guard(verified.id===result.id&&verified.hash===result.hash&&verified.code===school,'恢复点验真失败')
          state.pending.backup=result.id
        })
      }
      if(opening||action==='upgrade')step('migrate',()=>jobRun('migrate','apply'))
      step('check',()=>jobRun('migrate','check'))
      if(opening)step('activate',()=>jobRun('grants','activate'))
      if(action==='upgrade')step('regrant',()=>jobRun('grants','regrant','--confirm=campus_'+school))
      step('audit',()=>jobRun('grants','audit'))
      if(opening)step('initialize',()=>jobRun('initialize','--initialize-school'))
      if(!adopt)step('start',()=>compose(false,'up','-d','--pull','never','--no-build','--wait','--wait-timeout','420','api','web','backup'))
      step('health',async()=>{
        const site='http://127.0.0.1:'+port
        const info=await health(site,site)
        guard(info.revision===target.revision&&info.version===target.release,'实际服务版本不匹配')
      })
    }
    const stepIndex=todo.findIndex(x=>x.name===state.pending.completed)
    guard(!state.pending.completed||stepIndex>=0,'无效的交付检查点')
    for(const {name,fn} of todo.slice(stepIndex+1)){
      try{await fn()}catch{throw new Refusal('交付停在 '+name+'，保留原指针和中断记录。先检查实际结果再续办。')}
      if(!['start','health'].includes(name)){state.pending.completed=name;writeState(statePath,state)}
    }
    // Cancelling a failed switch does not redeploy the active dispatch. Keep its
    // exact receipt fields, including its original backup, and its rollback slot.
    const {pending:finished,...active}=state
    const backup=finished.backup??null
    const next=cancel?active:{mode,school,db:state.db,current:target.id,dispatch:dispatch?.sha256,previous:rollback?null:state.current,
      highest:Math.max(state.highest,target.sequence),backup,at:new Date().toISOString()}
    if(action==='upgrade'&&state.dispatch){
      next.previousProof={id:state.current,dispatch:state.dispatch,at:state.at,backup:state.backup}
    }else if(rollback&&!cancel&&state.previousProof?.id===target.id){
      const {dispatch,at,backup}=state.previousProof
      Object.assign(next,{dispatch,at,backup})
    }
    writeState(statePath,next)
    return {result:files?'files_switched':'verified_running',...plan,backup,...(dispatch?{at:next.at}:{})}
  }finally{if(o.apply)unlinkSync(lock)}
}

export async function release(argv,{run=docker,version=async()=>(await import('./release-baseline.mjs')).sourceVersion(),health=schoolHealth,dispatch}={}){
  const action=argv[0]
  guard(['keys','pack','verify','install','adopt','upgrade','rollback'].includes(action),'未知交付操作')
  const allowed=action==='keys'?['private','public']:action==='pack'?['school','sequence','private','bundle']:
    action==='verify'?['school','public','bundle']:['school','public','root','config','files-only','confirm','apply','resume',
      ...(action==='rollback'?['cancel-upgrade']:['bundle'])]
  const o={action}
  for(let i=1;i<argv.length;i++){
    const name=argv[i].startsWith('--')?argv[i].slice(2):''
    guard(allowed.includes(name)&&!Object.hasOwn(o,name),'参数无效或重复')
    if(['apply','files-only','resume','cancel-upgrade'].includes(name))o[name]=true
    else{
      o[name]=argv[++i]
      guard(o[name]&&!o[name].startsWith('--'),'参数缺少值')
    }
  }
  if(action==='keys')return keygen(o)
  guard(/^[a-z][a-z0-9_]{2,31}$/.test(o.school??'')&&!['office','pilot','campus_pilot'].includes(o.school),'校码无效')
  if(action==='pack')return pack(o,run,version)
  return deploy(o,run,health,dispatch)
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await release(args)))}
  catch(err){
    console.error(err instanceof Refusal?err.message:'交付失败。请核对目录、锁、密钥及构建环境。')
    process.exitCode=1
  }
}
