#!/usr/bin/env node
// Read-only pre-install inspection. Never return command output, addresses or filesystem paths.
import {execFile} from 'node:child_process'
import {X509Certificate} from 'node:crypto'
import {accessSync,constants,lstatSync,readdirSync,readFileSync,statfsSync} from 'node:fs'
import {isIP} from 'node:net'
import {availableParallelism,freemem,totalmem} from 'node:os'
import {dirname,isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs,promisify} from 'node:util'
import {external,guard,read} from './school-release.mjs'

const execute=promisify(execFile)
const validPort=v=>['number','string'].includes(typeof v)&&/^[1-9]\d{0,4}$/.test(v)&&Number(v)<=65535
const validNetwork=v=>typeof v==='string'&&/^[\w][\w.-]{0,127}$/.test(v)&&!['bridge','host','default','none'].includes(v)
function validHost(v){
  if(typeof v!=='string'||v.length>253||/[\s%]/.test(v))return false
  if(isIP(v)===4)return !/^(?:127\.|0\.0\.0\.0$)/.test(v)
  if(isIP(v)===6)return !/^\[::(?:1)?\]$/.test(new URL('http://['+v+']').hostname)
  return !/^(?:[\d.]+|(?:.*\.)?localhost)$/i.test(v)&&v.split('.').every(s=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(s))
}

async function command(file,args,endpoint){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|PATHEXT|TEMP|TMP|APPDATA|PROGRAMFILES|XDG_RUNTIME_DIR|DOCKER_CONFIG)$/i.test(key)))
  // Pin subsequent queries to the inspected local socket even if the current context changes.
  if(endpoint)env.DOCKER_HOST=endpoint
  const {stdout}=await execute(file,args,{encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024,env,windowsHide:true})
  return stdout.trim()
}

function localPath(path){
  guard(typeof path==='string'&&isAbsolute(path)&&!/^[/\\]{2}|[\x00-\x1f]/.test(path))
  return external(path)
}
function installationTarget(root){
  const path=localPath(root)
  const exists=lstatSync(path,{throwIfNoEntry:false})
  const parent=exists?path:dirname(path)
  guard(lstatSync(parent).isDirectory()&&(!exists||!readdirSync(path).length))
  accessSync(parent,constants.W_OK|constants.X_OK)
  return parent
}
function diskMiB(path){
  const fs=statfsSync(path,{bigint:true})
  return Number(fs.bavail*fs.bsize/1048576n)
}
function caDays(pem){
  const re=/-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----/g
  const blocks=pem.match(re)
  guard(blocks&& !pem.replace(re,'').trim())
  const now=Date.now()
  return Math.min(...blocks.map(block=>{
    const cert=new X509Certificate(block)
    const until=Date.parse(cert.validTo)
    guard(cert.ca&&Date.parse(cert.validFrom)<=now&&now<until)
    return Math.floor((until-now)/86400000)
  }))
}

const local={
  platform:process.platform,arch:process.arch,node:process.versions.node,
  resources:()=>({cpus:availableParallelism(),total:totalmem(),free:freemem()}),
  target:installationTarget,diskMiB,ca:path=>read(localPath(path)).toString('utf8'),
  run:command,readTable:path=>readFileSync(path,'utf8')
}
async function occupied(port,host){
  if(host.platform==='win32'){
    const table=await host.run(join(process.env.SystemRoot||'C:\\Windows','System32','netstat.exe'),['-ano','-p','tcp'])
    const rows=table.split(/\r?\n/).map(l=>l.trim().split(/\s+/)).filter(row=>row[0]==='TCP')
    guard(rows.length&&rows.every(row=>row.length>=5))
    return rows.some(([,addr,peer])=>['127.0.0.1:'+port,'0.0.0.0:'+port].includes(addr)&&peer.endsWith(':0'))
  }
  guard(host.platform==='linux')
  for(const path of ['/proc/net/tcp','/proc/net/tcp6']){
    let table
    try{table=host.readTable(path)}catch(e){if(path.endsWith('6')&&e.code==='ENOENT')continue;throw e}
    const [header,...rows]=table.trim().split('\n')
    guard(header.includes('local_address'))
    for(const row of rows){
      const [,addr,,state]=row.trim().split(/\s+/)
      guard(state&&/^[0-9A-F]+:[0-9A-F]{4}$/i.test(addr))
      if(state!=='0A'||parseInt(addr.split(':')[1],16)!==port)continue
      if(/^(?:00000000|0100007F):/i.test(addr))return true
      if(/^0{32}:/.test(addr))return 'dual-stack'
    }
  }
  return false
}

async function dockerChecks(host,network,add){
  let endpoint
  try{
    endpoint=await host.run('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'])
    guard(/^(?:unix:\/\/\/[^/\s]\S*|npipe:\/\/\/\/\.\/pipe\/[\w.-]+)$/.test(endpoint))
    add('docker-context','pass','Docker 上下文','已核对本机套接字。')
  }catch{
    add('docker-context','fail','Docker 上下文','未找到可信本机上下文，已跳过引擎查询。','请在目标主机安装 Docker 并选用本机上下文。')
    if(validNetwork(network))add('network','warn','数据库网络','网络名称格式通过，尚未在本机引擎核实。')
    return
  }
  const run=args=>host.run('docker',args,endpoint)
  try{
    guard(await run(['version','--format','{{.Server.Os}}/{{.Server.Arch}}'])==='linux/amd64')
    add('docker','pass','镜像运行平台','引擎可读取并支持 Linux x86-64。')
  }catch{
    add('docker','fail','镜像运行平台','无法确认引擎为 Linux x86-64。','检查引擎、执行账号权限及容器架构。')
  }
  try{
    const version=await run(['compose','version','--short'])
    guard(Number(/^v?(\d+)\.\d+/.exec(version)?.[1])>=2)
    add('compose','pass','Docker Compose','已检测到 Compose 插件 2 或以上。')
  }catch{
    add('compose','fail','Docker Compose','未检测到兼容插件。','安装 Docker Compose v2 或兼容版本。')
  }
  if(!validNetwork(network))return
  try{
    guard(await run(['network','inspect','--format','{{.Name}}',network])===network)
    add('network','pass','数据库网络','已找到同名网络，仍需人工确认仅供本校使用。')
  }catch{
    add('network','fail','数据库网络','未能读取同名网络。','请核对本校已创建的专用数据库网络名称及读取权限。')
  }
}

export async function inspectHost({mode='compose',root,network,port=18080,dbHost,dbPort=3306,caFile}={},host=local){
  const checks=[],summary={pass:0,warn:0,fail:0}
  function add(id,status,label,detail,fix){
    summary[status]++
    checks.push({id,status,label,detail,...(fix?{fix}:{})})
  }
  const coolify=mode==='coolify'
  if(!coolify&&mode!=='compose'){
    add('mode','fail','部署方式','无法识别部署方式。','请使用 compose 或 coolify。')
    return {mode:'unknown',ok:false,summary,checks}
  }
  if(host.platform==='linux'&&host.arch==='x64')add('os','pass','主机系统','Linux x86-64。')
  else add('os','warn','主机系统',host.platform==='win32'?'Windows 仅用于预检或 Linux 容器演练。':'尚未确认标准部署系统。','请在实际 Linux x86-64 交付主机再次检测。')
  const major=Number(host.node.split('.')[0])
  add('node',major>=22?'pass':'fail','Node.js','当前主版本 '+major+'，交付工具建议使用 Node.js 22 或 24。')
  try{
    const {cpus,total,free}=host.resources()
    add('resources','pass','资源采集','可用逻辑核数 '+cpus+'，内存共 '+Math.round(total/1048576)+' MiB，空闲 '+Math.round(free/1048576)+' MiB。请复核容器限额。')
  }catch{add('resources','warn','资源采集','未能读取处理器与内存，请手动核对。')}
  if(!root)add('root','warn','安装目录',coolify?'请核对目标服务器的持久卷、磁盘和备份位置。':'未指定新装目录，无法估算磁盘余量。')
  else{
    let path
    try{
      path=host.target(root)
      add('root','pass','安装目录','新装目录或其父目录权限初检通过，未写入文件。')
    }catch{add('root','fail','安装目录','新装目录不安全、非空或无访问权限。','使用工程外独立的绝对路径，父目录须已存在且可写。已有安装请走升级流程。')}
    if(path){
      try{
        const mib=host.diskMiB(path)
        add('disk',mib===0?'fail':mib<2048?'warn':'pass','安装盘余量','当前可用 '+mib+' MiB。请另核算镜像、档案和备份空间。',
          mib<2048?'低于监控默认水位 2048 MiB，建议扩容。':undefined)
      }catch{add('disk','warn','安装盘余量','无法读取安装盘余量，请人工检查。')}
    }
  }
  if(coolify){
    add('proxy','warn','Coolify 入口','未探测面板或宿主机端口。请在目标服务器核对 Web 内部端口 80、域名和 HTTPS。')
    add('destination','warn','Coolify 部署目标','请在面板核对独立部署目标、私网别名、持久卷和一次性迁移任务。')
  }else if(!validPort(port))add('port','fail','Web 端口','请输入 1 至 65535 的十进制整数。')
  else{
    try{
      const busy=await occupied(Number(port),host)
      if(busy==='dual-stack')add('port','warn','Web 端口','发现同号 IPv6 通配监听，请人工确认双栈冲突。')
      else if(busy)add('port','fail','Web 端口','本机回环或全部 IPv4 地址已有同号监听。','核对监听地址并选择空闲端口。')
      else add('port','pass','Web 端口','回环和全部 IPv4 地址未见同号监听，未绑定或保留端口。')
    }catch{add('port','warn','Web 端口','无法读取本机监听表，请人工确认回环端口可用。')}
  }
  if(!network)add('network','warn','数据库网络','请指定本校独立数据库网络并在目标服务器核实。')
  else if(!validNetwork(network))add('network','fail','数据库网络','名称无效或使用了共享默认网络。')
  if(!validPort(dbPort)||dbHost&&!validHost(dbHost))add('db','fail','数据库参数','数据库地址或端口格式无效。','请使用容器可达的主机名或 IP 与独立端口，不含协议、凭据或路径。')
  else if(!dbHost)add('db','warn','数据库参数','尚未指定数据库主机。')
  else add('db','pass','数据库参数','地址和端口格式通过，未连接数据库。')
  if(!caFile)add('ca','warn','数据库 CA','尚未指定校内 CA。正式安装前请提供可信 CA 并核验服务器身份。')
  else{
    try{
      const days=caDays(host.ca(caFile))
      add('ca',days<30?'warn':'pass','数据库 CA','CA 文件格式、用途及有效期通过，最短剩余 '+days+' 天。',days<30?'请及时安排更新。':undefined)
    }catch{add('ca','fail','数据库 CA','CA 文件不可用。','请使用工程外独立的有效 PEM CA 证书文件，不得含私钥、硬链接或软链接。')}
  }
  await dockerChecks(host,network,add)
  return {mode,ok:summary.fail===0,summary,checks}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const usage='node scripts/school-host-check.mjs [--mode compose|coolify] [--root DIR] [--network NAME] [--port N] [--db-host HOST] [--db-port N] [--ca-file PEM] [--json]'
  try{
    const options=Object.fromEntries(['mode','root','network','port','db-host','db-port','ca-file'].map(k=>[k,{type:'string'}]))
    const {values:v}=parseArgs({options:{...options,json:{type:'boolean'},help:{type:'boolean'}}})
    if(v.help)console.log(usage)
    else{
      const result=await inspectHost({...v,dbHost:v['db-host'],dbPort:v['db-port'],caFile:v['ca-file']})
      if(v.json)console.log(JSON.stringify(result))
      else{
        for(const c of result.checks)console.log('['+({pass:'通过',warn:'待核',fail:'阻断'})[c.status]+'] '+c.label+'　'+c.detail+(c.fix||''))
        console.log('离线预检完成，未验证网络、数据库握手或服务启动。')
      }
      if(!result.ok)process.exitCode=1
    }
  }catch{
    if(process.argv.includes('--json'))console.log(JSON.stringify({ok:false,error:'invalid_arguments_or_check_failed'}))
    else console.error('检查未完成，请核对参数。\n'+usage)
    process.exitCode=2
  }
}
