#!/usr/bin/env node
// School-side only. Never send the school session, employee data or keys back to the issuer.
import {existsSync,lstatSync,writeFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {parseDispatch,checkDeployment,encode,digest} from './delivery-format.mjs'
import {acceptance,ReadinessError,licenseStatus,checkOnboarding} from '../apps/web/src/school-readiness.mjs'
import {compareVersions,endpoint} from './version-check.mjs'
import {verifyLicense} from './school-license.mjs'
import {Refusal,guard as requireOk,external,read,trust} from './school-release.mjs'

export {licenseStatus,checkOnboarding}
const usage=[
  'node scripts/school-acceptance.mjs check --school CODE --site https://oa.example.edu --token-file FILE',
  'node scripts/school-acceptance.mjs accept --school CODE --site https://oa.example.edu --token-file FILE',
  '  --handoff FILE --sha256 HASH --license-public FILE --proof FILE [--apply --confirm CODE --out FILE [--isolated]]',
  '默认只预检。执行会向指定学校导入当月套餐并生成回执。仅文件演练执行时必须加 --isolated，使用隔离测试学校。'
].join('\n')


// The caller supplies a local school API adapter. A preview is read-only, including POST /preview.
export async function acceptSchool({api,handoff,school,sha256,publicKey,proof,apply=false,confirm,isolated=false,clock=()=>new Date()}){
  let d
  try{
    d=parseDispatch(handoff,{school,sha256,publicKey,now:clock()})
    checkDeployment(proof,d,sha256)
  }catch{throw new Refusal('交付单、独立摘要、部署证明或当月套餐验签不通过')}
  const grant=verifyLicense(d.license,publicKey)
  const result=await acceptance({api,school,dispatch:d,proof,grant,apply,confirm,isolated,clock,compareVersions})
  if(!result.receipt)return result
  const receipt=encode(result.receipt)
  return {...result,receipt,sha256:digest(receipt)}
}

function schoolApi(site,token){
  let origin
  try{origin=new URL(endpoint(site,'/')).origin}catch{throw new Refusal('请使用独立核对过的 HTTPS 学校根地址或本机回环地址')}
  requireOk(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','不能关闭服务端证书验证')
  requireOk(/^[A-Za-z0-9_-]{43}$/.test(token),'请使用学校管理员的临时会话凭据')
  return async(path,data)=>{
    const headers={Origin:origin,Accept:'application/json'}
    if(path.startsWith('admin/'))headers.Authorization='Bearer '+token
    if(data)headers['Content-Type']='application/json'
    const response=await fetch(origin+(path==='version.json'?'/':'/api/v1/')+path,{
      method:data?'POST':'GET',body:data&&JSON.stringify(data),headers,redirect:'error',signal:AbortSignal.timeout(30000)})
    requireOk(response.ok&&response.headers.get('content-type')?.includes('application/json'),
      '学校接口 '+path+' 未通过，HTTP '+response.status+'。请核对会话、权限、授权或历史试算状态')
    return response.json()
  }
}
export async function schoolAcceptance(argv){
  const [action,...args]=argv
  requireOk(['check','accept'].includes(action),usage)
  const keys=['school','site','token-file',...(action==='check'?[]:['handoff','sha256','license-public','proof','confirm','out','apply','isolated'])]
  const options=Object.fromEntries(keys.map(k=>[k,{type:['apply','isolated'].includes(k)?'boolean':'string'}]))
  const {values:v,tokens}=parseArgs({args,options,tokens:true})
  requireOk(new Set(tokens.map(t=>t.name)).size===tokens.length&&/^[a-z][a-z0-9_]{2,31}$/.test(v.school??''),'请检查重复参数和校码')
  const tokenPath=external(v['token-file'])
  requireOk(process.platform==='win32'||!(lstatSync(tokenPath).mode&0o077),'请限制会话文件读取权限')
  const api=schoolApi(v.site,read(tokenPath,1024).toString().trim())
  if(action==='check'){
    const status=await api('status')
    requireOk(status?.service==='campus-office'&&status.status==='ok'&&status.mode==='school','请检查目标学校的运行模式和可用性')
    return licenseStatus(await api('admin/commercial/license'),v.school)
  }
  requireOk(v.apply?v.out&&v.confirm===v.school:!v.confirm&&!v.out&&!v.isolated,'执行须同时提供 --apply --confirm 校码 --out 回执文件')
  if(v.apply){
    const out=external(v.out)
    requireOk(!existsSync(out)&&lstatSync(dirname(out)).isDirectory(),'请指定新回执路径，不能覆盖历史文件')
  }
  const {receipt,...result}=await acceptSchool({api,school:v.school,apply:v.apply,confirm:v.confirm,isolated:v.isolated,
    handoff:read(external(v.handoff),32768),sha256:v.sha256,publicKey:trust(v['license-public']),proof:JSON.parse(read(external(v.proof),16384))})
  if(receipt)writeFileSync(v.out,receipt,{flag:'wx',mode:0o600})
  return result
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else try{
    const result=await schoolAcceptance(process.argv.slice(2))
    console.log(JSON.stringify(result))
    if(result.valid===false)process.exitCode=2
  }catch(e){
    console.error(e instanceof Refusal||e instanceof ReadinessError?e.message:'验收未完成，请检查参数、本机文件权限、证书和网络，并重新预检核实导入状态')
    process.exitCode=1
  }
}
