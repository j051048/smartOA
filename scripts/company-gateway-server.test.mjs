import assert from 'node:assert/strict'
import test from 'node:test'
import {once} from 'node:events'
import {createServer,request} from 'node:http'
import {generateKeyPairSync} from 'node:crypto'
import {chmodSync,mkdirSync,writeFileSync,readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createCompany} from './company-core.mjs'
import {gatewayHandler,startGateway} from './company-gateway-server.mjs'
import {proxyCheck} from '../deploy/company/coolify-gateway.mjs'

const host='gateway.test',origin='https://'+host,path='/gateway/v1/advice',health='/gateway/v1/health'
const secret='sk_oa_'+'a'.repeat(43)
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

test('Coolify 网关仅接受唯一解析的代理，代理失联、地址变化、多个同名代理时拒绝旧来源',async()=>{
  let addresses=['172.21.0.2']
  const trusted=proxyCheck('coolify-proxy',async name=>{
    assert.equal(name,'coolify-proxy')
    return addresses.map(address=>({address}))
  })
  assert.equal(await trusted('172.21.0.2'),true)
  addresses.push('172.21.0.3')
  assert.equal(await trusted('172.21.0.2'),false)
  addresses.shift()
  assert.equal(await trusted('172.21.0.2'),false)
  assert.equal(await trusted('172.21.0.3'),true)
  assert.equal(await proxyCheck('proxy',async()=>{throw Error()})('172.21.0.2'),false)
  assert.equal(await proxyCheck('172.21.0.2')('172.21.0.2'),true)
  for(const value of ['*','http://proxy','proxy.other.test','0.0.0.0/0'])assert.throws(()=>proxyCheck(value))
  const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
  const compose=read('compose.company-ai.yml')
  const local=read('compose.company-ai.local.yml')
  assert.match(local,/image: localhost\/smartoa-company-gateway:v9-local\.1\s+pull_policy: never/)
  assert.equal(local.slice(local.indexOf('    user:')),compose.slice(compose.indexOf('    user:')))
  assert.doesNotMatch(local,/\bbuild:|\bports:/)
  assert.doesNotMatch(compose,/\bports:|network_mode:|issuer\.pem|sign-pass|mfa-key|COMPANY_AI_KEY|DEEPSEEK_API_KEY/)
  assert.match(compose,/read_only: true/)
  assert.doesNotMatch(read('deploy/company/Dockerfile.coolify'),/COPY \. |company-server\.mjs|company-core\.mjs/)
})

test('独立网关仅接受受信入口和学校令牌，隔离网页、运营接口与重复或越界参数',async t=>{
  let calls=0
  const handler={async advise(key,body){
    calls++
    assert.equal(key,secret)
    if(body.status)throw Object.assign(new Error('sensitive '+secret),{status:body.status})
    return {test:true}
  }}
  const direct=await start(gatewayHandler(handler))
  t.after(()=>stop(direct))
  assert.equal((await client(direct)())[0],403)
  const proxy=await start(gatewayHandler(handler,{origin}))
  t.after(()=>stop(proxy))
  const send=client(proxy)
  assert.deepEqual(await send({method:'GET',url:health,body:''}),[200,{status:'ok',mode:'gateway'},'no-store'])
  for(const h of [{host:'wrong.test'},{'x-forwarded-proto':'http'},{cookie:'test'},{origin},
    {'sec-fetch-site':'same-origin'},{'sec-fetch-dest':'iframe'},{'sec-fetch-user':'?1'}])
    assert.equal((await send({h}))[0],403)
  for(const authorization of ['invalid','Bearer '+secret+'x',['Bearer '+secret,'Bearer '+secret]])
    assert.equal((await send({h:{authorization}}))[0],401)
  for(const url of ['/ops/login','/ops/health','/',path+'?token=x'])assert.equal((await send({url}))[0],404)
  assert.equal((await send({method:'GET',body:''}))[0],405)
  for(const body of ['[]','null','{','{"a":1,"\u0061":2}','{"x":[[[[[[[[[[[[[[[[[0]]]]]]]]]]]]]]]]]}',Buffer.from([255])])
    assert.equal((await send({body}))[0],400)
  for(const h of [{'content-type':'text/plain'},{'content-encoding':'gzip'}])assert.equal((await send({h}))[0],415)
  assert.equal((await send({body:'a'.repeat(16385)}))[0],413)
  assert.equal(calls,0)
  assert.deepEqual(await send(),[200,{test:true},'no-store'])
  for(const status of [400,401,403,409,429,502,503,504,599]){
    const [actual,error]=await send({body:JSON.stringify({status})})
    assert.equal(actual,status===599?503:status)
    assert.deepEqual(Object.keys(error),['error'])
    assert.doesNotMatch(error.error,/sensitive|sk_oa_/)
  }
})

test('独立进程绑定同一签发主体并写入在线路由，不加载签发私钥、拒绝旧库和无效配置',async t=>{
  const root=mkdtempSync(join(tmpdir(),'oa-gateway-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const data=join(root,'data'),dbPath=join(data,'operations.sqlite'),pub=join(root,'issuer.pub'),config=join(root,'routes.json')
  mkdirSync(data,{mode:0o700})
  const write=(name,value)=>writeFileSync(name,value,{mode:0o600})
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const pem=key=>key.export({type:'spki',format:'pem'})
  const route={baseUrl:'https://no-network.test/v1',key:'synthetic-protected-token',model:'fixture'}
  const options=JSON.stringify({routes:{primary:route},timeoutMs:15000})
  write(pub,pem(publicKey))
  write(config,options)
  write(dbPath,'')
  const app=createCompany({path:dbPath,key:privateKey})
  app.close()
  const ephemeral=await start(()=>{})
  const port=String(ephemeral.address().port)
  await stop(ephemeral)
  const args=['--data',data,'--public',pub,'--config',config,'--origin',origin,'--port',port]
  const launch=()=>startGateway(args)
  await assert.rejects(startGateway([...args,'--data',data]))
  await assert.rejects(startGateway(args.map(item=>item===origin?'http://gateway.test':item)))
  for(const bad of [{routes:{}},{routes:{'A-invalid':route}},{routes:{r:{...route,baseUrl:'http://not.allowed'}}},
    {routes:{r:{...route,secret:1}}},{routes:{r:route},timeoutMs:150001},{routes:{r:route},infer:'untrusted'}]){
    write(config,JSON.stringify(bad))
    await assert.rejects(launch())
  }
  write(config,options)
  if(process.platform!=='win32'){
    chmodSync(config,0o644)
    await assert.rejects(launch())
    chmodSync(config,0o600)
  }
  write(pub,pem(generateKeyPairSync('ed25519').publicKey))
  await assert.rejects(launch())
  write(pub,pem(publicKey))
  const db=new DatabaseSync(dbPath)
  try{
    // Reproduce the original v7 schema when the listener starts before the upgraded console.
    db.exec('ALTER TABLE gateway_calls DROP COLUMN cacheHitTokens; ALTER TABLE gateway_calls DROP COLUMN cacheMissTokens')
    db.exec('PRAGMA user_version=6')
    await assert.rejects(launch())
    assert.equal(db.prepare('PRAGMA table_info(gateway_calls)').all().some(r=>r.name==='cacheHitTokens'),false)
    db.exec('PRAGMA user_version=7')
    const server=await launch()
    try{
      assert.equal(db.prepare('SELECT cacheHitTokens,cacheMissTokens FROM gateway_calls').get(),undefined)
      assert.equal(server.address().address,'127.0.0.1')
      assert.equal((await client(server)({method:'GET',url:health,body:''}))[0],200)
      assert.equal((await client(server)())[0],401)
      assert.equal(db.prepare('SELECT route FROM gateway_catalog').get().route,'primary')
    }finally{await stop(server)}
  }finally{db.close()}
  assert.ok(!readFileSync(dbPath).includes(route.key))
})

test('AI 网关服务与 HTTPS 代理模板只开放健康及调用接口',()=>{
  const file=name=>readFileSync(new URL('../deploy/company/'+name,import.meta.url),'utf8')
  const unit=file('smartoa-gateway.service'),proxy=file('gateway.nginx.conf')
  assert.match(unit,/--public \$\{CREDENTIALS_DIRECTORY\}\/issuer\.pub --config \$\{CREDENTIALS_DIRECTORY\}\/gateway\.json --port 17810 --origin https:\/\/gateway\.example\.edu/)
  assert.deepEqual(unit.split(/\r?\n/).filter(l=>/^Environment/.test(l)),['Environment=PATH=/usr/bin:/usr/local/bin'])
  assert.match(unit,/ExecStart=\/usr\/bin\/env node scripts\/company-gateway-server\.mjs /)
  assert.doesNotMatch(unit,/issuer\.pem|sign-pass|--key|--pass-file|--passwords/)
  assert.ok(unit.includes('NoNewPrivileges=true')&&unit.includes('ProtectSystem=strict'))
  assert.deepEqual(Array.from(proxy.matchAll(/location = (\S+)/g),m=>m[1]),[path,health])
  for(const line of ['server_name gateway.example.edu;','proxy_set_header X-Forwarded-Proto https;',
    'proxy_pass http://127.0.0.1:17810;','location / { return 404; }','access_log off;','client_max_body_size 16k;'])
    assert.ok(proxy.includes(line))
})
