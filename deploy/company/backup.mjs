// Uses the same SQLite snapshot and integrity checks as an operator-initiated company backup.
import {randomUUID} from 'node:crypto'
import {lstatSync,writeFileSync} from 'node:fs'
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {operate} from '../../scripts/company-server.mjs'

function separate(a,b){
  const rel=relative(a,b)
  return isAbsolute(rel)||rel.startsWith('..'+sep)
}
export async function snapshot(data,directory){
  if(!isAbsolute(data)||!isAbsolute(directory)||!separate(data,directory)||!separate(directory,data))
    throw Error('Independent absolute directories required')
  const folder=lstatSync(directory)
  if(!folder.isDirectory()||(process.platform!=='win32'&&(folder.mode&0o077)))throw Error('Restricted backup directory required')
  const startedAt=new Date().toISOString()
  const name='company-'+startedAt.replace(/[-:.]/g,'')+'-'+randomUUID()
  const out=join(directory,name+'.sqlite')
  const result=await operate(['backup','--data',data,'--out',out])
  // Only publish the receipt after SQLite has completed its snapshot and consistency checks.
  const receipt={format:1,file:basename(out),startedAt,completedAt:new Date().toISOString(),...result}
  writeFileSync(join(directory,name+'.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600,flush:true})
  return receipt
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    process.umask(0o077)
    const {values:v}=parseArgs({options:{data:{type:'string'},'out-dir':{type:'string'}}})
    const result=await snapshot(v.data,v['out-dir'])
    console.log('Company snapshot verified',result.file,result.sha256)
  }catch{
    console.error('Company snapshot failed. Check mounts, directory permissions, available space and SQLite health.')
    process.exitCode=1
  }
}
