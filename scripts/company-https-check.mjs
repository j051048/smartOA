// Run after build:company. The synthetic proxy binds only to loopback and never reaches a real hostname.
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,rmSync,readFileSync,existsSync,writeFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createServer as portProbe} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {phone} from './company-factor-fixture.mjs'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {createServer,request} from 'node:https'
import {request as proxyRequest} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {checkSite} from '../deploy/company/check.mjs'

const host='company.test',origin='https://'+host
const work=mkdtempSync(join(tmpdir(),'issuer-tls-'))
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const data=join(work,'data'),path=join(data,'operations.sqlite')
mkdirSync(data,{mode:0o700})
writeFileSync(path,'',{mode:0o600})
const app=createCompany({path,key:privateKey})
let api,proxy
try{
  const cli=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
    ?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl'
  execFileSync(cli,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN='+host,
    '-addext','subjectAltName=DNS:'+host+',IP:127.0.0.1','-keyout','temporary.key','-out','temporary.pem'],{cwd:work,stdio:'ignore'})
  const cert=readFileSync(join(work,'temporary.pem'))
  const passwords=demoStaff(app)
  const activation=app.issueFactor('finance')
  api=companyServer(app,{origin,mfaKey:randomBytes(32)})
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  proxy=createServer({cert,key:readFileSync(join(work,'temporary.key')),minVersion:'TLSv1.2'},(req,res)=>{
    const outbound=proxyRequest({host:'127.0.0.1',port:api.address().port,path:req.url,method:req.method,
      headers:{...req.headers,host,'x-forwarded-proto':'https'}},r=>{
        res.writeHead(r.statusCode,{...r.headers,'strict-transport-security':'max-age=31536000'})
        r.pipe(res)
      })
    outbound.on('error',()=>res.destroy())
    req.pipe(outbound)
  })
  proxy.listen(0,'127.0.0.1')
  await once(proxy,'listening')
  function client(site,{method='GET',body,servername=host,signal}={}){
    assert.equal(new URL(site).origin,origin)
    return new Promise((resolve,reject)=>{
      const r=request({method,signal,host:'127.0.0.1',servername,port:proxy.address().port,ca:cert,agent:false,
        path:new URL(site).pathname,headers:{host,origin,'content-type':'application/json'},rejectUnauthorized:true},res=>{
        const bytes=[]
        res.on('data',b=>bytes.push(b))
        res.on('end',()=>resolve(new Response(Buffer.concat(bytes),{headers:res.headers,status:res.statusCode})))
      })
      r.on('error',reject)
      r.end(body)
    })
  }
  await assert.rejects(client(origin,{servername:'other.test'}),{code:'ERR_TLS_CERT_ALTNAME_INVALID'})
  await checkSite(origin,client)
  const post=(path,data)=>client(origin+'/ops/'+path,{method:'POST',body:JSON.stringify(data)})
  const password=await post('login',{username:'finance',password:passwords.finance})
  assert.equal(password.headers.has('set-cookie'),false)
  const pairing=await post('factor',{challenge:(await password.json()).challenge,code:activation})
  assert.equal(pairing.headers.has('set-cookie'),false)
  const pair=await pairing.json()
  const r=await post('factor',{challenge:pair.challenge,code:phone(pair.secret)})
  assert.equal(r.status,200)
  assert.match(r.headers.get('set-cookie'),/HttpOnly; Max-Age=28800; Secure/)
  assert.equal((await r.json()).role,'finance')
  console.log('PASS local TLS name verification, reverse proxy, health, HSTS, login page, anonymous isolation, MFA enrollment, secure session')
  await checkGateway(cert)
}finally{
  for(const service of [proxy,api])if(service?.listening)await new Promise(done=>{service.close(done);service.closeAllConnections()})
  app.close()
  rmSync(work,{recursive:true,force:true})
}

// Real packaged listener, separate connections and actual TLS to an offline provider.
async function checkGateway(cert){
  const schoolCode='offlineqa',month=app.view('ops').currentMonth,note='offline'
  const record={schoolCode,month}
  app.perform('ops','school',{schoolCode,name:'网关验收学校'})
  app.perform('ops','contract',{schoolCode,contract:'QA-01',plan:'QA',priceVersion:'P1',amount:100,
    fromMonth:month,toMonth:month,amountCents:1000,inputPrice:5,outputPrice:15,guide:1,invoice:2,receipt:2,contractPrice:3})
  const {serial}=approvedExample(app,'plan',record)
  const providerKey='synthetic-provider-only'
  let upstream=0,leaked=false,child
  const vendor=createServer({cert,key:readFileSync(join(work,'temporary.key'))},async(req,res)=>{
    const chunks=[]
    for await(const part of req)chunks.push(part)
    const text=Buffer.concat(chunks).toString()
    if(req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+providerKey||
      [schoolCode,serial,'sk_oa_',providerKey].some(value=>text.includes(value)))leaked=true
    const advice={CATEGORY:++upstream===1?'COMPARE_ORIGINAL':'UNSUPPORTED'}
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({advice})}}],
      usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}))
  })
  vendor.listen(0,'127.0.0.1')
  await once(vendor,'listening')
  try{
    const pub=join(work,'issuer.pub'),config=join(work,'gateway.json')
    const route={baseUrl:'https://127.0.0.1:'+vendor.address().port+'/v1',key:providerKey,model:'test'}
    writeFileSync(pub,publicKey.export({type:'spki',format:'pem'}),{mode:0o600})
    writeFileSync(config,JSON.stringify({routes:{primary:route}}),{mode:0o600})
    const probe=portProbe()
    probe.listen(0,'127.0.0.1')
    await once(probe,'listening')
    const port=probe.address().port
    await new Promise(done=>probe.close(done))
    const script=fileURLToPath(new URL('./company-gateway-server.mjs',import.meta.url))
    child=spawn(process.execPath,[script,'--data',data,'--public',pub,'--config',config,'--origin','https://gateway.test','--port',String(port)],
      {windowsHide:true,env:{...process.env,NODE_EXTRA_CA_CERTS:join(work,'temporary.pem'),NO_PROXY:'127.0.0.1'}})
    await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(12000)}),
      once(child,'exit').then(()=>{throw Error('Gateway did not start')})])
    app.gatewayAction('ops',{schoolCode,action:'configure',note,version:0,route:'primary',enabled:true,
      unitPriceCents:20,inputCostCents:100,outputCostCents:300})
    const {secret}=app.gatewayAction('ops',{schoolCode,action:'issue',note,version:1})
    // Use the same server-to-server headers as the reverse proxy. Browser fetch metadata is refused.
    const send=requestId=>new Promise((resolve,reject)=>{
      const req=proxyRequest({host:'127.0.0.1',port,path:'/gateway/v1/advice',method:'POST',agent:false,
        signal:AbortSignal.timeout(12000),headers:{host:'gateway.test','x-forwarded-proto':'https',
          authorization:'Bearer '+secret,'content-type':'application/json'}},res=>{
        const bytes=[]
        res.on('data',chunk=>bytes.push(chunk))
        res.on('end',()=>{
          try{resolve([res.statusCode,JSON.parse(Buffer.concat(bytes))])}catch(e){reject(e)}
        })
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end(JSON.stringify({...record,serial,requestId,scene:'guide',
        evidence:{task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}}))
    })
    const ok=await send('1')
    assert.equal(ok[0],200)
    assert.equal(ok[1].settled,'0.0008')
    assert.deepEqual(await send('1'),ok)
    assert.equal((await send('2'))[0],502)
    const bill=app.gatewayReport('finance',schoolCode,month)
    assert.deepEqual([upstream,leaked,bill.success,bill.failed,bill.reserved,bill.profit],[2,false,1,1,'0','-0.00016'])
    console.log('PASS standalone gateway, masked projections, TLS provider, replay, failed advice release and cost')
  }finally{
    if(child?.pid&&child.exitCode===null&&child.signalCode===null){
      const exit=once(child,'exit')
      child.kill()
      await exit
    }
    await new Promise(done=>{vendor.close(done);vendor.closeAllConnections()})
  }
}
