// The company service binds only to loopback, optionally behind an HTTPS proxy. No company file goes into a school package.
import {parseArgs} from 'node:util'
import {createHash,createPublicKey,randomBytes} from 'node:crypto'
import {constants,copyFileSync,createReadStream,existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,
  writeFileSync,chmodSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {dirname,join,resolve,relative,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {CompanyError,ensure,createCompany} from './company-core.mjs'
import {issuerKey} from './school-license.mjs'
import {companyServer} from './company-http.mjs'
import {packageSettings} from './company-school-package.mjs'

const home=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const operations={
  init:['data','key','pass-file','passwords'],
  serve:['data','key','pass-file','mfa-key','port','origin','release-root','release-public'],
  'mfa-key':['out'],
  enroll:['data','key','pass-file','user','out'],
  rebind:['data','key','pass-file','user','out'],
  passwords:['data','key','pass-file','passwords'],
  backup:['data','out'],
  restore:['data','key','pass-file','passwords','source','sha256']
}
const usage=Object.entries(operations).map(([action,args])=>
  'node scripts/company-server.mjs '+action+' '+args.map(k=>k==='origin'?'[--origin https://ops.example.org]':k.startsWith('release-')?'[--'+k+' FILE_OR_DIR]':'--'+k+' '+(k==='port'?'17809':'<'+k+'>')).join(' ')).join('\n')
function external(p){
  ensure(isAbsolute(p),'请使用仓库外的绝对路径')
  let current=resolve(p)
  while(dirname(current)!==current){
    ensure(!existsSync(current)||!lstatSync(current).isSymbolicLink(),'拒绝链接路径')
    current=dirname(current)
  }
  const target=resolve(p)
  const rel=relative(home,target)
  ensure(isAbsolute(rel)||rel.startsWith('..'+sep),'运营数据和密钥文件须在仓库外')
  return target
}
function restricted(file,directory=false){
  const s=lstatSync(external(file))
  ensure((directory?s.isDirectory():s.isFile()&&s.nlink===1&&s.size>0)&&
    (process.platform==='win32'||!(s.mode&0o077)), '请检查文件类型和权限，目录 0700、文件 0600')
  return s
}
function small(file){
  ensure(restricted(file).size<=16384,'账号文件过大')
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
}
async function digest(file){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file))hash.update(chunk)
  return hash.digest('hex')
}
function inspect(file,key){
  restricted(file)
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;')
    ensure(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&
      !db.prepare('PRAGMA foreign_key_check').get()&&db.prepare('SELECT version FROM company_identity WHERE id=1').get()?.version===1,
      '公司库完整性或版本核对未通过')
    if(key){
      const issuer=createHash('sha256').update(createPublicKey(key).export({format:'der',type:'spki'})).digest('hex')
      ensure(db.prepare('SELECT issuer FROM company_identity WHERE id=1').get().issuer===issuer,'备份与签发密钥不匹配')
    }
    return {schools:db.prepare('SELECT count(*) AS n FROM customers').get().n,
      grants:db.prepare('SELECT count(*) AS n FROM issuer_license').get().n,
      statements:db.prepare('SELECT count(*) AS n FROM issuer_statement').get().n}
  }finally{db.close()}
}
export async function operate(argv){
  const [action,...args]=argv
  ensure(Object.hasOwn(operations,action),'不支持此操作')
  const fields=operations[action]
  const {values:v}=parseArgs({args,options:Object.fromEntries(fields.map(k=>[k,{type:'string'}]))})
  ensure(fields.every(k=>k==='port'||k==='origin'||k==='mfa-key'||k.startsWith('release-')||v[k]),'缺少必要参数，请使用 --help 查看')
  if(action==='mfa-key'){
    restricted(dirname(v.out),true)
    writeFileSync(external(v.out),randomBytes(32),{flag:'wx',mode:0o600})
    return {action,created:true}
  }
  const dir=external(v.data),path=join(dir,'operations.sqlite')
  const creating=action==='init'||action==='restore'
  if(creating)ensure(!existsSync(dir),'初始化或恢复需使用全新的目录')
  else{restricted(dir,true);restricted(path)}
  if(action==='backup'){
    const out=external(v.out)
    ensure(!existsSync(out),'备份文件已存在')
    const db=new DatabaseSync(path,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000;')
      db.prepare('VACUUM INTO ?').run(out)
    }finally{db.close()}
    chmodSync(out,0o600)
    return {action,...inspect(out),sha256:await digest(out)}
  }
  const key=issuerKey(external(v.key),external(v['pass-file']))
  const accounts=v.passwords?small(v.passwords):null
  if(!creating){
    const check=new DatabaseSync(path,{readOnly:true})
    try{ensure(check.prepare('PRAGMA user_version').get().user_version===7,'旧版公司库须先备份，再通过 restore 迁入新的实名目录')}
    finally{check.close()}
  }
  if(action==='restore'){
    restricted(v.source)
    ensure(/^[0-9a-f]{64}$/.test(v.sha256)&&await digest(v.source)===v.sha256,'备份摘要不匹配')
    inspect(v.source,key)
  }
  if(creating){
    mkdirSync(dir,{mode:0o700})
    if(action==='restore'){
      copyFileSync(v.source,path,constants.COPYFILE_EXCL)
      ensure(await digest(path)===v.sha256,'恢复副本摘要不一致')
    }else writeFileSync(path,'',{flag:'wx',mode:0o600})
  }
  let mfaKey
  if(action==='serve'){
    ensure(v['mfa-key']&&restricted(v['mfa-key']).size===32,'请提供独立的 --mfa-key 文件')
    mfaKey=readFileSync(v['mfa-key'])
  }
  const app=createCompany({path,key})
  if(action==='enroll'||action==='rebind'){
    try{
      restricted(dirname(v.out),true)
      const out=external(v.out),rel=relative(dir,out)
      ensure(isAbsolute(rel)||rel.startsWith('..'+sep),'激活码须独立保管')
      app.issueFactor(v.user,action==='rebind',value=>writeFileSync(out,value,{flag:'wx',mode:0o600}))
      return {action,user:v.user,validHours:24}
    }finally{app.close()}
  }
  if(action!=='serve'){
    try{
      app.provision(accounts,true,action==='restore')
      return {action,...inspect(path)}
    }finally{app.close()}
  }
  try{
    const port=Number(v.port??17809)
    ensure(Number.isInteger(port)&&port>1023&&port<=65535,'端口须在 1024 到 65535 之间')
    ensure(existsSync(join(home,'apps/web/company/dist/index.html')),'请先在 apps/web 执行 npm run build:company')
    const packages=packageSettings(v['release-root'],v['release-public'],createPublicKey(key),dir)
    const server=companyServer(app,{origin:v.origin,mfaKey,packages})
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
    server.once('close',()=>app.close())
    return {server,origin:v.origin||'http://127.0.0.1:'+port}
  }catch(e){app.close();throw e}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length<3||process.argv.includes('--help'))console.log(usage)
  else try{
    process.umask(0o077)
    const result=await operate(process.argv.slice(2))
    if(!result.server)console.log(JSON.stringify(result))
    else{
      console.log('公司运营中心 '+result.origin+'  仅监听本机，Ctrl+C 退出')
      for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>result.server.close())
    }
  }catch(e){
    console.error(e instanceof CompanyError?e.message:'操作失败，请核对本机端口、独立目录、密钥、岗位文件和读写权限。')
    process.exitCode=1
  }
}
