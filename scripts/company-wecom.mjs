#!/usr/bin/env node
// Dedicated, opt-in worker. The management UI and public listeners never load the webhook.
import {DatabaseSync} from 'node:sqlite'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {reportView,syncAlerts} from './company-reports.mjs'
import {strictJson} from './company-inference.mjs'

const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const schoolPattern=/^[a-z][a-z0-9_]{2,31}$/
const endpoint=/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]{16,128}$/
const components={api:'办公服务',database:'数据库',backup:'备份',ai:'AI 服务',disk:'可用磁盘空间',offline:'学校心跳',upgrade:'版本升级'}
const day=now=>new Date(Date.parse(now)+28800000).toISOString().slice(0,10)
const after=(now,ms)=>new Date(Date.parse(now)+ms).toISOString()
const batchSize=10
const delays=[120000,300000,900000,3600000]
const preconnectErrors=new Set(['EAI_AGAIN','ENOTFOUND','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT'])
const generic='请核对公司库、授权学校及独立通知配置'
function requireValid(ok){if(!ok)throw Error(generic)}

export function initWecom(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS wecom_queue(
      id INTEGER PRIMARY KEY,schoolCode TEXT NOT NULL REFERENCES customers,
      category TEXT NOT NULL CHECK(category IN ('incident','renewal','points')),
      source TEXT NOT NULL,month TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN
        ('queued','sending','sent','retry','failed','uncertain','obsolete','suppressed')),
      attempts INTEGER NOT NULL DEFAULT 0,sentAt TEXT NOT NULL DEFAULT '',lastAttemptAt TEXT NOT NULL DEFAULT '',
      nextAttemptAt TEXT NOT NULL DEFAULT '',reason TEXT NOT NULL DEFAULT '',
      UNIQUE(schoolCode,category,source)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wecom_period ON wecom_queue(schoolCode,month);
    CREATE INDEX IF NOT EXISTS wecom_rate ON wecom_queue(lastAttemptAt);
    CREATE INDEX IF NOT EXISTS wecom_next ON wecom_queue(state,nextAttemptAt,id);
    CREATE TABLE IF NOT EXISTS wecom_point_cycle(
      schoolCode TEXT PRIMARY KEY REFERENCES customers,cycle INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS wecom_low_insert AFTER INSERT ON service_points WHEN NEW.low=1 BEGIN
      INSERT INTO wecom_point_cycle VALUES(NEW.schoolCode,1)
        ON CONFLICT(schoolCode) DO UPDATE SET cycle=cycle+1;
    END;
    CREATE TRIGGER IF NOT EXISTS wecom_low_crossing AFTER UPDATE ON service_points
    WHEN NEW.low=1 AND (OLD.low=0 OR OLD.month<>NEW.month) BEGIN
      INSERT INTO wecom_point_cycle VALUES(NEW.schoolCode,1)
        ON CONFLICT(schoolCode) DO UPDATE SET cycle=cycle+1;
    END;
  `)
}

export function resetWecom(db,now){
  db.prepare(`UPDATE wecom_queue SET state=CASE state WHEN 'sending' THEN 'uncertain' ELSE 'suppressed' END,
    updatedAt=?,reason='restore',nextAttemptAt='' WHERE state IN ('sending','queued','retry')`).run(now)
}

export function wecomStats(db,schoolCodes,month){
  const visible=JSON.stringify(Array.isArray(schoolCodes)?schoolCodes:[])
  return {...db.prepare(`SELECT count(*) FILTER(WHERE state='sent') sent,
    count(*) FILTER(WHERE state IN ('sending','queued','retry')) pending,
    count(*) FILTER(WHERE state IN ('uncertain','failed')) failed,
    coalesce(max(sentAt),'') lastSentAt FROM wecom_queue
    WHERE month=? AND schoolCode IN (SELECT value FROM json_each(?))`).get(month,visible)}
}

function transaction(db,fn,preview=false){
  db.exec('BEGIN IMMEDIATE')
  try{
    const result=fn()
    db.exec(preview?'ROLLBACK':'COMMIT')
    return result
  }catch(e){db.exec('ROLLBACK');throw e}
}

// Messages use only fixed phrases and verified school codes. Never publish names, tickets,
// free text, balances, financial identifiers, supplier configuration or webhook response text.
function current(db,schools,now){
  const today=day(now),month=today.slice(0,7)
  const scope=JSON.stringify(schools)
  syncAlerts(db,today,now)
  const events=[]
  for(const r of db.prepare(`SELECT a.id,a.schoolCode,a.kind FROM remote_alerts a JOIN customers c USING(schoolCode)
    WHERE c.enabled=1 AND a.state='open' AND a.schoolCode IN (SELECT value FROM json_each(?)) ORDER BY a.id`).all(scope)){
    if(Object.hasOwn(components,r.kind))
      events.push([r.schoolCode,'incident',String(r.id),components[r.kind]+'异常，请查看远程运维。'])
  }
  const {alerts}=reportView(db,{today,username:'wecom-worker',schools,income:false})
  for(const r of alerts)events.push([r.schoolCode,'renewal',String(r.id),'服务合同'+r.stage+'，请查看合同与续费。'])
  const since=after(now,-86400000),upper=after(now,120000)
  for(const r of db.prepare(`SELECT p.schoolCode,coalesce(w.cycle,0) cycle FROM service_points p
    JOIN customers c USING(schoolCode) JOIN service_accounts a USING(schoolCode)
    LEFT JOIN wecom_point_cycle w USING(schoolCode)
    WHERE c.enabled=1 AND a.keyHash IS NOT NULL AND p.month=? AND p.low=1
    AND p.observedAt BETWEEN ? AND ? AND p.receivedAt BETWEEN ? AND ?
    AND p.schoolCode IN (SELECT value FROM json_each(?)) ORDER BY p.schoolCode`).all(month,since,upper,since,now,scope)){
    events.push([r.schoolCode,'points',month+'-'+r.cycle,'校方上报当月可用积分不超过 10%，请核对校方账单。'])
  }
  return events
}

const key=(s,category,source)=>s+'/'+category+'/'+source
function refresh(db,schools,now){
  const active=new Map()
  const upsert=db.prepare(`INSERT INTO wecom_queue(schoolCode,category,source,month,createdAt,updatedAt)
    VALUES(?,?,?,?,?,?) ON CONFLICT(schoolCode,category,source) DO UPDATE SET
      state=CASE WHEN attempts=0 THEN 'queued' ELSE 'retry' END,updatedAt=excluded.updatedAt
      WHERE state='obsolete'`)
  const month=day(now).slice(0,7)
  for(const [s,category,source,message] of current(db,schools,now)){
    active.set(key(s,category,source),message)
    upsert.run(s,category,source,month,now,now)
  }
  // A crashed worker may already have been accepted by the provider. Never blindly resend.
  db.prepare(`UPDATE wecom_queue SET state='uncertain',reason='interrupted',updatedAt=?
    WHERE state='sending' AND lastAttemptAt<=?`).run(now,after(now,-120000))
  // Each company has one recipient list. Withdraw queued messages for schools removed from it.
  const rows=db.prepare(`SELECT id,schoolCode,category,source,attempts,nextAttemptAt FROM wecom_queue
    WHERE state IN ('queued','retry') ORDER BY id`).all()
  const due=[]
  for(const row of rows){
    const message=active.get(key(row.schoolCode,row.category,row.source))
    if(!message)db.prepare("UPDATE wecom_queue SET state='obsolete',updatedAt=? WHERE id=?").run(now,row.id)
    else if(row.nextAttemptAt<=now)due.push({...row,message})
  }
  return due
}

function claim(db,schools,now){
  const due=refresh(db,schools,now)
  const count=db.prepare('SELECT count(*) n FROM wecom_queue WHERE lastAttemptAt>?').get(after(now,-60000)).n
  if(!due.length||count>=batchSize)return null
  const row=due[0]
  db.prepare(`UPDATE wecom_queue SET state='sending',updatedAt=?,attempts=attempts+1,lastAttemptAt=?,
    reason='',nextAttemptAt='' WHERE id=?`).run(now,now,row.id)
  return row
}

async function deliver(webhook,row,fetchImpl,timeoutMs){
  const controller=new AbortController()
  let timer
  const job=async()=>{
    const content='【知行校园】'+row.schoolCode+' · 通知 #'+row.id+'\n'+row.message
    let response
    try{
      response=await fetchImpl(webhook,{method:'POST',signal:controller.signal,redirect:'error',
        headers:{'Content-Type':'application/json','Accept':'application/json','Accept-Encoding':'identity'},
        body:JSON.stringify({msgtype:'text',text:{content}})})
    }catch(e){
      return preconnectErrors.has(e?.cause?.code)?'connect_failed':'unconfirmed'
    }
    if(response.status===429)return 'rate_limited'
    if(response.status!==200||response.redirected||!response.body)return 'unconfirmed'
    let total=0
    const parts=[]
    for await(const part of response.body){
      total+=part.byteLength
      if(total>8192)return 'unconfirmed'
      parts.push(part)
    }
    const reply=strictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)))
    if(!Number.isSafeInteger(reply?.errcode))return 'unconfirmed'
    return reply.errcode===0?'ok':'provider_rejected'
  }
  try{
    const deadline=new Promise(resolve=>{timer=setTimeout(()=>{resolve('timeout');controller.abort()},timeoutMs)})
    return await Promise.race([job(),deadline])
  }catch{return 'unconfirmed'}
  finally{clearTimeout(timer);controller.abort()}
}

export async function runWecom(db,{clock=()=>new Date(),send=false,schools,webhook,fetchImpl=fetch,timeoutMs=5000}={}){
  requireValid(Array.isArray(schools)&&schools.length&&schools.length<=10000&&new Set(schools).size===schools.length&&
    schools.every(s=>typeof s==='string'&&schoolPattern.test(s)))
  const currentTime=()=>clock().toISOString()
  if(!send)return transaction(db,()=>({preview:true,due:refresh(db,schools,currentTime()).length}),true)
  requireValid(send===true&&process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&typeof webhook==='string'&&
    endpoint.test(webhook)&&Number.isInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=5000)
  const totals={sent:0,retry:0,failed:0,uncertain:0}
  for(let i=0;i<batchSize;i++){
    const row=transaction(db,()=>claim(db,schools,currentTime()))
    if(!row)break
    const result=await deliver(webhook,row,fetchImpl,timeoutMs)
    const attempted=row.attempts+1,now=currentTime()
    const state=result==='ok'?'sent':['unconfirmed','timeout'].includes(result)?'uncertain':
      attempted>delays.length?'failed':'retry'
    const next=state==='retry'?after(now,delays[attempted-1]):''
    const done=db.prepare(`UPDATE wecom_queue SET state=?,reason=?,nextAttemptAt=?,sentAt=?,updatedAt=?
      WHERE id=? AND state='sending' AND attempts=?`)
      .run(state,result==='ok'?'':result,next,state==='sent'?now:'',now,row.id,attempted)
    if(done.changes)totals[state]++
  }
  return totals
}

function restricted(file,max){
  requireValid(typeof file==='string'&&isAbsolute(file)&&!file.split(/[\\/]/).includes('..'))
  const path=resolve(file),rel=relative(root,path)
  requireValid(isAbsolute(rel)||rel.startsWith('..'+sep))
  for(let p=path;p!==dirname(p);p=dirname(p))requireValid(!lstatSync(p).isSymbolicLink())
  const stat=lstatSync(path)
  requireValid((max?stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=max:stat.isDirectory())&&
    (process.platform==='win32'||!(stat.mode&0o077)))
  return path
}

export async function startWecom(args,{credentials=process.env.CREDENTIALS_DIRECTORY,fetchImpl=fetch}={}){
  const options={data:{type:'string'},config:{type:'string'},systemd:{type:'boolean'},send:{type:'boolean'}}
  const {values:v,tokens}=parseArgs({args,options,tokens:true})
  requireValid(new Set(tokens.map(t=>t.name)).size===tokens.length)
  if(v.systemd){
    requireValid(!Object.hasOwn(v,'config')&&credentials&&isAbsolute(credentials)&&!credentials.split(/[\\/]/).includes('..'))
    v.config=join(credentials,'wecom.json')
  }
  const data=restricted(v.data),configPath=restricted(v.config,512*1024)
  const rel=relative(data,configPath)
  requireValid(isAbsolute(rel)||rel.startsWith('..'+sep))
  const config=strictJson(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(configPath)))
  requireValid(config&&Object.keys(config).sort().join(',')==='schools,webhook'&&
    typeof config.webhook==='string'&&endpoint.test(config.webhook))
  const db=new DatabaseSync(restricted(join(data,'operations.sqlite'),Number.MAX_SAFE_INTEGER))
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;')
    requireValid(db.prepare('PRAGMA user_version').get().user_version===7)
    return await runWecom(db,{schools:config.schools,webhook:config.webhook,fetchImpl,send:v.send})
  }finally{db.close()}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(JSON.stringify(await startWecom(process.argv.slice(2))))}
  catch{console.error(generic);process.exitCode=1}
}
