#!/usr/bin/env node
// Optional retirement of *completed synthetic* rehearsals. Never prune Docker or delete a database volume.
import {lstatSync,readdirSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {labContext} from './lab-context.mjs'
import {parseRequest,validateReceipt} from './lab-dr.mjs'
import {docker} from './lab-recovery.mjs'
import {digest} from './delivery-format.mjs'
import {guard,read,external} from './school-release.mjs'

const hex=/^[a-f0-9]{64}$/
const json=path=>JSON.parse(read(path,65536))
const tarNames=['api.tar','web.tar','backup.tar','migrate.tar']
export function retireTargets(run,releases,dispatches){
  guard(/^[0-9a-f]{12}$/.test(run)&&releases.length===3&&dispatches.length===3&&
    [...releases,...dispatches].every(v=>hex.test(v))&&new Set(releases).size===3,'批次或交付记录无效')
  const {site,school,company}=labContext(run)
  const bundles=[site+'/incoming/bundle',...releases.map(id=>site+'/live/'+id),
    ...releases.map(id=>company+'/catalog/'+school+'/'+id),
    ...dispatches.slice(1).map(id=>site+'/update-'+id+'/bundle')]
  return [...bundles.flatMap(dir=>tarNames.map(n=>dir+'/'+n)),
    company+'/catalog/mysql/mysql.tar',site+'/incoming/mysql/mysql.tar',...[1,2,3].map(i=>company+'/'+i+'.tar')]
}

function retire(args){
  const run=process.env.SMARTOA_LAB_RUN
  const {site,company,school,network,project}=labContext(run)
  guard(run&&process.env.WSL_DISTRO_NAME==='SmartOA-Lab2404'&&process.getuid()===0&&
    (same(args,[])||same(args,['--apply',school])),'仅限已验收的 WSL 临时学校')
  const work=external('/opt/smartoa-release/'+run)
  guard(lstatSync(work+'/park.ok').isFile()&&realpathSync(site)===site&&realpathSync(company)===company,'必须先停放本批次')
  const receipts=readdirSync(site+'/receipts').filter(f=>/^dr-[0-9a-f]{24}\.json$/.test(f))
  guard(receipts.length===1,'必须有唯一的灾备验收回执')
  const local=external('/srv/smartoa-dr/'+receipts[0].slice(3,-5))
  const pinned=json(local+'/expected.json'),request=parseRequest(read(local+'/request.json'),pinned.requestSha256)
  const proof=validateReceipt(read(join(site,'receipts',receipts[0])),pinned,request.signer)
  guard(proof.sequence===2&&proof.sourceEngine===digest(docker(['info','--format','{{.ID}}']))&&
    proof.digest===json(site+'/lab/baseline.json').digest&&proof.releaseId===json(site+'/live/state.json').current,
    '本机与签收批次不符')
  const releases=[1,2,3].map(i=>json(company+'/'+i+'.verified.json').id)
  const dispatches=[1,2,3].map(i=>read(company+'/'+i+'.sha256',128).toString().trim())
  guard(releases[1]===proof.releaseId,'发行清单不符')
  const files=retireTargets(run,releases,dispatches)
  let bytes=0
  for(const file of files){
    const s=lstatSync(external(file))
    guard(s.isFile()&&s.nlink===1&&realpathSync(file)===file,'归档包路径不符')
    bytes+=s.size
  }
  const containers=[],networks=[]
  const inspect=(kind,name,fmt)=>docker(['inspect','--type',kind,'--format',fmt,name])
  for(const name of ['web','api','backup']){
    const meta=inspect('container',project+'-'+name+'-1','{{.Id}} {{.State.Status}} {{.Config.Image}}')
    const [id,status,tag]=meta.split(' ')
    guard(hex.test(id)&&status==='exited'&&tag===project+'-'+name+':'+proof.revision,'应用仍在使用或镜像不匹配')
    containers.push(id)
  }
  const token=json(site+'/mysql/state.json').token
  const [db,state,label]=inspect('container','smartoa-'+school+'-mysql',
    '{{.Id}} {{.State.Status}} {{index .Config.Labels "cn.smartoa.mysql.install"}}').split(' ')
  guard(hex.test(db)&&state==='exited'&&token&&label===token,'数据库身份或状态不匹配')
  containers.push(db)
  for(const [name,key,owner] of [[network,'cn.smartoa.mysql.install',token],[project+'_frontend','com.docker.compose.project',project]]){
    const [id,match,count]=inspect('network',name,'{{.Id}} {{index .Labels "'+key+'"}} {{len .Containers}}').split(' ')
    guard(hex.test(id)&&match===owner&&count==='0','网络仍在使用或归属不符')
    networks.push(id)
  }
  const result={school,bytes,packages:files.length,containers:containers.length,networks:networks.length,applied:args.length>0}
  if(result.applied){
    docker(['rm',...containers])
    docker(['network','rm',...networks])
    for(const file of files)unlinkSync(file)
    writeFileSync(work+'/retired.json',JSON.stringify(result),{flag:'wx',mode:0o600})
  }
  return result
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(JSON.stringify(retire(process.argv.slice(2))))}
  catch(e){console.error('未完成回收',e.code??e.message);process.exitCode=1}
}
