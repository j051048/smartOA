import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,backup} from 'node:sqlite'
import {generateKeyPairSync} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {initReports} from './company-reports.mjs'
import {createCompany} from './company-core.mjs'
import {demoStaff} from './company-sample.mjs'
import {initService} from './company-service.mjs'
import {initWecom,resetWecom,runWecom,startWecom,wecomStats} from './company-wecom.mjs'

const webhook='https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='+'test'.repeat(5)
const accepted=()=>Response.json({errcode:0,errmsg:'ok'})
const rejected=()=>Response.json({errcode:93000,errmsg:'do not record response '+webhook})
function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;
    CREATE TABLE customers(schoolCode TEXT PRIMARY KEY,enabled INTEGER NOT NULL);
    INSERT INTO customers VALUES('ridge',1),('ocean',1),('paused',0);
    CREATE TABLE agreements(contract TEXT PRIMARY KEY,schoolCode TEXT,fromMonth TEXT,toMonth TEXT);
    CREATE TABLE remote_alerts(id INTEGER PRIMARY KEY,schoolCode TEXT,kind TEXT,state TEXT,note TEXT);
  `)
  initReports(db)
  initService(db)
  initWecom(db)
  initWecom(db)
  db.exec("INSERT INTO service_accounts VALUES('ridge',1,'sample1','',''),('ocean',1,'sample2','',''),('paused',1,'sample3','','')")
  let now=new Date('2027-04-03T09:00:00.000Z')
  const options={clock:()=>now,send:true,schools:['ridge'],webhook,fetchImpl:accepted}
  return {
    db,
    set:date=>{now=new Date(date)},
    tick:seconds=>{now=new Date(+now+seconds*1000)},
    run:(extra={})=>runWecom(db,{...options,...extra}),
    points:(low,observed=now.toISOString(),received=now.toISOString(),month='2027-04')=>{
      db.prepare(`INSERT INTO service_points VALUES('ridge',?,'100','10',?,?,?)
        ON CONFLICT(schoolCode) DO UPDATE SET low=excluded.low,month=excluded.month,
        observedAt=excluded.observedAt,receivedAt=excluded.receivedAt`).run(month,low,observed,received)
    },
    incident:(kind='offline',school='ridge',state='open')=>db.prepare(
      "INSERT INTO remote_alerts(schoolCode,kind,state,note) VALUES(?,?,?,'do not publish ticket')").run(school,kind,state),
    stats:(schools=['ridge'])=>wecomStats(db,schools,'2027-04'),
    rows:()=>db.prepare('SELECT * FROM wecom_queue ORDER BY id').all()
  }
}

test('WeCom preview rolls back, delivery is scoped and minimal and stats reflect visible schools',async t=>{
  const {db,points,incident,stats,rows,run}=fixture(t)
  db.exec(`INSERT INTO agreements VALUES ('PRIVATE-1','ridge','2026-05','2027-04'),
    ('PRIVATE-2','ocean','2026-05','2027-04'),('PRIVATE-3','paused','2026-05','2027-04')`)
  points(1)
  incident('database');incident('disk','ocean');incident('api','paused')
  incident('backup','ridge','ack');incident('upgrade','ridge','resolved');incident('unknown')
  const messages=[]
  const fetchImpl=(url,options)=>{
    messages.push({url,options})
    return accepted()
  }
  const config={schools:['ridge','paused'],fetchImpl,clock:()=>new Date('2027-04-03T09:00:00.000Z')}
  assert.deepEqual(await runWecom(db,config),{preview:true,due:3})
  assert.equal(messages.length,0)
  assert.equal(rows().length,0)
  assert.equal(db.prepare('SELECT count(*) n FROM renewal_alert').get().n,0)
  assert.equal((await run(config)).sent,3)
  assert.equal((await run(config)).sent,0)
  assert.equal(messages.length,3)
  for(const {url,options} of messages){
    assert.equal(url,webhook)
    assert.equal(options.method,'POST')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers['Content-Type'],'application/json')
    const {msgtype,text}=JSON.parse(options.body)
    assert.equal(msgtype,'text')
    assert.match(text.content,/^【知行校园】ridge · 通知 #\d+/u)
    assert.doesNotMatch(options.body,/PRIVATE|ticket|key=|ocean|paused|webhook/u)
  }
  assert.match(messages[0].options.body,/数据库/)
  assert.match(messages[1].options.body,/30 天内到期/)
  assert.match(messages[2].options.body,/积分/)
  assert.deepEqual(stats(),{sent:3,pending:0,failed:0,lastSentAt:'2027-04-03T09:00:00.000Z'})
  assert.equal(stats([]).sent,0)
  assert.equal(stats(['ocean']).sent,0)
  assert.equal(wecomStats(db,['ridge'],'2027-05').sent,0)
})

test('WeCom prevents endpoint overrides and rejects invalid scopes without enqueuing',async t=>{
  const {run,incident,rows}=fixture(t)
  incident()
  let calls=0
  const fetchImpl=()=>{calls++;return accepted()}
  for(const invalid of [webhook+'#frag',webhook+'&redirect=x',webhook.replace('https','http'),
    webhook.replace('.com/','.com.example/'),webhook.replace('.com/','.com@127.0.0.1/'),
    webhook.replace('/send','/upload_media'),webhook+'\n','https://127.0.0.1','',undefined])
    await assert.rejects(run({fetchImpl,webhook:invalid}),/通知配置/)
  for(const schools of [[],['*'],['ridge','ridge'],['ridge\n'],['ridge',5],'ridge'])
    await assert.rejects(run({fetchImpl,schools}),/通知配置/)
  assert.equal(calls,0)
  assert.equal(rows().length,0)
})

test('WeCom requires fresh school points, tracks low balance episodes and Beijing months',async t=>{
  const {points,run,tick,set}=fixture(t)
  const stale='2027-04-01T00:00:00.000Z'
  points(1,stale)
  assert.equal((await run()).sent,0)
  points(1,undefined,stale)
  assert.equal((await run()).sent,0)
  points(1)
  assert.equal((await run()).sent,1)
  tick(86401)
  assert.equal((await run()).sent,0)
  points(1)
  assert.equal((await run()).sent,0)
  points(0);points(1)
  assert.equal((await run()).sent,1)
  set('2027-04-30T15:59:59.000Z')
  points(0);points(1)
  tick(1)
  assert.equal((await run()).sent,0)
  points(1,undefined,undefined,'2027-05')
  assert.equal((await run()).sent,1)
})

test('WeCom rolls to the latest contract milestone and cancels queued alerts on renewal',async t=>{
  const {db,run,set,rows}=fixture(t)
  db.exec("INSERT INTO agreements VALUES('old','ridge','2026-05','2027-04')")
  assert.equal((await run()).sent,1)
  set('2027-04-22T16:00:00.000Z')
  assert.equal((await run()).retry,0)
  assert.equal(rows().length,2)
  set('2027-04-29T16:00:00.000Z')
  assert.equal((await run({fetchImpl:rejected})).retry,1)
  db.exec("INSERT INTO agreements VALUES('new','ridge','2027-05','2028-04')")
  set('2027-04-30T16:00:00.000Z')
  assert.equal((await run()).sent,0)
  assert.equal(rows()[2].state,'obsolete')
})

test('WeCom retries definite rejections with persistent backoff, then gives up without storing secrets',async t=>{
  const {run,incident,tick,stats,rows}=fixture(t)
  incident()
  for(const delay of [120,300,900,3600]){
    assert.equal((await run({fetchImpl:rejected})).retry,1)
    assert.equal(stats().pending,1)
    tick(delay-1)
    assert.equal((await run()).sent,0)
    tick(1)
  }
  assert.equal((await run({fetchImpl:rejected})).failed,1)
  assert.equal(stats().failed,1)
  assert.equal(rows()[0].attempts,5)
  assert.doesNotMatch(JSON.stringify(rows()),/key=|do not record/)
  tick(86400)
  assert.equal((await run()).sent,0)
})

test('WeCom retries stop on acknowledgment and a new alert after recovery has its own event',async t=>{
  const {db,run,incident,tick,rows}=fixture(t)
  incident()
  assert.equal((await run({fetchImpl:()=>new Response('',{status:429})})).retry,1)
  db.exec("UPDATE remote_alerts SET state='ack'")
  tick(121)
  assert.equal((await run()).sent,0)
  assert.equal(rows()[0].state,'obsolete')
  db.exec("UPDATE remote_alerts SET state='resolved'")
  incident()
  assert.equal((await run()).sent,1)
})

test('企微机器人连接前失败进入退避，移出接收名单后撤销待发记录',async t=>{
  const {run,incident,rows,tick,stats}=fixture(t)
  incident()
  const fetchImpl=()=>{throw new TypeError('request failed',{cause:{code:'EAI_AGAIN'}})}
  assert.equal((await run({fetchImpl})).retry,1)
  assert.equal(rows()[0].reason,'connect_failed')
  tick(121)
  assert.equal((await run({schools:['ocean']})).sent,0)
  assert.equal(stats().pending,0)
  assert.equal(rows()[0].state,'obsolete')
})

test('WeCom ambiguous outcomes including a timeout never cause automatic retransmission',async t=>{
  const {run,incident,tick,stats,rows}=fixture(t)
  for(const fetchImpl of [()=>new Promise(()=>{}),()=>new Response('{"errcode":1,"errcode":0}'),
    ()=>new Response(' '.repeat(8193)+'{"errcode":0}'),()=>new Response('',{status:502}),
    ()=>{throw Error(webhook)},()=>Response.json({errcode:'0'})]){
    incident()
    assert.equal((await run({timeoutMs:40,fetchImpl})).uncertain,1)
    tick(600)
    assert.equal((await run()).sent,0)
  }
  assert.equal(stats().failed,6)
  assert.equal(rows()[0].reason,'timeout')
  assert.doesNotMatch(JSON.stringify(rows()),/key=/)
})

test('WeCom atomic claim excludes concurrent runs and persisted minute limit survives restarts',async t=>{
  const {run,incident,tick,stats}=fixture(t)
  incident()
  let nested
  const outer=await run({fetchImpl:async()=>{nested=await run();return accepted()}})
  assert.equal(outer.sent,1)
  assert.equal(nested.sent,0)
  for(let i=0;i<12;i++)incident()
  assert.equal((await run()).sent,9)
  assert.equal(stats().pending,3)
  tick(59)
  assert.equal((await run()).sent,0)
  tick(1)
  assert.equal((await run()).sent,3)
})

test('WeCom restore preserves confirmed history, suppresses pending deliveries and isolates in-flight requests',async t=>{
  const {db,run,incident,tick,rows}=fixture(t)
  incident()
  await run()
  incident()
  await run({fetchImpl:rejected})
  incident()
  const interrupted=await run({fetchImpl:()=>{
    resetWecom(db,'2027-04-03T09:00:01.000Z')
    return accepted()
  }})
  assert.equal(interrupted.sent,0)
  assert.deepEqual(rows().map(r=>r.state),['sent','suppressed','uncertain'])
  tick(7200)
  assert.equal((await run()).sent,0)
})

test('WeCom system credential loader checks V7, uses a preview by default and never accepts a CLI URL',async t=>{
  const {db,incident}=fixture(t)
  const root=mkdtempSync(join(tmpdir(),'wecom-synthetic-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const data=join(root,'data'),path=join(data,'operations.sqlite'),config=join(root,'wecom.json')
  mkdirSync(data,{mode:0o700})
  incident()
  await backup(db,path)
  chmodSync(path,0o600)
  const args=['--data',data,'--systemd']
  let calls=0
  const tools={credentials:root,fetchImpl:()=>{calls++;return accepted()}}
  writeFileSync(config,JSON.stringify({webhook,schools:['ridge']}),{mode:0o600})
  await assert.rejects(startWecom(args,tools),/通知配置/)
  db.exec('PRAGMA user_version=7')
  await backup(db,path)
  chmodSync(path,0o600)
  await assert.rejects(startWecom([...args,'--config',config],tools))
  await assert.rejects(startWecom([...args,'--webhook',webhook],tools))
  await assert.rejects(startWecom([...args,'--send','--send'],tools))
  assert.deepEqual(await startWecom(args,tools),{preview:true,due:1})
  assert.equal(calls,0)
  assert.equal((await startWecom([...args,'--send'],tools)).sent,1)
  assert.equal((await startWecom([...args,'--send'],tools)).sent,0)
  assert.equal(calls,1)
  assert.equal(readFileSync(path).includes(webhook),false)
  writeFileSync(config,JSON.stringify({webhook,schools:['ridge'],other:true}))
  await assert.rejects(startWecom(args,tools))
  if(process.platform!=='win32'){
    writeFileSync(config,JSON.stringify({webhook,schools:['ridge']}))
    chmodSync(config,0o640)
    await assert.rejects(startWecom(args,tools))
  }
})

test('WeCom timer uses a one-shot worker with private credentials and no command-line secret',()=>{
  const unit=name=>readFileSync(new URL('../deploy/company/smartoa-wecom.'+name,import.meta.url),'utf8')
  const job=unit('service'),timer=unit('timer')
  assert.match(job,/^Type=oneshot$/m)
  assert.match(job,/^LoadCredential=wecom\.json:\/etc\/smartoa-wecom\/wecom\.json$/m)
  assert.match(job,/^ExecStart=.*company-wecom\.mjs --data \/srv\/smartoa-company\/data --systemd --send$/m)
  assert.doesNotMatch(job,/https?:|--key|--pass-file|EnvironmentFile|issuer\.pem/)
  assert.match(timer,/^Unit=smartoa-wecom\.service$/m)
  assert.match(timer,/^OnUnitInactiveSec=60s$/m)
  for(const name of ['company','company-backup','gateway','remote']){
    const other=readFileSync(new URL('../deploy/company/smartoa-'+name+'.service',import.meta.url),'utf8')
    assert.match(other,/^InaccessiblePaths=-\/etc\/smartoa-wecom -\/run\/credentials\/smartoa-wecom\.service$/m)
    assert.doesNotMatch(other,/LoadCredential=.*wecom/)
  }
})

test('公司 V7 合同、心跳和校方余额进入独立企微任务，投递结果同步经营看板',async t=>{
  const root=mkdtempSync(join(tmpdir(),'wecom-v6-'))
  const path=join(root,'operations.sqlite'),schoolCode='ridge',note='测试学校授权'
  const clock=()=>new Date('2027-04-25T02:00:00.000Z')
  const {privateKey:key}=generateKeyPairSync('ed25519')
  const company=createCompany({path,key,clock})
  const worker=new DatabaseSync(path)
  t.after(()=>{worker.close();company.close();rmSync(root,{recursive:true,force:true})})
  demoStaff(company)
  company.perform('ops','school',{schoolCode,name:'山岭测试学校'})
  company.perform('ops','contract',{schoolCode,contract:'XY-108',fromMonth:'2026-05',toMonth:'2027-04',
    amountCents:10000,plan:'校园基础版',priceVersion:'P1',amount:1000,
    inputPrice:5,outputPrice:15,guide:2,invoice:3,receipt:3,contractPrice:5})
  const issue={schoolCode,action:'issue',version:0,note}
  const {secret}=company.serviceAction('ops',issue)
  const remote=company.remoteAction('ops',issue)
  const observedAt=clock().toISOString()
  const health={api:'ok',database:'down',backup:'ok',ai:'ok',diskFreePercent:40,schema:47,
    release:'1.0.0-rc.3',revision:'a'.repeat(40)}
  company.remoteSync(remote.secret,{schoolCode,sequence:1,observedAt,allowUpgrade:false,health})
  const points={month:'2027-04',quota:'1000',available:'100',observedAt}
  const school=company.schoolService(secret,{schoolCode,action:'view',page:1,points})
  assert.equal(school.points.low,true)
  assert.equal(school.renewals.length,1)
  assert.equal(company.business('ops').wecom.sent,0)
  const texts=[]
  const fetchImpl=(_,options)=>{texts.push(options.body);return accepted()}
  const args={clock,schools:[schoolCode],webhook,fetchImpl,send:true}
  assert.equal((await runWecom(worker,args)).sent,3)
  assert.equal((await runWecom(worker,args)).sent,0)
  assert.equal(company.business('finance').wecom.sent,3)
  assert.doesNotMatch(texts.join(''),/XY-108|山岭测试学校|sk_ops_|sk_svc_|1000/)
})
