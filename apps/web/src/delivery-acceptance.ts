import {RELEASE_VERSION_PATTERN} from '../pwa/build-info.ts'
import {grantFile} from './commercial.ts'
import {acceptance,beijingMonth,type DeliveryTarget,type Dispatch,type Plan,type Proof,type ReadinessApi} from './school-readiness.mjs'

export type DeliveryFiles = {school:string; handoff:Blob; proof:Blob; sha256:string}
type Confirmation = {confirm:string; isolated:boolean; expectedImported:boolean}
function requireValue(valid:unknown,message:string):asserts valid{
  if(!valid)throw Error(message)
}
function shape(value:unknown,fields:string){
  requireValue(value && typeof value==='object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort())===JSON.stringify(fields.split(' ').sort()),'文件字段有误，请核对交付单及部署证明。')
}
const hex=/^[0-9a-f]{64}$/
async function digest(bytes:ArrayBuffer){
  requireValue(globalThis.crypto?.subtle,'请使用学校 HTTPS 地址或本机浏览器进行交付验收。')
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}
async function read<T>(file:Blob,max:number,sha256?:string):Promise<T>{
  requireValue(file?.size>0&&file.size<=max*1024,'请核对交付单（≤32 KiB）及部署证明（≤16 KiB）。')
  const bytes=await file.arrayBuffer()
  if(sha256!==undefined)requireValue(await digest(bytes)===sha256,'交付单摘要不一致，请从独立渠道核实原件。')
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{throw Error('请选择 UTF-8 编码的 JSON 文件。')}
}
function target(t:DeliveryTarget,school:string){
  shape(t,'school release sequence schema revision id')
  requireValue(t.school===school&&Number.isSafeInteger(t.sequence)&&t.sequence>0&&Number.isSafeInteger(t.schema)&&t.schema>0&&
    t.schema<=1_000_000&&typeof t.release==='string'&&RELEASE_VERSION_PATTERN.test(t.release)&&
    typeof t.revision==='string'&&/^[0-9a-f]{40}$/.test(t.revision)&&typeof t.id==='string'&&hex.test(t.id),'交付版本或清单摘要有误。')
}
function compareVersions(api:unknown,web:unknown){
  const a=api as {version:string;revision:string},w=web as typeof a
  requireValue(typeof a.version==='string'&&a.version===w.version&&typeof a.revision==='string'&&
    typeof w.revision==='string'&&a.revision.trim()===w.revision.trim(),'运行版本不一致。')
  return {version:a.version,revision:a.revision.trim()}
}
async function plan(d:Dispatch){
  requireValue(typeof d.license==='string','缺少套餐授权原件。')
  const envelope=await grantFile(new Blob([d.license]))
  // Only the school API can authenticate this payload. Never trust it until preview returns every field.
  let grant:Plan
  try{
    const bytes=Uint8Array.from(atob(JSON.parse(envelope).payload.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    grant=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  }catch{throw Error('授权原件无法读取。')}
  shape(grant,'kind baseSerial serial paymentRef orderNo amountCents schoolCode month contract plan priceVersion amount inputPrice outputPrice guide invoice receipt contractPrice')
  requireValue(grant.kind==='plan'&&grant.baseSerial===''&&grant.paymentRef===''&&grant.orderNo===''&&grant.amountCents===0&&
    grant.schoolCode===d.schoolCode&&grant.month===d.month&&grant.serial===d.serial&&grant.contract===d.contract,'套餐原件与交付单不一致。')
  d.license=envelope
  return grant
}

export async function checkDelivery(files:DeliveryFiles,api:ReadinessApi,approval?:Confirmation,clock=()=>new Date()){
  const {school}=files,sha256=files.sha256.trim().toLowerCase()
  requireValue(hex.test(sha256),'请填写独立核对的 64 位 SHA-256 摘要。')
  const d=await read<Dispatch>(files.handoff,32,sha256)
  shape(d,'format id schoolCode schoolName month contract serial action mode target license')
  requireValue(d.format==='campus-dispatch-v1'&&typeof d.id==='string'&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d.id)&&
    ['install','upgrade','adopt'].includes(d.action)&&['files_only','docker'].includes(d.mode),'交付单格式或部署模式有误。')
  requireValue(/^[a-z][a-z0-9_]{2,31}$/.test(school)&&d.schoolCode===school&&typeof d.schoolName==='string'&&
    d.schoolName.length>0&&d.schoolName.length<=120&&d.schoolName===d.schoolName.trim()&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(d.schoolName)&&
    d.month===beijingMonth(clock()),'请核对交付学校与当月授权。')
  target(d.target,school)
  const proof=await read<Proof>(files.proof,16)
  shape(proof,'format dispatchId sha256 mode action target backup deployedAt')
  target(proof.target,school)
  requireValue(proof.format==='campus-deployment-v1'&&proof.dispatchId===d.id&&proof.sha256===sha256&&proof.mode===d.mode&&
    proof.action===d.action&&(Object.keys(d.target) as (keyof DeliveryTarget)[]).every(k=>proof.target[k]===d.target[k])&&
    typeof proof.deployedAt==='string'&&Number.isFinite(Date.parse(proof.deployedAt))&&new Date(proof.deployedAt).toISOString()===proof.deployedAt,
    '部署证明与交付单不匹配。')
  requireValue(d.mode==='docker'&&d.action==='upgrade'?typeof proof.backup==='string'&&/^\d{8}T\d{6}Z-[a-f0-9]{32}$/.test(proof.backup):
    proof.backup==='','请核对升级前的备份验证记录。')
  const grant=await plan(d)
  const result=await acceptance({school,grant,proof,dispatch:d,api,compareVersions,clock,apply:!!approval,...approval})
  if(result.result==='preview')return {result:'preview' as const,dispatch:d,proof,grant,imported:result.imported}
  const receipt=JSON.stringify(result.receipt)+'\n'
  return {result:result.result,receipt,through:result.license.through,sha256:await digest(new TextEncoder().encode(receipt).buffer)}
}
