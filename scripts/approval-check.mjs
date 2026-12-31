// Dedicated local pilot. No production credentials, existing claims or user files.
import {pilotJava} from './pilot-java.mjs'
import { readFileSync, openSync, existsSync, writeFileSync, unlinkSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID as key } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { samplePdf } from '../apps/miniapp/scripts/sample-pdf.mjs'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const apiBuild=process.env.CAMPUS_QA_BUILD==='release'?'.local/verification/release/target':'apps/api/target'
const reservation=createServer()
await new Promise((ok,fail)=>reservation.once('error',fail).listen(0,'127.0.0.1',ok))
const port=reservation.address().port
await new Promise(ok=>reservation.close(ok))
process.env.CAMPUS_PORT=String(port)
const {compiledClient,sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
const dir='.local/verification/approvals', pilot=dir+'/pilot'
const cfg=JSON.parse(readFileSync(pilot+'/.local/mysql-local.json','utf8'))
assert.equal(cfg.port,13336)
const origin='http://127.0.0.1:'+port+'/api/v1/'
const tokens={}, passwords=new Map()
const {api}=compiledClient(()=>samplePdf(2))
const roots=['teacher','head','finance','leader','principal','other','admin','root','vendor','otherhead']
import { extra } from './approval-extra.mjs'
async function raw(user,path,body,expected=200,method=body?'POST':'GET'){
  const headers=body instanceof FormData ? {} : {'Content-Type':'application/json'}
  if(user)headers.Authorization='Bearer '+tokens[user]
  const response=await fetch(origin+path,{method,headers,body:body instanceof FormData?body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(60000),redirect:'error'})
  const data=response.headers.get('content-type')?.includes('json')?await response.json():Buffer.from(await response.arrayBuffer())
  const info=user+' '+path+' '+response.status+' '+(data.message||'')
  if(Array.isArray(expected)){
    assert.ok(expected.includes(response.status),info)
    return {status:response.status,data}
  }
  assert.equal(response.status,expected,info)
  return data
}
async function setup(child){
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('Dedicated local test service failed to start')
    if(existsSync(pilot+'/.local/campus-accounts.txt')){
      try{if((await raw(null,'status')).mode==='local')break}catch{}
    }
    await pause(250)
  }
  for(const line of readFileSync(pilot+'/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/)){
    const [u,p]=line.split('\t');passwords.set(u,p)
  }
  for(const u of roots)tokens[u]=(await raw(null,'auth/login',{username:u,password:passwords.get(u)})).token
  await api.login('teacher',passwords.get('teacher'))
  const options=await api.getBudgetOptions()
  if(!options.version){
    await raw('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'合成组织联调',warningPercent:80,
      units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'EDU-01',name:'教学教研',limitCents:50000000}]}]})
  }
}

// Use the real template and real XLSX reader. Never put test passwords on the command line.
const workbook=(template,rows)=>execFileSync('python',['-c',`
from openpyxl import load_workbook
from io import BytesIO
import sys,json,base64
data=json.loads(sys.stdin.buffer.read())
b=load_workbook(BytesIO(base64.b64decode(data['template'])))
for i,row in enumerate(data['rows'],2):
    for j,value in enumerate(row,1): b.worksheets[0].cell(i,j,value)
out=BytesIO()
b.save(out)
sys.stdout.buffer.write(out.getvalue())
`],{input:JSON.stringify({template:template.toString('base64'),rows}),windowsHide:true,stdio:['pipe','pipe','pipe']})
const upload=(data,digest)=>{
  const form=new FormData()
  form.append('file',new Blob([data]),'staff.xlsx')
  if(digest)form.append('digest',digest)
  return form
}
const base='admin/approval-center', staff='admin/staff-import/'
const center=(path='',body,code)=>raw('root',base+path,body,code)
const shift=(now,minutes)=>new Date(Date.parse(now+':00Z')+minutes*60000).toISOString().slice(0,16)
async function create(previous){
  const check=await api.precheck('procurement',12850)
  return api.submitClaim({...await sampleBudget(api,12850),requestId:key(),category:'procurement',amountCents:12850,
    ...(previous?{previousId:previous.id,resubmissionNote:'已重新核对并替换原件'}:{}),
    title:'教研组办公用品 · 联调 '+key().slice(0,6),description:'教研活动文具采购，合成测试凭证。',
    attachmentIds:[(await api.uploadAttachment('approval.pdf')).id],ruleVersion:check.ruleVersion,materialCodes:['voucher']})
}
const decide=(who,c,stage,code)=>raw(who,'claims/'+c.id+'/decisions',{stage,decision:'approved',opinion:'已核实'},code)
async function verify(){
  await raw('teacher',base,null,403)
  await raw('admin',staff+'template',null,403)
  await raw('admin',base+'/routes',{},403)
  if(process.argv.includes('--payments')){
    const p=await raw('root','admin/payment-policy')
    if(p.mode!=='strict'||p.cashierId!=null)
      await raw('root','admin/payment-policy',{mode:'strict',cashierId:null,version:p.version},200,'PUT')
  }
  const {users,units}=await raw('root','admin/directory')
  const find=name=>users.find(u=>u.username===name)
  const unitId=find('teacher').unitId
  const code=id=>units.find(u=>u.id===id).code
  const batch=key().slice(0,6)
  const row=(role,name,roles,unit=unitId)=>[role+batch,name,code(unit),roles,key(),'是']
  const rows=[row('head','曾主任','部门负责人'),row('proxy','杨主任','经办教师、部门负责人'),
    row('leader','叶校长','分管领导',find('other').unitId),row('review','江会计','财务人员'),row('school','林校长','校领导')]
  const template=await raw('root',staff+'template')
  writeFileSync(dir+'/staff-template.xlsx',template)
  const wrong=workbook(template,[rows[0],rows[0],['teacher','错误行','UNKNOWN','超级管理员','1','是']])
  const invalid=await raw('root',staff+'preview',upload(wrong))
  assert.equal(invalid.invalid,3)
  assert.ok(!invalid.digest)
  const valid=workbook(template,rows)
  await raw('teacher',staff+'preview',upload(valid),403)
  const preview=await raw('root',staff+'preview',upload(valid))
  assert.equal(preview.valid,5)
  assert.ok(!JSON.stringify(preview).includes(rows[0][4]))
  await raw('root',staff+'confirm',upload(wrong,preview.digest),409)
  const confirm=()=>raw('root',staff+'confirm',upload(valid,preview.digest))
  const [result,retry]=await Promise.all([confirm(),confirm()])
  assert.deepEqual(result,retry)
  assert.equal(result.created,5)
  assert.equal((await raw('root',staff+'preview',upload(valid))).invalid,5)
  const [headId,agentId,leaderId,financeId,schoolId]=result.userIds
  for(const [i,who] of ['newhead','agent','newleader','newfinance','newschool'].entries()){
    tokens[who]=(await raw(null,'auth/login',{username:rows[i][0],password:rows[i][4]})).token
    assert.equal((await raw(who,'auth/me')).id,result.userIds[i])
  }
  console.log('PASS XLSX template, errors, no password echoes, changed file blocked, concurrent confirm once, five new logins')
  const route=c=>c.routes.find(r=>r.unitId===unitId)
  const save=(version,approvers,code)=>center('/routes',{unitId,version,approvers,reason:'教研组审批岗位轮换'},code)
  const version=route(await center()).version
  await save(version,[find('otherhead').id,null,null,null],400)
  await save(version,[headId,financeId,leaderId,headId],400)
  const set=[headId,null,leaderId,null]
  const a=await save(version,[headId,financeId,leaderId,schoolId])
  assert.equal(route(a).version,version+1)
  await save(version,set,409)
  const disable=id=>raw('root','admin/users/'+id,{name:'轮换人员',unitId,roles:['department_head'],enabled:false},409,'PUT')
  await disable(headId)
  const c=await create()
  const tasks=(data,claim)=>data.tasks.filter(t=>t.module==='claim'&&t.objectId===claim.id).sort((a,b)=>a.stage-b.stage)
  const b=await save(version+1,set)
  assert.deepEqual(tasks(b,c).map(t=>t.userId),[headId,financeId,leaderId,schoolId])
  const delegate={unitId,stage:1,userId:headId,agentId,start:shift(a.now,-1),end:shift(a.now,15),reason:'短期外出'}
  await center('/delegates',{...delegate,userId:agentId},400)
  const active=await center('/delegates',delegate)
  const current=active.delegates[0]
  assert.equal(current.status,'active')
  const rehearsal=async()=> (await raw('root','admin/onboarding')).units.find(u=>u.id===unitId).applicants
  const first=await rehearsal(), normal=first.find(a=>a.id===find('teacher').id), self=first.find(a=>a.id===agentId)
  assert.equal(normal.current.length,4)
  assert.ok(normal.current[0].includes(rows[1][0]) && normal.path[0].includes(rows[0][0]))
  assert.ok(self.head && self.current[0].includes(rows[0][0]))
  assert.deepEqual(self.current,self.path)
  await center('/delegates',{...delegate,userId:agentId,agentId:headId},409)
  await disable(agentId)
  await decide('newhead',c,1,403)
  await raw('newhead','attachments/'+c.attachments[0].id,null,403)
  assert.equal((await raw('agent','claims/'+c.id)).canDecide,true)
  const signed=await decide('agent',c,1)
  assert.equal(signed.records[0].actorName,rows[1][1])
  // The same agent also has the teacher role. A claim submitted by this agent stays
  // with the original department head, even when the agency is already in force.
  await api.login(rows[1][0],rows[1][4])
  const own=await create()
  assert.equal(own.submitterId,agentId)
  assert.equal(tasks(await center(),own)[0].effectiveId,headId)
  await decide('agent',own,1,403)
  await center('/handover',{keys:[tasks(await center(),own)[0].key],toId:agentId,reason:'拒绝自审'},409)
  await decide('newhead',own,1)
  await api.login('teacher',passwords.get('teacher'))
  await decide('finance',own,2)
  await decide('newleader',own,3)
  assert.equal((await decide('principal',own,4)).state,'archived')
  console.log('PASS agent submits own claim, original head handles, self-approval and self-transfer blocked',own.id)
  const revoked=await center('/delegates/'+current.id+'/revoke',{reason:'已返岗'})
  assert.equal(revoked.delegates[0].status,'revoked')
  const after=(await rehearsal()).find(a=>a.id===normal.id)
  assert.deepEqual(after.current,normal.path)
  console.log('PASS onboarding predicts active proxy, self exclusion and post-revocation route')
  await decide('finance',c,2,403)
  await decide('newfinance',c,2)
  await decide('leader',c,3,403)
  await decide('newleader',c,3)
  const archive=await decide('newschool',c,4)
  assert.equal(archive.state,'archived')
  assert.deepEqual(archive.records.map(r=>r.actorName),[1,3,2,4].map(i=>rows[i][1]))
  assert.equal(archive.budget.state,'spent')
  console.log('PASS miniapp -> pinned route -> proxy signature -> finance -> cross-unit supervisor -> archive and budget',archive.archiveNo)
  const d=await create(), e=await create()
  const hand=(keys,toId,code)=>center('/handover',{keys,toId,reason:'轮岗交接'},code)
  const before=await center()
  const keys=[d,e].map(claim=>tasks(before,claim)[0].key)
  await hand([keys[0],keys[0]],agentId,409)
  const changed=await hand([tasks(before,e)[1].key],financeId)
  await hand(keys,agentId,409)
  assert.equal(tasks(await center(),d)[0].userId,headId)
  const moved=await hand([d,e].map(claim=>tasks(changed,claim)[0].key),agentId)
  for(const claim of [d,e]){
    assert.equal(tasks(moved,claim)[0].effectiveId,agentId)
    await decide('newhead',claim,1,403)
    await decide('agent',claim,1)
    await decide(claim===e?'newfinance':'finance',claim,2)
    await decide('newleader',claim,3)
    assert.equal((await decide('principal',claim,4)).state,'archived')
  }
  assert.ok(moved.history.some(r=>r.action==='代理审批'))
  const check=`import sys,json,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,data in json.load(sys.stdin.buffer):
    checker=jsonschema.Draft202012Validator({'$ref':'#/components/schemas/'+name,'components':components})
    for e in checker.iter_errors(data):
        raise AssertionError((name,e.json_path,e.validator))
print('PASS OpenAPI import and approval center')`
  const cases=[['ApprovalCenter',active],['ApprovalCenter',moved],['StaffImportPreview',preview],
    ['StaffImportPreview',invalid],['StaffImportResult',result],['SubmitDelegate',delegate]]
  execFileSync('python',['-B','-c',check],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
  console.log('PASS handover of later stage, stale batch fully rejected, two transferred claims through archive',d.id,e.id)
  if(!process.argv.includes('--skip-extra'))await extra({raw,unitId,headId,agentId})
  if(process.argv.includes('--ui')){
    const item=await create()
    const excel=resolve(dir,'staff-'+batch+'.xlsx')
    writeFileSync(excel,workbook(template,[row('edu','邵老师','经办教师')]),{flag:'wx'})
    try {
      const input={tokens:{root:tokens.root,agent:tokens.agent},unitId,headId,agentId,leaderId,claimId:item.id,claimNo:item.claimNo,excel}
      execFileSync(process.execPath,['scripts/approval-ui.cjs'],{input:JSON.stringify(input),windowsHide:true,stdio:['pipe','inherit','inherit']})
      await decide('finance',item,2)
      await decide('newleader',item,3)
      assert.equal((await decide('principal',item,4)).state,'archived')
      console.log('PASS web handover signed by recipient and archived',item.claimNo)
    }finally{unlinkSync(excel)}
  }
  if(process.argv.includes('--timer')){
    const item=await create()
    const now=(await center()).now
    const offset=new Date().getSeconds()>55?2:1
    const window={...delegate,start:shift(now,offset),end:shift(now,offset+1)}
    const scheduled=await center('/delegates',window)
    assert.equal(scheduled.delegates[0].status,'scheduled')
    assert.equal(tasks(scheduled,item)[0].effectiveId,headId)
    for(const [when,target,who,denied] of [[window.start,agentId,'agent','newhead'],[window.end,headId,'newhead','agent']]){
      await pause(Math.max(0,Date.parse(when+':00+08:00')-Date.now()+7000))
      const data=await center()
      assert.equal(tasks(data,item)[0].effectiveId,target)
      const predicted=(await rehearsal()).find(a=>a.id===normal.id)
      assert.ok(predicted.current[0].includes(target===agentId?rows[1][0]:rows[0][0]))
      assert.deepEqual(predicted.path,normal.path)
      await decide(denied,item,1,403)
      const open=async u=>(await raw(u,'messages')).items.filter(m=>m.module==='claim' && m.objectId===item.id && m.kind==='todo' && m.openable)
      assert.equal((await open(who)).length,1)
      assert.equal((await open(denied)).length,0)
      console.log('PASS timed switch',data.delegates[0].status,who,'claim',item.id)
    }
    for(const [index,who] of ['newhead','finance','newleader','principal'].entries())await decide(who,item,index+1)
    assert.equal((await raw('teacher','claims/'+item.id)).state,'archived')
  }
  let payable=archive
  if(process.argv.includes('--flex')){
    const {flexible}=await import('./flexible-approval-check.mjs')
    payable=await flexible({api,teacherPassword:passwords.get("teacher"),center,raw,tokens,find,create,decide,tasks,shift,batch,unitId,headId,agentId,financeId,rows})
  }
  if(process.argv.includes('--payments')){
    const {payments}=await import('./payment-check.mjs')
    // This fixture user submitted "own". A temporary second role tests the
    // applicant exclusion independently of the ordinary finance role gate.
    const agent=await raw('agent','auth/me')
    const financeRole=async enable=>{
      await raw('root','admin/users/'+agentId,{
        name:agent.name,unitId,roles:enable?[...agent.roles,'finance']:agent.roles,enabled:true,
      },200,'PUT')
      tokens.agent=(await raw(null,'auth/login',{username:rows[1][0],password:rows[1][4]})).token
    }
    await payments({origin,raw,tokens,find,create,decide,center,shift,unitId,financeId,schoolId,payable,d,e,own,financeRole})
  }
  if(process.argv.includes('--bulk')){
    const hundred=workbook(template,Array.from({length:100},(_,i)=>row('bulk'+i,'样例教师'+i,'经办教师')))
    const preview=await raw('root',staff+'preview',upload(hundred))
    assert.equal(preview.valid,100)
    const start=Date.now()
    const importing=raw('root',staff+'confirm',upload(hundred,preview.digest))
    await pause(750)
    const item=await create()
    const during=Date.now()-start
    const result=await importing
    assert.equal(result.created,100)
    console.log('PASS 100 staff committed in',Date.now()-start,'ms, concurrent miniapp submitted in',during,'ms incl. 750ms delay')
    for(const [i,who] of ['newhead','finance','newleader','principal'].entries())await decide(who,item,i+1)
  }
}
async function main(){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^CAMPUS_|^SPRING_|^JAVA_TOOL_OPTIONS|^JDK_JAVA_OPTIONS/i.test(k)))
  const log=openSync(dir+'/api.log','w')
  env.CAMPUS_MYSQL_PASSWORD=cfg.password
  const child=spawn(pilotJava(),[
    '-jar',resolve(apiBuild,'campus-api.jar'),'--spring.profiles.active=local','--server.address=127.0.0.1',
    '--server.port='+port,'--campus.risk.port=18010',
    '--spring.datasource.url=jdbc:mysql://127.0.0.1:13336/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED'
  ],{windowsHide:true,env,cwd:pilot,stdio:['ignore',log,log]})
  try{
    await setup(child)
    await verify()
  }finally{
    if(child.exitCode===null)child.kill()
  }
}
main().catch(err=>{console.error(err.message,err.stack?.split('\n').filter(l=>/approval-|payment-/.test(l)).slice(0,4));process.exitCode=1})
