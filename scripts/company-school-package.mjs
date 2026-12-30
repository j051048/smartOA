// Assemble an approved dispatch and independently signed releases. No shell and no writable spool.
import {createHash} from 'node:crypto'
import {constants,lstatSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {Readable} from 'node:stream'
import {isDeepStrictEqual} from 'node:util'
import {CompanyError,ensure} from './company-core.mjs'
import {checkTarget,digest} from './delivery-format.mjs'
import {external,inside,read,release,trust} from './school-release.mjs'

const releaseFiles=['manifest.json','manifest.sig','compose.school.yml','compose.ca.yml','compose.license.yml',
  'version-baseline.json','api.tar','web.tar','migrate.tar','backup.tar']
const mysqlFiles=['mysql.json','mysql.sig','mysql.tar']
const changed='签名发行库已变化，请重新生成交付包'
const local=p=>typeof p==='string'&&isAbsolute(p)&&!/^[/\\]{2}/.test(p)
export function packageSettings(root,publicFile,issuer,dataDir){
  if(root===undefined&&publicFile===undefined)return null
  ensure(local(root)&&local(publicFile),'请同时指定本机发行库和独立发行公钥的绝对路径')
  root=external(root)
  publicFile=external(publicFile)
  ensure(lstatSync(root).isDirectory()&&!inside(root,publicFile),'发行公钥需独立于发行库')
  ensure(!dataDir||(!inside(dataDir,root)&&!inside(root,dataDir)&&!inside(dataDir,publicFile)),
    '发行库、发行公钥与运营数据目录必须独立')
  const key=trust(publicFile)
  ensure(!issuer||!key.equals(issuer),'发行公钥不能与授权公钥相同')
  return {root,publicFile,key}
}

function identity(stat){
  ensure(stat.isFile()&&stat.nlink===1n&&stat.size>0n&&stat.size<8589934592n,
    '请使用独立普通文件，单个镜像应小于 8 GiB',409)
  return [stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join(':')
}
function entry(folder,prefix,file){
  const path=external(join(folder,file))
  const stat=lstatSync(path,{bigint:true})
  return {name:prefix+'/'+file,file,path,size:Number(stat.size),identity:identity(stat)}
}
function unchanged(item){
  ensure(identity(lstatSync(external(item.path),{bigint:true}))===item.identity,changed,409)
}
function header({name,size}){
  const block=Buffer.alloc(512)
  const oct=(value,at,digits)=>block.write(value.toString(8).padStart(digits,'0'),at,'ascii')
  block.write(name,0,'ascii')
  oct(0o600,100,7);oct(0,108,7);oct(0,116,7);oct(size,124,11);oct(0,136,11)
  block.fill(32,148,156)
  block.write('0',156)
  block.write('ustar\0',257)
  block.write('00',263)
  oct(block.reduce((a,b)=>a+b,0),148,6)
  block[155]=32
  return block
}
const padding=n=>(512-n%512)%512
async function* archive(entries,check,authorized){
  check()
  for(const item of entries){
    authorized()
    yield header(item)
    if(item.bytes)yield item.bytes
    else{
      unchanged(item)
      const fd=await open(item.path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
      try{
        ensure(identity(await fd.stat({bigint:true}))===item.identity,changed,409)
        const hash=createHash('sha256')
        let pos=0
        while(pos<item.size){
          authorized()
          const buf=Buffer.allocUnsafe(Math.min(item.size-pos,256*1024))
          const {bytesRead}=await fd.read(buf,0,buf.length,pos)
          ensure(bytesRead>0,changed,409)
          const chunk=buf.subarray(0,bytesRead)
          pos+=bytesRead
          hash.update(chunk)
          yield chunk
        }
        ensure(hash.digest('hex')===item.sha256&&identity(await fd.stat({bigint:true}))===item.identity,changed,409)
      }finally{await fd.close()}
    }
    if(padding(item.size))yield Buffer.alloc(padding(item.size))
  }
  check()
  yield Buffer.alloc(1024)
}

// bytes must come from app.dispatch(), which validates scope, signature, month and immutable license.
export async function preparePackage(settings,bytes){
  ensure(settings,'公司尚未配置离线发行库，请联系运维或单独交付文件',409)
  const {root,publicFile,key}=settings.key?settings:packageSettings(settings.root,settings.publicFile)
  const handoff=Buffer.from(bytes)
  const {mode,id,schoolCode,target,action}=JSON.parse(handoff)
  ensure(mode==='docker'&&['install','upgrade','adopt'].includes(action),'演练单不能生成正式离线包',409)
  ensure(/^[a-z][a-z0-9_]{2,31}$/.test(schoolCode)&&/^[0-9a-f-]{36}$/.test(id),'交付单格式有误',409)
  checkTarget(target,schoolCode)
  let problem='请检查该校签名发行包、清单摘要和独立发行公钥'
  try{
    const dir=join(root,schoolCode,target.id)
    const entries=releaseFiles.map(name=>entry(dir,'bundle',name))
    const manifest=read(join(dir,'manifest.json'),16384)
    const files=JSON.parse(manifest).files
    ensure(digest(manifest)===target.id&&trust(publicFile).equals(key),problem,409)
    const {result,...checked}=await release(['verify','--school',schoolCode,'--public',publicFile,'--bundle',dir])
    ensure(result==='verified'&&isDeepStrictEqual(checked,target),problem,409)
    for(const e of entries)e.sha256=e.file==='manifest.json'?target.id:e.file==='manifest.sig'?digest(read(e.path,64)):files[e.file]
    if(action==='install'){
      problem='请检查发行库内的 MySQL 8.4 镜像、清单和发行签名'
      const mysql=join(root,'mysql')
      const parts=mysqlFiles.map(name=>entry(mysql,'mysql',name))
      const {verifyMysql}=await import('./school-mysql-image.mjs')
      const image=await verifyMysql(mysql,publicFile)
      for(const e of parts)e.sha256=e.file==='mysql.tar'?image.sha256:digest(read(e.path,16384))
      entries.push(...parts)
    }
    const check=()=>{
      ensure(trust(publicFile).equals(key),changed,409)
      for(const e of entries)unchanged(e)
    }
    check()
    const all=[...entries,{name:'handoff.json',size:handoff.length,bytes:handoff}]
    const size=all.reduce((s,e)=>s+512+e.size+padding(e.size),1024)
    return {size,filename:'school-'+schoolCode+'-'+target.sequence+'-'+id+'.tar',
      check,stream:(authorized=()=>{})=>Readable.from(archive(all,check,authorized),{objectMode:false})}
  }catch(e){
    if(e instanceof CompanyError)throw e
    throw new CompanyError(problem,409)
  }
}
