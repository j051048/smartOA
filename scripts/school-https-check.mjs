// Called only by school-check.ps1 with ephemeral test credentials provided through a private pipe.
import {request} from 'node:https'
import {verifySchoolJourney} from './school-journey.mjs'
import assert from 'node:assert/strict'
import {startGateway} from './school-https.mjs'

const host='school.test',port=18486,apiPort=18286
const authority=host+':'+port
let input='',server,phase='setup'
for await (const part of process.stdin.setEncoding('utf8'))input+=part
const {cert,key,admin,staff,web,expected,ui,fixture}=JSON.parse(input)
function call(path,{headers={},method='GET',body,trust=true}={}){
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method,servername:host,agent:false,
      ca:trust?[cert]:[],rejectUnauthorized:true,headers:{host:authority,...headers}},res=>{
      const chunks=[]
      res.on('error',reject)
      res.on('data',b=>chunks.push(b))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}))
    })
    req.on('error',reject)
    req.setTimeout(30000,()=>req.destroy())
    req.end(body)
  })
}
try{
  await assert.rejects(startGateway({host:'other.test',port,apiPort,cert,key,web}),/certificate does not cover/)
  server=await startGateway({host,port,apiPort,cert,key,web})
  phase='TLS and assets'
  await assert.rejects(call('/',{trust:false}),e=>['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(e.code))
  const res=await call('/')
  assert.equal(res.status,200)
  assert.ok(res.headers['strict-transport-security'])
  assert.ok(res.headers['content-security-policy'].includes("frame-ancestors 'none'"))
  assert.equal(res.headers['x-content-type-options'],'nosniff')
  assert.equal(res.headers['referrer-policy'],'no-referrer')
  const js=res.body.toString().match(/<script[^>]+src="(\/assets\/[^"]+)"/)[1]
  assert.equal((await call(js)).status,200)
  for(const path of ['/.local/mysql-local.json','/api.jar','/server.key','/assets/a.js.map'])
    assert.equal((await call(path)).status,404)
  assert.equal((await call('/api/v1/status',{headers:{Origin:'https://other.invalid'}})).status,403)
  assert.equal((await call('/api/v1/status',{headers:{Host:'other.invalid'}})).status,403)
  assert.equal((await call('/api/v1/admin/directory')).status,401)
  assert.equal((await call('/api/v1/attachments',{method:'POST',headers:{'Content-Length':6*1024*1024+1}})).status,413)
  assert.equal(JSON.parse((await call('/api/v1/status')).body).mode,'school')
  const step=name=>{phase=name}
  const screen=ui?(await import('./school-ui.mjs')).schoolUI({call,authority,step}):undefined
  console.log(JSON.stringify(await verifySchoolJourney({call,authority,admin,staff,expected,step,screen,fixture})))
}catch(error){
  // Diagnostic location only. Never print response bodies, error messages, credentials or tokens.
  const line=error.stack?.match(/(?:school-journey|license-journey|statement-fixture|school-ui)\.mjs:(\d+):\d+/)?.[1]
  console.error('HTTPS self-check failed during '+phase+(line?' line '+line:'')+'.')
  process.exitCode=1
}finally{
  if(server){server.close();server.closeAllConnections()}
}
