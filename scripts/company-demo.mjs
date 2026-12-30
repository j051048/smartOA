// Clean-room demo. No path to a persistent ledger, real key or provisioned account file.
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {month,seed,demoStaff,sha} from './company-sample.mjs'

const clock={},key=generateKeyPairSync('ed25519').privateKey
let sequence=0
const gateway={routes:{primary:{model:'offline-example'}},infer:async()=>{
  if(++sequence===2)throw Object.assign(new Error(),{code:'INVALID_ADVICE',inputTokens:730,outputTokens:70})
  return {advice:{CATEGORY:'CONFIRM_POLICY'},inputTokens:1280,outputTokens:140}
}}
const app=createCompany({path:':memory:',key,clock:()=>clock.earlier??new Date(),gateway})
const demoPasswords=demoStaff(app)
const sample=seed(app,clock)
async function seedBilling(){
  const schoolCode='xinghe',note='离线演示'
  app.gatewayAction('ops',{schoolCode,action:'configure',version:0,note,route:'primary',enabled:true,
    unitPriceCents:20,inputCostCents:40,outputCostCents:110})
  const {secret}=app.gatewayAction('ops',{schoolCode,action:'issue',version:1,note})
  const {serial}=app.gatewayReport('ops',schoolCode,month)
  const evidence={task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}
  for(const requestId of ['1','2','3']){
    try{await app.advise(secret,{schoolCode,month,serial,requestId,scene:'guide',evidence})}
    catch(e){if(requestId!=='2'||e.status!==502)throw e}
  }
  const {calls,success,failed}=app.gatewayReport('finance',schoolCode,month)
  if(calls!==3||success!==2||failed!==1)throw Error('演示计费流水异常')
}
await seedBilling()
const server=companyServer(app,{demo:true})
// All schools, approvals and rollback events below exist solely in this in-memory demo.
function sitePulse(schoolCode,extra={},upgrade=false){
  const {secret}=app.remoteAction('ops',{action:'issue',schoolCode,version:0,note:'本机演示接入'})
  let sequence=0
  return result=>app.remoteSync(secret,{schoolCode,sequence:++sequence,observedAt:(clock.earlier??new Date()).toISOString(),
    allowUpgrade:upgrade,health:{api:'ok',database:'ok',backup:'ok',ai:'ok',diskFreePercent:56,release:'1.0.0-rc.3',
      revision:sha(schoolCode).slice(0,40),schema:47,...extra},...(result?{result}:{})})
}
clock.earlier=new Date(Date.now()-360000)
sitePulse('chenghu')()
clock.earlier=undefined
const training='chunshan'
app.perform('ops','dispatch',{schoolCode:training,action:'upgrade',mode:'docker',target:{
  school:training,result:'verified',release:'1.0.0-rc.4',revision:sha('training').slice(0,40),id:sha('demo2'),sequence:2,schema:47}})
const monitors=[sitePulse('xinghe',{backup:'warn',diskFreePercent:13}),sitePulse(training,{},true),
  sitePulse('mingchuan'),sitePulse('qinghe'),sitePulse('zhiyuan',{ai:'warn'})]
function simulate(){
  for(const pulse of monitors)try{
    const {job}=pulse()
    if(!job)continue
    const ref={jobId:job.id,token:job.token}
    if(pulse({...ref,status:'started',code:'ready'}).ack==='accepted')
      pulse({...ref,status:'rolled_back',code:'restored'})
  }catch(e){if(e.status!==401)throw e}
}
simulate()
function seedService(){
  const schoolCode='xinghe',note='核查校方反馈的备份异常'
  const {secret}=app.serviceAction('ops',{schoolCode,action:'issue',version:0,note})
  const send=(action,data)=>app.schoolService(secret,{action,schoolCode,requestId:randomUUID(),...data})
  const first=send('create',{title:'打印页边距问题',priority:'normal',text:'归档后打印时请协助检查页边距。'})
  app.serviceAction('support',{schoolCode,action:'resolve',version:1,id:first.id,text:'请使用适应纸张大小重新打印。'})
  send('rate',{id:first.id,version:2,rating:5,comment:'打印已恢复正常，谢谢。'})
  const {id}=send('create',{title:'昨夜备份未完成',priority:'high',text:'请协助检查备份结果。'})
  app.serviceAction('support',{schoolCode,id,version:1,action:'reply',text:'已受理，请确认查看运行指标的授权。'})
  app.remoteAction('support',{schoolCode,action:'request',ticket:id,scope:'inspect',minutes:15,note})
  app.schoolService(secret,{schoolCode,action:'view',page:1,points:{month,quota:'20000',available:'85',observedAt:new Date().toISOString()}})
}
seedService()
const tick=setInterval(simulate,15000)
tick.unref()
server.once('close',()=>clearInterval(tick))
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin='http://127.0.0.1:'+server.address().port
const dir=mkdtempSync(join(tmpdir(),'smartoa-demo-'))
const files=[]
function put(name,data){
  const path=join(dir,name)
  writeFileSync(path,data,{mode:0o600,flag:'wx'})
  files.push(path)
  return path
}
process.once('exit',()=>{
  for(const file of files)try{unlinkSync(file)}catch{}
  try{rmdirSync(dir)}catch{}
})
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close())
try{
  const grant=app.view('ops').licenses.find(g=>g.schoolCode==='xinghe'&&g.kind==='plan'&&g.month===month)
  const order=put('order.json',JSON.stringify({schoolCode:'xinghe',serial:grant.serial,month,orderNo:'CZ-DEMO-001',amount:1200,amountCents:12000}))
  const statement=put('statement.json',sample.bytes)
  const report=put('verify.json',JSON.stringify({result:'verified',school:'xinghe',sequence:1,release:'1.0.0-rc.3',
    revision:'a'.repeat(40),schema:47,id:'b'.repeat(64)}))
  const guide=put('quickstart.txt',[
    '知行校园 · 公司运营中心离线演示','',origin,'',
    '本次演示的临时密码，关闭服务即失效',
    '员工管理 admin   '+demoPasswords.admin,'商务运营 ops   '+demoPasswords.ops,'公司财务 finance   '+demoPasswords.finance,
    '签发复核 reviewer   '+demoPasswords.reviewer,'交付售后 support   '+demoPasswords.support,'',
    '用商务运营查看经营看板，打开星河路小学的客户服务对话、授权申请与已评价工单。演示不向企业微信发送消息。','',
    '1. 商务运营登录，在「充值收款」导入星河路小学的合成订单。',order,'',
    '2. 退出后用公司财务登录，核收订单 CZ-DEMO-001。演示金额 120.00 元，流水 DEMO-PAY-001，填写核收依据。',
    '3. 在「月度对账」选择星河路小学、'+sample.month+'，上传演示账单，粘贴下方的演示摘要。',statement,sample.sha256,'',
    '4. 切回商务运营申请签发充值授权，由复核员批准后，运营可下载原件。另可用管理员设置人员范围。','',
    '5. 用商务运营打开「交付中心」，选择星河路小学、演练安装，导入以下模拟验签结果，下载交付单，体验转售后。',report,
    '6. 在 AI 网关选择星河路小学和当月，查看两笔成功扣费、一笔失败退还，再体验密钥轮换。演示密钥仅在本次内存中有效。',
    '7. 打开远程运维，查看星河路小学的备份与磁盘告警，确认后转工单。澄湖第一中学模拟离线。',
    '8. 模拟升级可选春山外国语学校。交付售后按该校工单申请升级，商务运营复核，原申请人派发。约 15 秒后刷新可见模拟回退，演示不会执行真实升级。',
    '本文件用于熟悉界面，不含可供安装的镜像。全部数据为合成样例。请勿上传真实资料，演示签名仅本次有效。按 Ctrl+C 结束服务。'
  ].join('\r\n'))
  if(process.argv.includes('--self-test')){
    const page=await fetch(origin)
    const html=await page.text()
    if(!page.ok||!html.includes('公司运营中心'))throw Error('页面不可用')
    for(const [,path] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g))
      if(!(await fetch(origin+path)).ok)throw Error('静态资源缺失')
    const res=await fetch(origin+'/ops/login',{method:'POST',headers:{origin,'Content-Type':'application/json'},
      body:JSON.stringify({username:'ops',password:demoPasswords.ops})})
    const v=await res.json()
    if(!res.ok||!v.demo||!v.expiresAt||v.schools.length!==7||!v.orders.length)throw Error('演示岗位或样例异常')
    if(app.remoteReport('ops','chenghu').status!=='offline'||app.remoteReport('ops','xinghe').alerts.length!==2)
      throw Error('学校心跳模拟异常')
    const business=app.business('ops',month)
    if(business.rated!==1||business.low!==1||business.opened!==2||business.score!==5)throw Error('服务与经营样例异常')
    console.log('PASS customer service, rating, maintenance consent and management metrics')
    const ticket=app.view('support').tickets.find(t=>t.schoolCode===training).id
    const act=(role,action,fields)=>app.remoteAction(role,{action,schoolCode:training,...fields,note:'离线演示'})
    const {id}=act('support','request',{ticket,scope:'upgrade',minutes:15})
    act('ops','approve',{id})
    act('support','queue',{grantId:id,dispatchId:v.dispatches.find(d=>d.schoolCode===training).id})
    simulate()
    if(app.remoteReport('ops',training).jobs[0]?.state!=='rolled_back')throw Error('升级演示异常')
    console.log('PASS remote demo, assigned ticket, dual authorization, failed upgrade and recovery')
    console.log('PASS company demo, assets, temporary authentication and synthetic ledger')
    server.close()
  }else{
    console.log('知行校园 · 本次离线演示 '+origin)
    console.log('临时岗位登录说明与样例位置 '+guide)
    console.log('使用 Ctrl+C 关闭此服务。')
    if(process.platform==='win32'&&process.argv.includes('--show'))
      spawn(join(process.env.SystemRoot,'System32','notepad.exe'),[guide],{stdio:'ignore'}).on('error',()=>{}).unref()
  }
}catch(e){server.close();throw e}
finally{server.once('close',()=>app.close())}
