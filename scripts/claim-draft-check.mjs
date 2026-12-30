// Dedicated local pilot. No production credentials, existing claims or user files.
import {pilotJava} from './pilot-java.mjs'
import { readFileSync, openSync, existsSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID as key } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { samplePdf } from '../apps/miniapp/scripts/sample-pdf.mjs'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const apiBuild=process.env.CAMPUS_QA_BUILD==='release'?'.local/verification/release/target':'apps/api/target'
process.env.CAMPUS_PORT='18090'
const {compiledClient,sampleBudget,compiledClaimPhoto}=await import('../apps/miniapp/scripts/compiled-client.mjs')
const dir='.local/verification/drafts', pilot=dir+'/pilot'
const cfg=JSON.parse(readFileSync(pilot+'/.local/mysql-local.json','utf8'))
assert.equal(cfg.port,13326)
const origin='http://127.0.0.1:18090/api/v1/', drafts='claim-drafts'
const sessions={}, passwords=new Map()
const pic=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
let downloaded
const {api}=compiledClient(file=>file.endsWith('png')?pic:samplePdf(2),data=>{downloaded=data})
const route=id=>drafts+'/'+id
const roots=['teacher','head','finance','leader','principal','other','admin','root','vendor']
const cases=[]
async function call(user,path,body,expected=200){
  const headers={'Content-Type':'application/json'}
  if(user)headers.Authorization='Bearer '+sessions[user]
  const response=await fetch(origin+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(12000),redirect:'error'})
  const data=await response.json()
  if(expected==='race')return {status:response.status,data}
  assert.equal(response.status,expected,path+' '+response.status+' '+(data.message||''))
  return data
}
async function setup(child){
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('Dedicated local test service failed to start')
    if(existsSync(pilot+'/.local/campus-accounts.txt')){
      try{if((await call(null,'status')).mode==='local')break}catch{}
    }
    await pause(250)
  }
  for(const line of readFileSync(pilot+'/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/)){
    const [u,p]=line.split('\t');passwords.set(u,p)
  }
  for(const u of roots)sessions[u]=(await call(null,'auth/login',{username:u,password:passwords.get(u)})).token
  await api.login('teacher',passwords.get('teacher'))
  const options=await api.getBudgetOptions()
  if(!options.version){
    await call('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'合成跨端测试',warningPercent:80,
      units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'EDU-01',name:'教学教研',limitCents:50000000}]}]})
  }
}
const photo=async()=> (await compiledClaimPhoto(api,'campus-photo.png',pic.length)).id
const pdf=async()=> (await api.uploadAttachment('supplement.pdf')).id
const version=d=>({version:d.version})
const form=(files=[],more={})=>({category:'procurement',title:'',description:'',amountCents:0,attachmentIds:files,
  materialCodes:files.map(()=>''),...more,requestId:key()})
async function filled(id){
  return form([id],{title:'教研组耗材',description:'跨端报账联调样例',amountCents:12850,
    ruleVersion:(await api.precheck('procurement',12850)).ruleVersion,materialCodes:['voucher'],...await sampleBudget(api,12850)})
}
const decide=(id,stage,decision='approved')=>call(roots[stage],'claims/'+id+'/decisions',
  {stage,decision,opinion:decision==='approved'?'合成样例复核通过':'请补充采购凭证后重新提交。'})
async function archive(id){
  let done
  for(let i=1;i<=4;i++)done=await decide(id,i)
  assert.equal(done.state,'archived')
  assert.equal(done.records.length,5)
  assert.ok(done.archiveNo)
  assert.equal(done.attachments.length,2)
  assert.equal((await api.getClaim(id)).archiveNo,done.archiveNo)
  console.log('PASS 4 approvals, archive, mobile lookup',done.claimNo,done.archiveNo)
}
async function verify(){
  for(const u of ['head','finance','vendor','admin','root']){
    await call(u,drafts,null,403)
    await call(u,drafts,form(),403)
  }
  const firstFile=await photo(), first=form([firstFile])
  const before=await api.getBudgetOptions()
  const balance=async()=>(await api.getBudgetOptions()).projects[0].balance
  const initial=await balance()
  const d=await api.createClaimDraft(first)
  cases.push(['SaveClaimDraft',first],['CloudClaimDraft',d])
  assert.equal(d.version,1)
  assert.equal(d.amountCents,0)
  assert.equal(d.attachments[0].code,'')
  assert.equal((await api.createClaimDraft(first)).id,d.id)
  await api.downloadAttachment(firstFile)
  assert.ok(pic.equals(downloaded))
  assert.equal((await call('teacher',drafts)).filter(x=>x.id===d.id).length,1)
  assert.ok(!(await call('other',drafts)).some(x=>x.id===d.id))
  const recent=async(user='teacher')=>(await call(user,'workbench')).latestDraft
  const pointer=await recent()
  assert.deepEqual(pointer,{id:d.id,title:d.title,category:d.category,updatedAt:d.updatedAt,returned:false})
  assert.notEqual((await recent('other'))?.id,d.id)
  const path=route(d.id)
  await call('teacher',drafts,{...first,title:'不同内容'},409)
  await call('other',path,null,403)
  await call('other',path,{...first,version:1},403)
  await call('other',path+'/discard',version(d),403)
  await call('other',path+'/submit',version(d),403)
  await call('other',drafts,form([firstFile]),403)
  await call('other','attachments/'+firstFile,null,403)
  await call('teacher',drafts,form([firstFile]),409)
  await call('teacher',drafts,form([await photo(),await photo()]),400)
  await call('teacher','repairs',{title:'测试',place:'测试楼',description:'禁止跨用途复用照片',requestId:key(),attachmentIds:[firstFile]},409)
  await call('teacher',path+'/submit',version(d),400)
  const complete=await filled(firstFile)
  await call('teacher','claims',complete,409)
  const writers=await Promise.all(['电脑','手机'].map(title=>
    call('teacher',path,{...complete,version:1,title,requestId:key()},'race')))
  assert.deepEqual(writers.map(x=>x.status).sort(),[200,409])
  const changed=await api.getClaimDraft(d.id)
  assert.equal(changed.title,writers.find(x=>x.status===200).data.title)
  assert.equal((await recent()).title,changed.title)
  assert.equal(changed.version,2)
  await call('teacher',path+'/submit',version(d),409)
  await call('teacher',path+'/discard',version(d),409)
  const outdated=await api.updateClaimDraft(d.id,{...complete,requestId:key(),ruleVersion:7000,version:2})
  await call('teacher',path+'/submit',version(outdated),409)
  const change={...complete,version:3}
  const ready=await api.updateClaimDraft(d.id,change)
  assert.equal((await api.updateClaimDraft(d.id,change)).version,4)
  assert.deepEqual((await api.getBudgetOptions()).projects,before.projects)
  assert.equal(ready.projectCode,complete.projectCode)
  const over=await api.createClaimDraft({...complete,requestId:key(),amountCents:initial.availableCents+1,attachmentIds:[await pdf()]})
  await call('teacher',route(over.id)+'/submit',version(over),409)
  assert.equal((await api.getClaimDraft(over.id)).version,1)
  assert.deepEqual(await balance(),initial)
  await api.deleteClaimDraft(over.id,version(over))
  assert.equal((await recent()).id,d.id)
  console.log('PASS compiled upload, editable partial draft, owner and role checks, optimistic concurrency, stale policy, retry')
  const [a,b]=await Promise.all([api.submitClaimDraft(d.id,version(ready)),call('teacher',path+'/submit',version(ready))])
  assert.equal(a.id,b.id)
  assert.equal(a.revision,1)
  assert.equal((await balance()).heldCents,initial.heldCents+12850)
  assert.ok(!(await api.listClaimDrafts()).some(x=>x.id===d.id))
  assert.notEqual((await recent())?.id,d.id)
  await call('teacher',path,null,409)
  await call('teacher',path+'/discard',version(ready),409)
  await call('teacher',drafts,form([firstFile]),409)
  await call('teacher',drafts,form([],{previousId:a.id}),409)
  const back=await decide(a.id,1,'rejected')
  assert.equal(back.state,'rejected')
  assert.deepEqual(await balance(),initial)
  const edit={...complete,previousId:a.id,requestId:key()}
  const revision=await call('teacher',drafts,edit)
  assert.deepEqual(await recent(),{id:revision.id,title:revision.title,category:revision.category,updatedAt:revision.updatedAt,returned:true})
  await call('teacher',drafts,{...edit,requestId:key()},409)
  await call('teacher',route(revision.id),{...complete,version:1,requestId:key()},409)
  await call('teacher','claims',edit,409)
  const second=await pdf()
  const added={...edit,attachmentIds:[firstFile,second],materialCodes:['voucher','voucher'],requestId:key(),version:1}
  cases.push(['EditClaimDraft',added])
  const next=await api.updateClaimDraft(revision.id,added)
  const claim=await call('teacher',route(next.id)+'/submit',version(next))
  assert.equal(claim.claimNo,a.claimNo)
  assert.equal(claim.revision,2)
  assert.equal(claim.records[0].decision,'rejected')
  assert.deepEqual(claim.attachments.map(f=>f.id),added.attachmentIds)
  const history=await api.getClaim(a.id)
  assert.equal(history.attachments.length,1)
  assert.equal(history.canResubmit,false)
  await call('teacher',drafts,{...edit,requestId:key()},409)
  console.log('PASS double-submit one claim, return, supplement, original attachment and opinion retained')
  await archive(claim.id)
  const after=await balance()
  assert.equal(after.heldCents,initial.heldCents)
  assert.equal(after.spentCents,initial.spentCents+12850)
  console.log('PASS draft does not reserve funds, excess blocked with draft intact, single hold, release and settlement')
  const tmp=await api.createClaimDraft(form([await pdf()]))
  const removed=await api.updateClaimDraft(tmp.id,form([],{version:1}))
  assert.equal(removed.attachments.length,0)
  const reused=await api.createClaimDraft(form([tmp.attachments[0].id]))
  for(const v of [removed,reused]){
    await api.deleteClaimDraft(v.id,version(v))
    await call('teacher',route(v.id)+'/discard',version(v))
    await call('teacher',route(v.id)+'/submit',version(v),409)
  }
  console.log('PASS removal, discard replay and release of unused uploads')
  cases.push(['CloudClaimDrafts',await call('teacher',drafts)],['ClaimDraftVersion',version(next)])
  const check=`import sys,json,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,data in json.load(sys.stdin):
    jsonschema.Draft202012Validator({'$ref':'#/components/schemas/'+name,'components':components}).validate(data)
print('PASS OpenAPI cloud drafts')`
  execFileSync('python',['-B','-c',check],{input:JSON.stringify(cases),windowsHide:true,stdio:['pipe','inherit','inherit']})
}
async function linkedRepair(){
  const vendor=compiledClient(()=>pic).api
  await vendor.login('vendor',passwords.get('vendor'))
  const provider=(await call('vendor','auth/me')).id
  let r=await api.createRepair({requestId:key(),title:'跨端维修报账',place:'试点教学楼',description:'合成维修样例',attachmentIds:[await photo()]})
  const act=async(user,action,fields={})=>{
    r=await call(user,'repairs/'+r.id+'/actions',{action,version:r.version,note:'试点核验',...fields})
  }
  await act('admin','assign',{providerId:provider})
  await act('vendor','accept')
  await act('vendor','quote',{amountCents:12850,basis:'试点报价',attachmentIds:[(await vendor.uploadAttachment('quote.png')).id]})
  await act('head','approve')
  await act('vendor','finish',{attachmentIds:[(await vendor.uploadAttachment('complete.png')).id]})
  await act('teacher','confirm')
  await act('teacher','convert')
  const bill=await api.getRepairDraft(r.id)
  const body={...await filled(await pdf()),category:'repair',repairId:r.id,description:bill.description,
    ruleVersion:(await api.precheck('repair',12850)).ruleVersion}
  await call('teacher',drafts,{...body,amountCents:12851},409)
  const source=await api.createClaimDraft(body)
  await call('teacher',drafts,{...body,requestId:key()},409)
  const first=await api.submitClaimDraft(source.id,version(source))
  await decide(first.id,1,'rejected')
  const supplement={...body,previousId:first.id,requestId:key()}
  const {repairId,...missing}=supplement
  await call('teacher',drafts,missing,409)
  const second=await call('teacher',drafts,supplement)
  const next=await api.submitClaimDraft(second.id,version(second))
  assert.equal(next.repair.id,r.id)
  assert.equal(next.claimNo,first.claimNo)
  assert.equal(next.amountCents,bill.amountCents)
  await decide(next.id,1,'rejected')
  console.log('PASS paid repair, fixed amount and source, supplement cannot drop the original work order')
}
async function ui(){
  const item=await api.createClaimDraft(await filled(await photo()))
  console.log('Created isolated draft for UI',item.id)
  execFileSync(process.execPath,['scripts/claim-draft-ui.cjs',String(item.id)],{windowsHide:true,stdio:'inherit',timeout:180000})
  const result=JSON.parse(readFileSync(dir+'/ui-result.json'))
  assert.equal(result.draftId,item.id)
  const prior=await api.getClaim(result.originalId)
  assert.equal(prior.attachments.length,1)
  assert.ok(!prior.canResubmit)
  await archive(result.claimId)
}
async function main(){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^CAMPUS_|^SPRING_|^JAVA_TOOL_OPTIONS|^JDK_JAVA_OPTIONS/i.test(k)))
  const log=openSync(dir+'/api.log','w')
  env.CAMPUS_MYSQL_PASSWORD=cfg.password
  const child=spawn(pilotJava(),[
    '-jar',resolve(apiBuild,'campus-api.jar'),'--spring.profiles.active=local','--server.address=127.0.0.1',
    '--server.port=18090','--campus.risk.port=18010',
    '--spring.datasource.url=jdbc:mysql://127.0.0.1:13326/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED'
  ],{windowsHide:true,env,cwd:pilot,stdio:['ignore',log,log]})
  try{
    await setup(child)
    if(!process.argv.includes('--ui-only')){
      await verify()
      await linkedRepair()
    }
    if(process.argv.includes('--ui')||process.argv.includes('--ui-only'))await ui()
  }finally{
    if(child.exitCode===null)child.kill()
  }
}
main().catch(err=>{console.error(err.message,err.stack?.split('\n').filter(l=>l.includes('claim-draft-check.mjs')).slice(0,3));process.exitCode=1})
