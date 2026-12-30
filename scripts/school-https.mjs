// Single-domain Web origin and HTTPS gateway. Only /api/v1/ goes to the loopback school API.
import {createServer} from 'node:https'
import {request} from 'node:http'
import {X509Certificate} from 'node:crypto'
import {isIP} from 'node:net'
import {once} from 'node:events'
import {extname,isAbsolute,join,relative,resolve} from 'node:path'
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

const loopback='127.0.0.1'
const maxBody=6*1024*1024
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
  '.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.webmanifest':'application/manifest+json'}
const validPort=n=>Number.isInteger(n)&&n>=1&&n<=65535
function files(root){
  // Load only published app paths. Never expose the directory, maps, certificates, service logs or arbitrary JSON.
  assert.ok(isAbsolute(root)&&!lstatSync(root).isSymbolicLink(),'Use an absolute path to the built Web directory')
  const assets=new Map()
  function walk(folder,prefix){
    for(const name of readdirSync(folder)){
      const path=join(folder,name),entry=lstatSync(path)
      if(name.startsWith('.')||entry.isSymbolicLink())continue
      if(entry.isDirectory()&&(prefix!=='/'||name==='assets'||name==='icons'))walk(path,prefix+name+'/')
      const type=types[extname(name)]
      if(!entry.isFile()||!type)continue
      if(prefix==='/' && !['index.html','manifest.webmanifest','sw.js','campus.svg','desk-campus.svg','emblem.svg','favicon.ico'].includes(name))continue
      assets.set(prefix+name,{type,data:readFileSync(path)})
    }
  }
  walk(root,'/')
  const page=assets.get('/index.html')?.data.toString('utf8')??''
  assert.match(page,/<script[^>]+src="\/assets\//,'Missing compiled Web index')
  for(const [,asset] of page.matchAll(/(?:href|src)="(\/[^"]+)"/g))assert.ok(assets.has(asset),'Incomplete Web release')
  return assets
}
function end(res,status){
  if(res.headersSent)return res.destroy()
  res.writeHead(status);res.end()
}
async function proxy(req,res,port){
  if(!['GET','POST','PUT','DELETE','HEAD','PATCH'].includes(req.method))return end(res,405)
  const headers={host:loopback+':'+port}
  for(const h of ['authorization','accept','content-type'])if(req.headers[h])headers[h]=req.headers[h]
  if(+req.headers['content-length']>maxBody)return end(res,413)
  // Bound both fixed-length and chunked bodies before sending any write upstream.
  let bytes=0
  const parts=[]
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    bytes+=chunk.length
    if(bytes>maxBody){req.resume();return end(res,413)}
    parts.push(chunk)
  }
  if(bytes||req.method==='POST'||req.method==='PUT')headers['content-length']=String(bytes)
  const upstream=request({host:loopback,port,path:req.url,method:req.method,headers},reply=>{
    for(const h of ['content-type','content-length','content-disposition','content-security-policy','www-authenticate','retry-after']){
      if(reply.headers[h])res.setHeader(h,reply.headers[h])
    }
    res.writeHead(reply.statusCode)
    reply.on('error',()=>res.destroy())
    reply.pipe(res)
  })
  upstream.setTimeout(125000,()=>upstream.destroy())
  upstream.on('error',()=>end(res,502))
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy()})
  upstream.end(Buffer.concat(parts,bytes))
}
export async function startGateway({host,bind=loopback,port=443,apiPort=8080,cert,key,web}){
  assert.ok(validPort(port)&&validPort(apiPort)&&apiPort!==port&&isIP(bind)===4,'Invalid listener or API port')
  assert.ok(host&&/^[a-z0-9.-]+$/.test(host),'Specify the school DNS name without a scheme or port')
  const identity=new X509Certificate(cert)
  assert.ok(Date.parse(identity.validFrom)<=Date.now()&&Date.parse(identity.validTo)>Date.now(),'Expired or inactive certificate')
  assert.ok(isIP(host)?identity.checkIP(host):identity.checkHost(host),'The certificate does not cover this host')
  const status=await fetch('http://127.0.0.1:'+apiPort+'/api/v1/status',{signal:AbortSignal.timeout(6000),redirect:'error'})
  const info=await status.json()
  assert.ok(status.ok&&info.status==='ok'&&info.service==='campus-office'&&info.mode==='school','Expected a ready school API')
  const assets=files(web)
  const authority=host+(port===443?'':':'+port)
  let pending=0
  const server=createServer({key,cert,minVersion:'TLSv1.2',requestTimeout:45000,headersTimeout:15000},(req,res)=>{
    res.setHeader('Strict-Transport-Security','max-age=31536000')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob:")
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    if(req.headers.host?.toLowerCase()!==authority||req.headers.origin&&req.headers.origin!=='https://'+authority)return end(res,403)
    const route=req.url.split('?')[0]
    if(!route.startsWith('/')||route.includes('\\')||route.includes('//')||route.split('/').some(s=>s==='..'||s==='.'))return end(res,400)
    if(route.startsWith('/api/v1/')){
      if(!/^\/api\/v1\/[a-z0-9_/-]+$/i.test(route))return end(res,400)
      // Cap buffered bodies across concurrent writes. Never replay a failed approval or upload.
      if(pending>=32)return end(res,503)
      pending++
      return proxy(req,res,apiPort).catch(()=>end(res,400)).finally(()=>{pending--})
    }
    if(!['GET','HEAD'].includes(req.method))return end(res,405)
    const file=assets.get(route==='/'?'/index.html':route)
    if(!file)return end(res,404)
    res.setHeader('Content-Type',file.type)
    res.end(file.data)
  })
  server.maxConnections=256
  server.listen(port,bind)
  await once(server,'listening')
  return server
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const e=process.env
    const web=e.CAMPUS_HTTPS_WEB
    const readSecret=name=>{
      const file=e[name]
      assert.ok(file&&isAbsolute(file)&&lstatSync(file).isFile(),'Expected an external regular PEM file')
      const rel=relative(realpathSync(web),realpathSync(file))
      assert.ok(rel.startsWith('..')||isAbsolute(rel),'Keep TLS material outside Web files')
      return readFileSync(file)
    }
    const server=await startGateway({host:e.CAMPUS_HTTPS_HOST,bind:e.CAMPUS_HTTPS_BIND,web,
      port:Number(e.CAMPUS_HTTPS_PORT??443),apiPort:Number(e.CAMPUS_PORT??8080),
      cert:readSecret('CAMPUS_HTTPS_CERT_FILE'),key:readSecret('CAMPUS_HTTPS_KEY_FILE')})
    console.log('HTTPS gateway ready',server.address().address,server.address().port)
    for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close())
  }catch(error){
    console.error('HTTPS startup failed.',error instanceof assert.AssertionError?error.message:'Check API readiness, TLS files, listener and Web release.')
    process.exitCode=1
  }
}
