#!/usr/bin/env node
// Disposable WSL school only. Keep the real networkless restore and its encrypted backup.
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {chmodSync,chownSync,lstatSync,mkdtempSync,readFileSync,unlinkSync,rmdirSync,writeFileSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as same} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'
import {checkDeployment,digest,parseAcceptance,parseDispatch} from './delivery-format.mjs'
import {labIssuer} from './lab-issuer.mjs'
import {labJourney} from './lab-journey.mjs'
import {webId} from './lab-outage.mjs'
import {accountHost,grants,missingGrants} from './school-grants.mjs'
import {checkSettings,installationOptions} from './school-install.mjs'
import {scripts} from './school-migrate.mjs'
import {currentBuild,drill} from './school-restore-drill.mjs'
import {external,guard,imageId,read,Refusal,trust} from './school-release.mjs'

import {labContext} from './lab-context.mjs'
const {school,project,site,company,port,dbHost,network:database,restorePort}=labContext()
const volumeName=new RegExp('^'+project+'-recovery-[a-f0-9]{24}$')
const usage='仅限 SmartOA-Lab2404 本机演练。node scripts/lab-recovery.mjs --confirm schooltest'
const socket='unix:///var/run/docker.sock',label='cn.smartoa.lab.recovery',hex=/^[a-f0-9]{64}$/
const restoreTemplate=fileURLToPath(new URL('../deploy/compose.restore.yml',import.meta.url))
const fresh={flag:'wx',mode:0o600}
const load=file=>JSON.parse(read(file,16384))
const secret=()=>randomBytes(32).toString('base64')
const bind=(file,name)=>['--mount','type=bind,src='+file+',dst=/run/'+name+',readonly']

// Never forward caller-supplied Docker context, Compose settings, passwords or connection URLs.
function command(file,args,revision,input){
  const env={HOME:'/root',PATH:'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'}
  if(revision)env.CAMPUS_RELEASE=env.CAMPUS_BUILD_REVISION=revision
  const r=spawnSync(file,args,{env,input,timeout:args.some(a=>['compose','load','run'].includes(a))?4000000:120000,maxBuffer:4*1024*1024,encoding:'utf8'})
  const op=file.endsWith('/openssl')?'openssl':args[0]==='--host'?args[2]:args[0]
  guard(!r.error&&r.status===0,'演练命令未通过，请检查本机状态 '+op)
  return r.stdout.trim()
}
export const docker=(args,revision,input)=>command('/usr/bin/docker',args[0]==='context'?args:['--host',socket,...args],revision,input)

// Release verification returns a status alongside the exact six signed fields.
export function matchesRelease({result,...fields},expected){
  return result==='verified'&&same(fields,expected)
}

export async function identity(o){
  const file=k=>external(join(company,k))
  const marker=load(file('.lab-issuer.json'))
  guard(marker.format==='campus-lab-issuer-v1'&&marker.schoolCode===school&&marker.name==='隔离验收学校','演练标记不符')
  for(const k of ['release','license']){
    const pub=read(file(k+'.pub'),16384)
    guard(digest(pub)===marker.keys[k]&&pub.equals(read(o.path('trust',k+'.pub'),16384)),'演练公钥不符')
  }
  const sha=n=>read(file(n+'.sha256'),128).toString().trim()
  guard(same(o.p,{format:1,school,mode:'compose',admin:'school_admin',dbHost,dbPort:3306,
    network:database,port,sha256:sha(1)}),'仅允许固定演练安装')
  checkSettings(o)
  const {target,images,dir}=await currentBuild(o)
  const sequence=target.sequence,initial=sequence===1
  guard([1,2].includes(sequence),'仅支持前两批隔离验收版本')
  const state=load(o.path('live','state.json')),sha256=sha(sequence)
  const order=parseDispatch(read(file(sequence+'.handoff.json'),32768),{school,sha256,publicKey:trust(o.path('trust','license.pub'))})
  guard(matchesRelease(target,order.target)&&order.action===(initial?'install':'upgrade')&&order.mode==='docker'&&
    order.schoolName===marker.name&&order.month===marker.month&&state.dispatch===sha256&&state.highest>=sequence&&state.highest<=3,
    '需要已签收的演练版本')
  const proof=checkDeployment(load(o.path('receipts',initial?'deployment.json':'upgrade-'+sha256+'.json')),order,sha256)
  const receipt=read(file(sequence+'.acceptance.json'),16384)
  const accepted=parseAcceptance(receipt,digest(receipt),order,sha256,proof.deployedAt,new Date())
  const status=await labIssuer(['status','--dir',company])
  guard(same(accepted.deployment,proof)&&state.at===proof.deployedAt&&(state.backup??'')===proof.backup&&
    status.acceptedSequence===sequence&&status.dispatches.some(d=>d.sequence===sequence&&d.state==='accepted'&&d.receiptHash===digest(receipt)),
    '公司和学校验收记录不符')
  const expected=load(o.path('lab','baseline.json'))
  guard(expected.id&&expected.previous&&expected.pointsMonth===marker.month&&hex.test(expected.digest)&&hex.test(expected.archive?.manifest),
    '演练试办基线不完整')
  const bundle=scripts()
  guard(same(Object.fromEntries(bundle.map(s=>[s.name,s.sha])),load(join(dir,'version-baseline.json')).database.migrations),
    '权限脚本和恢复版本的数据库基线不符')
  for(const role of ['api','web','backup'])guard(imageId(docker,project+'-'+role+':'+target.revision)===images[role],'演练镜像不符')
  return {target,images,state,expected,source:webId(docker,target,images.web)}
}

// A new CA and leaf, valid only for the temporary MySQL alias. The original server key is never mounted.
export function certificates(path){
  const ssl=(...args)=>command('/usr/bin/openssl',args)
  ssl('req','-new','-x509','-nodes','-newkey','rsa:2048','-days','2','-subj','/CN=SmartOA lab recovery CA',
    '-keyout',path('ca.key'),'-out',path('ca.pem'),'-addext','basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext','keyUsage=critical,keyCertSign,cRLSign')
  ssl('req','-new','-nodes','-newkey','rsa:2048','-subj','/CN=restore-db','-keyout',path('db.key'),'-out',path('db.csr'))
  writeFileSync(path('db.ext'),'basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:restore-db\nextendedKeyUsage=serverAuth\n',fresh)
  ssl('x509','-req','-in',path('db.csr'),'-CA',path('ca.pem'),'-CAkey',path('ca.key'),'-set_serial','2',
    '-days','2','-extfile',path('db.ext'),'-out',path('db.pem'))
  ssl('verify','-CAfile',path('ca.pem'),'-verify_hostname','restore-db','-purpose','sslserver',path('db.pem'))
  for(const k of ['ca.pem','db.pem'])chmodSync(path(k),0o644)
  for(const k of ['db.key','root.cnf']){chownSync(path(k),999,999);chmodSync(path(k),0o400)}
}

// Only the restore job receives this single-use password via an additional private Compose env file.
export async function restoreLab(o,run,path,password){
  const file=path('restore.env')
  writeFileSync(file,'CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD='+password+'\n',fresh)
  let volume
  try{
    const result=await drill(o,{apply:true,run:(args,rev)=>{
      const i=args.indexOf(restoreTemplate)
      if(i<0)return run(args,rev)
      guard(args[0]==='compose'&&args[i-1]==='-f'&&['config','run'].includes(args[i+1]),'恢复模板指令不符')
      const withSecret=[...args.slice(0,i-1),'--env-file',file,...args.slice(i-1)]
      if(args[i+1]==='run'){
        guard(volume&&!run(['volume','ls','--format','{{.Name}}']).split(/\r?\n/).includes(volume),'必须使用全新恢复卷')
        return run(withSecret,rev)
      }
      const raw=run(withSecret,rev),cfg=JSON.parse(raw)
      volume=cfg.volumes.recovery.name
      guard(cfg.services.restore.environment.CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD===password&&
        volumeName.test(volume),'恢复专用凭据或卷名未通过核对')
      return raw
    }})
    guard(result.recoveryVolume===volume&&result.school===school&&result.result==='isolated_restore_verified','恢复卷来源不符')
    return result
  }finally{unlinkSync(file)}
}

export function inspectVolume(run,volume){
  guard(volumeName.test(volume),'非演练恢复卷')
  const v=JSON.parse(run(['volume','inspect','--format','{{json .}}',volume]))
  guard(v.Name===volume&&v.Driver==='local'&&!Object.keys(v.Options??{}).length&&
    v.Labels?.['com.docker.compose.project']===project&&v.Labels?.['com.docker.compose.volume']==='recovery'&&
    !run(['ps','-aq','--filter','volume='+volume]),'恢复卷标签、驱动或占用状态不符')
}

async function waitFor(check,pause){
  for(let i=0;i<120;i++){
    if(check())return
    await pause(2000)
  }
  throw new Refusal('隔离服务未按时就绪')
}

// No live defaults. Tests supply a command recorder and never create a container.
export async function reopen({run,path,images,target,volume,verify,pause,step,labSite=site}){
  guard(target.school===school&&[1,2].includes(target.sequence)&&['backup','web','api'].every(k=>/^sha256:[a-f0-9]{64}$/.test(images[k])),
    '恢复镜像身份不符')
  inspectVolume(run,volume)
  const token=volume.slice(-24),stamp=label+'='+token,base='smartoa-recovered-'+token
  const owned=[],networks=[]
  const inspect=(kind,id)=>{
    const fmt='{{.Id}} {{index .'+(kind==='container'?'Config.':'')+'Labels "'+label+'"}}'
    guard(run([kind,'inspect','--format',fmt,id])===id+' '+token,'恢复资源身份发生变化')
  }
  function network(internal){
    const id=run(['network','create','--driver','bridge',...(internal?['--internal']:[]),'--label',stamp,base+(internal?'-db':'-web')])
    guard(hex.test(id),'无法确认新建网络')
    networks.push(id)
    inspect('network',id)
    const net=JSON.parse(run(['network','inspect','--format','{{json .}}',id]))
    guard(net.Id===id&&net.Internal===internal&&net.Driver==='bridge'&&!Object.keys(net.Containers??{}).length,'网络隔离配置不符')
    return {id,subnet:net.IPAM.Config[0].Subnet}
  }
  function create(role,net,options,cmd=[]){
    const id=run(['create','--pull','never','--label',stamp,'--name',base+'-'+role,'--network',net.id,
      '--security-opt','no-new-privileges:true',...options,images[role],...cmd])
    guard(hex.test(id),'无法确认新建容器')
    owned.push(id)
    inspect('container',id)
    run(['start',id])
    return id
  }
  async function ready(id){
    await waitFor(()=>{
      const state=run(['container','inspect','--format','{{.State.Status}} {{.State.Health.Status}}',id])
      guard(state.startsWith('running '),'隔离服务意外退出')
      return state==='running healthy'
    },pause)
  }
  try{
    step('恢复数据库')
    const dbNet=network(true)
    const host=accountHost(dbNet.subnet),user='lab_restored',account="'"+user+"'@'"+host+"'"
    const grantsFor={action:'activate',conn:{db:'campus_'+school},accounts:[account],users:[user],host}
    const db=create('backup',dbNet,['--network-alias','restore-db','--cap-drop','ALL','--read-only','--tmpfs','/tmp',
      '--tmpfs','/var/lib/mysql','--no-healthcheck','--entrypoint','/usr/sbin/mysqld',
      '--mount','type=volume,src='+volume+',dst=/recovery,volume-nocopy',...bind(path('root.cnf'),'root.cnf'),
      ...bind(path('db.key'),'db.key'),...bind(path('db.pem'),'db.pem'),...bind(path('ca.pem'),'ca.pem')],
    ['--no-defaults','--datadir=/recovery/data','--socket=/recovery/mysql.sock','--pid-file=/recovery/mysql.pid',
      '--mysqlx=OFF','--skip-log-bin','--skip-name-resolve','--secure-file-priv=NULL','--require-secure-transport=ON',
      '--ssl-ca=/run/ca.pem','--ssl-cert=/run/db.pem','--ssl-key=/run/db.key','--bind-address=0.0.0.0','--port=3306'])
    const sql=input=>run(['exec','-i',db,'mysql','--defaults-extra-file=/run/root.cnf','--protocol=socket',
      '--socket=/recovery/mysql.sock','--batch','--raw','--skip-column-names','--database=campus_'+school],undefined,input+'\n')
    await waitFor(()=>{
      guard(run(['container','inspect','--format','{{.State.Running}}',db])==='true','恢复数据库未启动')
      try{return sql('SELECT 1;')==='1'}catch{return false}
    },pause)
    guard(sql('SELECT code,@@require_secure_transport,@@partial_revokes FROM campus_school WHERE id=1;')===school+'\t1\t0',
      '恢复数据库身份或连接安全设置不符')
    step('临时最小权限')
    const password='Ax7!'+randomBytes(24).toString('hex'),bundle=scripts()
    sql(["CREATE USER "+account+" IDENTIFIED BY '"+password+"' REQUIRE SSL;",...grants(grantsFor,bundle,false)].join('\n'))
    const rows=sql('SHOW GRANTS FOR '+account+';').split(/\r?\n/)
    guard(!missingGrants(grantsFor,bundle,false,rows).length,'临时账号缺少业务表权限')
    // Remove the bootstrap credential before allowing any other service onto this network.
    sql("ALTER USER 'root'@'localhost' IDENTIFIED BY '"+secret()+"';")
    writeFileSync(path('api.env'),['CAMPUS_ENV=school','CAMPUS_SCHOOL_CODE='+school,'CAMPUS_SCHOOL_DB_HOST=restore-db',
      'CAMPUS_SCHOOL_DB_PORT=3306','CAMPUS_SCHOOL_DB_USER='+user,'CAMPUS_SCHOOL_DB_PASSWORD='+password,
      'CAMPUS_SCHOOL_DB_CA=/run/ca.pem','CAMPUS_SCHOOL_DB_TLS=VERIFY_IDENTITY','CAMPUS_LICENSE_PUBLIC_KEY_FILE=/run/license.pub',
      'CAMPUS_AI_ENABLED=0','CAMPUS_MAINTENANCE_PURGE=false',''].join('\n'),fresh)
    step('隔离 API')
    const api=create('api',dbNet,['--network-alias','smartoa-api','--init','--cap-drop','ALL','--env-file',path('api.env'),
      ...bind(path('ca.pem'),'ca.pem'),...bind(labSite+'/trust/license.pub','license.pub')])
    await ready(api)
    step('隔离 Web')
    // Only nginx has a separate port-publishing bridge. MySQL and API stay on the new internal network.
    const front=network(false)
    const web=create('web',front,['--publish','127.0.0.1:'+restorePort+':80'])
    run(['network','connect',dbNet.id,web])
    await ready(web)
    const ports=JSON.parse(run(['container','inspect','--format','{{json .HostConfig.PortBindings}}',web]))
    guard(same(ports,{'80/tcp':[{HostIp:'127.0.0.1',HostPort:String(restorePort)}]}),'恢复站点端口不符')
    for(const [networkId,ids] of [[front.id,[web]],[dbNet.id,[api,web,db]]]){
      const peers=JSON.parse(run(['network','inspect','--format','{{json .Containers}}',networkId]))
      guard(same(Object.keys(peers).sort(),ids.sort()),'演练网络出现非预期成员')
    }
    step('恢复站点业务核验')
    const result=await verify(['verify','--site',labSite,'--confirm','schooltest','--port',String(restorePort)])
    guard(result.school===school&&result.sequence===target.sequence&&result.revision===target.revision&&result.action==='verify',
      '恢复站点版本或业务核验不符')
    return result
  }finally{
    let failed=false
    for(const id of owned.reverse()){
      try{inspect('container',id);run(['stop','--time','90',id]);run(['rm',id])}catch{failed=true}
    }
    for(const id of networks.reverse()){
      try{inspect('network',id);run(['network','rm',id])}catch{failed=true}
    }
    guard(!failed,'恢复站点清理未完成，请核对本次演练标签')
  }
}

export async function labRecovery(args,step=()=>{}){
  guard(same(args,['--confirm','schooltest'])&&process.platform==='linux'&&process.arch==='x64'&&process.getuid()===0&&
    process.env.WSL_DISTRO_NAME==='SmartOA-Lab2404'&&/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease','utf8'))&&
    /^ID=ubuntu$/m.test(readFileSync('/etc/os-release','utf8'))&&
    /^VERSION_ID="24\.04"$/m.test(readFileSync('/etc/os-release','utf8')),usage)
  guard(lstatSync('/var/run/docker.sock').isSocket()&&docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'])===socket&&
    docker(['info','--format','{{.DockerRootDir}}'])==='/var/lib/docker','仅支持演练机本地 Docker 引擎')
  const o=installationOptions(['check','--plan',site+'/site.json'])
  const lock=o.path('.delivery-running')
  writeFileSync(lock,String(process.pid),fresh)
  try{
    step('演练身份和版本')
    const before=await identity(o)
    const dir=mkdtempSync(o.path('.lab-restore-'))
    const path=name=>join(dir,name)
    try{
      const password=secret()
      writeFileSync(path('root.cnf'),'[client]\nuser=root\npassword='+password+'\n',fresh)
      certificates(path)
      step('加密备份和禁网恢复')
      const evidence=await restoreLab(o,docker,path,password)
      guard(evidence.revision===before.target.revision,'演练期间版本发生变化')
      const result=await reopen({...before,run:docker,path,volume:evidence.recoveryVolume,pause:sleep,step,
        verify:args=>labJourney(args,step)})
      step('复核原版本及恢复卷')
      inspectVolume(docker,evidence.recoveryVolume)
      guard(same(await identity(o),before)&&result.digest===before.expected.digest&&result.manifest===before.expected.archive.manifest,
        '原站点或试办对照发生变化')
      return {...evidence,result:'isolated_site_verified',sequence:before.target.sequence,port:restorePort,digest:result.digest,manifest:result.manifest,
        bytes:result.bytes,temporaryServicesRemoved:true}
    }finally{
      for(const k of ['restore.env','api.env','root.cnf','ca.key','ca.pem','db.key','db.pem','db.ext','db.csr']){
        if(existsSync(path(k)))unlinkSync(path(k))
      }
      rmdirSync(dir)
    }
  }finally{unlinkSync(lock)}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  let phase='参数校验'
  if(same(process.argv.slice(2),['--help']))console.log(usage)
  else try{console.log(JSON.stringify(await labRecovery(process.argv.slice(2),s=>{phase=s})))}
  catch(e){
    const line=e.stack?.match(/lab-recovery\.mjs:\d+/)?.[0]??''
    console.error('隔离恢复演练未通过',phase,line,e instanceof Refusal?e.message:'请检查本机配置和运行状态')
    process.exitCode=1
  }
}
