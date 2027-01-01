// Source checkout only. Fixed offline checks, never run the live probe or sign a release.
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {join,resolve,relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sourceVersion} from './release-baseline.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const site={
  release:'签名发行包和回退版本',mfa:'真实岗位激活与撤权',private:'管理端受限访问',
  isolation:'客户范围与跨校隔离',recovery:'异机灾备与恢复时间',service:'HTTPS、续期及告警签收',
  guide:'真机报账引导及账单',contract:'真机合同风险及账单',voucher:'真机票据异常及账单',
  supplement:'真机材料补正及账单',ocr:'校方授权票据的 OCR 复核',onboarding:'签约、授权与安装回执',
  archive:'首笔业务、归档与四方对账',support:'工单、限时授权与评价',rollback:'升级失败回退与原件校验',
  ios:'iOS 体验版与权限切换',android:'Android 体验版与权限切换',weakNetwork:'真机断网续填与重复提交保护',
  capacity:'校方主机峰值负载与容量复核',continuity:'旧草稿、缓存与历史档案现场复验'
}
const groups={
  identity:['access','mfa','isolation'],
  gateway:['gateway','gateway-probe','gateway-server','gateway-reconciliation','inference'],
  operations:['core','ledger','reports','service','wecom','remote','remote-server'],
  delivery:['deploy','dispatch','recovery','school-package'],
  school:['acceptance','backup','delivery','grants','host-check','install','license','linux','migrate','ops','release','remote','restore-drill','watch']
}
const labels={
  types:'公司后台类型检查',build:'公司后台构建',identity:'账号、MFA 与客户隔离',gateway:'模型、积分和账单',
  operations:'运营监控、告警与售后',delivery:'签发、交付与公司灾备',school:'学校安装、授权、升级和恢复',
  tls:'回环 HTTPS、反向代理和独立网关',probe:'模拟供应商、重放和失败释放',login:'浏览器双因素登录',console:'浏览器经营看板和工单'
}
export const checks=Object.freeze(Object.keys(labels))
export function template(source){
  const {commit,release,baseline}=source
  return {commit,release,baseline,schoolCode:'',companySha256:'',schoolSha256:'',
    records:Object.fromEntries(Object.keys(site).map(key=>[key,{ref:'',checkedAt:''}]))}
}

// References point to the restricted acceptance register. Never copy the register into a report.
const exact=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k))
export function assess(source,results,record,now=Date.now()){
  const offline=checks.every(k=>results[k]?.ok===true)
  const pending=[]
  if(!source.clean) pending.push('候选源码有未提交变更')
  if(!exact(record,Object.keys(template(source))) || !['commit','release','baseline'].every(k=>record[k]===source[k])
      || !exact(record?.records,Object.keys(site))) pending.push('现场记录缺失或版本不匹配')
  if(typeof record?.schoolCode!=='string'||!/^[a-z][a-z0-9_]{2,31}$/.test(record.schoolCode)) pending.push('学校代码')
  if(![record?.companySha256,record?.schoolSha256].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v))
    || record?.companySha256===record?.schoolSha256) pending.push('公司及学校交付包摘要')
  const seen=new Set()
  for(const [key,title] of Object.entries(site)){
    const row=record?.records?.[key]
    const stamp=typeof row?.checkedAt==='string'?Date.parse(row.checkedAt):NaN
    if(!exact(row,['ref','checkedAt']) || typeof row.ref!=='string' ||
       !/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(row.ref) || seen.has(row.ref) ||
       !Number.isFinite(stamp) || stamp>now || new Date(stamp).toISOString()!==row.checkedAt) pending.push(title)
    else seen.add(row.ref)
  }
  return {offline,pending,readyForHumanReview:offline && pending.length===0}
}

export function testCount(tap){
  const count=key=>Number(tap.match(new RegExp('^# '+key+' (\\d+)\\r?$','m'))?.[1])
  const n=count('tests')
  if(!(n>0) || count('pass')!==n || ['fail','cancelled','skipped','todo'].some(k=>count(k)!==0)) throw Error('incomplete')
  return n
}
function run(args,dir=root){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(PATH|PATHEXT|SystemRoot|ComSpec|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramFiles|WINDIR|LANG|LC_ALL|TZ)$/i.test(k)))
  const p=spawnSync(process.execPath,args,{cwd:dir,env,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:8*1024*1024})
  if(p.error || p.status!==0) throw Error('failed')
  return p.stdout
}
function verify(key){
  const web=join(root,'apps/web')
  if(key==='types') run(['node_modules/vue-tsc/bin/vue-tsc.js','--noEmit','-p','tsconfig.company.json'],web)
  else if(key==='build') run(['node_modules/vite/bin/vite.js','build','--config','vite.company.config.ts'],web)
  else if(groups[key]){
    const names=groups[key].map(n=>'scripts/'+(key==='school'?'school':'company')+'-'+n+'.test.mjs')
    return {tests:testCount(run(['--experimental-strip-types','--test','--test-concurrency=2','--test-reporter=tap',...names]))}
  }else if(key==='probe'){
    const p=JSON.parse(run(['scripts/company-gateway-probe.mjs']))
    if(p.mode!=='offline'||!p.ok||p.success!==5||p.refunded!==1||p.replay!==true||
      !['CLAIM_GUIDE','CONTRACT','INVOICE','RECEIPT','SUPPLEMENT'].every(t=>p.tasks.includes(t))) throw Error('probe')
    return {success:p.success,refunded:p.refunded,replay:p.replay}
  }else{
    const file={tls:'https-check',login:'mfa-ui',console:'ui'}[key]
    run(['scripts/company-'+file+'.mjs'])
  }
}
function main(args){
  const review=args[0]==='--review'&&args.length===2
  if(args.length&&!review) throw Error('usage')
  const start=sourceVersion()
  const parent=join(root,'.local/verification')
  mkdirSync(parent,{recursive:true})
  const dir=mkdtempSync(join(parent,'commercial-'))
  let record
  if(review){
    const meta=statSync(args[1])
    if(!meta.isFile()||meta.size>32768)throw Error('record')
    record=JSON.parse(readFileSync(args[1],'utf8'))
  }
  const results={}
  for(const key of checks){
    const started=Date.now()
    try{
      if(['tls','login','console'].includes(key)&&!results.build.ok) throw Error('build')
      results[key]={ok:true,...verify(key)}
    }catch{ results[key]={ok:false} }
    results[key].ms=Date.now()-started
    console.log(results[key].ok?'PASS':'FAIL',key,labels[key],results[key].tests??'')
  }
  const source=sourceVersion()
  if(source.commit!==start.commit||source.baseline!==start.baseline||!start.clean)source.clean=false
  const status=assess(source,results,record)
  const at=new Date().toISOString()
  const write=(name,data)=>writeFileSync(join(dir,name),JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'})
  write('record-template.json',template(source))
  write('report.json',{at,source,results,...status})
  const lines=['# 商业交付离线验收','',at+' · '+source.release+' · API '+source.api,'',
    '离线检查'+(status.offline?'通过':'未通过')+'。'+(status.readyForHumanReview?'现场索引齐全，可交人工核实。':'仍需补齐以下验收条件。'),
    '本报告仅核对现场记录格式和版本。原始证据与签收结论由双方复核。','',
    '| 检查 | 结果 | 测试数 | 耗时（毫秒） |','|---|---|---:|---:|',
    ...checks.map(k=>'| '+labels[k]+' | '+(results[k].ok?'通过':'失败')+' | '+(results[k].tests??'—')+' | '+results[k].ms+' |'),
    '',...status.pending.map(t=>'- '+t),'']
  writeFileSync(join(dir,'report.md'),lines.join('\n'),{mode:0o600,flag:'wx'})
  console.log(relative(root,dir),status.readyForHumanReview?'待人工复核':'现场验收未完成')
  if(!status.offline||review&&!status.readyForHumanReview) process.exitCode=1
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main(process.argv.slice(2))}
  catch{console.error('请检查发行基线、验收记录和参数。用法为 node scripts/company-acceptance.mjs [--review FILE]');process.exitCode=1}
}
