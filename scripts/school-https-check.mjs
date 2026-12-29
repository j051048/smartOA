// Called only by school-check.ps1 with ephemeral test credentials provided through a private pipe.
import {request} from 'node:https'
import {createHash,randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {startGateway} from './school-https.mjs'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'

const host='school.test',port=18486,apiPort=18286
const authority=host+':'+port
let input='',server,phase='setup'
for await (const part of process.stdin.setEncoding('utf8'))input+=part
const {cert,key,admin,web}=JSON.parse(input)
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
    req.setTimeout(10000,()=>req.destroy())
    req.end(body)
  })
}
const auth=token=>({Authorization:'Bearer '+token})
async function post(path,body,token){
  const data=Buffer.from(JSON.stringify(body))
  const res=await call('/api/v1/'+path,{method:'POST',headers:{Origin:'https://'+authority,'Content-Type':'application/json','Content-Length':data.length,...(token?auth(token):{})},body:data})
  assert.equal(res.status,200)
  return JSON.parse(res.body)
}
try{
  await assert.rejects(startGateway({host:'other.test',port,apiPort,cert,key,web}),/certificate does not cover/)
  server=await startGateway({host,port,apiPort,cert,key,web})
  phase='TLS and assets'
  await assert.rejects(call('/',{trust:false}),e=>['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(e.code))
  const res=await call('/')
  assert.equal(res.status,200)
  assert.ok(res.headers['strict-transport-security'])
  const js=res.body.toString().match(/<script[^>]+src="(\/assets\/[^"]+)"/)[1]
  assert.equal((await call(js)).status,200)
  for(const path of ['/.local/mysql-local.json','/api.jar','/server.key','/assets/a.js.map'])
    assert.equal((await call(path)).status,404)
  assert.equal((await call('/api/v1/status',{headers:{Origin:'https://other.invalid'}})).status,403)
  assert.equal((await call('/api/v1/status',{headers:{Host:'other.invalid'}})).status,403)
  assert.equal((await call('/api/v1/admin/directory')).status,401)
  assert.equal((await call('/api/v1/attachments',{method:'POST',headers:{'Content-Length':6*1024*1024+1}})).status,413)
  assert.equal(JSON.parse((await call('/api/v1/status')).body).mode,'school')
  phase='school login and authorization'
  const {token}=await post('auth/login',{username:'school_admin',password:admin})
  const credentials={username:'fixture_teacher',password:randomBytes(24).toString('hex')}
  await post('admin/users',{...credentials,name:'原件核验教师',unitId:1,roles:['teacher'],enabled:true},token)
  const teacher=(await post('auth/login',credentials)).token
  assert.equal((await call('/api/v1/admin/directory',{headers:auth(teacher)})).status,403)
  phase='original upload and authenticated download'
  const pdf=samplePdf(1)
  const boundary='----'+randomBytes(12).toString('hex')
  const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="fixture.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
    pdf,Buffer.from('\r\n--'+boundary+'--\r\n')])
  const upload=await call('/api/v1/attachments',{method:'POST',headers:{...auth(teacher),
    'Content-Type':'multipart/form-data; boundary='+boundary,'Content-Length':body.length},body})
  assert.equal(upload.status,200)
  const path='/api/v1/attachments/'+JSON.parse(upload.body).id
  const original=await call(path,{headers:auth(teacher)})
  assert.equal(original.status,200)
  assert.ok(original.body.equals(pdf))
  assert.equal(original.headers['cache-control'],'no-store')
  assert.equal((await call(path,{headers:auth(token)})).status,403)
  await post('auth/logout',{},teacher)
  await post('auth/logout',{},token)
  assert.equal((await call(path,{headers:auth(teacher)})).status,401)
  console.log(JSON.stringify({bytes:pdf.length,original:createHash('sha256').update(pdf).digest('hex')}))
}catch{
  console.error('HTTPS self-check failed during '+phase+'.')
  process.exitCode=1
}finally{
  if(server){server.close();server.closeAllConnections()}
}
