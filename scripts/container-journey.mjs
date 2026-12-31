// Only the isolated Compose runner supplies the ephemeral port and synthetic accounts.
import {request} from 'node:http'
import {randomBytes} from 'node:crypto'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {verifySchoolJourney} from './school-journey.mjs'

// Shared with the Linux school rehearsal. Keep the browser dependency optional on a server.
export async function schoolGateway(port,step,ui=false){
  assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
  const authority='school.test:18486'
  function call(path,{headers={},method='GET',body}={}){
    // Keep the same virtual origin in Chromium. Never follow redirects or expose a token to a remote host.
    assert.ok(path.startsWith('/') && !path.startsWith('//'))
    const {Origin,...forward}=headers
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method,agent:false,headers:{...forward,'X-Forwarded-Proto':'https'}},res=>{
        const chunks=[]
        res.on('error',reject)
        res.on('data',chunk=>chunks.push(chunk))
        res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}))
      })
      req.setTimeout(45000,()=>req.destroy(Error('timeout')))
      req.on('error',reject)
      req.end(body)
    })
  }
  for(const path of ['/','/api/v1/status','/api/v1/admin/directory']){
    const {headers,status}=await call(path)
    assert.equal(status,path.endsWith('/directory')?401:200)
    assert.ok(headers['content-security-policy'].includes("frame-ancestors 'none'"))
    assert.match(headers['strict-transport-security'],/^max-age=/)
    if(path.startsWith('/api/'))assert.equal(headers['cache-control'],'no-store')
  }
  const screen=ui?(await import('./school-ui.mjs')).schoolUI({call,authority,step}):undefined
  return {call,authority,screen,step}
}

let phase='bootstrap',data=''
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))try {
  for await (const chunk of process.stdin.setEncoding('utf8'))data+=chunk
  const {address,admin}=JSON.parse(data)
  assert.match(address,/^127\.0\.0\.1:[1-9]\d{3,4}$/)
  assert.match(admin,/^[a-f0-9]{48}$/)
  const {call,authority,screen,step}=await schoolGateway(Number(address.split(':')[1]),name=>{phase=name},true)
  const result=await verifySchoolJourney({call,authority,admin,staff:randomBytes(32).toString('hex'),step,screen})
  assert.ok(result.digest && result.previous && result.id && result.bytes)
  console.log('PASS school browser, password change, budget, replacement, approvals and print')
}catch(e){
  const line=e.stack?.match(/(?:school-journey|school-ui|container-journey)\.mjs:\d+/)?.[0]
  console.error('School browser rehearsal failed during '+phase+' '+(line??''))
  process.exitCode=1
}
