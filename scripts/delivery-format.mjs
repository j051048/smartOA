// Offline interchange. The two public keys and both file hashes travel on trusted channels.
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {verifyLicense} from './school-license.mjs'

export const releasePattern=/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-rc\.\d{1,6}(?:\.\d{1,6})?)?$/
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
export const encode=object=>Buffer.from(JSON.stringify(object)+'\n')
export const beijingMonth=now=>new Date(now.getTime()+28800000).toISOString().slice(0,7)
// Optional aggregates shared by the opt-in school heartbeat and the company receiver.
export function validPerformance(p){
  const keys=['requests','serverErrors','meanMs','cpuPercent','memoryPercent']
  const bounded=(v,max)=>Number.isInteger(v)&&v>=0&&v<=max
  if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==keys.length||
    !keys.every(k=>Object.hasOwn(p,k)))return false
  return bounded(p.requests,1000000000)&&bounded(p.serverErrors,p.requests)&&
    (p.requests===0?p.meanMs===null:bounded(p.meanMs,86400000))&&
    [p.cpuPercent,p.memoryPercent].every(v=>v===null||bounded(v,100))
}

const hex=/^[0-9a-f]{64}$/
const valid=(test,message)=>{if(!test)throw Error(message)}
function shape(obj,keys){
  valid(obj&&typeof obj==='object'&&!Array.isArray(obj)&&isDeepStrictEqual(Object.keys(obj).sort(),keys.split(' ').sort()),'交付文件字段不匹配')
}
function time(value){
  return typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
}
function checkedJson(bytes,hash,limit){
  valid((typeof bytes==='string'||Buffer.isBuffer(bytes)||bytes instanceof Uint8Array)&&
    Buffer.byteLength(bytes)<=limit&&typeof hash==='string'&&hex.test(hash)&&digest(bytes)===hash,'文件过大或与独立摘要不符')
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(bytes)))}
  catch{throw Error('文件应为 UTF-8 JSON')}
}
export function checkTarget(t,school){
  shape(t,'school release sequence schema revision id')
  valid(t.school===school&&Number.isSafeInteger(t.sequence)&&t.sequence>0&&Number.isSafeInteger(t.schema)&&t.schema>0&&
    t.schema<=1000000&&typeof t.release==='string'&&releasePattern.test(t.release)&&
    typeof t.revision==='string'&&/^[0-9a-f]{40}$/.test(t.revision)&&typeof t.id==='string'&&hex.test(t.id),'请核对发行包校码、序号、版本和清单摘要')
  return t
}
export function parseDispatch(bytes,{school,sha256,publicKey,now=new Date()}){
  const d=checkedJson(bytes,sha256,32768)
  shape(d,'format id schoolCode schoolName month contract serial action mode target license')
  valid(d.format==='campus-dispatch-v1'&&typeof d.id==='string'&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d.id)&&
    ['install','adopt','upgrade'].includes(d.action)&&['files_only','docker'].includes(d.mode),'交付单格式或操作无效')
  valid(typeof school==='string'&&/^[a-z][a-z0-9_]{2,31}$/.test(school)&&d.schoolCode===school&&
    typeof d.schoolName==='string'&&d.schoolName.length>0&&d.schoolName.length<=120&&d.schoolName===d.schoolName.trim()&&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(d.schoolName),'交付校码或校名不匹配')
  checkTarget(d.target,school)
  let grant
  try{grant=verifyLicense(d.license,publicKey)}catch{throw Error('请检查套餐授权原件及独立授权公钥')}
  valid(grant.kind==='plan'&&['schoolCode','month','serial','contract'].every(k=>grant[k]===d[k]),'签发的套餐与交付单不一致')
  valid(beijingMonth(now)===d.month,'交付单须使用北京时间当月有效的套餐授权')
  return d
}
export function checkDeployment(p,d,sha256){
  shape(p,'format dispatchId sha256 mode action target backup deployedAt')
  valid(p.format==='campus-deployment-v1'&&p.dispatchId===d.id&&p.sha256===sha256&&p.mode===d.mode&&
    p.action===d.action&&isDeepStrictEqual(p.target,d.target)&&time(p.deployedAt),'部署证明与交付单不一致')
  const backup=d.mode==='docker'&&d.action==='upgrade'
  valid(backup?typeof p.backup==='string'&&/^\d{8}T\d{6}Z-[a-f0-9]{32}$/.test(p.backup):p.backup==='','请核对升级前的备份验真记录')
  return p
}
export function parseAcceptance(bytes,hash,dispatch,sha256,createdAt,now){
  const r=checkedJson(bytes,hash,16384)
  shape(r,'format deployment schoolCode month serial acceptedAt licenseImported onboardingReady versionVerified')
  const p=checkDeployment(r.deployment,dispatch,sha256)
  valid(r.format==='campus-acceptance-v1'&&r.schoolCode===dispatch.schoolCode&&r.month===dispatch.month&&
    r.serial===dispatch.serial&&r.licenseImported===true&&r.onboardingReady===true&&
    r.versionVerified===(dispatch.mode==='docker'),'请核对校码、授权、开校检查与版本验收结果')
  valid(time(r.acceptedAt)&&p.deployedAt<=r.acceptedAt&&Date.parse(p.deployedAt)>=Date.parse(createdAt)-300000&&
    Date.parse(r.acceptedAt)<=Date.parse(now)+300000&&beijingMonth(new Date(r.acceptedAt))===r.month,'请核对交付和验收时间')
  return r
}
