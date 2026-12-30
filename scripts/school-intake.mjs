// Read only the fixed USTAR dialect emitted by the company console. Never extract Docker layers on the host.
import {open} from 'node:fs/promises'
import {lstatSync,mkdirSync,mkdtempSync,existsSync,readdirSync,renameSync,rmSync,statfsSync} from 'node:fs'
import {join,isAbsolute} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {external,guard,trust,read,release} from './school-release.mjs'
import {parseDispatch} from './delivery-format.mjs'
import {verifyMysql} from './school-mysql-image.mjs'

const files=['manifest.json','manifest.sig','compose.school.yml','compose.ca.yml','compose.license.yml',
  'version-baseline.json','api.tar','web.tar','backup.tar','migrate.tar']
const plain=Buffer.alloc(512)
const malformed='交付包截断、格式错误或出现未授权的文件。请重新从公司交付单下载原始 tar'
async function unpack(archive,dir,install){
  guard(isAbsolute(archive)&&!/^[/\\]{2}/.test(archive),'请提供本机交付包绝对路径')
  const info=lstatSync(external(archive))
  guard(info.isFile()&&info.nlink===1&&info.size%512===0&&info.size<42*1024**3,malformed)
  const space=statfsSync(dir)
  guard(space.bavail*space.bsize>=info.size+2**20,'交付暂存盘空间不足')
  const allow=new Set(['handoff.json',...files.map(k=>'bundle/'+k)])
  mkdirSync(join(dir,'bundle'),{mode:0o700})
  if(install){
    for(const name of ['mysql.json','mysql.sig','mysql.tar'])allow.add('mysql/'+name)
    mkdirSync(join(dir,'mysql'),{mode:0o700})
  }
  const fd=await open(archive,'r')
  const buf=Buffer.alloc(1024*1024)
  let pos=0
  async function take(n){
    let offset=0
    while(offset<n){
      const {bytesRead}=await fd.read(buf,offset,n-offset,pos)
      guard(bytesRead>0,malformed)
      pos+=bytesRead
      offset+=bytesRead
    }
    return buf.subarray(0,n)
  }
  try{
    while(allow.size){
      const h=await take(512)
      const check=Number.parseInt(h.toString('latin1',148,154),8)
      h.fill(32,148,156)
      guard(h.reduce((a,b)=>a+b,0)===check&&h[156]===48&&h.toString('latin1',257,265)==='ustar\0'+'00'&&
        h.subarray(345).every(v=>v===0)&&h.subarray(157,257).every(v=>v===0),malformed)
      const name=h.toString('latin1',0,100).replace(/\0+$/,'')
      guard(allow.delete(name),malformed)
      const size=h.toString('latin1',124,135)
      guard(/^[0-7]{11}$/.test(size)&&h[135]===0,malformed)
      const bytes=Number.parseInt(size,8)
      guard(bytes>0&&bytes<=(name.endsWith('.tar')?8589934591:1048576)&&pos+bytes<=info.size-1024,malformed)
      const output=await open(join(dir,name),'wx',0o600)
      try{
        for(let left=bytes;left>0;){
          const data=await take(Math.min(left,buf.length))
          let offset=0
          while(offset<data.length){
            const {bytesWritten}=await output.write(data,offset,data.length-offset)
            guard(bytesWritten>0,'写入发行文件失败')
            offset+=bytesWritten
          }
          left-=data.length
        }
      }finally{await output.close()}
      if(bytes%512)guard((await take(512-bytes%512)).every(v=>v===0),malformed)
    }
    guard((await take(512)).equals(plain)&&(await take(512)).equals(plain)&&pos===info.size&&
      (await fd.stat()).size===pos,malformed)
  }finally{await fd.close()}
}

export async function receive(o,{action,archive,sha256,apply,now}){
  const install=action==='install',school=o.p.school
  const verification=o.path('trust','release.pub'),license=o.path('trust','license.pub')
  const key=trust(license)
  guard(!key.equals(trust(verification)),'请分别提供发行公钥和授权公钥')
  guard(['install','upgrade'].includes(action)&&/^[a-f0-9]{64}$/.test(sha256),'请核对交付单摘要')
  const dest=install?o.path('incoming'):o.path('update-'+sha256)
  const stage=mkdtempSync(o.path('.incoming-'))
  let retained=false
  async function validate(folder){
    const input=read(join(folder,'handoff.json'),32768)
    let dispatch
    try{dispatch=parseDispatch(input,{school,publicKey:key,sha256,now})}catch{guard(false,'请核对校码、独立摘要、当月授权和交付单原件')}
    guard(dispatch.action===action&&dispatch.mode==='docker','交付单用途与操作不符')
    const {result,...target}=await release(['verify','--school',school,'--bundle',join(folder,'bundle'),'--public',verification])
    guard(result==='verified'&&isDeepStrictEqual(target,dispatch.target),'交付单和签名发行包不符')
    const mysql=install?await verifyMysql(join(folder,'mysql'),verification):null
    return {target,mysql}
  }
  try{
    await unpack(archive,stage,install)
    const verified=await validate(stage)
    if(apply){
      if(existsSync(dest)&&readdirSync(dest).length){
        guard(isDeepStrictEqual(await validate(dest),verified),'已有其它交付材料，不覆盖')
      }else{
        renameSync(stage,dest)
        retained=true
      }
    }
    return {...verified,dir:dest}
  }finally{
    // Always the fresh private staging directory, never an existing incoming folder.
    if(!retained)rmSync(stage,{recursive:true,force:true,maxRetries:3})
  }
}
