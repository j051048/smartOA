#!/usr/bin/env node
// Local rehearsal only. Never takes operator credentials or an existing issuer database.
import {createWriteStream,existsSync,lstatSync,mkdirSync,readdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual,parseArgs} from 'node:util'
import {randomUUID} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {createCompany,CompanyError} from './company-core.mjs'
import {packageSettings,preparePackage} from './company-school-package.mjs'
import {beijingMonth,checkTarget,digest,encode} from './delivery-format.mjs'
import {external,guard,read,Refusal,release,trust} from './school-release.mjs'

import {labContext} from './lab-context.mjs'
const {school:schoolCode}=labContext()
const name='隔离验收学校',format='campus-lab-issuer-v1'
const usage=[
  '仅限独立本机演练。请在工程外使用全新空目录，禁止导入正式学校环境。',
  'node scripts/lab-issuer.mjs init --dir /tmp/lab-XXXX',
  '  install|upgrade --dir DIR --verify FILE   （school-issue 输出，首次签发加 --with-mysql）',
  '  accept --dir DIR --receipt FILE [--sha256 HASH]',
  '  cancel --dir DIR --sequence N   （取消演练失败的升级单）',
  '  status --dir DIR'
].join('\n')
const save=(file,value)=>writeFileSync(file,value,{mode:0o600,flag:'wx'})
const options={init:[],install:['verify'],upgrade:['verify'],accept:['receipt','sha256'],cancel:['sequence'],status:[]}
const json=file=>JSON.parse(read(external(file),16384))
function privateDirectory(path){
  if(!existsSync(path))mkdirSync(path,{mode:0o700})
  const stat=lstatSync(path)
  guard(stat.isDirectory()&&(process.platform==='win32'||!(stat.mode&0o077)),'请使用仅当前用户可读写的演练目录（0700）')
}

async function setup(dir,db,marker){
  privateDirectory(dir)
  guard(!readdirSync(dir).length,'演练仅允许使用新建空目录')
  for(const part of ['company','catalog'])privateDirectory(join(dir,part))
  const keys={}
  for(const part of ['release','license']){
    const pair=await release(['keys','--private',join(dir,part+'.pem'),'--public',join(dir,part+'.pub')])
    keys[part]=pair.keyId
  }
  const app=createCompany({path:db,key:trust(join(dir,'license.pem'),true)})
  try{
    const month=beijingMonth(new Date())
    demoStaff(app)
    app.perform('ops','school',{schoolCode,name})
    app.perform('ops','contract',{schoolCode,fromMonth:month,toMonth:month,contract:'LAB-'+month,amount:5000,
      inputPrice:1,outputPrice:1,amountCents:10000,plan:'隔离验收套餐',priceVersion:'v1',guide:1,invoice:1,receipt:1,contractPrice:2})
    approvedExample(app,'plan',{schoolCode,month})
    const state={format,schoolCode,name,month,keys}
    save(marker,encode(state))
    return state
  }finally{app.close()}
}

async function pack(dir,app,action,file){
  const {result,...target}=json(file)
  guard(result==='verified','请提供 school-issue 的验签结果')
  checkTarget(target,schoolCode)
  const settings=packageSettings(join(dir,'catalog'),join(dir,'release.pub'),trust(join(dir,'license.pub')),join(dir,'company'))
  const proof=await release(['verify','--school',schoolCode,'--public',settings.publicFile,
    '--bundle',join(settings.root,schoolCode,target.id)])
  guard(isDeepStrictEqual(proof,{result,...target}),'演练发行库与签发结果不符')
  const prefix=join(dir,String(target.sequence)),tar=prefix+'.tar'
  guard(!existsSync(external(tar)),'该序号已出包，请勿覆盖')
  const order=app.perform('ops','dispatch',{schoolCode,action,mode:'docker',target:proof})
  const bytes=app.dispatch(order.id,'ops')
  const pkg=await preparePackage(settings,bytes)
  const tmp=tar+'.'+randomUUID()+'.part'
  try{
    await pipeline(pkg.stream(),createWriteStream(tmp,{flags:'wx',mode:0o600}))
    guard(lstatSync(tmp).size===pkg.size,'演练包长度不匹配')
    for(const [ext,value] of [['handoff.json',bytes],['sha256',order.sha256+'\n'],['license.json',JSON.parse(bytes).license]]){
      const out=external(prefix+'.'+ext)
      if(existsSync(out))guard(read(out,32768).equals(Buffer.from(value)),'已有交付文件不符，请核对原件')
      else save(out,value)
    }
    renameSync(tmp,tar)
  }finally{if(existsSync(tmp))unlinkSync(tmp)}
  return {...order,action,sequence:target.sequence,size:pkg.size,tar}
}

export async function labIssuer([action,...args]){
  guard(Object.hasOwn(options,action),usage)
  const {values:o,tokens}=parseArgs({args,tokens:true,options:Object.fromEntries(
    ['dir',...options[action]].map(k=>[k,{type:'string'}]))})
  guard(tokens.length===Object.keys(o).length&&o.dir&&isAbsolute(o.dir)&&!/^[/\\]{2}/.test(o.dir),usage)
  const dir=external(o.dir),db=external(join(dir,'company','registry.sqlite')),marker=join(dir,'.lab-issuer.json')
  if(action==='init')return setup(dir,db,marker)
  const state=json(marker)
  guard(state.format===format&&state.schoolCode===schoolCode&&state.name===name&&
    ['release','license'].every(k=>state.keys[k]===digest(read(join(dir,k+'.pub'),16384))),'请使用原演练目录与公钥')
  const stat=lstatSync(db)
  guard(stat.isFile()&&stat.nlink===1,'请使用本机独立演练库')
  const app=createCompany({path:db,key:trust(join(dir,'license.pem'),true)})
  try{
    if(action==='accept'){
      const bytes=read(external(o.receipt),16384)
      const id=JSON.parse(bytes).deployment.dispatchId
      return app.perform('support','acceptDispatch',{schoolCode,id,receipt:bytes.toString(),sha256:o.sha256??digest(bytes)})
    }
    if(action==='install'||action==='upgrade')return await pack(dir,app,action,o.verify)
    const {dispatches,rollout}=app.view('ops')
    if(action==='cancel'){
      const row=dispatches.find(d=>d.schoolCode===schoolCode&&String(d.target.sequence)===o.sequence&&d.state==='pending')
      guard(row?.action==='upgrade','仅可取消待验收的演练升级单')
      return app.perform('ops','cancelDispatch',{schoolCode,id:row.id,note:'隔离故障演练后取消未完成的升级交付单'})
    }
    return {schoolCode,month:state.month,acceptedSequence:rollout[0].sequence,
      dispatches:dispatches.map(({action,target,state,receiptHash,backup})=>({action,sequence:target.sequence,state,receiptHash,backup}))}
  }finally{app.close()}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await labIssuer(args)))}
  catch(e){
    console.error(e instanceof Refusal||e instanceof CompanyError?e.message:'演练未完成，请核对命令、演练目录、发行库、校码及文件。')
    process.exitCode=1
  }
}
