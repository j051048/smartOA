// External, one-shot watcher. Run once a minute per school and host via a non-overlapping timer.
// No administrator token, DB login, backup key, or access to the application logs is required.
import assert from 'node:assert/strict'
import {statfsSync} from 'node:fs'
import {request as http} from 'node:http'
import {request as https} from 'node:https'
import {isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {checkHealth,privateDirectory,read,replicaHealth,save,school} from './school-backup-plan.mjs'

const minute=60000,day=1440*minute
const runtime=/^(?:database|risk|ocr|(?:preview|finance|contract|joint)_(?:slow|failures))$/
const codes=new Set(['service_down','certificate_invalid','certificate_expiring','heartbeat_stale',
  'backup_failed','backup_retention','backup_stale','backup_unavailable','replica_unavailable',
  'disk_low','disk_unavailable','state_invalid','notification_failed'])
const safe=list=>Array.isArray(list) && list.every(x=>typeof x==='string' && (runtime.test(x)||codes.has(x)))
function endpoint(raw){
  const url=new URL(raw)
  assert.ok(!url.username && !url.password && !url.hash)
  assert.ok(url.protocol==='https:' || (url.protocol==='http:' && ['127.0.0.1','[::1]'].includes(url.hostname)))
  return url
}
function integer(value,limit){
  assert.match(String(value),/^[1-9]\d*$/)
  assert.ok(Number(value)<=limit)
  return +value
}
function request(url,payload,token){
  const method=payload?'POST':'GET'
  const headers=payload?{'Content-Type':'application/json'}:{}
  if(payload && token)headers.Authorization='Bearer '+token
  return new Promise((accept,reject)=>{
    const transport=url.protocol==='https:'?https:http
    const req=transport(url,{method,headers,agent:false,rejectUnauthorized:true,signal:AbortSignal.timeout(5000)},res=>{
      const expiry=res.socket.encrypted?Date.parse(res.socket.getPeerCertificate().valid_to):undefined
      const parts=[]
      let bytes=0
      res.on('data',part=>{
        bytes+=part.length
        if(bytes>16384)res.destroy(Error('oversize'))
        else parts.push(part)
      })
      res.once('error',reject)
      res.once('end',()=>accept({status:res.statusCode,expiry,body:Buffer.concat(parts).toString('utf8')}))
    })
    req.once('error',reject)
    req.end(payload?JSON.stringify(payload):undefined)
  })
}

export function checkStatus(result,now,days,secure){
  const alerts=[]
  if(secure){
    if(!Number.isFinite(result.expiry)||result.expiry<=now)alerts.push('certificate_invalid')
    else if(result.expiry<=now+days*day)alerts.push('certificate_expiring')
  }
  let status
  try{status=JSON.parse(result.body)}catch{}
  if(result.status!==200 || status?.status!=='ok' || status.service!=='campus-office' || status.mode!=='school')
    alerts.push('service_down')
  return alerts
}
async function inspect(env,code,previous,now,summary){
  const current=new Set(),url=endpoint(env.CAMPUS_WATCH_URL)
  assert.ok(url.pathname==='/' && !url.search)
  url.pathname='/api/v1/status'
  const days=integer(env.CAMPUS_WATCH_CERT_DAYS??14,365)
  try{
    const response=await request(url)
    if(Number.isSafeInteger(response.expiry))summary.certificateUntil=response.expiry
    for(const key of checkStatus(response,now,days,url.protocol==='https:'))current.add(key)
  }catch(e){
    current.add('service_down')
    if(/CERT|TLS|ISSUER|SELF_SIGNED/.test(e.code??''))current.add('certificate_invalid')
    for(const key of previous)if(key.startsWith('certificate_'))current.add(key)
  }
  const dir=env.CAMPUS_HEALTH_DIRECTORY
  if(dir){
    assert.ok(isAbsolute(dir))
    try{
      const info=read(dir,'runtime-health.json')
      assert.ok(Number.isSafeInteger(info.at) && info.at<=now+minute && now-info.at<3*minute)
      assert.ok(safe(info.alerts) && info.alerts.every(key=>runtime.test(key)))
      for(const key of info.alerts)current.add(key)
    }catch{current.add('heartbeat_stale')}
    // A missing heartbeat or failed database query cannot prove that a queue recovered.
    for(const key of previous)if(runtime.test(key) &&
      (current.has('heartbeat_stale') || (current.has('database') && key.includes('_'))))current.add(key)
  }
  if(env.CAMPUS_BACKUP_ROOT){
    assert.ok(isAbsolute(env.CAMPUS_BACKUP_ROOT))
    const folder=join(env.CAMPUS_BACKUP_ROOT,code)
    try{
      const record=read(folder,'.last-run.json')
      if(record?.failed===true)current.add('backup_failed')
      else if(Number.isSafeInteger(record?.at) && now-record.at>=27*60*minute)current.add('backup_stale')
      else if(record?.retentionFailed===true)current.add('backup_retention')
      else if(!checkHealth(folder,now))current.add('backup_unavailable')
      else summary.backupAt=record.at
    }catch{current.add('backup_unavailable')}
  }
  if(env.CAMPUS_REPLICA_ROOT){
    assert.ok(isAbsolute(env.CAMPUS_REPLICA_ROOT))
    if(!replicaHealth(join(env.CAMPUS_REPLICA_ROOT,code),now))current.add('replica_unavailable')
  }
  if(env.CAMPUS_WATCH_DISK){
    assert.ok(isAbsolute(env.CAMPUS_WATCH_DISK))
    const threshold=integer(env.CAMPUS_WATCH_MIN_MIB??2048,2**31)
    try{
      const fs=statfsSync(env.CAMPUS_WATCH_DISK,{bigint:true})
      summary.freeMiB=Number(fs.bavail*fs.bsize/1048576n)
      if(fs.bavail*fs.bsize<BigInt(threshold)*1048576n)current.add('disk_low')
    }catch{current.add('disk_unavailable')}
  }
  return [...current].sort()
}

export async function watch(env,now=Date.now()){
  const code=school(env.CAMPUS_SCHOOL_CODE),folder=env.CAMPUS_WATCH_STATE
  assert.ok(isAbsolute(folder))
  privateDirectory(folder)
  const file=code+'.watch.json'
  let state={at:0,alerts:[]},invalid=false
  try{
    const record=read(folder,file)
    if(record!==undefined){
      assert.ok(Number.isSafeInteger(record.at) && record.at<=now && safe(record.alerts))
      state=record
    }
  }catch{invalid=true}
  const summary={code,at:now,certificateUntil:0,backupAt:0,freeMiB:-1}
  const alerts=await inspect(env,code,state.alerts,now,summary)
  // Publish a separate, allow-listed snapshot. Never expose watcher state or backup volumes to the API.
  if(env.CAMPUS_DELIVERY_DIRECTORY){
    try{
      assert.ok(isAbsolute(env.CAMPUS_DELIVERY_DIRECTORY))
      const folder=privateDirectory(env.CAMPUS_DELIVERY_DIRECTORY)
      const publicAlerts=alerts.filter(k=>/^(certificate_|backup_|disk_|replica_|service_down)/.test(k))
      save(folder,code+'.delivery.json',{...summary,alerts:publicAlerts})
    }catch{console.error('event=delivery_report_unavailable')}
  }
  if(invalid)alerts.push('state_invalid')
  const recovered=state.alerts.filter(k=>!alerts.includes(k))
  const changed=recovered.length || alerts.some(k=>!state.alerts.includes(k))
  const notify=!!(changed || (alerts.length && now-state.at>=15*minute))
  if(notify){
    const event={event:'school_health',at:now,alerts,recovered}
    if(env.CAMPUS_WATCH_HOOK){
      try{
        const response=await request(endpoint(env.CAMPUS_WATCH_HOOK),event,env.CAMPUS_WATCH_TOKEN)
        assert.ok(response.status>=200 && response.status<300)
      }catch{
        // Re-attempt on next run, retaining even short-lived incidents in the recovery message.
        save(folder,file,{at:0,alerts:[...new Set([...state.alerts,...alerts,'notification_failed'])]})
        return {...event,delivery:'failed'}
      }
    }
    save(folder,file,{at:now,alerts})
    return {...event,delivery:env.CAMPUS_WATCH_HOOK?'acknowledged':'local'}
  }
  return {event:'school_watch_checked',at:now,alerts}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  try{
    assert.equal(process.argv.length,2)
    const result=await watch(process.env)
    console.log(JSON.stringify(result))
    process.exitCode=result.delivery==='failed'?1:result.alerts.length?2:0
  }catch{
    console.error('{"event":"school_watch_failed"}')
    process.exitCode=1
  }
}
