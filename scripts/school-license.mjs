// Company-side issuer. There is deliberately no private-key API on the school server.
import {createPrivateKey,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from 'node:crypto'
import {lstatSync,readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {resolve,dirname,relative,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import assert from 'node:assert/strict'

const home=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const fields=['schoolCode','month','contract','plan','priceVersion','amount','inputPrice','outputPrice','guide','invoice','receipt','contractPrice']
const prices=fields.slice(6)
const orderFields=['schoolCode','serial','month','orderNo','amount','amountCents']
const domain='CAMPUS-LICENSE-V1\n'
const id=/^[a-zA-Z0-9_-]{3,64}$/
function shape(obj,keys) {
  assert.ok(obj && typeof obj==='object' && !Array.isArray(obj))
  assert.deepEqual(Object.keys(obj).sort(),[...keys].sort())
}
function number(value,max=100000000,min=1) {
  assert.ok(Number.isSafeInteger(value) && value>=min && value<=max)
}
function validate(g){
  shape(g,[...fields,'kind','baseSerial','serial','paymentRef','orderNo','amountCents'])
  assert.ok(typeof g.schoolCode==='string' && /^[a-zA-Z][a-zA-Z0-9_]{2,31}$/.test(g.schoolCode))
  assert.ok(/^20[2-9][0-9]-(0[1-9]|1[0-2])$/.test(g.month) && typeof g.month==='string')
  for(const key of ['contract','plan','priceVersion']) {
    const s=g[key]
    assert.ok(typeof s==='string' && s===s.trim() && s.length>0 && s.length<=(key==='plan'?80:64) && !/\p{C}/u.test(s))
  }
  assert.ok(typeof g.serial==='string' && id.test(g.serial))
  for(const k of prices)number(g[k],1000000,0)
  number(g.amount)
  if(g.kind==='plan') {
    for(const key of ['baseSerial','orderNo','paymentRef'])assert.equal(g[key],'')
    assert.equal(g.amountCents,0)
  }else{
    assert.equal(g.kind,'credit')
    for(const k of ['baseSerial','orderNo','paymentRef'])assert.ok(typeof g[k]==='string' && id.test(g[k]))
    number(g.amountCents)
  }
  return g
}
export function issueLicense(data,privateKey){
  assert.equal(privateKey.asymmetricKeyType,'ed25519')
  const payload=Buffer.from(JSON.stringify(validate(data))).toString('base64url')
  const signature=sign(null,Buffer.from(domain+payload),privateKey).toString('base64url')
  return JSON.stringify({payload,signature})
}
export function verifyLicense(text,publicKeyPem){
  assert.ok(Buffer.byteLength(text)<=16384)
  const file=JSON.parse(text)
  shape(file,['payload','signature'])
  for(const s of [file.payload,file.signature])assert.ok(typeof s==='string' && s.length && Buffer.from(s,'base64url').toString('base64url')===s)
  const objectKey=publicKeyPem?.type==='public'
  if(!objectKey)assert.match(String(publicKeyPem).trim(),/^-----BEGIN PUBLIC KEY-----[a-zA-Z0-9+/=\s]+-----END PUBLIC KEY-----$/)
  const key=objectKey?publicKeyPem:createPublicKey(publicKeyPem)
  assert.equal(key.asymmetricKeyType,'ed25519')
  assert.ok(verify(null,Buffer.from(domain+file.payload),key,Buffer.from(file.signature,'base64url')))
  return validate(JSON.parse(Buffer.from(file.payload,'base64url').toString('utf8')))
}
export function planGrant(data){
  shape(data,fields)
  return validate({...data,kind:'plan',serial:'L-'+randomUUID(),paymentRef:'',orderNo:'',baseSerial:'',amountCents:0})
}
export function creditGrant(plan,order,paymentRef){
  shape(order,orderFields)
  assert.equal(plan.kind,'plan')
  for(const key of ['schoolCode','month','serial'])assert.equal(plan[key],order[key])
  return validate({...plan,amount:order.amount,kind:'credit',baseSerial:order.serial,serial:'C-'+randomUUID(),
    paymentRef,amountCents:order.amountCents,orderNo:order.orderNo})
}
function external(name){
  const dir=realpathSync(dirname(resolve(name)))
  const path=relative(home,dir)
  assert.ok(isAbsolute(path)||path==='..'||path.startsWith('..'+sep))
  return name
}
function read(name,secret=false) {
  const stats=lstatSync(secret?external(name):name)
  assert.ok(stats.isFile() && stats.size<=16384 && (!secret || process.platform==='win32' || !(stats.mode&0o077)))
  return readFileSync(name,'utf8')
}
function put(name,content){writeFileSync(name,content,{flag:'wx',mode:0o600})}
export function issuerKey(keyFile,passFile){
  const pem=read(keyFile,true),passphrase=read(passFile,true).trimEnd()
  assert.ok(passphrase.length>=16 && pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----'))
  const key=createPrivateKey({key:pem,format:'pem',passphrase})
  assert.equal(key.asymmetricKeyType,'ed25519')
  return key
}
function main(){
  const required={keygen:['key','public','pass-file'],'sign-plan':['input','key','pass-file','out'],
    'sign-credit':['plan','order','payment','key','pass-file','out'],verify:['input','public']}
  const action=process.argv[2]
  if(!Object.hasOwn(required,action)){
    for(const [cmd,args] of Object.entries(required))console.log('node scripts/school-license.mjs '+cmd+' '+args.map(k=>'--'+k+' '+(k==='payment'?'<收款流水号>':'<文件>')).join(' '))
    console.log('payment 参数为唯一收款流水号。私钥和口令文件放在仓库外。')
    if(action!=='--help')process.exitCode=1
    return
  }
  const opts=Object.fromEntries(required[action].map(k=>[k,{type:'string'}]))
  const {values:v}=parseArgs({args:process.argv.slice(3),options:opts})
  for(const k of required[action])assert.ok(v[k])
  if(action==='verify'){
    const grant=verifyLicense(read(v.input),read(v.public))
    console.log(JSON.stringify(grant))
    return
  }
  if(action==='keygen'){
    const passphrase=read(v['pass-file'],true).trimEnd()
    assert.ok(passphrase.length>=16)
    external(v.key)
    const pair=generateKeyPairSync('ed25519')
    put(v.public,pair.publicKey.export({format:'pem',type:'spki'}))
    put(v.key,pair.privateKey.export({format:'pem',type:'pkcs8',cipher:'aes-256-cbc',passphrase}))
    console.log('已生成独立的授权密钥对。仅分发公钥。')
    return
  }
  const key=issuerKey(v.key,v['pass-file'])
  const grant=action==='sign-plan'?planGrant(JSON.parse(read(v.input))):
    creditGrant(verifyLicense(read(v.plan),createPublicKey(key)),JSON.parse(read(v.order)),v.payment)
  put(v.out,issueLicense(grant,key))
  console.log(JSON.stringify({schoolCode:grant.schoolCode,month:grant.month,serial:grant.serial,kind:grant.kind,amount:grant.amount}))
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main()}catch{console.error('授权操作失败，请检查字段、校码、签名、文件权限和输出文件是否已存在。');process.exitCode=1}
}
