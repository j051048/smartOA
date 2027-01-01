// Run with the dedicated mysql.ps1 -FormalTest fixture. The API, accounts and
// synthetic files stay local. This verifies application compatibility on an
// existing schema, separately from the Linux migration and restore rehearsals.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {closeSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {resolve} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {sampleBudget} from '../apps/miniapp/scripts/compiled-client.mjs'
import {template} from './formal-clearance-check.mjs'
import {pilotJava} from './pilot-java.mjs'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const base='.local/verification/',local=base+'formal/pilot/.local/'
assert.ok(process.argv.slice(2).every(arg=>['--released','--development'].includes(arg)) && process.argv.length<=3)
const released=!process.argv.includes('--development')
const dir=base+'formal/upgrade-'+(released?'8256330':'development')+'/'
const cfg=JSON.parse(readFileSync(local+'mysql-local.json','utf8'))
assert.deepEqual([cfg.port,cfg.database,cfg.username],[13356,'campus_office','campus_app'])
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  !/^(CAMPUS_|SPRING_|MYSQL|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|_JAVA_OPTIONS|LOADER_)/i.test(key)))
const hash=value=>createHash('sha256').update(value).digest('hex')
const old=base+(released?'release/bundles/rc3-8256330/api.jar':'scale/rc3-development.jar')
const current=base+'release/target/campus-api.jar'
const before=hash(readFileSync(old)),after=hash(readFileSync(current))
assert.equal(before,released?'cc45616e786d68ac9cf7601caef8e8c86f419672324fe63cb6db15db74d4e075':
  '5fffbd4d5ba30e106514a8743c1cbe5351300b53b403ecb7db68a09d1d551a13','Unexpected RC3 fixture')
assert.notEqual(before,after)
const server=readFileSync(local+'mysql-instance/data/auto.cnf','utf8').match(/server-uuid=([a-f0-9-]{36})/i)?.[1]
assert.ok(server)
function assertFixture(){
  const result=execFileSync(resolve('.local/mysql-8.4.13.1-winx64/bin/mysql.exe'),[
    '--no-defaults','--no-login-paths','--protocol=TCP','--host=127.0.0.1','--port=13356','--user=campus_app',
    '--database=campus_office','--ssl-mode=REQUIRED','--local-infile=0','--batch','-N','--raw'
  ],{input:'SELECT @@server_uuid,@@port',env:{...env,MYSQL_PWD:cfg.password},windowsHide:true,encoding:'utf8',timeout:12000})
  assert.equal(result.trim(),server+'\t13356','Unexpected MySQL fixture')
}

async function run(jar,sha256,version,check){
  assertFixture()
  assert.equal(hash(readFileSync(jar)),sha256)
  const socket=createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port=socket.address().port
  await new Promise(ok=>socket.close(ok))
  const log=openSync(dir+version+'.log','w')
  const child=spawn(pilotJava(),['-Dcampus.isolated-formal=true','-jar',resolve(jar),
    '--spring.profiles.active=local','--server.address=127.0.0.1','--server.port='+port,'--campus.risk.port=18010',
    '--spring.datasource.url=jdbc:mysql://127.0.0.1:13356/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED'
  ],{windowsHide:true,env:{...env,CAMPUS_MYSQL_PASSWORD:cfg.password},stdio:['ignore',log,log]})
  closeSync(log)
  const tokens={}
  async function api(user,path,body,expected=200){
    const multipart=body instanceof FormData
    const headers=multipart?{}:{'Content-Type':'application/json'}
    if(user)headers.Authorization='Bearer '+tokens[user]
    const response=await fetch('http://127.0.0.1:'+port+'/api/v1/'+path,{
      method:body?'POST':'GET',body:multipart?body:JSON.stringify(body),headers,
      redirect:'error',signal:AbortSignal.timeout(60000)})
    const data=response.headers.get('content-type')?.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())
    assert.equal(response.status,expected,user+' '+path+' '+response.status+' '+(data.message||''))
    return data
  }
  try{
    let status
    for(let i=0;i<200 && !status;i++){
      assert.equal(child.exitCode,null,'API stopped during startup, check the isolated log')
      await pause(250)
      status=await api(null,'status').catch(()=>null)
    }
    assert.deepEqual([status?.mode,status?.version],['local',version])
    console.log('PASS live API',version,sha256)
    const accounts=new Map(readFileSync(local+'campus-accounts.txt','utf8').replace(/^\uFEFF/,'')
      .trim().split(/\r?\n/).map(line=>line.split('\t')))
    for(const username of ['teacher','other','head','finance','leader','principal','root']){
      tokens[username]=(await api(null,'auth/login',{username,password:accounts.get(username)})).token
    }
    const result=await check(api)
    assert.equal(hash(readFileSync(jar)),sha256)
    return {version,sha256,...result}
  }finally{
    if(child.exitCode===null && child.signalCode===null){
      const stopped=once(child,'close')
      child.kill()
      await stopped
    }
  }
}

const invoice=readFileSync('output/图文财务审核联调/invoice.pdf')
const receipt=readFileSync('output/智能财务复核联调/corrected.pdf')
async function create(api){
  const getBudgetOptions=()=>api('teacher','budgets/options')
  const options=await getBudgetOptions()
  if(!options.version)await api('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,
    reason:'隔离版本兼容性测试',warningPercent:80,units:[{unitId:options.unitId,limitCents:50000000,
      projects:[{code:'EDU-01',name:'教学教研',limitCents:50000000}]}]})
  const policies='admin/material-policies'
  const [policy]=await api('root',policies)
  if(!policy.formal)await api('root',policies,{name:'隔离五类材料测试',formal:true,confirmFormal:true,
    basis:'合成案例，仅供隔离联调',baseVersion:policy.version,rules:template()})
  const amountCents=200000,category='procurement'
  const {ruleVersion}=await api('teacher','reimbursements/precheck',{category,amountCents})
  const upload=async (file,name)=>{
    const form=new FormData()
    form.append('file',new Blob([file],{type:'application/pdf'}),name+'.pdf')
    return (await api('teacher','attachments',form)).id
  }
  const data={title:'历史兼容性测试 '+randomUUID().slice(0,8),description:'教学展示台采购',category,amountCents,
    ruleVersion,...await sampleBudget({getBudgetOptions},amountCents)}
  const claim=await api('teacher','claims',{...data,requestId:randomUUID(),materialCodes:['invoice','receipt'],
    attachmentIds:[await upload(invoice,'invoice'),await upload(receipt,'receipt')]})
  const path='claims/'+claim.id
  const approve=(actor,stage)=>api(actor,path+'/decisions',{stage,decision:'approved',opinion:'隔离样本，已核实原件及金额。'})
  await approve('head',1)
  let report
  for(let i=0;i<160;i++){
    report=await api('finance',path+'/clearance')
    if(!report.waiting)break
    await pause(500)
  }
  assert.ok(!report.waiting && report.formal && report.items.some(item=>item.key.startsWith('receipt-')))
  for(const item of report.items)if(item.level!=='info'){
    assert.notEqual(item.level,'block')
    await api('finance',path+'/clearance',{key:item.key,token:item.token,decision:'manual',note:'合成材料已复核原件和全部明细。'})
  }
  await approve('finance',2)
  await approve('leader',3)
  const done=await approve('principal',4)
  assert.ok(done.state==='archived' && done.budget.state==='spent')
  const input={...data,description:'',attachmentIds:[await upload(invoice,'draft')],materialCodes:['invoice']}
  const draft=await api('teacher','claim-drafts',{...input,requestId:randomUUID()})
  assert.equal(draft.version,1)
  console.log('PASS RC3 created a cloud draft with attachment and separate four-approval sealed archive')
  return {draft,input,path}
}

async function verify(api,{draft,path},side){
  const edit='claim-drafts/'+draft.id
  const saved=await api('teacher',edit)
  assert.deepEqual(saved,draft)
  assert.equal(hash(await api('teacher','attachments/'+saved.attachments[0].id)),hash(invoice))
  await api('other',edit,undefined,403)
  const resource=path+'/archive-evidence'
  await api('teacher',resource,undefined,403)
  const {state,sha256,claim,archiveNo,parts,reviews}=await api('finance',resource)
  assert.equal(state,'sealed')
  const print=await api('teacher',path+'/archive-document',{kind:'print'})
  assert.deepEqual(print.claim,claim)
  assert.equal(print.sha256,sha256)
  assert.equal(parts.filter(p=>p.kind==='original').length,2)
  assert.ok(reviews.marks.length>0 && !reviews.missingPages.length)
  const zip=dir+side+'.zip'
  writeFileSync(zip,await api('finance',resource+'/package'))
  execFileSync('python',['-B','scripts/verify-archive.py',zip,'--sha256',sha256],{windowsHide:true,stdio:'pipe'})
  console.log('PASS',side,'cloud draft, owner restrictions, reprint, sealed ZIP and independent verifier',sha256)
  return {archiveNo,sha256,claim,parts,reviews}
}

async function main(){
  mkdirSync(dir,{recursive:true})
  let sample,sealed
  const first=await run(old,before,'1.0.0-rc.3',async api=>{
    sample=await create(api)
    sealed=await verify(api,sample,'before')
    return {draftVersion:sample.draft.version,archiveSha256:sealed.sha256}
  })
  const {release}=JSON.parse(readFileSync('version-baseline.json','utf8'))
  const next=await run(current,after,release,async api=>{
    const reopened=await verify(api,sample,'after')
    assert.deepEqual(reopened,sealed,'Frozen evidence, sheet or reviews changed during upgrade')
    const {input,draft}=sample
    const path='claim-drafts/'+draft.id
    const edit={...input,description:'升级后补齐报账事由',version:draft.version}
    const updated=await api('teacher',path,{...edit,requestId:randomUUID()})
    assert.deepEqual(updated.attachments,draft.attachments)
    assert.equal(updated.version,draft.version+1)
    assert.equal(updated.description,edit.description)
    await api('teacher',path,{...edit,requestId:randomUUID()},409)
    assert.deepEqual(await api('teacher',path),updated)
    console.log('PASS unchanged historical evidence and current draft continuation with stale edit rejected')
    await api('teacher',path+'/discard',{version:updated.version})
    return {draftVersion:updated.version,archiveSha256:reopened.sha256}
  })
  const summary={passed:true,finished:new Date().toISOString(),source:released?'8256330':'RC3 development',
    first,next,parts:sealed.parts.length,marks:sealed.reviews.marks.length,
    preserved:['draft fields and attachment bytes','version conflict','sealed evidence','reviews','historical print','ZIP verifier']}
  writeFileSync(dir+'result.json',JSON.stringify(summary,null,2)+'\n')
  console.log('PASS',dir+'result.json')
}
main().catch(error=>{
  console.error(error.message.slice(0,240),error.stack?.split('\n').filter(l=>l.includes('rc-archive-upgrade-check')).slice(0,3))
  process.exitCode=1
})
