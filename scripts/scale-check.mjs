// Offline, synthetic records only. Started by scale-check.ps1 inside the dedicated 13416 fixture.
import assert from 'node:assert/strict'
import {pilotJava} from './pilot-java.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {existsSync,openSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createServer} from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {once} from 'node:events'
import {createHash,randomUUID} from 'node:crypto'

const base=process.argv.includes('--baseline')
const dir='.local/verification/scale',pilot=dir+'/pilot',local=pilot+'/.local'
const cfg=JSON.parse(readFileSync(local+'/mysql-local.json','utf8'))
assert.equal(cfg.port,13416)
assert.equal(cfg.database,'campus_office')
assert.equal(cfg.username,'campus_app')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(CAMPUS_|MYSQL|SPRING_|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|LOADER_)/i.test(k)))
const longRun=process.argv.includes('--sustained-only')
const jar=longRun?resolve(dir,'sustained-api.jar'):resolve('.local/verification/release/',base?'bundles/rc3-8256330/api.jar':'target/campus-api.jar')
const report={artifact:createHash('sha256').update(readFileSync(jar)).digest('hex'),started:new Date().toISOString(),metrics:{}}
if(base)assert.equal(report.artifact,'cc45616e786d68ac9cf7601caef8e8c86f419672324fe63cb6db15db74d4e075','Unexpected RC3 reference artifact')
function sql(input){
  const op=spawnSync(resolve('.local/mysql-8.4.13.1-winx64/bin/mysql.exe'),[
    '--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1','--port=13416','--user=campus_app',
    '--database=campus_office','--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--local-infile=0','--batch','-N','--raw'
  ],{env:{...env,MYSQL_PWD:cfg.password},windowsHide:true,input,encoding:'utf8',timeout:420000})
  if(op.status!==0)throw Error(op.stderr?.slice(-480)||'mysql fixture unavailable')
  return op.stdout.trim()
}
// Windows MySQL may encode a non-ASCII datadir with the system code page.
const uuid=readFileSync(local+'/mysql-instance/data/auto.cnf','utf8').match(/server-uuid=([a-f0-9-]{36})/i)?.[1]
assert.ok(uuid && sql('SELECT @@server_uuid')===uuid,'Wrong MySQL fixture')
assert.equal(sql('SELECT @@port'),'13416')
// Test server only. MySQL digest text replaces literals with placeholders.
function readMetrics(kind){
  if(!cfg.rootPassword || !uuid || sql('SELECT @@server_uuid')!==uuid)return []
  const input=kind==='health'?
    "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected','Innodb_row_lock_current_waits','Aborted_clients');"+
    "SELECT 'Innodb_deadlocks',COUNT FROM information_schema.innodb_metrics WHERE NAME='lock_deadlocks' AND STATUS='enabled';"
    :`SELECT SUBSTRING(DIGEST_TEXT,1,110),COUNT_STAR,ROUND(SUM_TIMER_WAIT/1000000000),
      ROUND(MAX_TIMER_WAIT/1000000000),SUM_ROWS_EXAMINED
    FROM performance_schema.events_statements_summary_by_digest
    WHERE SCHEMA_NAME='campus_office' AND DIGEST_TEXT REGEXP '^(SELECT|WITH)'
    ORDER BY SUM_TIMER_WAIT DESC LIMIT 12`
  const op=spawnSync(resolve('.local/mysql-8.4.13.1-winx64/bin/mysql.exe'),[
    '--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1','--port=13416','--user=root',
    '--ssl-mode=REQUIRED','--default-character-set=utf8mb4','--local-infile=0','--batch','-N','--raw'
  ],{env:{...env,MYSQL_PWD:cfg.rootPassword},windowsHide:true,input,encoding:'utf8',timeout:10000})
  if(kind==='health') {
    assert.equal(op.status,0,'Cannot read local MySQL performance counters')
    return op.stdout.trim()
  }
  if(op.status!==0)return []
  return op.stdout.trim().split('\n').filter(Boolean).map(row=>{
    const [statement,count,totalMs,maxMs,examined]=row.trim().split('\t')
    return {statement,count:Number(count),totalMs:Number(totalMs),maxMs:Number(maxMs),examined:Number(examined)}
  })
}
const slowStatements=()=>readMetrics('digest')
function health(){
  const rows=readMetrics('health')
  assert.equal(typeof rows,'string','Missing isolated test DB monitoring account')
  const status=Object.fromEntries(rows.split(/\r?\n/).map(row=>{
    const [k,v]=row.split('\t')
    return [k,Number(v)]
  }))
  for(const key of ['Threads_connected','Aborted_clients','Innodb_deadlocks','Innodb_row_lock_current_waits']){
    assert.ok(Number.isFinite(status[key]),'Missing test performance counter '+key)
  }
  return status
}
function seed(){
  assert.equal(sql("SELECT code FROM campus_school WHERE id=1"),'CAMPUS_PILOT')
  const seeded=Number(sql("SELECT COUNT(*) FROM campus_org_unit WHERE code LIKE 'SCALE!_%' ESCAPE '!'"))
  const done=Number(sql("SELECT COUNT(*) FROM campus_archive WHERE claim_no LIKE 'BX-S%'"))
  assert.ok([0,100].includes(seeded)&&done%10000===0&&done<=100000)
  const [prep,batch]=readFileSync('scripts/scale-data.sql','utf8').replaceAll('\r','').split('-- BATCH')
  if(!seeded) assert.equal(sql('SELECT COUNT(*) FROM campus_claim_revision'),'0')
  let query=seeded?prep.split('START TRANSACTION;')[0]:prep
  for(let i=done;i<100000;i+=10000)query+='\nSET @offset='+i+';\n'+batch
  if(done<100000)sql(query)
  const counts=sql(`SELECT (SELECT COUNT(*) FROM campus_user WHERE id BETWEEN 10000 AND 19999),
    (SELECT COUNT(*) FROM campus_archive WHERE claim_no LIKE 'BX-S%'),
    (SELECT COUNT(*) FROM campus_approval_record WHERE revision_id BETWEEN 100000 AND 199999)`)
  assert.equal(counts,'10000\t100000\t400000')
  console.log('PASS 100 departments, 10000 teachers, 100000 legacy archives, 400000 decisions')
}
// Additional year with disjoint ids. Existing traffic and the 2024 comparison corpus remain intact.
function extendedHistory() {
  const count=()=>Number(sql("SELECT COUNT(*) FROM campus_archive WHERE claim_no LIKE 'BX-L%'"))
  const done=count()
  assert.ok(Number.isInteger(done) && done>=0 && done%10000===0 && done<=400000)
  const [prep,batch]=readFileSync('scripts/scale-data.sql','utf8').replaceAll('\r','').split('-- BATCH')
  for(let i=done;i<400000;i+=10000) {
    const base=1000000+i
    assert.equal(sql('SELECT COUNT(*) FROM campus_claim_revision WHERE id BETWEEN '+base+' AND '+(base+9999)),'0')
    sql(prep.split('START TRANSACTION;')[0]+"\nSET @series='BX-L', @origin='2023-01-01', @first=1000000, @offset="+i+';\n'+batch)
    if(i%50000===40000)console.log('Historical archives added',i+10000)
  }
  assert.equal(count(),400000)
  assert.equal(sql('SELECT COUNT(*) FROM campus_approval_record WHERE revision_id BETWEEN 1000000 AND 1399999'),'1600000')
  report.synthetic={archives:500000,signatures:2000000,teachers:10000}
  console.log('PASS 500000 historical archives from two years, 2000000 historical approvals')
}
async function soakOnly(api,log){
  const minutes=Number(process.argv.find(s=>s.startsWith('--minutes='))?.split('=')[1])
  assert.ok(Number.isInteger(minutes)&&minutes>=1&&minutes<=60)
  const page='claims/archive/page?'
  const tasks=[
    async()=>assert.ok((await api('teacher','workbench?view=home')).claimTotals),
    async()=>assert.equal((await api('finance',page+'keyword=DA-S00000000001')).total,1),
    async()=>assert.ok((await api('finance','claims?scope=pending&page=1&size=12')).page),
    async()=>assert.deepEqual((await api('other','workbench?view=home')).pending,[]),
    async()=>assert.ok((await api('teacher','budgets/options')).version)]
  const read=i=>tasks[i%tasks.length]()
  for(const clients of [50,100,200]) await measure('mixed'+clients,clients*2,clients,read,false)
  const {sustained}=await import('./scale-stability.mjs')
  await sustained({minutes,measure,read,report,health,log})
  report.reads=slowStatements()
  writeFileSync(dir+'/sustained.json',JSON.stringify(report,null,2)+'\n')
}
function summary(samples,elapsed) {
  samples.sort((a,b)=>a-b)
  const quantile=q=>Math.round(samples[Math.ceil(samples.length*q)-1])
  return {samples:samples.length,p50ms:quantile(.5),p95ms:quantile(.95),p99ms:quantile(.99),maxMs:quantile(1),perSecond:+(1000*samples.length/elapsed).toFixed(2)}
}
async function measure(name,count,workers,fn,warmup=true) {
  if(warmup)await fn(0)
  const times=[],start=performance.now()
  let next=0
  await Promise.all(Array.from({length:workers},async()=>{
    while(next<count){
      const i=next++,t=performance.now()
      await fn(i)
      times.push(performance.now()-t)
    }
  }))
  const stats=report.metrics[name]={workers,...summary(times,performance.now()-start)}
  console.log('PASS',name,JSON.stringify(stats))
}
async function run(){
  const portProbe=createServer().listen(0,'127.0.0.1')
  await once(portProbe,'listening')
  const {port}=portProbe.address()
  await new Promise(ok=>portProbe.close(ok))
  const log=openSync(dir+'/api.log','w')
  const soak=process.argv.some(s=>/^--minutes=[1-9]/.test(s))
  const gcFlags=soak?['-Xlog:gc:file=../scale-gc.log:uptimemillis:filecount=0']:[]
  const child=spawn(pilotJava(),['-Xmx640m',...gcFlags,'-jar',jar,
    '--spring.profiles.active=local','--server.address=127.0.0.1','--server.port='+port,'--campus.risk.port=18417',
    '--spring.datasource.url=jdbc:mysql://127.0.0.1:13416/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED'
  ],{env:{...env,CAMPUS_MYSQL_PASSWORD:cfg.password},cwd:pilot,stdio:['ignore',log,log],windowsHide:true})
  const tokens={}
  async function api(who,path,body,expected=200,method){
    const data=body instanceof FormData
    const r=await fetch('http://127.0.0.1:'+port+'/api/v1/'+path,{method:method??(body?'POST':'GET'),redirect:'error',
      headers:{...who?{Authorization:'Bearer '+tokens[who]}:{},...body&&!data?{'Content-Type':'application/json'}:{}},
      body:data?body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(90000)})
    const value=r.headers.get('content-type')?.includes('json')?await r.json():Buffer.from(await r.arrayBuffer())
    assert.ok([expected].flat().includes(r.status),who+' '+path+' HTTP '+r.status+' '+(value?.message||''))
    return Array.isArray(expected)?{status:r.status,value}:value
  }
  try {
    const accounts=local+'/campus-accounts.txt'
    for(let n=0;n<180;n++){
      assert.equal(child.exitCode,null,'Check isolated scale/api.log')
      if(existsSync(accounts))try{if((await api(null,'status')).mode==='local')break}catch{}
      await sleep(300)
    }
    assert.equal((await api(null,'status')).mode,'local')
    if(soak)console.log("Load counters ready",health())
    seed()
    const passwords=new Map(readFileSync(accounts,'utf8').trim().split(/\r?\n/).map(l=>l.split('\t')))
    for(const username of ['root','admin','teacher','other','head','finance','leader','principal']){
      tokens[username]=(await api(null,'auth/login',{username,password:passwords.get(username)})).token
    }
    if(longRun || process.argv.includes('--large'))extendedHistory()
    if(longRun)return await soakOnly(api,dir+'/scale-gc.log')
    if(process.argv.includes('--people')){
      // Unique synthetic accounts, established via the same local admin/login API as any other user.
      // Never reuse actual staff credentials. Disable every successfully created account in finally.
      const unitId=(await api('teacher','auth/me')).unitId
      const people=[], profiles=new Map()
      try {
        for(let i=0;i<200;i++){
          const username='peak_'+randomUUID().replaceAll('-','').slice(0,16)
          const password=randomUUID()
          const profile={roles:['teacher'],name:'隔离压测教师'+i,unitId}
          const account=await api('root','admin/users',{username,password,...profile,enabled:true})
          profiles.set(account.id,profile)
          const login=await api(null,'auth/login',{username,password})
          assert.equal(login.user.id,account.id)
          tokens[username]=login.token
          people.push(username)
          if(people.length%50===0)console.log('Created',people.length,'isolated accounts')
        }
        assert.equal(new Set(people.map(name=>tokens[name])).size,200)
        for(const workers of [50,100,200]){
          await measure('distinctHome'+workers,workers*2,workers,async i=>{
            const data=await api(people[i%workers],'workbench?view=home')
            assert.deepEqual(data.mine,[])
            assert.deepEqual(data.pending,[])
            assert.ok(!data.latestDraft)
          },false)
        }
        report.reads=slowStatements()
      }finally{
        for(const [id,profile] of profiles)await api('root','admin/users/'+id,{...profile,enabled:false},200,'PUT')
        console.log('Disabled',profiles.size,'isolated accounts')
      }
      writeFileSync(dir+'/people.json',JSON.stringify(report,null,2)+'\n')
      return
    }
    if(process.argv.includes('--profile')){
      await measure('homeProfile',6,1,async()=>assert.ok(await api('teacher','workbench?view=home')))
      await measure('queueProfile',6,1,async()=>assert.ok((await api('finance','claims?scope=pending&page=1')).page))
      report.reads=slowStatements()
      writeFileSync(dir+'/profile.json',JSON.stringify(report,null,2)+'\n')
      return
    }
    await measure('directory',5,1,async()=>assert.ok((await api('root','admin/directory')).users.length>=10200))
    if(!base)await measure('adminSummary',5,1,async()=>{
      const data=await api('root','admin/console')
      assert.ok(data.teachers>=10000 && data.staff>=10200 && data.teachingUnits>=100)
      assert.ok(data.affected<=data.teachers-10000)
      assert.ok(Buffer.byteLength(JSON.stringify(data))<4096,'Avoid sending the full staff/route listing to the dashboard')
    })
    await measure('onboarding',5,1,async()=>{
      const report=await api('root','admin/onboarding')
      const units=report.units.filter(u=>u.name.startsWith('压测部门'))
      assert.equal(units.length,100)
      assert.ok(units.every(u=>u.teachers===100&&u.routed===100&&u.coverage.passed===u.coverage.total&&u.coverage.total>=500))
    })
    await measure('route',50,10,async i=>{
      const r=await api('root','admin/approval-center/preview',{ownerId:10000+i,category:'service',amountCents:1200})
      assert.deepEqual(r.steps.map(s=>s.stage),[1,2,3,4])
    })
    await measure('teacherWorkbench',8,2,async()=>assert.ok((await api('teacher','workbench')).pending))
    if(!base){
      const pref='workbench/preferences', before=await api('teacher',pref)
      const next=await api('teacher',pref,{view:'all',revision:before.revision,keys:['claim','food']})
      assert.deepEqual((await api('teacher',pref)).keys,['claim','food'])
      await api('teacher',pref,{view:'all',revision:before.revision,keys:[]},409)
      await api('teacher',pref+'?view=finance',null,403)
      assert.deepEqual((await api('other',pref)).keys,[])
      const order=pref+'?view=todo_order',sort=await api('teacher',order)
      const changed=await api('teacher',pref,{view:'todo_order',revision:sort.revision,keys:['time']})
      assert.deepEqual((await api('teacher',order)).keys,['time'])
      await api('teacher',pref,{view:'todo_order',revision:sort.revision,keys:['smart']},409)
      await api('teacher',pref,{view:'todo_order',revision:changed.revision,keys:['claim']},400)
      assert.deepEqual((await api('other',order)).keys,[])
      assert.deepEqual(await api('teacher',pref),next)
      await api('teacher',pref,{view:'todo_order',revision:changed.revision,keys:sort.keys.length?sort.keys:['smart']})
      await api('teacher',pref,{view:'all',revision:next.revision,keys:before.keys})
      console.log('PASS cross-device preferences, conflict and identity isolation')
      await measure('teacherHome',24,4,async()=>assert.ok((await api('teacher','workbench?view=home')).claimTotals))
      await (await import('./scale-actions.mjs')).verify({api,measure,sql,report,health,log:dir+'/scale-gc.log'})
      await (await import('./scale-ui.mjs')).verifyUI({port,tokens,dir,report})
      report.reads=slowStatements()
    }
    writeFileSync(dir+'/'+(base?'baseline':'results')+'.json',JSON.stringify(report,null,2)+'\n')
  }finally{if(child.exitCode===null){child.kill();await once(child,'exit')}}
}
run().catch(e=>{console.error(e.message,e.stack?.split('\n').filter(l=>l.includes('scale-')).slice(0,4));process.exitCode=1})
