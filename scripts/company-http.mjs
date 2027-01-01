// Separate origin from the school site. Direct loopback or one explicitly configured HTTPS reverse proxy.
import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {readFileSync,lstatSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {extname,join} from 'node:path'
import {CompanyError,ensure} from './company-core.mjs'
import {preparePackage} from './company-school-package.mjs'

const web=fileURLToPath(new URL('../apps/web/company/dist/',import.meta.url))
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'}
const nonce=()=>randomBytes(32).toString('hex')
function json(res,data,status=200){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(data))
}
async function body(req,file){
  const size=file?33554432:65536
  ensure(req.headers['content-type']?.split(';')[0]==='application/json','请选择 JSON 格式的文件',415)
  ensure(!req.headers['content-length']||Number(req.headers['content-length'])<=size,'文件或请求过大',413)
  let total=0
  const chunks=[]
  for await(const chunk of req){
    total+=chunk.length
    ensure(total<=size,'文件或请求过大',413)
    chunks.push(chunk)
  }
  const buf=Buffer.concat(chunks)
  if(file)return buf
  try{
    const obj=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf))
    if(obj&&typeof obj==='object'&&!Array.isArray(obj))return obj
  }catch{}
  throw new CompanyError('请求内容格式错误')
}
function asset(path,res){
  const name=path==='/'?'index.html':path.slice(1)
  ensure(name==='index.html'||/^assets\/[A-Za-z0-9_.-]+$/.test(name),'未找到页面',404)
  const file=join(web,name),type=mime[extname(name)]
  let bytes
  try{if(type&&lstatSync(file).isFile())bytes=readFileSync(file)}catch{}
  ensure(bytes,'公司运营台尚未构建或文件不存在',404)
  res.writeHead(200,{'Content-Type':type})
  res.end(bytes)
}
export function companyServer(app,{clock=Date.now,demo=false,origin:site,mfaKey,packages}={}){
  ensure(app.ready(),'请先初始化实名员工目录')
  if(site){
    let url
    try{url=new URL(site)}catch{}
    ensure(url&&url.protocol==='https:'&&url.origin===site&&url.hostname.includes('.')&&!demo,'请配置独立的 HTTPS 根地址')
  }
  ensure(!demo||app.transient,'演示登录只能用于临时内存库')
  ensure(!demo||!packages,'演示环境不能接入正式发行库')
  const mfa=demo?null:app.startFactors(mfaKey,clock)
  const sessions=new Map(),failures=new Map()
  const prepared=new WeakMap(),working=new WeakSet()
  let active=0
  const view=session=>({...app.view(session.person),csrf:session.csrf,demo,packages:!!packages&&session.person.role==='ops',
    expiresAt:Math.min(session.seen+20*60000,session.since+8*3600000)})
  const expired=(entry,now)=>!entry||now-entry.seen>=20*60000||now-entry.since>=8*3600000
  async function handle(req,res){
    const port=req.socket.localPort,host=site?new URL(site).host:'127.0.0.1:'+port,origin=site||'http://'+host
    ensure(site?req.headers['x-forwarded-proto']==='https':!req.headers['x-forwarded-proto'],'代理配置异常',403)
    const sessionName='company_'+port
    const post=req.method==='POST'
    ensure(post||req.method==='GET','不支持此操作',405)
    ensure(req.headers.host===host&&req.url.startsWith('/')&&!req.url.startsWith('//') &&
      (!req.headers.origin||req.headers.origin===origin) && (!post||req.headers.origin===origin) &&
      (!req.headers['sec-fetch-site']||['none','same-origin'].includes(req.headers['sec-fetch-site'])),'仅允许受信的同源请求',403)
    const url=new URL(req.url,origin),path=url.pathname
    if(!post&&path==='/ops/health'){
      ensure(app.ready(),'员工目录不可用',503)
      return json(res,{status:'ok',mode:'company',schema:7})
    }
    if(!path.startsWith('/ops/')&&!post)return asset(path,res)
    const id=(req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(sessionName+'='))?.split('=')[1]
    const sid=sessions.get(id)
    const now=clock(),login=post&&path==='/ops/login'
    const factor=post&&path==='/ops/factor'&&!!mfa
    const cookie=(token,age)=>res.setHeader('Set-Cookie',sessionName+'='+token+'; Path=/ops; SameSite=Strict; HttpOnly; Max-Age='+age+(site?'; Secure':''))
    if(!login&&!factor){
      ensure(!expired(sid,now),'请重新登录',401)
      if(post)ensure(req.headers['x-csrf-token']===sid.csrf,'登录状态已变化，请刷新页面',403)
    }
    const payload=post?await body(req,path==='/ops/statement'):null
    function establish(person){
      sessions.delete(id)
      for(const [token,item] of sessions)if(expired(item,now))sessions.delete(token)
      if(sessions.size>=64)sessions.delete(sessions.keys().next().value)
      const token=nonce(),csrf=nonce()
      sessions.set(token,{csrf,person,seen:now,since:now})
      cookie(token,28800)
      return json(res,view(sessions.get(token)))
    }
    if(factor){
      const answer=mfa.finish(payload)
      return answer.person?establish(answer.person):json(res,answer)
    }
    if(login){
      const {username,password}=payload
      ensure(typeof username==='string'&&/^[a-z][a-z0-9_.-]{2,31}$/.test(username)&&typeof password==='string'&&password.length<=128,'登录名或密码不正确',401)
      const recent=(failures.get(username)||[]).filter(t=>clock()-t<60000)
      ensure(recent.length<5,'尝试过于频繁，请一分钟后重试',429)
      let person
      try{person=app.login(username,password,!!mfa)}
      catch(e){
        if(failures.size>=1000)failures.delete(failures.keys().next().value)
        failures.set(username,[...recent,clock()])
        throw e
      }
      failures.delete(username)
      if(mfa){
        sessions.delete(id)
        return json(res,mfa.begin(person))
      }
      return establish(person)
    }
    ensure(sessions.get(id)===sid&&!expired(sid,clock()),'登录已失效',401)
    if(post||path!=='/ops/remote')sid.seen=clock()
    const {person}=sid
    if(post&&path==='/ops/password'){
      const updated=app.change(person,payload.currentPassword,payload.newPassword)
      for(const [key,item] of sessions)if(item.person.username===person.username)sessions.delete(key)
      const token=nonce(),next={...sid,person:updated,csrf:nonce()}
      sessions.set(token,next)
      cookie(token,28800)
      return json(res,view(next))
    }
    if(path==='/ops/logout'&&post){
      sessions.delete(id)
      cookie('',0)
      app.logout(person)
      return json(res,{ok:true})
    }
    const q=key=>url.searchParams.get(key)
    if(path==='/ops/service'){
      if(post)return json(res,app.serviceAction(person,payload))
      return json(res,app.serviceReport(person,q('schoolCode'),Number(q('page')??1),q('id')===null?null:Number(q('id'))))
    }
    if(!post&&path==='/ops/business')return json(res,app.business(person,q('month')??undefined))
    if(path==='/ops/remote'){
      if(post)return json(res,app.remoteAction(person,payload))
      return json(res,app.remoteReport(person,q('schoolCode')))
    }
    if(path==='/ops/gateway'){
      if(post)return json(res,app.gatewayAction(person,payload))
      return json(res,app.gatewayReport(person,q('schoolCode'),q('month'),Number(q('page')??1),q('state')??''))
    }
    if(!post&&path==='/ops/dispatch'){
      const bytes=app.dispatch(q('id'),person)
      res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':'attachment; filename="'+q('id')+'.dispatch.json"'})
      return res.end(bytes)
    }
    if(path==='/ops/package'){
      const order=post?payload.id:q('id')
      ensure(typeof order==='string'&&(post?Object.keys(payload).length===1:url.searchParams.size===1),'请指定交付单')
      const validate=event=>{
        ensure(sessions.get(id)===sid&&!expired(sid,clock()),'登录已失效',401)
        return app.dispatch(order,person,event)
      }
      ensure(!working.has(sid)&&active<2,'正在核验或发送交付包，请稍后重试',429)
      const file=validate(post?'requestPackage':'checkPackage')
      ensure(packages,'公司尚未配置离线发行库，请联系运维或单独交付文件',409)
      const entry=prepared.get(sid)
      if(!post)ensure(entry?.order===order&&entry.until>clock(),'请重新生成交付包',409)
      prepared.delete(sid)
      working.add(sid)
      active++
      try{
        if(post){
          const pkg=await preparePackage(packages,file)
          ensure(!res.destroyed&&validate('readyPackage').equals(file),'交付文件已失效',409)
          prepared.set(sid,{pkg,order,until:clock()+120000})
          return json(res,{id:order,filename:pkg.filename,size:pkg.size})
        }
        const {pkg}=entry
        try{pkg.check()}catch{throw new CompanyError('发行文件已变化，请重新生成交付包',409)}
        validate('startPackage')
        res.writeHead(200,{'Content-Type':'application/x-tar','Content-Length':pkg.size,
          'Content-Disposition':'attachment; filename="'+pkg.filename+'"'})
        let next=clock()+5000
        await pipeline(pkg.stream(()=>{
          if(clock()>=next){validate('checkPackage');next=clock()+5000}
        }),res)
        validate('sentPackage')
        return
      }catch(e){
        try{validate('failedPackage')}catch{}
        throw e
      }finally{
        active--
        working.delete(sid)
      }
    }
    if(!post&&(path==='/ops/license'||path==='/ops/statement')){
      const license=path==='/ops/license'
      const bytes=license?app.license(q('serial'),person):app.statement(q('schoolCode'),q('month'),person)
      const name=license?q('serial')+'.license.json':q('schoolCode')+'-'+q('month')+'.statement.json'
      res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':'attachment; filename="'+name+'"'})
      return res.end(bytes)
    }
    if(post&&path==='/ops/action'){
      ensure(payload.action!=='statement','请上传账单原件')
      app.perform(person,payload.action,payload.data)
    }else if(post&&path==='/ops/statement'){
      app.perform(person,'statement',{schoolCode:q('schoolCode'),month:q('month'),sha256:q('sha256'),bytes:payload})
    }else ensure(!post&&path==='/ops/view','未找到接口',404)
    json(res,view(sid))
  }
  const server=createServer({requestTimeout:90000,headersTimeout:15000},(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    handle(req,res).catch(e=>{
      if(res.headersSent){res.destroy();return}
      const known=e instanceof CompanyError
      json(res,{error:known?e.message:'操作未完成，请核对数据库状态后重试'},known?e.status:500)
    })
  })
  server.once('listening',()=>{
    const timer=setInterval(()=>{
      try{app.refresh()}catch{console.error('公司续费提醒刷新失败，请检查数据库')}
    },demo?30000:15*60000)
    const monitor=setInterval(()=>{
      try{app.remoteSweep()}catch{console.error('运维状态检查失败，请核对公司库')}
    },30000)
    monitor.unref()
    server.once('close',()=>clearInterval(monitor))
    timer.unref()
    server.once('close',()=>clearInterval(timer))
  })
  app.refresh()
  return server
}
