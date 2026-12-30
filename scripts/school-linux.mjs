#!/usr/bin/env node
// Trusted school-side entry point. Untrusted incoming files never supply paths, options or code.
import {parseArgs} from 'node:util'
import {chmodSync,existsSync,renameSync,writeFileSync,unlinkSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {guard,read,release,Refusal,schoolHealth} from './school-release.mjs'
import {installation,installationOptions,checkSettings} from './school-install.mjs'
import {inspectHost} from './school-host-check.mjs'
import {deliver} from './school-delivery.mjs'
import {loadMysql} from './school-mysql-image.mjs'
import {mysql} from './linux-host-mysql.mjs'
import {receive} from './school-intake.mjs'
import {configureHTTPS,siteConfig} from './linux-https.mjs'
import {drill,currentBuild} from './school-restore-drill.mjs'

const usage=[
  'node scripts/school-linux.mjs <操作> --plan /srv/smartoa/zx01/site.json [--apply --confirm zx01]',
  '  install --archive /media/new.tar --name 校方管理员 [--resume] [HTTPS 参数]',
  '  upgrade --archive /media/update.tar --sha256 交付单摘要 [--resume]',
  '  rollback [--cancel-upgrade | --resume]',
  '  drill  生成加密备份、验真并恢复到新建的禁网卷',
  '  https --domain oa.school.edu --email ops@school.edu --accept-terms [--renew-test]',
  '默认仅验证并给出计划。--offline 禁止公网证书操作。已安装学校不得重新初始化。'
].join('\n')

function parse([action,...args]){
  const tls=['domain','email','accept-terms','renew-test']
  const choices={install:['archive','name','resume',...tls],upgrade:['archive','sha256','resume'],rollback:['cancel-upgrade','resume'],drill:[],https:tls}
  guard(Object.hasOwn(choices,action),'操作无效，请查看 --help')
  const keys=['plan','apply','confirm','offline',...choices[action]]
  let parsed
  try{parsed=parseArgs({args,tokens:true,options:Object.fromEntries(keys.map(k=>[k,
    {type:['apply','offline','resume','cancel-upgrade','accept-terms','renew-test'].includes(k)?'boolean':'string'}]))})}
  catch{throw new Refusal('参数无效，请查看 --help')}
  const {values:v,tokens}=parsed
  guard(tokens.length===Object.keys(v).length&&v.plan,'请指定唯一计划和参数')
  const o=installationOptions(['check','--plan',v.plan])
  const {school,mode,port}=o.p
  guard(mode==='compose'&&(v.apply?v.confirm===school:!v.confirm&&!v.resume)&&!(v.resume&&v['cancel-upgrade']),'请核对部署方式和操作，变更需 --apply --confirm 本校校码')
  const https=action==='https'||tls.some(k=>Object.hasOwn(v,k))
  const cert={domain:v.domain,email:v.email,terms:v['accept-terms'],renewTest:v['renew-test'],apply:!!v.apply,school,port}
  if(https){
    siteConfig(cert)
    guard(!v.offline&&(!v.apply||cert.terms),'公网证书要求网络、域名、邮箱和 --accept-terms')
  }
  if(action==='install')guard(v.name&&v.name.trim()===v.name&&[...v.name].length<=60&&!/['\\$\p{C}]/u.test(v.name),'请核对管理员姓名')
  if(action==='upgrade')guard(/^[a-f0-9]{64}$/.test(v.sha256||''),'需要独立核对升级交付单 SHA-256')
  return {action,v,o,cert:https?cert:null}
}
function admin(o,name){
  const file=o.path('config','jobs.env')
  const before=read(file,65536).toString(),field='CAMPUS_SCHOOL_ADMIN_NAME='
  const line=field+"'"+name+"'"
  if(before.split(/\r?\n/).includes(line))return
  guard(before.split(/\r?\n/).includes(field),'已有不同管理员，请核实原配置')
  const next=o.path('config','.admin-pending')
  writeFileSync(next,before.replace(/^CAMPUS_SCHOOL_ADMIN_NAME=$/m,()=>line),{mode:0o600,flag:'wx'})
  renameSync(next,file)
}
async function secure(o,params,deps){
  const {target}=await currentBuild(o)
  const result=configureHTTPS(params,deps.tls)
  if(params.apply){
    const seen=await (deps.health??schoolHealth)('https://'+params.domain)
    guard(seen.revision===target.revision&&seen.version===target.release,'请核实公网 HTTPS 服务与安装版本，勿重装学校')
  }
  return result
}
async function execute({action,v,o,cert},deps){
  const school=o.p.school,apply=!!v.apply
  const state=o.path('live','state.json'),pub=o.path('trust','release.pub')
  const change=apply?['--apply','--confirm',school]:[]
  const resume=v.resume?['--resume']:[]
  const plan=['--plan',v.plan],confirm=['--confirm',school]
  if(action==='https')return secure(o,cert,deps)
  if(action==='drill')return drill(o,{run:deps.run,apply})
  if(action==='rollback'){
    guard(existsSync(state),'本校尚无已安装版本')
    return release(['rollback','--school',school,'--root',o.root,'--config',o.config,'--public',pub,...change,...resume,
      ...(v['cancel-upgrade']?['--cancel-upgrade']:[])],deps)
  }
  const install=action==='install',sha256=install?o.p.sha256:v.sha256
  guard(v.archive,'请指定公司交付包绝对路径')
  if(install)guard(!existsSync(o.root)||v.resume,'已存在部署目录，禁止重新建校。核对原单及状态后再续办')
  else guard(existsSync(state),'本校尚未安装，无法升级')
  const received=await receive(o,{action,archive:v.archive,sha256,apply,now:deps.now})
  if(!apply)return {result:'verified_only',action,school,target:received.target,mysqlId:received.mysql?.id,
    note:'交付材料已验签，未执行主机变更、数据库任务或上线验收'}
  const incoming=received.dir
  if(!install){
    const saved=JSON.parse(read(state))
    guard(saved.current===received.target.id||received.target.sequence>saved.highest,'升级包序号重复或倒退。回退后需要更高序号的新包')
    return deliver(['deploy','--school',school,'--public',pub,'--license-public',o.path('trust','license.pub'),
      '--handoff',join(incoming,'handoff.json'),'--sha256',sha256,'--bundle',join(incoming,'bundle'),
      '--root',o.root,'--config',o.config,'--proof',o.path('receipts','upgrade-'+sha256+'.json'),...change,...resume],deps)
  }
  const proof=o.path('receipts','deployment.json'),license=o.path('receipts','license.json')
  if(existsSync(state)){
    const saved=JSON.parse(read(state))
    guard(v.resume&&(saved.pending?.dispatch??saved.dispatch)===sha256,'中断续办必须核实本校原安装单')
    if(saved.pending)checkSettings(o)
    await deliver([...o.deploy,...change,'--proof',proof,...(saved.pending?resume:[])],deps)
    if(!existsSync(license))await deliver(['extract',...o.identity,'--out',license],deps)
  }else{
    guard(!existsSync(proof)&&!existsSync(license),'已有回执，禁止覆盖')
    const pre=await (deps.inspect??inspectHost)({root:o.root,port:o.p.port,dbHost:o.p.dbHost,dbPort:o.p.dbPort})
    const failed=pre.checks.filter(c=>c.status==='fail')
    guard(!failed.length,'安装主机阻断项 '+failed.map(c=>c.label).join('、')+'，请先运行 school-host-check.mjs')
    await installation(['init',...plan,...confirm],deps)
    if(!existsSync(o.config))await installation(['prepare',...plan,...confirm],deps)
    else guard(v.resume,'已有配置，请核对原单并使用 --resume，不会更换密钥')
    admin(o,v.name)
    // Public key was verified above. Only the API container needs read access; leave all secrets private.
    chmodSync(o.path('trust','license.pub'),0o644)
    const id=await loadMysql(join(incoming,'mysql'),pub,deps.run)
    await (deps.provision??mysql)([...plan,'--image',id,...change])
    await installation(['install',...plan,...confirm],deps)
  }
  const result={result:'installed',school,target:received.target,https:'pending'}
  if(cert){
    try{result.https=await secure(o,cert,deps)}
    catch(e){throw new Refusal('学校已安装。请仅重试 https 操作。'+(e instanceof Refusal?e.message:'请核对证书、DNS 和代理配置'))}
  }
  return result
}

export async function linux(argv,deps={}){
  const opts=parse(argv)
  if(!opts.v.apply)return execute(opts,deps)
  guard(deps.run||(process.platform==='linux'&&process.arch==='x64'&&process.getuid()===0),'变更需要 Linux x86-64 本机运维权限')
  const lock=opts.o.path('.delivery-running')
  guard(!existsSync(lock),'已有交付任务，请核对中断状态')
  writeFileSync(lock,String(process.pid),{mode:0o600,flag:'wx'})
  try{return await execute(opts,deps)}finally{unlinkSync(lock)}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await linux(args)))}
  catch(e){console.error(e instanceof Refusal?e.message:'交付未完成，检查本机文件、权限、版本与执行记录。禁止清库重试。');process.exitCode=1}
}
