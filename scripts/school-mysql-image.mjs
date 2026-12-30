// Independently signed offline database image. Do not modify the V3 school manifest format.
import {sign,verify} from 'node:crypto'
import {lstatSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {docker,external,guard,hash,imageId,inside,local,read,trust} from './school-release.mjs'

const ref='mysql:8.4'
const message=data=>Buffer.concat([Buffer.from('smartoa.mysql.linux.amd64.v1\n'),data])
export async function packMysql(folder,privateFile,{run=docker}={}){
  const dir=external(folder),key=trust(privateFile,true)
  local(run)
  const id=imageId(run,ref)
  mkdirSync(dir,{mode:0o700})
  const file=join(dir,'mysql.tar')
  run(['image','save','--output',file,ref])
  guard(imageId(run,ref)===id,'导出过程中 MySQL 镜像发生变化')
  const manifest={format:1,ref,id,sha256:await hash(file),size:lstatSync(file).size}
  const raw=Buffer.from(JSON.stringify(manifest)+'\n')
  const options={mode:0o600,flag:'wx'}
  writeFileSync(join(dir,'mysql.json'),raw,options)
  writeFileSync(join(dir,'mysql.sig'),sign(null,message(raw),key),options)
  return manifest
}

export async function verifyMysql(folder,publicFile){
  const dir=external(folder)
  guard(!inside(dir,external(publicFile)),'发行公钥必须独立交接')
  const raw=read(join(dir,'mysql.json'),4096)
  guard(verify(null,message(raw),trust(publicFile),read(join(dir,'mysql.sig'),64)),'MySQL 发行签名不匹配')
  const m=JSON.parse(raw)
  const file=join(dir,'mysql.tar')
  guard(m.format===1&&m.ref===ref&&/^sha256:[a-f0-9]{64}$/.test(m.id)&&
    lstatSync(file).size===m.size&&await hash(file)===m.sha256,'MySQL 离线镜像不完整')
  return m
}

export async function loadMysql(folder,publicFile,run=docker){
  const {id}=await verifyMysql(folder,publicFile)
  local(run)
  // Do not replace an existing tag. Only immutable IDs are handed to the provisioner.
  const prior=run(['image','ls','--no-trunc','--format','{{.ID}}',ref])
  guard(!prior||prior===id,'本机 MySQL 8.4 标签与来包不同，请独立核对镜像')
  if(!prior)run(['image','load','--input',join(folder,'mysql.tar')])
  guard(imageId(run,ref)===id,'MySQL 镜像标识与签发结果不一致')
  return id
}
