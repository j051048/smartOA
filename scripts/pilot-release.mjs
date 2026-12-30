// Runs versioned, built artifacts against an isolated, fixed loopback database. No production mode.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {join} from 'node:path'
import {once} from 'node:events'
import {readFileSync,existsSync,mkdirSync,openSync,closeSync,realpathSync,symlinkSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {createServer} from 'node:net'
import {verify,pilot,work,root,runtime} from './pilot-package.mjs'
import {site} from './pilot-site.mjs'

const [name,mode='check',...selected]=process.argv.slice(2)
assert.ok(['run','verify','check','serve'].includes(mode))
process.chdir(root)
const {dir,files}=verify(name)
const scenario=join(work,'scenarios')
const local=join(pilot,'.local')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  !/^(CAMPUS_|SPRING_|LOADER_|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|PYTHON|UVICORN_|NODE_OPTIONS)/i.test(k)))
const test={...env,CAMPUS_RELEASE_QA:'1',CAMPUS_SCHEMA_CHECK:'1',CAMPUS_PORT:'18180'}
mkdirSync(scenario,{recursive:true})
const services=[],servers=[]
const address='127.0.0.1'
const log=(key)=>openSync(join(scenario,key+'.log'),'w')
async function execute(exe,args,key,extra,timeout=240000) {
  const fd=log(key)
  try{
    const proc=spawn(exe,args,{cwd:root,windowsHide:true,env:extra,stdio:['ignore',fd,fd],timeout})
    const [exit]=await once(proc,'exit')
    if(exit!==0)throw Error(key+' failed. Inspect local release/scenarios/'+key+'.log')
    console.log('PASS',key)
  }finally{closeSync(fd)}
}
const pwsh=(script,args,key)=>execute('pwsh.exe',['-NoProfile','-File','scripts/'+script+'.ps1',...args],key,env)
async function waitFor(child,url) {
  for(let n=0;n<100;n++){
    assert.equal(child.exitCode,null,'Service stopped before readiness')
    try{
      const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)})
      if(res.ok){await res.text();return}
    }catch{}
    await sleep(300)
  }
  throw Error('Not ready: '+url)
}
function launch(key,exe,args,cwd,extra=env){
  const fd=log(key)
  try{
    const proc=spawn(exe,args,{cwd,windowsHide:true,env:extra,stdio:['ignore',fd,fd]})
    services.push(proc)
    return proc
  }finally{closeSync(fd)}
}
function link(file,source){
  if(!existsSync(file))symlinkSync(source,file,'junction')
  assert.equal(realpathSync(file),realpathSync(source))
}
async function start(){
  async function checkPort(port) {
    const probe=createServer().listen(port,address)
    await once(probe,'listening')
    await new Promise(ok=>probe.close(ok))
  }
  for(const port of [18110,15173,15174]) await checkPort(port)
  // Never reuse an existing listener. Only the child launched here receives admission requests.
  try { await checkPort(18180) }
  catch(e) {
    if(e.code!=='EADDRINUSE') throw e
    await checkPort(18181)
    test.CAMPUS_PORT='18181'
    console.log('Isolated API uses 18181 because 18180 is occupied')
  }
  const apiPort=Number(test.CAMPUS_PORT)
  await pwsh('mysql',['-Action','start','-ReleaseTest'],'release-database')
  const cfg=JSON.parse(readFileSync(join(local,'mysql-local.json'),'utf8'))
  assert.ok(cfg.port===13366 && cfg.database==='campus_office' && cfg.username==='campus_app')
  const cwd=join(pilot,'versions',name)
  mkdirSync(cwd,{recursive:true})
  mkdirSync(join(local,'ocr-runtime'),{recursive:true})
  link(join(local,'ocr-runtime/official_models'),runtime.models)
  link(join(local,'ocr-venv'),join(root,'.local/ocr-venv'))
  link(join(cwd,'services'),join(dir,'services'))
  link(join(cwd,'.local'),local)
  const risk=launch('release-risk',runtime.python,['-B','-m','uvicorn','services.risk.app:app','--host',address,
    '--port','18110','--no-access-log'],cwd)
  await waitFor(risk,'http://127.0.0.1:18110/health')
  // Reopen the isolated pilot under the explicit container demo profile on the second pass.
  const demo=mode==='verify'
  const api=launch('release-api',runtime.java,['-jar',join(dir,'api.jar'),'--spring.profiles.active='+(demo?'demo':'local'),
    '--server.address=127.0.0.1','--server.port='+apiPort,'--campus.risk.port=18110',
    ...demo?[]:['--spring.datasource.url=jdbc:mysql://127.0.0.1:13366/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&connectTimeout=5000&sslMode=REQUIRED']],
    cwd,{...env,CAMPUS_MYSQL_PASSWORD:cfg.password,...demo?{CAMPUS_ENV:'demo',CAMPUS_CONTAINER:'true',CAMPUS_DEMO_DB_PORT:'13366'}:{}})
  await waitFor(api,'http://127.0.0.1:'+apiPort+'/api/v1/status')
  for(const [prefix,port] of [['web',15173],['mobile',15174]]){
    const assets=files.filter(f=>f.startsWith(prefix+'/')).map(f=>f.slice(prefix.length+1))
    servers.push(await site(join(dir,prefix),assets,port,apiPort))
    const origin='http://127.0.0.1:'+port
    const html=await (await fetch(origin+'/')).text()
    assert.match(html,/<script/)
    for(const [,path] of html.matchAll(/(?:href|src)="(\/[^"]+)"/g)){
      assert.equal((await fetch(origin+path)).status,200,'Missing asset '+path)
    }
    assert.equal((await fetch(origin+'/api/v1/auth/me')).status,401)
    const status=await (await fetch(origin+'/api/v1/status')).json()
    assert.equal(status.mode,'local')
    assert.equal(status.environment,demo?'demo':undefined)
    assert.equal((await fetch(origin+'/api/v1/status',{headers:{origin:'https://example.invalid'}})).status,403)
    assert.equal((await fetch(origin+'/index.html',{method:'POST'})).status,405)
    for(const path of ['/manifest.json','/api.jar','/.local/campus-accounts.txt','/services/risk/app.py'])
      assert.equal((await fetch(origin+path)).status,404)
    console.log('PASS',prefix,origin,'assets and private paths')
  }
}
async function stop(){
  for(const server of servers){server.close();server.closeAllConnections()}
  for(const child of services.reverse())if(child.exitCode===null && !child.signalCode){
    const closed=once(child,'exit')
    child.kill()
    await closed
  }
}
async function check(){
  await pwsh('smoke',['-ReleaseTest'],'smoke')
  const specs={access:['access-check.mjs'],workbench:['workbench-check.cjs'],leave:['leave-check.cjs',mode],
    venue:['venue-check.cjs',mode],repair:['repair-check.cjs',mode],announcement:['announcement-ui.cjs',mode],
    risk:['risk-center-check.cjs','inspect'],meeting:['meeting-ui.cjs',mode,'rotation'],budget:['reconcile-budgets.mjs'],
    'mobile-admin':['mobile-admin-check.mjs',mode],'teacher-delivery':['teacher-delivery.cjs',mode],
    onboarding:['onboarding-check.cjs',mode],console:['console-ui.cjs',mode==='run'?'seed':mode]}
  const failures=[]
  for(const key of selected.length?selected:mode==='check'?['workbench','budget']:Object.keys(specs)){
    assert.ok(Object.hasOwn(specs,key),'Unknown scenario')
    const [script,...args]=specs[key]
    try{await execute(process.execPath,['scripts/'+script,...args],key,test,key==='meeting'?330000:key==='console'?180000:120000)}
    catch(e){console.error(e.message);failures.push(key)}
  }
  assert.equal(failures.length,0,'Failed: '+failures.join(', '))
}
try{
  await start()
  if(mode==='serve'){
    console.log('Isolated pilot, Ctrl+C to stop.')
    await new Promise((ok,fail)=>{
      process.once('SIGINT',ok)
      process.once('SIGTERM',ok)
      for(const proc of services)proc.once('exit',()=>fail(Error('Pilot service exited')))
    })
  }else await check()
} finally {await stop()}
