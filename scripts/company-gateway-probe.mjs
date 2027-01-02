#!/usr/bin/env node
// All input sent to the gateway comes from a fixed catalog and a signed acceptance plan.
// No args -> loopback. A configuration alone -> local validation. Only --live may leave this host.
import {request,createServer} from 'node:https'
import {once} from 'node:events'
import {generateKeyPairSync} from 'node:crypto'
import {parseArgs} from 'node:util'
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {gatewayHandler,restricted} from './company-gateway-server.mjs'
import {fixed,sceneOf} from './company-gateway.mjs'
import {infer,strictJson,candidates} from './company-inference.mjs'
import {verifyLicense} from './school-license.mjs'
import {beijingMonth} from './delivery-format.mjs'

const catalog={
  CLAIM_GUIDE:['CATEGORY','REQUIRED','procurement'],
  CONTRACT:['PAYMENT_TERMS','WARNING','advance_payment'],
  INVOICE:['AMOUNT','CONFLICT','invoice_amount_mismatch'],
  RECEIPT:['SIGNATURE','UNCERTAIN','verify_signature'],
  SUPPLEMENT:['INVOICE','MISSING','missing_invoice']
}
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const read=(file,size=16384)=>new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(restricted(file,size)))
const guard=ok=>{if(!ok)throw Error('Probe check failed')}
const points=(grant,input,output)=>input*grant.inputPrice+output*grant.outputPrice
function plan(g,task,requestId,maxPoints){
  guard(g.kind==='plan'&&g.plan==='AI_GATEWAY_PROBE'&&/^probe_[a-z0-9_]{1,26}$/.test(g.schoolCode)&&
    g.month===beijingMonth(new Date())&&typeof task==='string'&&Object.hasOwn(catalog,task)&&
    typeof requestId==='string'&&/^[1-9][0-9]{0,19}$/.test(requestId)&&
    typeof maxPoints==='string'&&/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(maxPoints))
  const [n,f='']=maxPoints.split('.'),reserve=points(g,16384,512)
  guard(reserve<=Number(n)*1000000+Number(f.padEnd(6,'0'))&&reserve<=g.amount*1000000)
  const [field,fact,code]=catalog[task],scene=sceneOf[task]
  const evidence={task,facts:{[field]:fact},signals:{[field]:[code]}}
  return {data:{schoolCode:g.schoolCode,serial:g.serial,month:g.month,requestId,scene,evidence},
    summary:{month:g.month,requestId,scene,task,maximum:fixed(reserve)}}
}

// Node HTTPS does not follow redirects. Never send credentials to the health endpoint.
function exchange(origin,post,ca){
  return new Promise((done,fail)=>{
    const req=request(origin+'/gateway/v1/'+(post?'advice':'health'),{
      method:post?'POST':'GET',agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',ca,
      signal:AbortSignal.timeout(post?135000:10000),maxHeaderSize:8192,
      headers:{accept:'application/json',...(post?{authorization:'Bearer '+post.secret,'content-type':'application/json'}:{})}
    },res=>{
      const chunks=[]
      let bytes=0
      res.on('error',fail)
      res.on('data',b=>{bytes+=b.length;if(bytes>16384)res.destroy(Error('Response limit'));else chunks.push(b)})
      res.on('end',()=>{
        const status=res.statusCode
        if(status!==200)return done({status})
        try{
          guard(res.complete&&/^application\/json(?:;|$)/i.test(res.headers['content-type'])&&
            res.headers['cache-control']?.includes('no-store')&&!res.headers['set-cookie'])
          const body=strictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
          done({status,body,result:res.headers['x-smartoa-result']})
        }catch(e){fail(e)}
      })
    })
    req.on('error',fail)
    req.end(post?JSON.stringify(post.data):undefined)
  })
}
async function check(origin,secret,grant,prepared,send){
  const {data,summary}=prepared
  const {task}=summary,[field,fact,code]=catalog[task]
  const started=Date.now()
  let stage='health',status=0
  try{
    const health=await send(origin)
    status=health.status
    guard(status===200&&exact(health.body,['status','mode'])&&health.body.status==='ok'&&health.body.mode==='gateway')
    stage='advice'
    status=0
    const answer=await send(origin,{secret,data})
    status=answer.status
    guard(status===200)
    stage='verify'
    const {body:r,result}=answer
    guard(exact(r,['schoolCode','serial','month','scene','requestId','advice','inputTokens','outputTokens','settled'])&&
      ['schoolCode','serial','month','scene','requestId'].every(k=>r[k]===data[k])&&exact(r.advice,[field])&&
      candidates(field,fact,[code]).includes(r.advice[field])&&['fresh','replayed'].includes(result))
    const {inputTokens,outputTokens,settled}=r
    guard(Number.isSafeInteger(inputTokens)&&inputTokens>=1&&inputTokens<=16384&&
      Number.isSafeInteger(outputTokens)&&outputTokens>=1&&outputTokens<=512&&
      fixed(points(grant,inputTokens,outputTokens))===settled)
    return {...summary,ok:true,result,inputTokens,outputTokens,settled,durationMs:Date.now()-started}
  }catch{
    return {...summary,ok:false,stage,status:Number.isInteger(status)?status:0,checkLedger:stage!=='health'}
  }
}

export async function probe(args,send=exchange){
  if(!args.length)return offline()
  const {tokens,values:v}=parseArgs({args,tokens:true,options:{config:{type:'string'},live:{type:'boolean'},
    'confirm-origin':{type:'string'}}})
  guard(tokens.every(t=>t.kind==='option')&&new Set(tokens.map(t=>t.name)).size===tokens.length&&
    v.config&&!!v.live===Object.hasOwn(v,'confirm-origin'))
  const c=strictJson(read(v.config))
  guard(exact(c,['origin','schoolCode','publicFile','licenseFile','keyFile','task','requestId','maxPoints']))
  const url=new URL(c.origin)
  guard(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&url.origin===c.origin&&url.protocol==='https:'&&
    /^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname)&&!url.port&&(!v.live||c.origin===v['confirm-origin']))
  const grant=verifyLicense(read(c.licenseFile),read(c.publicFile,4096))
  guard(grant.schoolCode===c.schoolCode)
  const prepared=plan(grant,c.task,c.requestId,c.maxPoints)
  const secret=read(c.keyFile,256).trimEnd()
  guard(/^sk_oa_[A-Za-z0-9_-]{43}$/.test(secret))
  if(!v.live)return {mode:'preflight',ok:true,...prepared.summary}
  return {mode:'live',...await check(c.origin,secret,grant,prepared,send)}
}

async function offline(){
  const {createCompany}=await import('./company-core.mjs')
  const {demoStaff,approvedExample}=await import('./company-sample.mjs')
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
  const schoolCode='probe_local',note='离线联调',month=beijingMonth(new Date())
  let calls=0,invalid=false,secret,server,dir
  const adapter=async(url,req)=>{
    guard(url==='https://synthetic.invalid/v1/chat/completions'&&!req.body.includes(schoolCode)&&!req.body.includes(secret))
    const {facts}=JSON.parse(JSON.parse(req.body).messages[1].content)
    const advice={[Object.keys(facts)[0]]:invalid?'UNSUPPORTED':'COMPARE_ORIGINAL'}
    calls++
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({advice})}}],
      usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,
        prompt_cache_hit_tokens:64,prompt_cache_miss_tokens:36,prompt_tokens_details:{cached_tokens:64}}})
  }
  const app=createCompany({path:':memory:',key,gateway:{routes:{test:{baseUrl:'https://synthetic.invalid/v1',
    model:'offline',key:'synthetic'}},infer:(route,data)=>infer(route,data,{fetchImpl:adapter})}})
  try{
    demoStaff(app)
    app.perform('ops','school',{schoolCode,name:'网关联调验收'})
    app.perform('ops','contract',{schoolCode,contract:'PROBE-01',plan:'AI_GATEWAY_PROBE',priceVersion:'P1',amount:100,
      fromMonth:month,toMonth:month,amountCents:1000,inputPrice:5,outputPrice:15,guide:1,invoice:2,receipt:2,contractPrice:3})
    const {serial}=approvedExample(app,'plan',{schoolCode,month})
    const grant=verifyLicense(app.license(serial,'ops'),publicKey)
    app.gatewayAction('ops',{schoolCode,action:'configure',note,version:0,route:'test',enabled:true,
      unitPriceCents:20,inputCostCents:100,outputCostCents:300})
    secret=app.gatewayAction('ops',{schoolCode,action:'issue',note,version:1}).secret
    dir=mkdtempSync(join(tmpdir(),'smartoa-probe-'))
    const cli=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
      ?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl'
    execFileSync(cli,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
      '-addext','subjectAltName=IP:127.0.0.1','-keyout','probe.key','-out','probe.pem'],{cwd:dir,stdio:'ignore'})
    const ca=readFileSync(join(dir,'probe.pem'))
    server=createServer({cert:ca,key:readFileSync(join(dir,'probe.key'))},gatewayHandler(app))
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const origin='https://127.0.0.1:'+server.address().port
    const run=(id,task)=>check(origin,secret,grant,plan(grant,task,id,'1'),(url,post)=>exchange(url,post,ca))
    const tasks=Object.keys(catalog)
    for(const [i,task] of tasks.entries())guard((await run(String(i+1),task)).result==='fresh')
    guard((await run('1',tasks[0])).result==='replayed')
    guard((await run('1',tasks[1])).status===409)
    invalid=true
    guard((await run('6',tasks[0])).status===502)
    const bill=app.gatewayReport('finance',schoolCode,month)
    guard(calls===6&&bill.success===5&&bill.failed===1&&bill.reserved==='0'&&bill.settled==='0.004'&&
      bill.events.length===6&&bill.events.every(e=>e.cacheHitTokens===64&&e.cacheMissTokens===36)&&
      bill.events.some(e=>e.scene==='supplement'&&e.state==='success'&&e.settled==='0.0008')&&
      bill.events.some(e=>e.requestId==='6'&&e.state==='released'&&e.settled==='0'&&e.reason==='INVALID_ADVICE'))
    return {mode:'offline',ok:true,tasks,success:bill.success,refunded:bill.failed,replay:true,settled:bill.settled}
  }finally{
    if(server?.listening)await new Promise(done=>{server.close(done);server.closeAllConnections()})
    app.close()
    if(dir){
      for(const name of ['probe.pem','probe.key'])if(existsSync(join(dir,name)))unlinkSync(join(dir,name))
      rmdirSync(dir)
    }
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log('node scripts/company-gateway-probe.mjs [--config <absolute-file> [--live --confirm-origin https://gateway.example.edu]]')
  else try{
    const outcome=await probe(process.argv.slice(2))
    console.log(JSON.stringify(outcome))
    if(!outcome.ok||outcome.result==='replayed')process.exitCode=1
  }catch{
    console.error('网关联调未通过，请核对受限配置、签名套餐、调用上限、运行环境及授权参数')
    process.exitCode=1
  }
}
