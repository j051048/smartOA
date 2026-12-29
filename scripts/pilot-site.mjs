// Loopback-only static site for the Windows release rehearsal. No development file server.
import {createServer,request} from 'node:http'
import {extname,join} from 'node:path'
import {readFileSync} from 'node:fs'
import {once} from 'node:events'

const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon',
  '.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.json':'application/json',
  '.webmanifest':'application/manifest+json; charset=utf-8'}
const ip='127.0.0.1'
const fail=(res,status)=>{if(!res.headersSent)res.writeHead(status);res.end()}
function api(req,res,port) {
  const headers={host:ip+':'+port}
  for(const name of ['authorization','content-type','accept','content-length'])if(req.headers[name])headers[name]=req.headers[name]
  const upstream=request({host:ip,port,path:req.url,method:req.method,headers},reply=>{
    for(const name of ['content-type','content-disposition','content-length','www-authenticate','retry-after']){
      if(reply.headers[name])res.setHeader(name,reply.headers[name])
    }
    res.writeHead(reply.statusCode)
    reply.on('error',()=>res.destroy())
    reply.pipe(res)
  })
  upstream.setTimeout(90000,()=>upstream.destroy())
  upstream.on('error',()=>fail(res,502))
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy()})
  req.pipe(upstream)
}
export async function site(directory,files,port,apiPort=18180){
  if(![18180,18181].includes(apiPort))throw Error('Invalid isolated API port')
  const local=ip+':'+port
  const assets=new Map(files.map(name=>['/'+name,readFileSync(join(directory,name))]))
  const server=createServer((req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    if(req.headers.host!==local || (req.headers.origin && req.headers.origin!=='http://'+local))return fail(res,403)
    if(req.url.startsWith('/api/v1/'))return api(req,res,apiPort)
    if(!['GET','HEAD'].includes(req.method))return fail(res,405)
    let name
    try{name=decodeURIComponent(req.url.split('?')[0])}catch{return fail(res,400)}
    if(name==='/')name='/index.html'
    if(!assets.has(name))return fail(res,404)
    res.setHeader('Content-Type',types[extname(name)]||'application/octet-stream')
    res.end(assets.get(name))
  })
  server.listen(port,ip)
  await once(server,'listening')
  return server
}
