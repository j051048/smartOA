import assert from 'node:assert/strict'
import test from 'node:test'
import {once} from 'node:events'
import {createServer,request} from 'node:http'
import {createServer as tlsProxy} from 'node:https'
import {execFileSync,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {generateKeyPairSync} from 'node:crypto'
import {chmodSync,mkdirSync,writeFileSync,readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createCompany} from './company-core.mjs'
import {demoStaff} from './company-sample.mjs'
import {remoteHandler,startRemote} from './company-remote-server.mjs'

const host='remote.test',origin='https://'+host,path='/remote/v1/sync',health='/remote/v1/health'
const secret='sk_ops_'+'a'.repeat(43)
const headers={host,'x-forwarded-proto':'https',authorization:'Bearer '+secret,'content-type':'application/json'}
async function start(handler){
  const server=createServer(handler)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server
}
function client(server){
  return ({url=path,method='POST',body='{}',h={}}={})=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:server.address().port,path:url,method,agent:false,headers:{...headers,...h}},res=>{
      const parts=[]
      res.on('data',p=>parts.push(p))
      res.on('end',()=>resolve([res.statusCode,JSON.parse(Buffer.concat(parts)),res.headers['cache-control']]))
    })
    req.on('error',reject)
    req.end(body)
  })
}
async function stop(server){await new Promise(resolve=>server.close(resolve))}

// Use the actual one-shot school CLI through a temporary HTTPS reverse proxy.
async function schoolClient(root,server,school,key){
  const git='C:/Program Files/Git/usr/bin/openssl.exe'
  const cli=process.platform==='win32'&&existsSync(git)?git:'openssl'
  const cert=join(root,'ca.pem'),secretFile=join(root,'token'),state=join(root,'state'),config=join(root,'client.json')
  execFileSync(cli,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN='+host,
    '-addext','subjectAltName=IP:127.0.0.1','-keyout','temporary.key','-out','ca.pem'],{cwd:root,stdio:'ignore'})
  mkdirSync(state,{mode:0o700})
  writeFileSync(secretFile,key,{mode:0o600})
  const proxy=tlsProxy({key:readFileSync(join(root,'temporary.key')),cert:readFileSync(cert)},(req,res)=>{
    const inbound=request({host:'127.0.0.1',port:server.address().port,path:req.url,method:req.method,
      agent:false,headers:{...req.headers,host,'x-forwarded-proto':'https'}},answer=>{
      res.writeHead(answer.statusCode,answer.headers)
      answer.pipe(res)
    })
    inbound.on('error',()=>res.destroy())
    req.pipe(inbound)
  })
  proxy.listen(0,'127.0.0.1')
  await once(proxy,'listening')
  try{
    const origin='https://127.0.0.1:'+proxy.address().port
    writeFileSync(config,JSON.stringify({school,origin,state}),{mode:0o600})
    const script=fileURLToPath(new URL('./school-remote.mjs',import.meta.url))
    const {stdout}=await promisify(execFile)(process.execPath,[script,'--systemd'],{windowsHide:true,
      timeout:20000,env:{...process.env,CREDENTIALS_DIRECTORY:root,NODE_EXTRA_CA_CERTS:cert,NO_PROXY:'127.0.0.1'}})
    const view=JSON.parse(stdout)
    assert.equal(view.sequence,1)
    assert.equal(view.status,'idle')
    for(const output of [stdout,readFileSync(join(state,'sync.json'),'utf8')])assert.ok(!output.includes(key))
  }finally{await stop(proxy)}
}

test('运维监听仅接受受信代理和运维凭据，拒绝网页、模型凭据及重复或越界参数',async t=>{
  let calls=0
  const handler={async sync(key,body){
    calls++
    assert.equal(key,secret)
    if(body.status)throw Object.assign(new Error('sensitive '+secret),{status:body.status})
    return {test:true}
  }}
  const direct=await start(remoteHandler(handler))
  t.after(()=>stop(direct))
  assert.equal((await client(direct)())[0],403)
  let ready=false
  const proxy=await start(remoteHandler(handler,{origin,ready:()=>ready}))
  t.after(()=>stop(proxy))
  const send=client(proxy)
  assert.equal((await send())[0],503)
  ready=true
  assert.deepEqual(await send({method:'GET',url:health,body:''}),[200,{status:'ok',mode:'remote'},'no-store'])
  for(const h of [{host:'wrong.test'},{'x-forwarded-proto':'http'},{cookie:'test'},{origin},{'sec-fetch-site':'same-origin'}])
    assert.equal((await send({h}))[0],403)
  for(const authorization of ['invalid','Bearer sk_oa_'+'a'.repeat(43),'Bearer '+secret+'x',['Bearer '+secret,'Bearer '+secret]])
    assert.equal((await send({h:{authorization}}))[0],401)
  for(const url of ['/ops/login','/ops/health','/gateway/v1/advice','/gateway/v1/health','/remote/v1/other','/',path+'?token=x'])assert.equal((await send({url}))[0],404)
  assert.equal((await send({method:'GET',body:''}))[0],405)
  for(const body of ['[]','null','{','{"a":1,"\\u0061":2}','{"x":[[[[[[[[[[[[[[[[[0]]]]]]]]]]]]]]]]]}',Buffer.from([255])])
    assert.equal((await send({body}))[0],400)
  for(const h of [{'content-type':'text/plain'},{'content-encoding':'gzip'}])assert.equal((await send({h}))[0],415)
  assert.equal((await send({body:'a'.repeat(16385)}))[0],413)
  assert.equal(calls,0)
  assert.deepEqual(await send(),[200,{test:true},'no-store'])
  for(const status of [400,401,403,409,429,502,503,504,599]){
    const [actual,error]=await send({body:JSON.stringify({status})})
    assert.equal(actual,status===599?503:status)
    assert.deepEqual(Object.keys(error),['error'])
    assert.doesNotMatch(error.error,/sensitive|sk_ops_/)
  }
})

test('学校命令行通过隔离 HTTPS 同步到 V7 公司库，拒绝旧库、错校、重放和已撤销凭据',async t=>{
  const staging=join(tmpdir(),'oa-remote-'),root=mkdtempSync(staging)
  assert.ok(root.startsWith(staging)&&/^[a-zA-Z0-9]{6}$/.test(root.slice(staging.length)))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const data=join(root,'data'),dbPath=join(data,'operations.sqlite'),pub=join(root,'issuer.pub')
  mkdirSync(data,{mode:0o700})
  const write=(name,value)=>writeFileSync(name,value,{mode:0o600})
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const pem=key=>key.export({type:'spki',format:'pem'})
  write(pub,pem(publicKey))
  write(dbPath,'')
  const app=createCompany({path:dbPath,key:privateKey})
  const schoolCode='remoteqa',note='隔离回归'
  let issued,customerKey
  try{
    demoStaff(app)
    app.perform('ops','school',{schoolCode,name:'隔离验收学校'})
    customerKey=app.serviceAction('ops',{schoolCode,action:'issue',version:0,note}).secret
    issued=app.remoteAction('ops',{schoolCode,action:'issue',version:0,note}).secret
  }finally{app.close()}
  const ephemeral=await start(()=>{})
  const port=String(ephemeral.address().port)
  await stop(ephemeral)
  const args=['--data',data,'--public',pub,'--origin',origin,'--port',port]
  const unitArgs=['--data',data,'--systemd','--origin',origin,'--port',port]
  const launch=()=>startRemote(args)
  await assert.rejects(startRemote(unitArgs,{credentials:''}))
  await assert.rejects(startRemote(unitArgs,{credentials:'relative-directory'}))
  await assert.rejects(startRemote([...args,'--systemd'],{credentials:root}))
  await assert.rejects(startRemote([...args,'--data',data]))
  await assert.rejects(startRemote(args.map(item=>item===origin?'http://remote.test':item)))
  await assert.rejects(startRemote([...args,'--config',pub]))
  write(pub,privateKey.export({type:'pkcs8',format:'pem'}))
  await assert.rejects(launch())
  write(pub,pem(publicKey))
  if(process.platform!=='win32'){
    chmodSync(pub,0o644)
    await assert.rejects(launch())
    chmodSync(pub,0o600)
  }
  write(pub,pem(generateKeyPairSync('ed25519').publicKey))
  await assert.rejects(launch())
  write(pub,pem(publicKey))
  const db=new DatabaseSync(dbPath)
  try{
    db.exec('PRAGMA user_version=6')
    await assert.rejects(launch())
    db.exec('PRAGMA user_version=7')
    const direct=await launch()
    await stop(direct)
    const server=await startRemote(unitArgs,{credentials:root})
    try{
      assert.equal(server.address().address,'127.0.0.1')
      assert.equal((await client(server)({method:'GET',url:health,body:''}))[0],200)
      assert.equal((await client(server)({h:{authorization:'bad'}}))[0],401)
      const send=client(server),h={authorization:'Bearer '+issued}
      const url='/service/v1/school',body=JSON.stringify({schoolCode,action:'view',page:1})
      const serviceHeader={authorization:'Bearer '+customerKey}
      assert.equal((await send({url,h,body}))[0],401)
      assert.equal((await send({h:serviceHeader,body}))[0],401)
      assert.equal((await send({url,h:serviceHeader,body}))[0],200)
      const observedAt=new Date().toISOString(),month=new Date(Date.parse(observedAt)+28800000).toISOString().slice(0,7)
      assert.equal((await send({url,h:serviceHeader,body:JSON.stringify({schoolCode,action:'balance',
        points:{month,observedAt,quota:'50',available:'2'}})}))[0],200)
      await schoolClient(root,server,schoolCode,issued)
      const pulse={schoolCode,sequence:2,observedAt:new Date().toISOString(),allowUpgrade:false,
        health:{api:'ok',database:'ok',backup:'warn',ai:'unknown',diskFreePercent:43,
          release:'1.0.0-rc.3',revision:'a'.repeat(40),schema:47}}
      const post=data=>send({h,body:JSON.stringify(data)})
      const [code,reply]=await post(pulse)
      assert.equal(code,200)
      assert.ok(!JSON.stringify(reply).includes(issued))
      assert.equal((await post(pulse))[0],409)
      assert.equal((await post({...pulse,schoolCode:'another',sequence:3}))[0],403)
      assert.equal((await post({...pulse,observedAt:new Date(Date.now()-600000).toISOString(),sequence:3}))[0],400)
      assert.equal((await post({...pulse,sequence:3,command:'unrecognized'}))[0],400)
      const ops=createCompany({path:dbPath,key:privateKey})
      try{
        assert.equal(ops.remoteReport('ops',schoolCode).status,'warning')
        ops.remoteAction('ops',{schoolCode,action:'disable',version:1,note})
      }finally{ops.close()}
      assert.equal((await post({...pulse,sequence:3}))[0],401)
    }finally{await stop(server)}
  }finally{db.close()}
  assert.ok(!readFileSync(dbPath).includes(issued))
})

test('运维服务与 HTTPS 代理模板只开放健康、同步与学校自助接口',()=>{
  const file=name=>readFileSync(new URL('../deploy/company/'+name,import.meta.url),'utf8')
  const unit=file('smartoa-remote.service'),proxy=file('remote.nginx.conf')
  assert.match(unit,/LoadCredential=issuer\.pub:\/etc\/smartoa-remote\/issuer\.pub/)
  assert.match(unit,/Environment=PATH=\/usr\/bin:\/usr\/local\/bin\s+ExecStart=\/usr\/bin\/env node scripts\/company-remote-server\.mjs /)
  assert.match(unit,/--systemd --port 17811 --origin https:\/\/remote\.example\.edu/)
  assert.doesNotMatch(unit,/%d|--public|issuer\.pem|sign-pass|gateway\.json|--config|--key|--pass-file|--passwords/)
  assert.ok(unit.includes('NoNewPrivileges=true')&&unit.includes('ProtectSystem=strict'))
  assert.deepEqual(Array.from(proxy.matchAll(/location = (\S+)/g),m=>m[1]),[path,'/service/v1/school',health])
  for(const line of ['server_name remote.example.edu;','proxy_set_header X-Forwarded-Proto https;',
    'proxy_pass http://127.0.0.1:17811;','location / { return 404; }','access_log off;','client_max_body_size 16k;'])
    assert.ok(proxy.includes(line))
})
