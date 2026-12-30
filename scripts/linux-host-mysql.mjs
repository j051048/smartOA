#!/usr/bin/env node
// Ubuntu host, local Docker only. Do not mount bootstrap passwords in the long-running database.
import {spawnSync} from 'node:child_process'
import {randomBytes,X509Certificate,createHash} from 'node:crypto'
import {chmodSync,chownSync,existsSync,lstatSync,mkdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import {guard,read,Refusal} from './school-release.mjs'
import {accountHost} from './school-grants.mjs'
import {installationOptions,checkSettings} from './school-install.mjs'

const usage='node scripts/linux-host-mysql.mjs --plan /srv/smartoa/zx01/site.json --image sha256:<64hex> [--apply --confirm zx01]'
const fresh={flag:'wx',mode:0o600}
const random=()=>randomBytes(24).toString('hex')
const digest=value=>createHash('sha256').update(value).digest('hex')
const bind=(file,to)=>['--mount','type=bind,src='+file+',dst=/run/'+to+',readonly']
const label='cn.smartoa.mysql.install'
function command(exe,args,input){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(HOME|PATH|USERPROFILE|SystemRoot|WINDIR|TMP|TEMP|OPENSSL_CONF)$/i.test(k)))
  const r=spawnSync(exe,args,{input,windowsHide:true,env,timeout:120000,encoding:'utf8',maxBuffer:1048576})
  guard(r.status===0,exe==='docker'?'Docker 操作失败，保留现有资源，请核实主机、镜像和初始化阶段':'OpenSSL 无法创建或验证本校数据库证书')
  return r.stdout.trim()
}

function plan(args){
  let parsed
  try{parsed=parseArgs({args,tokens:true,options:{plan:{type:'string'},image:{type:'string'},apply:{type:'boolean'},confirm:{type:'string'}}})}
  catch{throw new Refusal('参数无效，使用 --help 查看用法')}
  const {values:v,tokens}=parsed
  guard(tokens.length===Object.keys(v).length&&v.plan&&/^sha256:[a-f0-9]{64}$/.test(v.image),'请指定计划和受信的本地 MySQL 镜像 ID')
  const o=installationOptions(['check','--plan',v.plan])
  const {p,base}=o
  guard(p.mode==='compose'&&p.dbPort===3306&&!/^[0-9.]+$|(?:^|\.)localhost$|^smartoa-api$/i.test(p.dbHost)&&
    /^[a-zA-Z0-9][\w.-]*$/.test(p.network)&&!/[,"]/.test(base)&&(process.platform==='win32'||!base.includes('\\')),'本机新建库要求专用网络和内网数据库 DNS 名、3306 端口及安全绑定路径')
  guard(v.apply?v.confirm===p.school:v.confirm===undefined,'变更须加 --apply 并确认当前校码')
  return {...o,image:v.image,apply:!!v.apply}
}

function jobsFor(o,jobs,password,subnet,ready=false){
  guard(/^CAMPUS_SCHOOL_NAME='[^'\r\n]+'$/m.test(jobs),'请先生成并核对已验签的学校配置')
  const fields={DB_ADMIN_USER:'oa_installer',DB_ADMIN_PASSWORD:password,DB_ACCOUNT_HOST:subnet}
  let result=jobs
  for(const [suffix,value] of Object.entries(fields)){
    const name='CAMPUS_SCHOOL_'+suffix
    const line=new RegExp('^'+name+'=([^\\r\\n]*)$','m').exec(result)
    guard(line&&(line[1]===value||(!ready&&line[1]==='')),'jobs.env 数据库凭据已存在或不匹配，拒绝接管现有数据库')
    result=result.replace(line[0],name+'='+value)
  }
  checkSettings(o,{jobs:result})
  return result
}

function credentials(o,state,ssl,own){
  const {school,dbHost}=o.p
  const path=k=>o.path('mysql',k)
  const key=path('ca.key'),ca=path('ca.pem'),server=path('server.pem'),serverKey=path('server.key')
  const csr=path('server.csr'),ext=path('server.ext')
  ssl(['req','-new','-x509','-nodes','-newkey','rsa:3072','-sha256','-days','3650','-keyout',key,'-out',ca,
    '-subj','/CN=SmartOA '+school+' DB CA','-addext','basicConstraints=critical,CA:TRUE,pathlen:0',
    '-addext','keyUsage=critical,keyCertSign,cRLSign'])
  ssl(['req','-new','-nodes','-newkey','rsa:2048','-sha256','-keyout',serverKey,'-out',csr,'-subj','/CN=SmartOA '+school+' MySQL'])
  writeFileSync(ext,'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+dbHost+'\n',fresh)
  ssl(['x509','-req','-in',csr,'-CA',ca,'-CAkey',key,'-CAcreateserial','-days','730','-sha256','-extfile',ext,'-out',server])
  chmodSync(key,0o600)
  chmodSync(serverKey,0o400)
  own(serverKey)
  chmodSync(server,0o644)
  const root='Ax7!'+random()
  writeFileSync(path('root.secret'),root,fresh)
  own(path('root.secret'))
  writeFileSync(path('root.cnf'),'[client]\nuser=root\npassword='+root+'\n',fresh)
  writeFileSync(path('operator.cnf'),'[client]\nuser=oa_installer\npassword='+state.password+'\n',fresh)
  state.ca=digest(read(ca))
  state.server=digest(read(server))
  writeFileSync(o.caFile,read(ca),{flag:'wx',mode:0o644})
  chmodSync(o.caFile,0o644)
}
function verifyFiles(o,state,ssl){
  const server=o.path('mysql','server.pem')
  guard(digest(read(o.caFile))===state.ca&&digest(read(server))===state.server&&
    new X509Certificate(read(o.caFile)).ca,'数据库证书与本机登记不一致')
  ssl(['verify','-CAfile',o.caFile,'-verify_hostname',o.p.dbHost,'-purpose','sslserver',server])
}
const lines=s=>s.trim().split(/\r?\n/)
function setupHost(o,run){
  const endpoint=run('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'])
  guard(/^unix:\/\/\/(?:var\/)?run\/docker\.sock$/.test(endpoint),'仅允许本机默认 Docker 套接字')
  const docker=(args,input)=>run('docker',['--host',endpoint,...args],input)
  const format='{{.Os}}/{{.Architecture}} {{.Id}} {{range .Config.Env}}{{if eq . "MYSQL_MAJOR=8.4"}}8.4{{end}}{{end}}'
  guard(docker(['image','inspect','--format',format,o.image])==='linux/amd64 '+o.image+' 8.4','镜像须为本地受信的 Linux amd64 官方 MySQL 8.4')
  return docker
}
function loadState(o,record){
  if(!existsSync(record))return null
  const s=JSON.parse(read(record,8192))
  guard(s.image===o.image&&s.school===o.p.school&&s.network===o.p.network&&s.host===o.p.dbHost&&
    /^[a-f0-9]{48}$/.test(s.token)&&/^Ax7![a-f0-9]{48}$/.test(s.password),'数据库登记与计划或镜像不一致')
  return s
}
function save(o,record,state){
  const temp=o.path('mysql','state-'+random()+'.tmp')
  writeFileSync(temp,JSON.stringify(state)+'\n',{...fresh,flush:true})
  renameSync(temp,record)
}
function inventory(o,docker,state,initial){
  const {school,network}=o.p
  const name='smartoa-'+school+'-mysql',volume=name+'-data'
  const containers=lines(docker(['container','ls','-a','--format','{{.Names}}']))
  guard(!containers.includes(name+'-init'),'存在中断的建库任务，请现场核实现有进程')
  const hasDb=containers.includes(name)
  const hasNet=lines(docker(['network','ls','--format','{{.Name}}'])).includes(network)
  const hasVolume=lines(docker(['volume','ls','--format','{{.Name}}'])).includes(volume)
  if(initial)guard(!hasDb&&!hasNet&&!hasVolume&&!existsSync(o.caFile)&&!existsSync(o.path('mysql'))&&!existsSync(o.root),
    '发现同名数据库资源、证书或已有安装目录。拒绝接管，请先核对现有部署')
  if(state?.ready)guard(hasDb&&hasNet&&hasVolume,'已登记资源缺失，须按灾备流程恢复')
  if(state?.subnet)guard(hasNet&&hasVolume,'已准备的数据库卷或网络丢失')
  const marker='{{index .Labels "'+label+'"}}'
  const subnet=()=>{
    const [token,driver,internal,cidr]=docker(['network','inspect','--format',
      marker+' {{.Driver}} {{.Internal}} {{(index .IPAM.Config 0).Subnet}}',network]).split(' ')
    guard(token===state.token&&driver==='bridge'&&internal==='true'&&/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(cidr),
      '仅使用本校新建的内部数据库网络')
    const source=accountHost(cidr)
    guard(!state.subnet||state.subnet===source,'已登记网络的来源网段发生变化')
    return source
  }
  function verifyVolume(){
    guard(docker(['volume','inspect','--format',marker+' {{.Driver}} {{if .Options}}1{{else}}0{{end}}',volume])===state.token+' local 0',
      '卷不属于本校，拒绝挂载')
  }
  function verifyServer(){
    const fmt='{{index .Config.Labels "'+label+'"}} {{.Image}} {{.State.Running}} {{.HostConfig.NetworkMode}} '+
      '{{if .HostConfig.PortBindings}}1{{else}}0{{end}} {{range .Mounts}}{{if eq .Destination "/var/lib/mysql"}}{{.Name}}{{end}}{{end}}'
    guard(docker(['container','inspect','--format',fmt,name])===
      [state.token,o.image,'true',network,'0',volume].join(' '),'数据库容器身份、网络、卷或状态不符')
  }
  if(hasNet)subnet()
  if(hasVolume)verifyVolume()
  if(hasDb)verifyServer()
  return {name,volume,hasDb,hasNet,hasVolume,subnet,verifyVolume,verifyServer}
}

async function awaitReply(query,check,message,pause){
  for(let i=0;i<45;i++){
    let reply
    try{reply=query()}catch{/* First start may take time. Never log process output or SQL. */}
    if(reply&&check(reply))return
    if(i<44)await pause(2000)
  }
  throw new Refusal(message)
}

async function provision(o,docker,state,res,pause){
  const {school,network,dbHost}=o.p
  const db='campus_'+school
  const file=k=>o.path('mysql',k)
  const labelArgs=['--label',label+'='+state.token]
  const args=['run','--pull','never']
  const volume=['--mount','type=volume,src='+res.volume+',dst=/var/lib/mysql,volume-nocopy']
  const server=[...volume,...bind(o.caFile,'ca.pem'),...bind(file('server.pem'),'server.pem'),...bind(file('server.key'),'server.key')]
  const tls=['--require-secure-transport=ON','--ssl-ca=/run/ca.pem','--ssl-cert=/run/server.pem','--ssl-key=/run/server.key',
    '--skip-name-resolve','--character-set-server=utf8mb4','--collation-server=utf8mb4_0900_ai_ci']
  if(!res.hasDb){
    // Run the official entrypoint isolated, then discard this temporary container and its root-only mounts.
    const cid=docker([...args,'--name',res.name+'-init','--network','none','--rm','-d',...labelArgs,...server,
      ...bind(file('root.secret'),'root.secret'),...bind(file('root.cnf'),'root.cnf'),
      '-e','MYSQL_ROOT_PASSWORD_FILE=/run/root.secret','-e','MYSQL_ROOT_HOST=localhost','-e','MYSQL_DATABASE='+db,o.image,...tls])
    guard(/^[a-f0-9]{64}$/.test(cid),'数据库首次启动未返回容器标识')
    const sql=input=>docker(['exec','-i','--user','0',cid,'mysql','--defaults-extra-file=/run/root.cnf',
      '--protocol=socket','--batch','--skip-column-names','--database='+db],input+'\n')
    try{
      await awaitReply(()=>sql('SELECT @@version,@@skip_networking;'),s=>/^8\.4\.[^\t]+\t0$/.test(s),'MySQL 8.4 初始化未就绪',pause)
      guard(sql('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();')==='0','仅允许初始化本校空库')
      const installer="'oa_installer'@'"+state.subnet+"'"
      const scope=String.fromCharCode(96)+db.replaceAll('_','\\_')+String.fromCharCode(96)+'.*'
      sql("CREATE USER IF NOT EXISTS "+installer+" IDENTIFIED BY '"+state.password+"' REQUIRE SSL;\n"+
        'GRANT CREATE USER ON *.* TO '+installer+';\nGRANT SELECT ON mysql.* TO '+installer+';\n'+
        'GRANT CREATE,SELECT,INSERT,UPDATE,DELETE,REFERENCES,CREATE VIEW,DROP,SHOW VIEW,INDEX,ALTER ON '+scope+
        ' TO '+installer+' WITH GRANT OPTION;')
    }finally{
      docker(['stop','--time','60',cid])
    }
    docker([...args,'--name',res.name,'--network',network,'--network-alias',dbHost,'--restart','unless-stopped','-d',
      ...labelArgs,...server,o.image,...tls])
    res.verifyServer()
  }
  // Probe via a new private-network client. Never allow a socket or a non-verified TLS fallback.
  const probe=[...args,'--rm','--network',network,'--entrypoint','mysql',...bind(o.caFile,'ca.pem'),
    ...bind(file('operator.cnf'),'operator.cnf'),o.image,'--defaults-extra-file=/run/operator.cnf',
    '--ssl-mode=VERIFY_IDENTITY','--ssl-ca=/run/ca.pem','--protocol=tcp','--host='+dbHost,'--connect-timeout=3',
    '--database='+db,'--batch','--skip-column-names','--execute=SELECT DATABASE(),@@require_secure_transport,COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();']
  await awaitReply(()=>docker(probe),s=>s===db+'\t1\t0','数据库身份、TLS、专网授权或空库检测失败，未发布到 jobs.env',pause)
}

async function perform(o,{run=command,pause=wait,own=f=>chownSync(f,999,999)}={}){
  const {school,network,dbHost}=o.p
  const record=o.path('mysql','state.json')
  const jobs=o.path('config','jobs.env')
  const original=read(jobs,65536).toString()
  const state=loadState(o,record)
  const s=state??{school,image:o.image,network,host:dbHost,token:random(),password:'Ax7!'+random()}
  // Validate all settings before writing, including the non-database jobs and backup fields.
  jobsFor(o,original,s.password,s.subnet??'172.31.0.0/255.255.0.0',s.ready)
  guard(lstatSync(o.path('trust')).isDirectory(),'请先准备独立信任目录')
  const ssl=a=>run('openssl',a)
  ssl(['version'])
  const docker=setupHost(o,run)
  const res=inventory(o,docker,s,!state)
  if(state)verifyFiles(o,s,ssl)
  if(s.ready)return {school,result:'already_ready'}
  guard(!existsSync(o.root),'检测到已有部署，禁止再次初始化')
  if(!o.apply)return {school,result:'plan_only'}
  if(!state){
    mkdirSync(o.path('mysql'),{mode:0o700})
    credentials(o,s,ssl,own)
    verifyFiles(o,s,ssl)
    save(o,record,s)
  }
  const owner=['--label',label+'='+s.token]
  if(!res.hasNet)docker(['network','create','--internal','--driver','bridge',...owner,network])
  s.subnet=res.subnet()
  if(!res.hasVolume)docker(['volume','create','--driver','local',...owner,res.volume])
  res.verifyVolume()
  save(o,record,s)
  const next=jobsFor(o,original,s.password,s.subnet)
  await provision(o,docker,s,res,pause)
  guard(read(jobs,65536).toString()===original,'任务配置在运行中被更改，请核对后重新执行')
  const temp=o.path('config','.jobs-'+random())
  writeFileSync(temp,next,{...fresh,flush:true})
  renameSync(temp,jobs)
  s.ready=true
  save(o,record,s)
  return {school,result:'ready'}
}

export async function mysql(argv,deps={}){
  try{
    const o=plan(argv)
    guard(deps.run||(process.platform==='linux'&&process.arch==='x64'&&(!o.apply||process.getuid()===0)),
      '自动建库需要 Linux x86-64 本机执行，写入需要 root')
    const lock=o.path('.school-db-init')
    if(!o.apply)return await perform(o,deps)
    guard(!existsSync(lock),'建库锁已存在，先核对中断状态')
    writeFileSync(lock,String(process.pid),fresh)
    try{return await perform(o,deps)}finally{unlinkSync(lock)}
  }catch(e){
    if(e instanceof Refusal)throw e
    throw new Refusal('数据库准备未完成，检查私有文件权限、配置、磁盘和本校资源，勿清空已有数据')
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await mysql(args)))}
  catch(e){console.error(e.message);process.exitCode=2}
}
