// Read-only finance workstation tool. No API, database, signing key or deployment credentials.
import {createHash,createPublicKey} from 'node:crypto'
import {lstatSync,readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {verifyLicense} from './school-license.mjs'

class Mismatch extends Error {}
function check(ok,why){ if(!ok)throw new Mismatch(why) }
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const count=(n,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const rates=['inputPrice','outputPrice','guide','invoice','receipt','contract']
const million=1000000n
function points(n){
  const part=String(n%million).padStart(6,'0').replace(/0+$/,'')
  return String(n/million)+(part?'.'+part:'')
}
function shape(row,keys,label){
  check(row && typeof row==='object' && !Array.isArray(row) && Object.keys(row).length===keys.length &&
    keys.every(k=>Object.hasOwn(row,k)),label+'字段不完整或有额外字段')
}
function unique(set,key,label){
  check(!set.has(key),label+'重复')
  set.add(key)
}
function inspectPlans(doc,publicKey){
  const serials=new Set(), orders=new Set(), receipts=new Set()
  let base=0,extra=0,initial
  check(count(doc.version,1,5000)&&Array.isArray(doc.plans)&&doc.plans.length===doc.version,'版本数量不符')
  for(const [i,p] of doc.plans.entries()){
    const label='版本 '+(i+1)+' '
    shape(p,['version','action','amount','base','extra',...rates,'serial','signedFile'],label)
    check(p.version===i+1 && count(p.amount,1,100000000) && rates.every(k=>count(p[k],0,1000000)),label+'价格或额度异常')
    if(p.action==='plan'){
      check(!doc.licensed||!i,label+'重复基础授权')
      base=p.amount
    }else{
      check(p.action==='add' && i>0 && rates.every(k=>p[k]===doc.plans[i-1][k]),label+'追加改变单价或缺少基础套餐')
      extra+=p.amount
    }
    check(p.base===base&&p.extra===extra&&extra<=1000000000,label+'累计额度不符')
    if(!doc.licensed){
      check(p.serial===''&&p.signedFile==='',label+'试算与授权混用')
      continue
    }
    let g
    try {g=verifyLicense(p.signedFile,publicKey)}
    catch {throw new Mismatch(label+'授权签名或内容无效')}
    check(g.schoolCode===doc.schoolCode&&g.month===doc.month&&g.serial===p.serial&&g.amount===p.amount &&
      rates.every(k=>g[k==='contract'?'contractPrice':k]===p[k]),label+'授权与学校、月份、序号、额度或价格不符')
    unique(serials,g.serial,label+'授权序号')
    if(!i){
      check(g.kind==='plan',label+'缺少基础授权')
      initial=g
    }else{
      check(g.kind==='credit'&&g.baseSerial===initial.serial &&
        ['contract','plan','priceVersion'].every(k=>g[k]===initial[k]),label+'未关联原合同和基础套餐')
      unique(orders,g.orderNo,label+'追加订单')
      unique(receipts,g.paymentRef,label+'追加付款凭据')
    }
  }
  return BigInt(base+extra)*million
}

export function reconcileStatement(bytes,{publicKey,school,month,sha256,reference}={}){
  check(Buffer.isBuffer(bytes) && bytes.length<=33554432,'文件为空或大于 32 MiB')
  check(sha256!==undefined||reference!==undefined,'请提供独立留存的 --sha256 或 --reference')
  const digest=hash(bytes)
  if(sha256!==undefined)check(/^[a-f0-9]{64}$/.test(sha256)&&digest===sha256,'文件与留存摘要不一致')
  if(reference!==undefined)check(Buffer.isBuffer(reference)&&hash(reference)===digest,'文件与库外留存原件不一致')
  let doc
  try{doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{throw new Mismatch('账单 JSON 无法解析')}
  shape(doc,['format','schoolCode','month','version','licensed','frozenAt','plans','events','totals'],'账单')
  check(doc.format===1&&typeof doc.licensed==='boolean','未知账单版本或授权类型')
  check(typeof doc.schoolCode==='string'&&/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(doc.schoolCode)&&
    (school===undefined||doc.schoolCode===school),'学校不符')
  check(typeof doc.month==='string'&&/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(doc.month)&&
    (month===undefined||doc.month===month),'账期不符')
  const at=Date.parse(doc.frozenAt)
  check(typeof doc.frozenAt==='string' && Number.isFinite(at) && doc.frozenAt.endsWith('Z') &&
    doc.month<new Date(at+8*3600000).toISOString().slice(0,7),'冻结日期早于账期结束')
  if(doc.licensed)check(publicKey,'授权账单需要使用 --public-key 指定独立受信的公钥')
  const quota=inspectPlans(doc,publicKey)
  const seen=new Set()
  let agents=0n,models=0n,success=0,inputTokens=0,outputTokens=0
  check(Array.isArray(doc.events)&&doc.events.length<=120000,'调用清单为空或超限')
  for(const [i,e] of doc.events.entries()){
    const label='调用行 '+(i+1)+' '
    shape(e,['source','id','service','version','state','inputTokens','outputTokens','settled'],label)
    const isAgent=e.source==='agent'
    check(typeof e.id==='string'&&/^[1-9][0-9]{0,19}$/.test(e.id)&&
      (isAgent?rates.slice(2).includes(e.service):e.source==='model'&&['guide','contract','voucher','supplement'].includes(e.service)),label+'来源无效')
    unique(seen,e.source+'-'+e.id,label+'业务事件')
    check(count(e.version,1,doc.version),label+'计价版本不存在')
    const p=doc.plans[e.version-1]
    check(['success','released'].includes(e.state),label+'尚未结束或状态无效')
    const settled=e.state==='success'
    if(!settled||isAgent)check(e.inputTokens===0&&e.outputTokens===0,label+'无效的 Token 用量')
    else check(count(e.inputTokens,1,16384)&&count(e.outputTokens,1,512),label+'模型 Token 超界')
    const amount=!settled?0n:isAgent?BigInt(p[e.service])*million:
      BigInt(e.inputTokens)*BigInt(p.inputPrice)+BigInt(e.outputTokens)*BigInt(p.outputPrice)
    check(e.settled===points(amount),label+'结算与冻结价格不符')
    if(settled)success++
    if(isAgent)agents+=amount
    else models+=amount
    inputTokens+=e.inputTokens
    outputTokens+=e.outputTokens
  }
  const spent=agents+models,calls=seen.size
  const totals={calls,success,running:0,released:calls-success,inputTokens,outputTokens,settled:points(spent),reserved:'0',
    available:points(quota>spent?quota-spent:0n),overage:points(spent>quota?spent-quota:0n),agentPoints:points(agents),modelPoints:points(models)}
  shape(doc.totals,Object.keys(totals),'合计')
  for(const [key,value] of Object.entries(totals))check(doc.totals[key]===value,'合计不一致 '+key)
  return {matched:true,schoolCode:doc.schoolCode,month:doc.month,licensed:doc.licensed,versions:doc.version,sha256:digest,totals}
}
function file(path,max=33554432){
  const stat=lstatSync(path)
  check(stat.isFile()&&stat.size>0&&stat.size<=max,'文件为空、超限或文件类型不支持')
  return readFileSync(path)
}
function main(){
  const options=Object.fromEntries(['file','sha256','reference','public-key','month','school'].map(k=>[k,{type:'string'}]))
  const {values:v}=parseArgs({options})
  check(v.file,'请指定 --file=<冻结账单>')
  let publicKey
  if(v['public-key']){
    const pem=file(v['public-key'],8192).toString('ascii')
    check(/^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(pem),'需要 PEM 验签公钥')
    publicKey=createPublicKey(pem)
  }
  console.log(JSON.stringify(reconcileStatement(file(v.file),{
    publicKey,sha256:v.sha256,school:v.school,month:v.month,reference:v.reference?file(v.reference):undefined
  })))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main()}
  catch(err){console.error(err instanceof Mismatch?err.message:'请检查参数、文件权限和验签公钥');process.exitCode=1}
}
