#!/usr/bin/env node
// Linux + local Docker Compose + Node 24. No live provider or host port. Use a fresh
// internal bridge, ledger, signing pair and isolated TLS fixture on every run.
import {createCompany} from './company-core.mjs'
import {demoStaff,approvedExample,month} from './company-sample.mjs'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {chmodSync,chownSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import assert from 'node:assert/strict'

process.umask(0o077)
const cwd=fileURLToPath(new URL('../',import.meta.url))
assert.equal(process.platform,'linux')
const id='oa-gateway-'+randomUUID().slice(0,12),image=id+':fixture'
const uid=process.getuid()||10042,gid=process.getgid()||10042
const env={...process.env,GATEWAY_ORIGIN:'https://gateway.test',GATEWAY_PROXY:'coolify-proxy',
  GATEWAY_UID:String(uid),GATEWAY_GID:String(gid)}
const docker=(...args)=>execFileSync('docker',args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim()
assert.equal(docker('image','inspect','--format','{{.Os}}','node:24-slim'),'linux')
const root=mkdtempSync('/tmp/'+id+'-')
const data=join(root,'data'),config=join(root,'config'),tls=join(root,'tls'),clients=join(root,'clients')
const actors=[]
let network=false,built=false,composed=false
const compose=(...args)=>docker('compose','--env-file','/dev/null','-p',id,'-f','compose.company-ai.local.yml',
  '-f',join(root,'fixture.json'),...args)
const write=(dir,file,text)=>writeFileSync(join(dir,file),text,{flag:'wx',mode:0o600})
const mount=(src,dst,mode='ro')=>['-v',src+':'+dst+':'+mode]
const run=(name,...args)=>{
  const container=docker('run','-d','--network',id,'--network-alias',name,'--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','-u',uid+':'+gid,...args)
  actors.push(container)
  return container
}
const mock=`
  const {readFileSync}=require('node:fs')
  let calls=0
  require('node:https').createServer({key:readFileSync('/tls/key'),cert:readFileSync('/tls/ca.pem')},async(req,res)=>{
    const chunks=[]
    for await(const part of req)chunks.push(part)
    const payload=JSON.parse(Buffer.concat(chunks))
    if(req.url!=='/chat/completions'||req.headers.authorization!=='Bearer fixture-only'||
       payload.thinking?.type!=='disabled'||payload.max_tokens!==512||payload.model!=='deepseek-flash'||
       payload.messages[1].content.includes('schoolCode')){res.writeHead(400).end();return}
    const content=++calls===1?'{"advice":{"CATEGORY":"CONFIRM_POLICY"}}':'invalid'
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content}}],
      usage:{prompt_tokens:1000,completion_tokens:100,total_tokens:1100}}))
  }).listen(443,'0.0.0.0')
`
// The emulated provider needs the exact official origin on 443. Docker normally
// permits unprivileged binding; request this explicitly inside the test container.
const client=`
  const assert=require('node:assert/strict'),http=require('node:http')
  const {secret,body}=JSON.parse(require('node:fs').readFileSync('/clients/fixture'))
  const send=(path,headers={},payload)=>new Promise((resolve,reject)=>{
    const req=http.request({host:'gateway',port:8080,path:'/gateway/v1/'+path,agent:false,
      method:payload?'POST':'GET',headers:{host:'gateway.test','x-forwarded-proto':'https',
        'content-type':'application/json',...headers},signal:AbortSignal.timeout(7000)},res=>{
        const chunks=[]
        res.on('data',p=>chunks.push(p))
        res.on('end',()=>resolve({...JSON.parse(Buffer.concat(chunks)),status:res.statusCode,result:res.headers['x-smartoa-result']}))
      })
    req.on('error',reject)
    req.end(payload&&JSON.stringify(payload))
  })
  ;(async()=>{
    if(process.argv[1]==='outsider'){
      assert.equal((await send('health')).status,403)
      return
    }
    assert.equal((await send('health')).status,200)
    assert.equal((await send('health',{host:'other.test'})).status,403)
    assert.equal((await send('health',{'x-forwarded-proto':'http'})).status,403)
    assert.equal((await send('health',{cookie:'test'})).status,403)
    assert.equal((await send('admin')).status,404)
    assert.equal((await send('advice',{},body)).status,401)
    const headers={authorization:'Bearer '+secret}
    for(const label of ['fresh','replayed']){
      const response=await send('advice',headers,body)
      assert.equal(response.status,200)
      assert.equal(response.advice.CATEGORY,'CONFIRM_POLICY')
      assert.equal(response.result,label)
      assert.equal(response.settled,'1.2')
    }
    assert.equal((await send('advice',headers,{...body,requestId:'2'})).status,502)
  })().catch(e=>{console.error(e.message);process.exitCode=1})
`
try{
  for(const dir of [data,config,tls,clients])mkdirSync(dir,{mode:0o700})
  docker('build','--pull=false','--network=none','--no-cache','-t',image,'-f','deploy/company/Dockerfile.coolify','.')
  built=true
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const route={baseUrl:'https://api.deepseek.com',model:'deepseek-flash',key:'fixture-only'}
  const schoolCode='coolify_test',routes={deepseek:route}
  write(config,'issuer.pub',publicKey.export({format:'pem',type:'spki'}))
  write(config,'gateway.json',JSON.stringify({routes,timeoutMs:5000}))
  const app=createCompany({path:join(data,'operations.sqlite'),key:privateKey,gateway:{routes}})
  try{
    demoStaff(app)
    app.perform('ops','school',{schoolCode,name:'离线模拟学校'})
    app.perform('ops','contract',{schoolCode,contract:'HT-TEST',plan:'模拟套餐',priceVersion:'P1',
      fromMonth:month,toMonth:month,amount:100,amountCents:10000,inputPrice:1000,outputPrice:2000,
      guide:1,invoice:2,receipt:2,contractPrice:3})
    const {serial}=approvedExample(app,'plan',{schoolCode,month})
    const action=(action,options={})=>app.gatewayAction('ops',{action,schoolCode,note:'离线演练',
      version:app.gatewayReport('ops',schoolCode,month).version,...options})
    action('configure',{route:'deepseek',enabled:true,unitPriceCents:100,inputCostCents:500,outputCostCents:1000})
    const {secret}=action('issue')
    const evidence={task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}
    write(clients,'fixture',JSON.stringify({secret,body:{schoolCode,serial,month,scene:'guide',requestId:'1',evidence}}))
  }finally{app.close()}
  execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-days','1','-subj','/CN=api.deepseek.com',
    '-addext','subjectAltName=DNS:api.deepseek.com','-keyout',join(tls,'key'),'-out',join(tls,'ca.pem')],{stdio:'ignore'})
  if(!process.getuid())for(const dir of [data,config,tls,clients]){
    for(const file of readdirSync(dir)){chownSync(join(dir,file),uid,gid);chmodSync(join(dir,file),0o600)}
    chownSync(dir,uid,gid)
  }
  docker('network','create','--internal',id)
  network=true
  run('api.deepseek.com','--sysctl','net.ipv4.ip_unprivileged_port_start=0',...mount(tls,'/tls'),
    'node:24-slim','node','-e',mock)
  // Keep the real Empty template's policy. Isolate only the image tag, paths, CA and network.
  write(root,'fixture.json',JSON.stringify({networks:{default:{external:true,name:id}},
    services:{gateway:{image,environment:{NODE_EXTRA_CA_CERTS:'/etc/fixture.pem'},volumes:[
      {type:'bind',source:data,target:'/srv/smartoa-company/data'},
      {type:'bind',source:config,target:'/etc/smartoa-gateway',read_only:true},
      {type:'bind',source:join(tls,'ca.pem'),target:'/etc/fixture.pem',read_only:true}
    ]}}}))
  const resolved=JSON.parse(compose('config','--format','json')),service=resolved.services.gateway
  assert.deepEqual(Object.keys(resolved.services),['gateway'])
  assert.equal(resolved.networks.default.name,id)
  assert.deepEqual(service.volumes.map(v=>v.source).sort(),[data,config,join(tls,'ca.pem')].sort())
  assert.ok(!service.ports&&service.read_only&&service.pull_policy==='never'&&service.image===image)
  composed=true
  compose('up','-d','--no-build','--wait','--wait-timeout','40')
  const gateway=compose('ps','-q','gateway')
  const outsider=run('outsider',...mount(clients,'/clients'),'node:24-slim','sleep','120')
  const proxy=run('coolify-proxy',...mount(clients,'/clients'),'node:24-slim','sleep','120')
  docker('exec',gateway,'node','deploy/company/coolify-gateway.mjs','health')
  docker('exec',outsider,'node','-e',client,'outsider')
  docker('exec',proxy,'node','-e',client,'proxy')
  const db=new DatabaseSync(join(data,'operations.sqlite'),{readOnly:true})
  try{
    const rows=db.prepare('SELECT state,charged FROM gateway_calls ORDER BY requestId').all()
    assert.deepEqual(rows.map(r=>[r.state,r.charged]),[['success',1200000],['released',0]])
  }finally{db.close()}
  console.log('PASS local Compose, isolated Coolify proxy, school authorization, mock DeepSeek TLS, billing, replay, refund')
}finally{
  for(const container of actors.reverse())docker('container','rm','-f',container)
  if(composed)compose('down','--timeout','5')
  if(network)docker('network','rm',id)
  if(built)docker('image','rm',image)
  rmSync(root,{recursive:true,force:true})
}
