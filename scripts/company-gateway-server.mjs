#!/usr/bin/env node
// Dedicated company inference listener. No issuer private key, management routes or browser sessions.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createPublicKey,createHash} from 'node:crypto'
import {lstatSync,realpathSync,readFileSync} from 'node:fs'
import {isAbsolute,join,resolve,dirname,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {parseArgs} from 'node:util'
import {createGateway} from './company-gateway.mjs'
import {providerEndpoint,strictJson} from './company-inference.mjs'

const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const usage='node scripts/company-gateway-server.mjs --data /srv/smartoa-company/data --public /secure/issuer.pub --config /secure/gateway.json --origin https://gateway.example.edu [--port 17810]'
const limit=16384
function ensure(ok,message,status=400){
  if(!ok)throw Object.assign(new Error(message),{status})
}
const errors=new Map([[400,'INVALID_REQUEST'],[401,'UNAUTHORIZED'],[403,'FORBIDDEN'],[404,'NOT_FOUND'],
  [405,'METHOD_NOT_ALLOWED'],[408,'TIMEOUT'],[409,'CONFLICT'],[413,'TOO_LARGE'],[415,'INVALID_CONTENT'],
  [429,'BUSY'],[502,'UPSTREAM_FAILED'],[503,'UNAVAILABLE'],[504,'TIMEOUT']])
function send(res,status,data){
  if(res.destroyed||res.writableEnded)return
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...(status===200?{}:{Connection:'close'})})
  res.end(JSON.stringify(data))
}
function originHost(origin){
  const url=new URL(origin)
  ensure(url.protocol==='https:'&&url.origin===origin&&url.hostname.includes('.')&&!url.username&&!url.password&&url.port!=='0',
    '请使用独立 HTTPS 根域名')
  return url.host
}
function decode(bytes){
  try{return strictJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{throw Object.assign(new Error('JSON 格式错误'),{status:400})}
}
async function payload(req){
  const h=req.headers
  ensure((h['content-type']??'').split(';')[0].trim().toLowerCase()==='application/json'&&
    (h['content-encoding']??'identity').toLowerCase()==='identity','只支持 JSON',415)
  ensure(Number(h['content-length']??0)<=limit,'请求过大',413)
  const chunks=[]
  let bytes=0
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    bytes+=chunk.length
    ensure(bytes<=limit,'请求过大',413)
    chunks.push(chunk)
  }
  const data=decode(Buffer.concat(chunks))
  ensure(data&&typeof data==='object'&&!Array.isArray(data),'请求格式错误')
  return data
}

// Native deployments trust only a loopback proxy. The container entry point
// additionally accepts a named proxy on its private Docker network.
export function gatewayHandler(app,{origin,ready=()=>true,trustPeer}={}){
  const host=origin===undefined?null:originHost(origin)
  async function handle(req,res){
    const h=req.headers
    ensure(host?req.headersDistinct.host?.length===1&&h.host===host&&
      req.headersDistinct['x-forwarded-proto']?.length===1&&h['x-forwarded-proto']==='https'&&
      (req.socket.remoteAddress==='127.0.0.1'||await trustPeer?.(req.socket.remoteAddress)):
      req.socket.encrypted===true&&h['x-forwarded-proto']===undefined,'代理不可用',403)
    ensure(!Object.keys(h).some(name=>name.startsWith('sec-fetch-')||['origin','referer','cookie'].includes(name)),
      '不允许浏览器调用',403)
    ensure(ready(),'网关维护中',503)
    if(req.url==='/gateway/v1/health'&&req.method==='GET'){
      ensure(!h['transfer-encoding']&&Number(h['content-length']??0)===0,'状态查询不接受正文')
      return send(res,200,{status:'ok',mode:'gateway'})
    }
    ensure(req.url==='/gateway/v1/advice','未找到路径',404)
    ensure(req.method==='POST','仅支持 POST',405)
    const auth=h.authorization??''
    ensure(req.headersDistinct.authorization?.length===1&&/^Bearer sk_oa_[A-Za-z0-9_-]{43}$/.test(auth),'校方身份未确认',401)
    let data
    const timeout=setTimeout(()=>{send(res,408,{error:'TIMEOUT'});req.destroy()},12000)
    try{data=await payload(req)}finally{clearTimeout(timeout)}
    ensure(!req.aborted&&req.complete&&!res.writableEnded,'读取已取消',408)
    const trace={}
    const result=await app.advise(auth.slice(7),data,trace)
    if(!res.destroyed&&!res.writableEnded)res.setHeader('X-SmartOA-Result',trace.replayed?'replayed':'fresh')
    send(res,200,result)
  }
  return (req,res)=>{
    handle(req,res).catch(e=>{
      const status=errors.has(e?.status)?e.status:503
      if(res.headersSent)res.destroy()
      else send(res,status,{error:errors.get(status)})
    })
  }
}

export function restricted(file,max){
  ensure(isAbsolute(file)&&!file.split(/[\\/]/).includes('..'),'请使用仓库外的绝对路径')
  const path=resolve(file),rel=relative(root,path)
  ensure(isAbsolute(rel)||rel.startsWith('..'+sep),'数据、配置和公钥需独立存放')
  for(let p=path;p!==dirname(p);p=dirname(p))ensure(!lstatSync(p).isSymbolicLink(),'拒绝链接路径')
  const s=lstatSync(path)
  ensure((max?s.isFile()&&s.size>0&&s.nlink===1&&s.size<=max:s.isDirectory())&&
    (process.platform==='win32'||!(s.mode&0o077)),'文件或权限错误')
  return path
}
function configuration(file){
  const options=decode(readFileSync(restricted(file,65536)))
  const routes=options?.routes
  ensure(routes&&typeof routes==='object'&&!Array.isArray(routes)&&
    Object.keys(options).every(k=>['routes','timeoutMs'].includes(k))&&Object.keys(routes).length>=1&&Object.keys(routes).length<=32,
    '请核对路由配置')
  const timeoutMs=options.timeoutMs===undefined?30000:options.timeoutMs
  ensure(Number.isInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=120000,'请核对超时配置')
  for(const [name,route] of Object.entries(routes)){
    ensure(/^[a-z][a-z0-9_-]{0,31}$/.test(name)&&route&&Object.keys(route).sort().join(' ')==='baseUrl key model',
      '请核对路由名称和上游配置')
    providerEndpoint(route)
  }
  return {routes,timeoutMs}
}
export async function startGateway(argv,{trustPeer}={}){
  ensure(trustPeer===undefined||typeof trustPeer==='function','代理配置不正确')
  const flags=['data','public','config','origin','port']
  const {tokens,values:v}=parseArgs({args:argv,options:Object.fromEntries(flags.map(k=>[k,{type:'string'}])),tokens:true})
  ensure(new Set(tokens.map(t=>t.name)).size===tokens.length&&flags.slice(0,4).every(k=>v[k]),'参数缺失或重复')
  const port=Number(v.port??'17810')
  ensure(Number.isInteger(port)&&port>=1024&&port<=65535&&String(port)===(v.port??'17810'),'端口无效')
  originHost(v.origin)
  const path=restricted(join(restricted(v.data),'operations.sqlite'),Number.MAX_SAFE_INTEGER)
  const text=readFileSync(restricted(v.public,4096),'utf8').trim()
  ensure(/^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----$/.test(text),'仅接受独立公钥')
  const publicKey=createPublicKey(text)
  ensure(publicKey.asymmetricKeyType==='ed25519','公钥类型不符')
  const issuer=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')
  const gateway=configuration(v.config)
  const db=new DatabaseSync(path)
  let server,timer,healthy=false
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{
      const result=fn()
      ensure(!result?.then,'禁止异步数据库事务')
      db.exec('COMMIT')
      return result
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;')
    ensure(db.prepare('PRAGMA user_version').get().user_version===7&&
      db.prepare('SELECT issuer FROM company_identity WHERE id=1 AND version=1').get()?.issuer===issuer,
      '请核对公司库版本及签发公钥')
    const app=createGateway({db,publicKey,ensure,transaction,gateway})
    const pulse=()=>{healthy=false;app.sweep();app.heartbeat();healthy=true}
    server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},
      gatewayHandler(app,{origin:v.origin,ready:()=>healthy,trustPeer}))
    server.listen(port,trustPeer?'0.0.0.0':'127.0.0.1')
    await once(server,'listening')
    pulse()
    timer=setInterval(()=>{
      try{pulse()}catch{console.error('网关台账异常，已暂停受理新请求')}
    },30000)
    timer.unref()
    server.once('close',()=>{clearInterval(timer);db.close()})
    return server
  }catch(e){if(server?.listening)server.close();db.close();throw e}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{
    process.umask(0o077)
    const server=await startGateway(args)
    console.log('公司 AI 网关仅监听本机端口 '+server.address().port)
    for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>server.close())
  }catch{
    console.error('网关启动失败，请核对受限路径、配置、路由、公司库版本和公钥')
    process.exitCode=1
  }
}
