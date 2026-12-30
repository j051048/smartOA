#!/usr/bin/env node
// Operated by school IT with independently provisioned tools, public keys and dispatch digest.
import {existsSync,lstatSync,mkdirSync,writeFileSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {Refusal,guard,inside,external,read,trust,release} from './school-release.mjs'
import {parseDispatch,checkDeployment,encode} from './delivery-format.mjs'

const usage=[
  'node scripts/school-delivery.mjs prepare --school CODE --handoff FILE --sha256 HASH --license-public FILE',
  '  --public RELEASE_PUBLIC --bundle DIR --config NEW_DIR [--apply --confirm CODE]',
  'node scripts/school-delivery.mjs deploy --school CODE --handoff FILE --sha256 HASH --license-public FILE',
  '  --public RELEASE_PUBLIC --bundle DIR --root DIR (--files-only | --config DIR)',
  '  [--apply --confirm CODE --proof FILE [--resume]]',
  'node scripts/school-delivery.mjs extract --school CODE --handoff FILE --sha256 HASH --license-public FILE --out FILE',
  '交付单指定安装、存量登记或升级。先独立核对摘要和两把公钥。默认预检，--files-only 只演练文件切换。'
].join('\n')

function options([action,...args]){
  guard(['deploy','extract','prepare'].includes(action),'请选择 prepare、deploy 或 extract')
  const fields=['school','handoff','sha256','license-public',...(action==='deploy'?['public','bundle','root']:
    action==='prepare'?['public','bundle','config']:['out'])]
  const flags=action==='deploy'?['apply','resume','files-only']:action==='prepare'?['apply']:[]
  const definitions=Object.fromEntries([
    ...fields,...flags,...(action==='deploy'?['confirm','config','proof']:action==='prepare'?['confirm']:[])
  ].map(key=>[key,{type:flags.includes(key)?'boolean':'string'}]))
  let parsed
  try{parsed=parseArgs({args,options:definitions,tokens:true})}catch{throw new Refusal('请检查命令参数，使用 --help 查看用法')}
  const {tokens,values:o}=parsed
  guard(new Set(tokens.map(t=>t.name)).size===tokens.length&&fields.every(k=>o[k]),'参数重复或缺少必填项')
  guard(/^[a-z][a-z0-9_]{2,31}$/.test(o.school)&&/^[a-f0-9]{64}$/.test(o.sha256),'请核对校码与独立渠道提供的交付单 SHA-256')
  if(action==='prepare')guard(o.apply?o.confirm===o.school:!o.confirm,'写入配置草稿须确认校码')
  if(action==='deploy'){
    guard(!!o.config!==!!o['files-only'],'选择 --config DIR 正式部署或 --files-only 演练')
    guard(o.apply?o.confirm===o.school&&o.proof:!o.confirm&&!o.proof&&!o.resume,
      '执行需同时指定 --apply --confirm 校码 --proof 文件，续办另加 --resume')
  }
  return {action,...o}
}

// Split the maintained template without reading site credentials or executing the incoming bundle.
async function prepare(o,d,licenseKey){
  guard(d.action==='install'&&d.mode==='docker','只有新校正式安装单才能初始化配置目录')
  const bundle=external(o.bundle),dir=external(o.config),pub=external(o['license-public'])
  guard(!existsSync(dir)&&!inside(bundle,dir)&&lstatSync(dirname(dir)).isDirectory(),'请提供独立且不存在的配置目录')
  guard(!inside(bundle,pub)&&!licenseKey.equals(trust(o.public)),'请使用独立的授权和发行公钥')
  const verified=await release(['verify','--school',o.school,'--public',o.public,'--bundle',bundle])
  guard(Object.keys(d.target).every(k=>verified[k]===d.target[k]),'发行包与交付单不一致')
  const template=read(fileURLToPath(new URL('../deploy/school.env.example',import.meta.url))).toString()
  const lines=template.replaceAll('\r','').split('\n')
  const boundary=lines.findIndex(line=>line.startsWith('# Jobs only.'))
  guard(boundary>0&&!/['\\\p{C}]/u.test(d.schoolName)&&!/['\p{C}]/u.test(pub),'请检查配置模板、学校名称和公钥路径')
  const values={CAMPUS_SCHOOL_CODE:o.school,CAMPUS_SCHOOL_NAME:"'"+d.schoolName+"'"}
  const group=items=>items.filter(line=>/^CAMPUS_[A-Z0-9_]+=/.test(line)&&!/^CAMPUS_(RELEASE|BUILD_REVISION)=/.test(line))
    .map(line=>{const k=line.split('=')[0];return Object.hasOwn(values,k)?k+'='+values[k]:line})
  const runtime=group(lines.slice(0,boundary)),jobs=group(lines.slice(boundary))
  runtime.push("CAMPUS_LICENSE_PUBLIC_KEY_FILE='"+pub.replaceAll('\\','/')+"'")
  guard(runtime.includes('CAMPUS_SCHOOL_CODE='+o.school)&&jobs.includes('CAMPUS_SCHOOL_NAME='+values.CAMPUS_SCHOOL_NAME)&&
    !runtime.some(line=>/^CAMPUS_SCHOOL_(ADMIN|INITIAL|MIGRATION|NAME|DB_ADMIN|DB_ACCOUNT)/.test(line)),'请核对一次性配置与常驻配置分离')
  const result={result:o.apply?'templates_created':'plan_only',school:o.school,schoolName:d.schoolName,
    sequence:d.target.sequence,missing:[...runtime,...jobs].filter(line=>line.endsWith('=')).map(line=>line.slice(0,-1))}
  if(o.apply){
    mkdirSync(dir,{mode:0o700})
    for(const [name,rows] of [['runtime',runtime],['jobs',jobs]])
      writeFileSync(join(dir,name+'.env'),rows.join('\n')+'\n',{mode:0o600,flag:'wx'})
  }
  return result
}

function output(file,dirs=[]){
  const path=external(file)
  guard(!dirs.some(d=>inside(d,path))&&lstatSync(dirname(path)).isDirectory(),'输出目录应独立于安装、配置与来包目录')
  return path
}

export async function deliver(argv,{run,health,now=new Date()}={}){
  const o=options(argv)
  const licenseKey=trust(o['license-public'])
  const bytes=read(external(o.handoff),32768)
  let d
  try{d=parseDispatch(bytes,{school:o.school,sha256:o.sha256,publicKey:licenseKey,now})}
  catch{throw new Refusal('交付单校验失败，请核对摘要、学校、当月授权及签发公钥')}
  if(o.action==='prepare')return prepare(o,d,licenseKey)
  if(o.action==='extract'){
    const path=output(o.out)
    guard(!existsSync(path),'请使用新的授权文件路径')
    writeFileSync(path,d.license,{flag:'wx',mode:0o600})
    return {result:'extracted',school:d.schoolCode,month:d.month,serial:d.serial}
  }
  guard(d.mode===(o['files-only']?'files_only':'docker'),'交付单与学校选择的部署模式不一致')
  const dirs=[external(o.root),external(o.bundle),...(o.config?[external(o.config)]:[])]
  guard(!dirs.slice(0,2).some(dir=>inside(dir,external(o['license-public'])))&&!licenseKey.equals(trust(o.public)),
    '授权公钥须独立于安装包、安装目录和交付签名密钥')
  const proofFile=o.apply?output(o.proof,dirs):null
  let previous
  if(proofFile&&existsSync(proofFile)){
    previous=read(proofFile,16384)
    try{checkDeployment(JSON.parse(previous),d,o.sha256)}
    catch{throw new Refusal('已有证明文件与本次交付不符，请另选新文件')}
  }
  const args=[d.action,'--school',o.school,'--public',o.public,'--bundle',o.bundle,'--root',o.root,
    ...(o.config?['--config',o.config]:['--files-only']),...(o.apply?['--apply','--confirm',o.confirm]:[]),
    ...(o.resume?['--resume']:[])]
  // Only the local operator supplies filesystem paths and execution options.
  const dispatch={target:d.target,sha256:o.sha256,schoolName:d.schoolName,licenseKey,proofFound:!!previous}
  const result=await release(args,{run,health,dispatch})
  if(!o.apply)return {...result,schoolName:d.schoolName,month:d.month,serial:d.serial}
  guard(['files_switched','verified_running','already_current'].includes(result.result),'交付未完成')
  const proof=checkDeployment({format:'campus-deployment-v1',dispatchId:d.id,sha256:o.sha256,mode:d.mode,
    action:d.action,target:d.target,backup:result.backup??'',deployedAt:result.at},d,o.sha256)
  const encoded=encode(proof)
  if(previous)guard(encoded.equals(previous),'交付已完成，但原证明内容不一致，请核对后换新文件路径重试')
  else writeFileSync(proofFile,encoded,{flag:'wx',mode:0o600})
  return proof
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const argv=process.argv.slice(2)
  if(!argv.length||argv.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await deliver(argv)))}
  catch(e){
    console.error(e instanceof Refusal?e.message:'交付未完成或证明写入失败，请检查文件、权限及已完成的步骤')
    process.exitCode=1
  }
}
