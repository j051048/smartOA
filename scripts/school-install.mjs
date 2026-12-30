#!/usr/bin/env node
// New school installation only. No remote executor and no credentials in the browser plan.
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,renameSync,writeFileSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {external,guard,read,Refusal} from './school-release.mjs'
import {deliver} from './school-delivery.mjs'
import {setup} from './school-grants.mjs'
import {inspectHost} from './school-host-check.mjs'

const usage='node scripts/school-install.mjs init|prepare|check|install --plan /srv/smartoa/zx01/site.json [--confirm zx01] [--report]\n'+
  'check 默认只读，--report 另存 inspection-时间戳.json。其他操作需确认校码。Coolify 只生成常驻配置草稿并检测主机。'
const fresh={flag:'wx',mode:0o600}
const digest=s=>createHash('sha256').update(s).digest('hex')
const quoted=value=>"'"+value.replaceAll('\\','/')+"'"
function privatePath(file){
  if(process.platform!=='win32')guard(!(lstatSync(file).mode&0o077),'请将学校专属目录或配置文件设为仅所有者可访问')
}
export {options as installationOptions}
function options([action,...args]){
  guard(['init','prepare','check','install'].includes(action),'请检查安装操作')
  let opts
  try{opts=parseArgs({args,tokens:true,options:{plan:{type:'string'},confirm:{type:'string'},report:{type:'boolean'}}})}
  catch{throw new Refusal('请检查命令参数，使用 --help 查看用法')}
  const {plan,confirm,report}=opts.values
  guard(opts.tokens.length===Object.keys(opts.values).length&&plan&&!/^[/\\]{2}/.test(plan)&&isAbsolute(plan)&&basename(plan)==='site.json','请指定唯一的 site.json 绝对路径')
  const base=external(dirname(external(plan)))
  privatePath(base)
  guard(!/['$\p{C}]/u.test(base),'安装路径不能含单引号、美元符或控制字符')
  let p
  try{p=JSON.parse(read(plan,4096).toString())}catch{throw new Refusal('安装计划不可读，请重导 site.json')}
  const validPort=n=>Number.isInteger(n)&&n>=1&&n<=65535
  guard(p&&Object.keys(p).sort().join(',')==='admin,dbHost,dbPort,format,mode,network,port,school,sha256'&&
    p.format===1&&['compose','coolify'].includes(p.mode)&&['school','admin','dbHost','network','sha256'].every(k=>typeof p[k]==='string')&&
    /^[a-z][a-z0-9_]{2,31}$/.test(p.school)&&!['pilot','office','campus_pilot'].includes(p.school)&&basename(base)===p.school&&
    /^[\w-]{3,32}$/.test(p.admin)&&validPort(p.dbPort)&&validPort(p.port)&&p.port>=1024&&
    p.dbHost.length<=253&&p.dbHost.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))&&
    !/^(?:localhost$|127\.|0\.0\.0\.0$)/i.test(p.dbHost)&&/^[\w][\w.-]{0,127}$/.test(p.network)&&
    !['bridge','host','default','none'].includes(p.network)&&
    (p.mode==='compose'?/^[a-f0-9]{64}$/.test(p.sha256):p.sha256===''),'计划字段或学校目录不符，请用向导重新生成')
  guard(action==='check'?confirm===undefined:!report&&confirm===p.school,'写入前请用 --confirm 确认当前校码，只有 check 支持 --report')
  guard(action!=='install'||p.mode==='compose','Coolify 须分资源部署，不可套用签名安装回执')
  const path=(...parts)=>external(join(base,...parts))
  const caFile=path('trust','db-ca.pem'),config=path('config'),root=path('live')
  const identity=['--school',p.school,'--handoff',path('incoming','handoff.json'),'--sha256',p.sha256,'--license-public',path('trust','license.pub')]
  const source=[...identity,'--public',path('trust','release.pub'),'--bundle',path('incoming','bundle')]
  const deploy=['deploy',...source,'--root',root,'--config',config]
  return {action,report,p,base,path,caFile,config,root,identity,source,deploy,apply:['--apply','--confirm',p.school]}
}

function defaults({p,caFile,path}){
  const stem='oa_'+digest(p.school).slice(0,12)
  const fixed={CAMPUS_SCHOOL_CODE:p.school,CAMPUS_SCHOOL_DB_HOST:p.dbHost,CAMPUS_SCHOOL_DB_PORT:String(p.dbPort),
    CAMPUS_SCHOOL_DB_USER:stem+'_api',CAMPUS_AI_ENABLED:'0'}
  if(p.mode==='compose')Object.assign(fixed,{CAMPUS_DB_NETWORK:p.network,CAMPUS_WEB_PORT:String(p.port),
    CAMPUS_DB_CA_FILE:quoted(caFile),CAMPUS_SCHOOL_ADMIN:p.admin,CAMPUS_SCHOOL_BACKUP_USER:stem+'_bk',
    CAMPUS_SCHOOL_MIGRATION_USER:stem+'_ddl',CAMPUS_LICENSE_PUBLIC_KEY_FILE:quoted(path('trust','license.pub'))})
  return fixed
}
function fill(template,values){
  return template.replace(/^(CAMPUS_[A-Z0-9_]+)=.*$/gm,(s,k)=>Object.hasOwn(values,k)?k+'='+values[k]:s)
}
async function prepare(o,deps){
  const {p,path,config}=o
  guard(!existsSync(config),'配置已存在，不会重置口令或覆盖文件')
  const temp=path('.config-'+randomBytes(10).toString('hex'))
  const values=defaults(o)
  let missing
  if(p.mode==='compose'){
    const result=await deliver(['prepare',...o.source,'--config',temp,...o.apply],deps)
    for(const role of ['DB','MIGRATION','BACKUP'])values['CAMPUS_SCHOOL_'+role+'_PASSWORD']='Ax7!'+randomBytes(24).toString('hex')
    values.CAMPUS_SCHOOL_BACKUP_KEY=randomBytes(32).toString('base64')
    values.CAMPUS_SCHOOL_INITIAL_PASSWORD='Ax7!'+randomBytes(18).toString('hex')
    for(const name of ['runtime.env','jobs.env']){
      const file=join(temp,name)
      writeFileSync(file,fill(read(file).toString(),values))
    }
    missing=result.missing.filter(k=>!Object.hasOwn(values,k))
  }else{
    const template=read(fileURLToPath(new URL('../deploy/coolify.school.env.example',import.meta.url))).toString()
    mkdirSync(temp,{mode:0o700})
    const api=fill(template,values).replace(/^# CAMPUS_LICENSE_PUBLIC_KEY_FILE=/m,'CAMPUS_LICENSE_PUBLIC_KEY_FILE=')
    writeFileSync(join(temp,'api.env.example'),api,fresh)
    missing=['CAMPUS_SCHOOL_DB_PASSWORD']
  }
  guard(!existsSync(config),'配置已存在')
  for(let attempt=0;;attempt++){
    try{renameSync(temp,config);break}
    catch(e){
      if(process.platform!=='win32'||attempt>=8||!['EPERM','EBUSY','EACCES'].includes(e.code)||existsSync(config))throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40)
    }
  }
  return {result:'prepared',mode:p.mode,school:p.school,missing}
}

export function checkSettings(o,{runtime,jobs}={}){
  privatePath(o.config)
  const env=Object.create(null)
  for(const name of ['runtime.env','jobs.env']){
    const file=o.path('config',name)
    const text=((name==='jobs.env'?jobs:runtime)??read(file,65536).toString()).replace(/^\uFEFF/,'')
    privatePath(file)
    for(const line of text.split(/\r?\n/)){
      if(!line.trim()||line.trim().startsWith('#'))continue
      const pair=/^(CAMPUS_[A-Z0-9_]+)=('[^'\p{C}]*'|[^\s'"$#\\\p{C}]*)$/u.exec(line)
      guard(pair&&!Object.hasOwn(env,pair[1]),'配置格式错误或有重名项。特殊字符请用单引号包裹')
      env[pair[1]]=pair[2]
    }
  }
  guard(Object.entries(defaults(o)).every(([k,v])=>env[k]===v),'请检查配置与计划中的数据库、账号、端口、公钥和网络设置。首次安装保持 AI 关闭')
  const value=k=>(env['CAMPUS_SCHOOL_'+k]??'').replace(/^'(.*)'$/,'$1')
  const tasks=['DB_ADMIN_USER','DB_ADMIN_PASSWORD','DB_ACCOUNT_HOST','ADMIN_NAME'].filter(k=>!value(k).trim())
  guard(!tasks.length,'请在 jobs.env 补齐 '+tasks.join('、'))
  const key=value('BACKUP_KEY'),pwd=value('INITIAL_PASSWORD')
  guard(Buffer.from(key,'base64').length===32&&Buffer.from(key,'base64').toString('base64')===key&&
    [...pwd].length>=10&&Buffer.byteLength(pwd)<=72&&[...pwd].length<=64&&pwd.trim()&&[...value('ADMIN_NAME')].length<=60,
    '请核对备份密钥、管理员姓名与初始口令')
  guard(value('DB_ACCOUNT_HOST')!=='%','请按本校专用数据库网络设置授权来源，禁止全网通配')
  try{setup(['prepare'],{...Object.fromEntries(Object.entries(env).map(([k,v])=>[k,v.replace(/^'(.*)'$/,'$1')])),
    CAMPUS_SCHOOL_DB_CA:o.caFile,CAMPUS_SCHOOL_DB_TLS:'VERIFY_IDENTITY'})}
  catch{throw new Refusal('请核对数据库授权网段、端口、独立账号和口令')}
}

async function evaluate(o,deps){
  const {p,caFile,root}=o
  const {checks}=await (deps.inspect??inspectHost)({mode:p.mode,network:p.network,port:p.port,dbHost:p.dbHost,dbPort:p.dbPort,caFile,root})
  const add=(id,status,label,detail,fix)=>checks.push({id,status,label,detail,fix})
  if(p.mode==='compose'){
    try{
      checkSettings(o)
      add('settings','pass','学校配置','校码、账号、网络、密钥格式与配置分离初检通过。')
    }catch(e){
      add('settings','fail','学校配置',e instanceof Refusal?e.message:'请先生成配置并补齐必填项。','检查 config 目录内两个文件，不要向售后发送原件。')
    }
    const full=!checks.some(c=>c.status==='fail')
    try{
      if(full)await deliver(o.deploy,deps)
      else await deliver(['prepare',...o.source,'--config',o.path('.preflight')],deps)
      add('signature','pass','交付验签','交付单、授权、签名发行包和学校一致。')
      add('dryRun',full?'pass':'warn','安装预演',full?'Compose 解析和部署计划通过，尚未启动服务。':'先解决阻断项，再检查 Compose 配置。')
    }catch{
      add('delivery','fail','签名交付预检','尚未通过交付预检。','核对两把公钥、交付单摘要、授权月份、发行包、目录及 Compose 配置。')
    }
  }else{
    add('manual','warn','面板交付','逐项核对 API 配置、证书挂载、迁移、备份和版本一致性。此路径不生成自动安装证明。')
  }
  const summary={pass:0,warn:0,fail:0}
  for(const c of checks)summary[c.status]++
  return {format:'campus-inspection-v1',school:p.school,mode:p.mode,planHash:digest(JSON.stringify(p)),
    time:new Date().toISOString(),ready:p.mode==='compose'&&!summary.fail,summary,checks}
}

export async function installation(argv,deps={}){
  const o=options(argv)
  const {school,mode}=o.p
  if(o.action==='init'){
    for(const name of ['incoming','trust','receipts']){
      const dir=o.path(name)
      if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
      guard(lstatSync(dir).isDirectory(),'安装目录重名')
      privatePath(dir)
    }
    return {result:'initialized',school,mode}
  }
  if(o.action==='prepare')return prepare(o,deps)
  const result=await evaluate(o,deps)
  if(o.action==='check'){
    if(o.report){
      const file='inspection-'+Date.now()+'.json'
      writeFileSync(o.path(file),JSON.stringify(result,null,2),fresh)
      result.report=file
    }
    return result
  }
  guard(result.ready,'仍有阻断项，请运行 check --report，修复后重新检查')
  // Never accept an uploaded report as authorization. The release tool verifies the bundle again.
  const proof=o.path('receipts','deployment.json')
  const license=o.path('receipts','license.json')
  guard(!existsSync(proof)&&!existsSync(license)&&lstatSync(o.path('receipts')).isDirectory(),'请确认回执目录为空。中断续办请按交付手册操作')
  await deliver([...o.deploy,...o.apply,'--proof',proof],deps)
  await deliver(['extract',...o.identity,'--out',license],deps)
  return {result:'installed',school,mode,next:'请经 HTTPS 核对版本、改密、导入授权并执行学校验收'}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{
    const r=await installation(args)
    console.log(JSON.stringify(r,null,2))
    if(r.summary?.fail)process.exitCode=1
  }catch(e){
    console.error(e instanceof Refusal?e.message:'操作未完成。请检查目录与文件权限、交付材料和执行状态，勿覆盖已有配置。')
    process.exitCode=2
  }
}
