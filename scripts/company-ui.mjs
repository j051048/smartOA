// Uses the built company assets and a private, in-memory issuer. No external services or school credentials.
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {verifyLicense} from './school-license.mjs'
import {sha,month,prior,offset,seed,demoStaff} from './company-sample.mjs'

const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const out=fileURLToPath(new URL('../.local/verification/company/',import.meta.url))
const viewport={width:1480,height:1000}
const schoolCode='seaview',school='海望实验中学',orderNo='CZ-280136'

let browser,server,app,step='initialization',failure=''
async function run(){
  mkdirSync(out,{recursive:true})
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
  const clock={}
  let offline=false,release
  const gateway={routes:{primary:{model:'mock'}},infer:async()=>{
    if(offline)throw Error()
    await new Promise(resolve=>{release=resolve})
    return {advice:{CATEGORY:'CONFIRM'},inputTokens:2186,outputTokens:102,cacheHitTokens:2048,cacheMissTokens:138}
  }}
  app=createCompany({path:':memory:',key,clock:()=>clock.earlier??new Date(),gateway})
  const passwords=demoStaff(app)
  const pending=seed(app,clock)
  // Correct local math with a school-side model debit that never reached this issuer.
  const statement=JSON.parse(pending.bytes)
  const {totals}=statement
  statement.events.push({source:'model',id:'91',service:'guide',version:1,state:'success',
    inputTokens:140,outputTokens:20,settled:'0.001'})
  totals.calls++
  totals.success++
  Object.assign(totals,{inputTokens:140,outputTokens:20,modelPoints:'0.001',
    settled:totals.settled+'.001',available:(Number(totals.available)-1)+'.999'})
  pending.bytes=Buffer.from(JSON.stringify(statement))
  pending.sha256=sha(pending.bytes)
  server=companyServer(app,{demo:true})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const base='http://127.0.0.1:'+server.address().port+'/'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport,locale:'zh-CN',serviceWorkers:'block',acceptDownloads:true})
  p.setDefaultTimeout(8000)
  p.on('pageerror',()=>{failure ||= 'page error'})
  p.on('response',r=>{
    if(r.status()>=400&&!(r.status()===401&&r.url()===base+'ops/view'))failure ||= r.status()+' '+new URL(r.url()).pathname
  })
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  await p.route('**/*',async route=>{
    if(route.request().url().startsWith(base))return route.continue()
    failure ||= 'unexpected outbound request'
    await route.abort()
  })
  const click=selector=>p.locator(selector).click()
  async function submit(path,fn){
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url().startsWith(base+'ops/'+path)&&r.request().method()==='POST'),fn()
    ])
    assert.equal(response.status(),200)
    return response.json()
  }
  async function login(username,password=passwords[username]){
    step=username+' sign in'
    await p.fill('#username',username)
    await p.fill('#password',password)
    const data=await submit('login',()=>click('#login'))
    assert.equal(data.me.username,username)
    await p.waitForSelector(data.me.mustChange?'[name=currentPassword]':'#nav-home[aria-current=page]')
    if(!data.me.mustChange)assert.equal(await p.locator('#nav-remote').count(),['support','ops'].includes(data.role)?1:0)
    if(!data.me.mustChange){
      assert.equal(await p.locator('#nav-service').count(),['support','ops'].includes(data.role)?1:0)
      assert.equal(await p.locator('#nav-business').count(),['finance','ops'].includes(data.role)?1:0)
    }
    assert.equal(failure,'')
    return data
  }
  async function nav(id){
    await click('#nav-'+id)
    // On narrow screens the navigation drawer is hidden again once a tab is selected.
    await p.waitForSelector('#nav-'+id+'[aria-current=page]',{state:'attached'})
  }
  async function photo(name){
    step='capture '+name
    const close=p.locator('.notice [aria-label="关闭"]')
    if(await close.isVisible())await close.click()
    await p.evaluate(async()=>{window.scrollTo(0,0);await document.fonts.ready})
    await p.mouse.move(0,0)
    assert.equal(await p.locator('input[type=password],#issued-school-key,#issued-remote-key,#issued-service-key').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.equal(failure,'')
    await p.screenshot({path:join(out,name+'.png'),animations:'disabled',fullPage:true})
  }
  const row=text=>p.locator('tbody tr').filter({hasText:text}).first()
  const action=(text,id)=>row(text).locator('[data-action='+id+']').click()
  async function download(label){
    const [file]=await Promise.all([p.waitForEvent('download'),row(label).locator('a[download]').click()])
    return readFileSync(await file.path())
  }
  const input=k=>p.locator('[name='+k+']')
  async function fill(data){
    for(const [k,value] of Object.entries(data)){
      const el=input(k)
      if(await el.evaluate(n=>n.tagName)==='SELECT')await el.selectOption(String(value))
      else await el.fill(String(value))
    }
  }
  async function save(name){
    const double=['contract','receive','plan','credit','delivery','updateSchool','order','statement','staff','review',
      'dispatch','acceptDispatch','cancelDispatch'].includes(name)
    if(double)await click('#save')
    const target=['statement','password'].includes(name)?name:'action'
    const data=await submit(target,()=>click(double?'#confirm':'#save'))
    await p.locator('#save,#confirm').first().waitFor({state:'hidden'})
    return data
  }
  async function review(board,kind,decision='approve'){
    const candidate=board.reviews.find(r=>r.schoolCode===schoolCode&&r.state==='pending'&&r.kind===kind)
    assert.equal(candidate.username,'ops')
    assert.ok(!candidate.serial)
    assert.ok(!board.licenses.some(r=>r.schoolCode===schoolCode&&r.kind===kind))
    await click('#logout')
    await login('reviewer')
    step='independent '+kind+' '+decision
    assert.equal(await p.locator('#nav-staff,#nav-orders,#nav-income,#nav-licenses,#nav-dispatch,#nav-gateway').count(),0)
    await nav('reviews')
    if(kind==='credit')await photo('reviews')
    await action(school,'review')
    await fill({decision,note:decision==='reject'?'需补充合同核对记录。':'已核对合同版本、收费明细和申请信息。'})
    const reviewed=(await save('review')).reviews.find(r=>r.id===candidate.id)
    assert.equal(reviewed.state,decision==='reject'?'rejected':'approved')
    assert.equal(!!reviewed.serial,decision==='approve')
    await click('#logout')
    const result=await login('ops')
    const issued=result.licenses.filter(r=>r.schoolCode===schoolCode&&r.kind===kind)
    assert.equal(issued.length,decision==='approve'?1:0)
    if(issued.length)assert.equal(issued[0].serial,reviewed.serial)
    return result
  }
  const upload=buffer=>input('file').setInputFiles({name:'export.json',mimeType:'application/json',buffer})
  await p.goto(base)
  await login('ops')
  step='register school'
  await click('#quick-school')
  await fill({schoolCode,name:school,contact:'高老师',owner:'陈宁',note:'本学期启用采购与报账协同'})
  assert.ok((await save('school')).schools.some(s=>s.schoolCode===schoolCode))
  step='register agreement'
  await nav('schools')
  await action(school,'contract')
  const contract='XY-828'
  await fill({contract,fromMonth:month,toMonth:offset(11),plan:'校园标准版',amountCents:'48000',priceVersion:'P1',amount:30000,
    guide:2,invoice:1,receipt:3,contractPrice:4,inputPrice:5,outputPrice:15})
  assert.equal((await save('contract')).contracts.find(c=>c.contract===contract).amountCents,4800000)
  step='issue license'
  await nav('contracts')
  await action(contract,'plan')
  await review(await save('plan'),'plan','reject')
  await nav('contracts')
  await action(contract,'plan')
  const board=await review(await save('plan'),'plan')
  const serial=board.licenses.find(g=>g.schoolCode===schoolCode).serial
  await nav('licenses')
  const grant=verifyLicense(await download(serial),publicKey)
  assert.equal(grant.amount,30000)
  assert.equal(grant.contract,contract)
  step='upload approved recharge'
  await nav('orders')
  await click('#new-order')
  const order={schoolCode,serial,month,orderNo,amount:3000,amountCents:30000}
  await fill({schoolCode})
  await upload(Buffer.from(JSON.stringify(order)))
  assert.equal((await save('order')).orders.find(o=>o.orderNo===orderNo).state,'pending')
  assert.equal(await row(orderNo).locator('[data-action]').count(),0)
  await click('#logout')
  const finance=await login('finance')
  assert.equal(await p.locator('#nav-dispatch').count(),0)
  assert.equal(finance.income.find(r=>r.schoolCode===schoolCode&&r.month===month).pendingCents,30000)
  step='receive payment'
  await nav('orders')
  assert.equal(await p.locator('#new-order').count(),0)
  await action(orderNo,'receive')
  await fill({paymentRef:'BANK-87201',amountCents:'300',note:'已核对校方审批记录与到账明细'})
  const paid=await save('receive')
  assert.equal(paid.orders.find(o=>o.orderNo===orderNo).state,'paid')
  assert.deepEqual(paid.income.filter(r=>r.schoolCode===schoolCode),[
    {schoolCode,month,receivedCount:1,receivedCents:30000,pendingCents:0,unissuedCents:30000,contractCents:4800000}
  ])
  await nav('income')
  await photo('income')
  await p.selectOption('#school-filter',schoolCode)
  assert.match(await p.locator('main').innerText(),/300\.00/)
  await p.selectOption('#school-filter','')
  step='reconcile signed prior month'
  await nav('statements')
  await click('#new-statement')
  await fill({schoolCode:pending.schoolCode,month:prior,sha256:pending.sha256})
  await upload(pending.bytes)
  assert.ok((await save('statement')).statements.some(s=>s.sha256===pending.sha256&&s.gatewayStatus==='mismatch'))
  assert.match(await p.innerText('main .notice'),/模型流水有差异/)
  assert.deepEqual(await download(pending.sha256),pending.bytes)
  await photo('statements')
  step='finance checks a missing model charge in read-only mode'
  await click('#show-mismatches')
  assert.equal(await p.locator('tbody tr').count(),1)
  await action(pending.sha256,'gateway')
  await p.waitForSelector('#gateway-check')
  assert.equal(await p.inputValue('#school-filter'),pending.schoolCode)
  assert.equal(await p.inputValue('#gateway-month'),prior)
  assert.match(await p.innerText('#gateway-check'),/有差异/)
  assert.match(await p.innerText('.mismatch'),/请求 91 .*学校已扣费/)
  assert.equal(await p.locator('#gateway-configure,#gateway-issue,#gateway-rotate,#gateway-disable').count(),0)
  await photo('gateway-mismatch')
  await nav('statements')
  await p.selectOption('#school-filter','')
  const matched=finance.statements.find(s=>s.gatewayStatus==='matched'&&s.month===prior)
  await action(matched.sha256,'gateway')
  await p.waitForSelector('#gateway-check')
  assert.match(await p.innerText('#gateway-check'),/已对平/)
  await click('#logout')
  await login('ops')
  step='issue recharge'
  await nav('orders')
  await action(orderNo,'credit')
  const requested=await save('credit')
  assert.equal(requested.orders.find(o=>o.orderNo===orderNo).state,'paid')
  const credited=await review(requested,'credit')
  assert.equal(credited.orders.find(o=>o.orderNo===orderNo).state,'issued')
  const revenue=credited.income.find(r=>r.schoolCode===schoolCode&&r.month===month)
  assert.equal(revenue.unissuedCents,0)
  assert.equal(revenue.receivedCents,30000)
  await nav('orders')
  const top=verifyLicense(await download(orderNo),publicKey)
  assert.equal(top.baseSerial,serial)
  assert.equal(top.paymentRef,'BANK-87201')
  assert.equal(top.amount,3000)
  await photo('orders')
  await nav('licenses')
  await photo('licenses')
  step='operator configures a school gateway'
  await nav('schools')
  await action(school,'gateway')
  await p.waitForSelector('#gateway-configure')
  assert.equal(await p.inputValue('#school-filter'),schoolCode)
  const reloadGateway=async fn=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url().startsWith(base+'ops/gateway?')&&r.request().method()==='GET'),fn()])
    assert.equal(res.status(),200)
    await p.waitForSelector('#gateway-key')
    return res.json()
  }
  const refreshGateway=()=>reloadGateway(()=>click('[aria-label="刷新数据"]'))
  async function manage(action,settings={}){
    await click('#gateway-'+action)
    await fill({...settings,note:'依据服务协议和学校运维确认办理。'})
    assert.ok(await p.isDisabled('#gateway-submit'))
    await p.check('#gateway-consent')
    if(action==='configure')await photo('gateway-configure')
    const send=()=>submit('gateway',()=>click('#gateway-submit'))
    if(action==='configure'||action==='disable')return reloadGateway(send)
    const {secret}=await send()
    await p.waitForSelector('#finish-key')
    assert.ok(secret&&!(await p.content()).includes(secret))
    await click('#reveal-key')
    assert.ok(await p.innerText('#issued-school-key')===secret)
    const report=await reloadGateway(()=>click('#finish-key'))
    assert.ok(report.keyActive&&report.keyHint&&!JSON.stringify(report).includes(secret))
    assert.ok(!(await p.content()).includes(secret))
    assert.ok(!await p.evaluate(key=>JSON.stringify([localStorage,sessionStorage]).includes(key),secret))
    return secret
  }
  const config=await manage('configure',{route:'primary',enabled:'true',unitPrice:'0.20',inputCost:'0.10',outputCost:'0.20'})
  assert.ok(config.enabled&&config.configured&&config.unitPriceCents===20&&config.quota==='33000')
  step='one-time secret and rotation'
  const firstKey=await manage('issue'),secret=await manage('rotate')
  assert.ok(secret!==firstKey)
  const event={schoolCode,month,serial,requestId:'10',scene:'guide',
    evidence:{task:'CLAIM_GUIDE',facts:{CATEGORY:'REQUIRED'},signals:{CATEGORY:['procurement']}}}
  await assert.rejects(app.advise(firstKey,event),/学校凭证不可用/)
  step='gateway hold, settlement, replay and full release'
  const running=app.advise(secret,event)
  try{
    assert.equal((await refreshGateway()).running,1)
    assert.match(await p.innerText('#gateway-events'),/已预扣/)
  }finally{release?.()}
  const charge=await running
  assert.equal(charge.settled,'0.01246')
  assert.deepEqual(await app.advise(secret,event),charge)
  offline=true
  await assert.rejects(app.advise(secret,{...event,requestId:'11'}),/已释放/)
  const report=await refreshGateway()
  assert.ok(report.success===1&&report.failed===1&&report.unpriced===1&&report.reserved==='0')
  assert.equal(await p.locator('#gateway-events tbody tr').count(),2)
  assert.match(await p.innerText('#gateway-events'),/已退还/)
  assert.equal(await p.innerText('#gateway-settled'),'0.01246')
  assert.equal(await p.innerText('#gateway-profit'),'¥0.002253')
  assert.match(await p.innerText('#gateway-events'),/缓存命中 2,048 · 未命中 138/)
  assert.match(await p.innerText('main'),/实际扣款以供应商账单为准/)
  const priceDetails=p.locator('#gateway-events details').last()
  await priceDetails.locator('summary').click()
  assert.match(await priceDetails.innerText(),/采购 ¥0\.10 \/ ¥0\.20/)
  await priceDetails.locator('summary').click()
  await photo('gateway')
  await p.setViewportSize({width:390,height:865})
  await photo('gateway-narrow')
  await p.setViewportSize(viewport)
  step='gateway key disabled'
  assert.ok(!(await manage('disable')).keyActive)
  assert.match(await p.innerText('#gateway-key'),/已停用/)
  await assert.rejects(app.advise(secret,event),/学校凭证不可用/)
  step='renewal follow-up'
  await nav('reminders')
  await p.selectOption('#school-filter','')
  const read=await submit('action',()=>action('XY-701','readAlert'))
  assert.ok(read.alerts.find(a=>a.contract==='XY-701').read)
  assert.equal(finance.alerts.find(a=>a.contract==='XY-701').read,false)
  await photo('reminders')
  await nav('contracts')
  await action('XY-701','follow')
  await fill({note:'合同已到期，等待校方确认新学期的采购计划。'})
  await save('follow')
  await photo('contracts')
  await nav('schools')
  await photo('schools')
  step='prepare isolated rehearsal'
  await action(school,'dispatch')
  await p.waitForSelector('#nav-dispatch[aria-current=page]')
  assert.equal(await p.inputValue('#school-filter'),schoolCode)
  await p.selectOption('#school-filter','')
  const mockTarget=sequence=>({result:'verified',school:schoolCode,sequence,revision:sha('test revision '+sequence).slice(0,40),
    release:'1.0.0-rc.3',schema:47,id:sha('test manifest '+sequence)})
  const generate=async sequence=>{
    await click('#new-dispatch')
    assert.equal(await input('schoolCode').inputValue(),schoolCode)
    assert.equal(await input('method').inputValue(),sequence===1?'install':'upgrade')
    await upload(Buffer.from(JSON.stringify(mockTarget(sequence))))
    if(sequence===1){
      await p.locator('dialog .summary').waitFor()
      await photo('dispatch-create')
    }
    const {dispatches}=await save('dispatch')
    return dispatches.find(d=>d.schoolCode===schoolCode&&d.state==='pending')
  }
  const dispatch=await generate(1)
  assert.equal(dispatch.mode,'files_only')
  assert.equal(dispatch.serial,serial)
  const [handoff]=await Promise.all([p.waitForEvent('download'),click('a[download]')])
  const bytes=readFileSync(await handoff.path())
  assert.equal(sha(bytes),dispatch.sha256)
  const site=JSON.parse(bytes)
  assert.equal(site.id,dispatch.id)
  assert.equal(verifyLicense(site.license,publicKey).serial,serial)
  await photo('dispatch')
  await p.setViewportSize({width:390,height:865})
  await photo('dispatch-narrow')
  await p.setViewportSize(viewport)
  await click('#logout')
  const support=await login('support')
  step='support role isolation'
  assert.equal(await p.locator('#nav-orders,#nav-licenses,#nav-audit,#nav-statements,#nav-contracts,#nav-income,#nav-reviews,#nav-reminders,#nav-staff,#nav-gateway').count(),0)
  assert.ok(support.rollout.every(r=>!r.contract&&!r.serial&&!r.nextSerial))
  assert.ok(support.dispatches.every(d=>!d.serial))
  await nav('dispatch')
  assert.equal(await p.locator('#new-dispatch,a[download],[data-action="cancelDispatch"]').count(),0)
  step='verify school acceptance digest and update rehearsal only'
  const acceptedAt=new Date().toISOString()
  const receipt=Buffer.from(JSON.stringify({format:'campus-acceptance-v1',schoolCode,month,serial,acceptedAt,
    deployment:{format:'campus-deployment-v1',dispatchId:site.id,sha256:sha(bytes),mode:site.mode,action:site.action,
      target:site.target,backup:'',deployedAt:acceptedAt},licenseImported:true,onboardingReady:true,versionVerified:false})+'\n')
  await click('[data-action="acceptDispatch"]')
  await upload(receipt)
  await fill({sha256:sha('wrong-receipt')})
  await click('#save')
  await p.getByText('回执摘要不一致',{exact:false}).waitFor()
  await fill({sha256:sha(receipt)})
  await photo('dispatch-accept')
  const accepted=await save('acceptDispatch')
  assert.equal(accepted.dispatches.find(d=>d.id===site.id).receiptHash,sha(receipt))
  const status=accepted.rollout.find(s=>s.schoolCode===schoolCode)
  assert.equal(status.drillSequence,1)
  assert.equal(status.sequence,0)
  step='link support case to accepted rehearsal'
  await click('[data-action="serviceDispatch"]')
  await fill({note:'演练完成，需要安排新学期授权培训。',owner:'许宁',priority:'normal'})
  const linked=await save('serviceDispatch')
  const caseId=linked.dispatches.find(d=>d.id===site.id).ticket
  assert.ok(caseId)
  await photo('dispatch-service')
  await click('[data-action="serviceDispatch"]')
  await fill({state:'closed',note:'已确认演练培训完成。'})
  assert.equal((await save('progress')).tickets.find(t=>t.id===caseId).state,'closed')
  await nav('deliveries')
  await click('#new-delivery')
  await fill({schoolCode,action:'install',release:'1.0.0-rc.3',schema:47,sequence:1,revision:sha(schoolCode).slice(0,40),
    note:'已完成安装和首笔报账测试'})
  assert.equal((await save('delivery')).deliveries[0].schoolCode,schoolCode)
  await photo('deliveries')
  step='create and complete ticket'
  await nav('tickets')
  await click('#new-ticket')
  const title='财务月结对账操作培训'
  await fill({schoolCode,title,owner:'许宁',priority:'normal',note:'已约定校内财务人员的培训时间。'})
  await save('ticket')
  await action(title,'progress')
  await fill({state:'closed',note:'已陪同学校完成账单导出与核对。'})
  assert.equal((await save('progress')).tickets.find(t=>t.title===title).state,'closed')
  await photo('tickets')
  await click('#logout')
  await login('admin')
  step='create a named account for one school'
  assert.equal(await p.locator('#nav-orders,#nav-licenses,#nav-reviews,#nav-statements,#nav-dispatch,#nav-gateway').count(),0)
  await nav('staff')
  await click('#new-staff')
  const username='lin.chen',password=randomBytes(24).toString('hex'),next=randomBytes(24).toString('hex')
  await fill({username,name:'林晨',role:'ops',password})
  await p.check('[name=schoolCodes][value='+schoolCode+']')
  const added=(await save('staff')).staff.find(s=>s.username===username)
  assert.ok(added.mustChange&&!added.allSchools)
  assert.deepEqual(added.schoolCodes,[schoolCode])
  await photo('staff')
  await nav('audit')
  await photo('audit')
  await click('#logout')
  const locked=await login(username,password)
  assert.ok(locked.me.mustChange)
  assert.equal(await p.locator('#nav-schools').count(),0)
  step='mandatory first password change'
  await fill({currentPassword:password,newPassword:next,confirmPassword:next})
  const changed=await save('password')
  assert.equal(changed.me.mustChange,false)
  await click('#logout')
  const single=await login(username,next)
  step='server and browser enforce customer scope'
  assert.equal(single.role,'ops')
  assert.deepEqual(single.schools.map(s=>s.schoolCode),[schoolCode])
  for(const key of ['licenses','orders','reviews','contracts','statements','alerts','tickets','income','deliveries','rollout','dispatches'])
    assert.ok(single[key].every(r=>r.schoolCode===schoolCode),key)
  const hidden=board.licenses.find(g=>g.schoolCode!==schoolCode)
  const externalFile=await p.request.get(base+'ops/license?serial='+encodeURIComponent(hidden.serial))
  assert.ok([403,404].includes(externalFile.status()))
  await nav('licenses')
  assert.equal(verifyLicense(await download(serial),publicKey).schoolCode,schoolCode)
  await nav('schools')
  assert.equal(await p.locator('tbody tr').count(),1)
  await photo('scope')
  await nav('gateway')
  await p.waitForSelector('#gateway-key')
  assert.equal(await p.locator('#school-filter option').count(),1)
  assert.equal(await p.inputValue('#school-filter'),schoolCode)
  const forbidden=await p.request.get(base+'ops/gateway?schoolCode='+encodeURIComponent(hidden.schoolCode)+'&month='+month+'&page=1')
  assert.ok([403,404].includes(forbidden.status()))
  await nav('business')
  await p.waitForSelector('#business-stats')
  assert.ok(await p.isVisible('#business-sites'))
  assert.match(await p.innerText('#business-monitor'),/成功\s*1 次/)
  assert.match(await p.innerText('#business-monitor'),/失败\s*1 次/)
  assert.match(await p.innerText('#business-monitor'),/失败退还/)
  await click('[data-business=UNAVAILABLE]')
  assert.equal(await p.locator('tr[data-school]').count(),1)
  assert.ok(await p.isVisible('tr[data-school="'+schoolCode+'"]'))
  await click('#business-schools [data-action=gateway]')
  await p.waitForSelector('#gateway-state')
  assert.equal(await p.inputValue('#gateway-state'),'released')
  assert.equal(await p.locator('#gateway-events tbody tr').count(),1)
  assert.match(await p.innerText('#gateway-events'),/服务不可用/)
  assert.equal(await p.innerText('#gateway-profit'),'¥0.002253')
  await p.selectOption('#gateway-state','success')
  await p.waitForSelector('#gateway-state')
  assert.match(await p.innerText('#gateway-events'),/已结算/)
  await p.selectOption('#gateway-state','')
  await p.waitForSelector('#gateway-events tbody tr:nth-child(2)')
  assert.ok([403,404].includes((await p.request.get(base+'ops/service?schoolCode='+encodeURIComponent(hidden.schoolCode))).status()))
  step='generate and cancel next rehearsal upgrade'
  await nav('dispatch')
  const second=await generate(2)
  assert.equal(second.action,'upgrade')
  await click('[data-action="cancelDispatch"]')
  await fill({note:'校方调整本次演练时间。'})
  const cancelled=await save('cancelDispatch')
  assert.equal(cancelled.dispatches.find(d=>d.id===second.id).state,'cancelled')
  step='remote dispatch and cross-school isolation'
  const upgrade=await generate(2)
  await nav('remote')
  assert.equal(await p.inputValue('#school-filter'),schoolCode)
  await click('#remote-back')
  await p.waitForSelector('#remote-fleet')
  assert.equal(await p.locator('#remote-fleet tbody tr').count(),1)
  assert.ok([403,404].includes((await p.request.get(base+'ops/remote?schoolCode='+encodeURIComponent(hidden.schoolCode))).status()))
  await action(school,'remote')
  const remoteReload=async fn=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===base+'ops/remote?schoolCode='+schoolCode&&r.request().method()==='GET'),fn()])
    assert.equal(res.status(),200)
    await p.waitForSelector('#remote-status')
    return res.json()
  }
  const remoteLogin=async who=>{
    await click('#logout')
    await login(who)
    await nav('schools')
    await action(school,'remote')
    await p.waitForSelector('#remote-status')
  }
  const act=async(selector,settings={},shot='')=>{
    await click(selector)
    await fill({note:'已核对校方联系人及服务工单。',...settings})
    if(await p.isVisible('#remote-consent')){
      assert.ok(await p.isDisabled('#remote-submit'))
      await p.check('#remote-consent')
    }
    if(shot)await photo(shot)
    const send=()=>submit('remote',()=>click('#remote-submit'))
    if(!['#remote-issue','#remote-rotate'].includes(selector))return remoteReload(send)
    const {secret}=await send()
    await p.waitForSelector('#issued-remote-key')
    assert.ok(secret&&!(await p.content()).includes(secret))
    await click('#reveal-key')
    assert.ok((await p.innerText('#issued-remote-key'))===secret)
    const status=await remoteReload(()=>click('#finish-key'))
    assert.ok(status.keyActive&&!JSON.stringify(status).includes(secret))
    assert.ok(!await p.evaluate(s=>JSON.stringify([sessionStorage,localStorage,document.body.textContent]).includes(s),secret))
    return secret
  }
  step='remote monitoring credentials'
  const old=await act('#remote-issue'),remoteSecret=await act('#remote-rotate')
  const health={api:'ok',database:'ok',backup:'warn',ai:'ok',diskFreePercent:46,
    performance:{requests:20,serverErrors:1,meanMs:185,cpuPercent:38,memoryPercent:60},release:'1.0.0-rc.3',revision:sha(schoolCode).slice(0,40),schema:47}
  let sequence=0
  function heartbeat(result,token=remoteSecret){
    return app.remoteSync(token,{schoolCode,sequence:++sequence,observedAt:new Date().toISOString(),health,allowUpgrade:true,
      ...(result?{result}:{})})
  }
  assert.throws(()=>heartbeat(null,old),e=>e.status===401)
  heartbeat()
  const reloadRemote=()=>remoteReload(()=>click('[aria-label="刷新数据"]'))
  assert.equal((await reloadRemote()).status,'warning')
  await p.waitForSelector('#remote-health')
  assert.match(await p.innerText('#remote-performance'),/5\.00%/)
  assert.match(await p.innerText('#remote-performance'),/185 ms/)
  await click('#remote-capacity summary')
  await p.locator('#remote-capacity input').first().fill('5200')
  assert.match(await p.innerText('#remote-capacity [role=status]'),/16 核/)
  await photo('remote-capacity')
  await click('#remote-capacity summary')
  await act('[data-op=ack]',{note:'校方已确认昨夜备份超时，请售后核对。'})
  const linkedAlert=await act('[data-op=ticket]',{owner:'方达',note:'请核对备份并安排离线升级演练。'})
  const alertTicket=linkedAlert.alerts[0].ticket
  assert.ok(alertTicket)
  await p.waitForSelector('[data-ticket="'+alertTicket+'"]')
  await photo('remote-site')
  await p.setViewportSize({width:360,height:850})
  await photo('remote-site-narrow')
  await p.setViewportSize(viewport)
  await remoteLogin('support')
  step='limited support visibility and authorization request'
  assert.equal(await p.locator('#remote-performance,#remote-capacity,#remote-health,#remote-rotate,#remote-disable').count(),0)
  await p.waitForSelector('#remote-restricted')
  const ask=scope=>act('#remote-request',{scope,ticket:alertTicket,minutes:15,note:'核验校内备份并配合校方完成版本演练。'})
  await ask('inspect')
  await click('#remote-access')
  const withdrawal=await act('[data-op=revoke]',{note:'现场确认需另行申请升级权限，撤销当前申请。'})
  assert.equal(withdrawal.grants[0].state,'revoked')
  step='revoked inspection immediately loses access on refresh'
  const inspection=(await ask('inspect')).grants[0]
  app.remoteAction('ops',{schoolCode,action:'approve',id:inspection.id,note:'授权核对健康指标。'})
  await reloadRemote()
  await p.waitForSelector('#remote-health')
  app.remoteAction('ops',{schoolCode,action:'revoke',id:inspection.id,note:'查看完成，及时收回授权。'})
  assert.equal((await reloadRemote()).health,null)
  await p.waitForSelector('#remote-restricted')
  assert.equal(await p.locator('#remote-health').count(),0)
  const permission=(await ask('upgrade')).grants[0]
  assert.equal(permission.state,'pending')
  await remoteLogin('ops')
  await click('#remote-access')
  await act('[data-op=approve]',{note:'校方确认维护时段与文件演练范围。'},'remote-approval')
  await remoteLogin('support')
  step='authorized operator submits staged upgrade'
  await p.waitForSelector('#remote-health')
  await click('#remote-jobs')
  const queued=await act('#remote-queue',{dispatchId:upgrade.id,note:'按校方批准窗口执行文件升级演练。'},'remote-dispatch')
  assert.equal(queued.jobs[0].grantId,permission.id)
  assert.equal(queued.jobs[0].state,'queued')
  const {job}=heartbeat()
  assert.equal(job.dispatchId,upgrade.id)
  const receiptFor=(status,code)=>heartbeat({status,code,jobId:job.id,token:job.token})
  assert.equal(receiptFor('started','ready').ack,'accepted')
  assert.equal((await reloadRemote()).jobs[0].state,'running')
  health.backup='ok'
  assert.equal(receiptFor('rolled_back','restored').ack,'accepted')
  const rollback=await reloadRemote()
  assert.equal(rollback.jobs[0].state,'rolled_back')
  assert.equal(rollback.alerts.find(a=>a.kind==='backup').state,'resolved')
  assert.equal(rollback.health,null)
  await p.waitForSelector('#remote-restricted')
  await p.getByText('已回退',{exact:true}).waitFor()
  await photo('remote-rollback')
  step='close upgrade alert and service ticket'
  await remoteLogin('ops')
  await act('[data-op=resolve]',{note:'校方已核对原版本，确认服务正常并完成补备份。'})
  await click('#remote-tickets')
  await p.locator('article').filter({hasText:'#'+alertTicket+' ·'}).getByText('跟进工单').click()
  await fill({state:'closed',note:'原版本运行正常，已核实备份，校方同意结单。'})
  const outcome=(await save('progress')).tickets.find(t=>t.id===alertTicket)
  assert.equal(outcome.state,'closed')
  assert.ok(outcome.history.some(h=>h.note.includes(job.id)))
  await nav('remote')
  await click('#remote-audit')
  await photo('remote-audit')
  step='fleet health and filters'
  const addSite=(code,readings,offset=0)=>{
    clock.earlier=new Date(Date.now()-offset)
    try{
      const {secret}=app.remoteAction('ops',{schoolCode:code,action:'issue',version:0,note:'校方已核对运维接入条件。'})
      if(readings)app.remoteSync(secret,{schoolCode:code,sequence:1,observedAt:clock.earlier.toISOString(),
        health:{...health,...readings},allowUpgrade:false})
    }finally{clock.earlier=undefined}
  }
  addSite('xinghe',{},240000)
  addSite('chenghu',{diskFreePercent:8,ai:'warn'})
  addSite('chunshan',{})
  addSite('qinghe',{})
  addSite('mingchuan',null)
  await click('#remote-back')
  await p.waitForSelector('#remote-fleet')
  await photo('remote')
  await click('[data-status="offline"]')
  assert.equal(await p.locator('#remote-fleet tbody tr').count(),1)
  assert.ok((await p.innerText('#remote-fleet')).includes('xinghe'))
  await click('[data-status="warning"]')
  assert.ok((await p.innerText('#remote-fleet')).includes('chenghu'))
  await click('[data-status=""]')
  await p.fill('[aria-label="搜索运维学校"]',schoolCode)
  assert.equal(await p.locator('#remote-fleet tbody tr').count(),1)
  await action(school,'remote')
  await p.waitForSelector('#remote-status')
  step='prepare new isolated delivery and school service credentials'
  app.perform('ops','cancelDispatch',{schoolCode,id:upgrade.id,note:'原演练已回退，按校方申请重新安排交付。'})
  await click('#logout')
  await login('ops')
  await nav('schools')
  await action(school,'dispatch')
  const approvedTarget=await generate(2)
  await nav('service')
  await p.waitForSelector('#service-issue')
  const handle=async(key,content)=>{
    step='service '+key
    await click('#service-'+key)
    await fill({content})
    assert.ok(await p.isDisabled('#service-submit'))
    await p.check('#service-confirm')
    const res=await submit('service',()=>click('#service-submit'))
    assert.ok(res.ok)
    if(res.secret){
      await p.waitForSelector('#issued-service-key')
      assert.ok(!(await p.content()).includes(res.secret))
      await click('#reveal-key')
      assert.ok(await p.innerText('#issued-service-key')===res.secret)
      await click('#finish-key')
      assert.ok(!await p.evaluate(s=>JSON.stringify([sessionStorage,localStorage,document.body.textContent]).includes(s),res.secret))
    }
    await p.waitForSelector('dialog[open]',{state:'hidden'})
    await p.waitForSelector(key==='disable'?'#service-issue':'#service-rotate:not([disabled]),#service-thread')
    return res.secret
  }
  const original=await handle('issue','仅用于校内管理员自助服务。')
  const serviceKey=await handle('rotate','经双方核对，更换专用客服凭据。')
  const readSchool=()=>app.schoolService(serviceKey,{action:'view',schoolCode,page:1,
    points:{month,quota:'10000',available:'800',observedAt:new Date().toISOString()}})
  const viaSchool=(action,fields)=>app.schoolService(serviceKey,{action,schoolCode,requestId:randomUUID(),...fields})
  assert.throws(()=>app.schoolService(original,{action:'view',schoolCode,page:1}),e=>e.status===401)
  const subject='校内备份完成，申请重新安排版本升级'
  const {id:customerId}=viaSchool('create',{title:subject,text:'请先核对运行状态，再按校方确认的时段做一次离线演练。',priority:'high'})
  assert.ok(readSchool().points.low)
  await click('#logout')
  await login('support')
  step='public replies only, no internal ticket notes'
  await nav('tickets')
  await action(subject,'progress')
  await p.waitForSelector('#service-thread')
  assert.equal(await p.locator('#service-rotate,#service-disable').count(),0)
  const reply='已收到申请。我们会提交限时授权，请在校方服务中心确认维护时段。'
  await handle('reply',reply)
  await p.getByText(reply).waitFor()
  assert.equal(readSchool().tickets[0].messages.at(-1).text,reply)
  await photo('service')
  await p.setViewportSize({width:360,height:850})
  await photo('service-narrow')
  await p.setViewportSize(viewport)
  heartbeat()
  await click('#service-remote')
  await p.waitForSelector('#remote-request:not([disabled])')
  const auth=(await act('#remote-request',{scope:'upgrade',ticket:customerId,minutes:15,dispatchId:approvedTarget.id,
    note:'核实服务状态并执行本校离线演练。'})).grants[0]
  assert.equal(auth.consent.state,'pending')
  assert.equal(auth.consent.dispatchId,approvedTarget.id)
  await remoteLogin('ops')
  step='operator cannot approve before school consent'
  await click('#remote-access')
  assert.ok(await p.isDisabled('[data-op=approve]'))
  viaSchool('approve',{id:auth.id,note:'校方确认立即开始本次离线演练。',startsAt:''})
  await reloadRemote()
  await p.waitForSelector('[data-op=approve]:not([disabled])')
  await photo('service-consent')
  const internalNote='内部复核记录，仅供公司交付组查看。'
  await act('[data-op=approve]',{note:internalNote})
  await remoteLogin('support')
  await p.waitForSelector('#remote-health')
  await click('#remote-jobs')
  assert.equal((await act('#remote-queue',{dispatchId:approvedTarget.id,note:'执行校方已确认的离线演练。'})).jobs[0].dispatchId,approvedTarget.id)
  const nextJob=heartbeat().job
  assert.equal(nextJob.dispatchId,approvedTarget.id)
  const proof={format:'campus-deployment-v1',dispatchId:approvedTarget.id,sha256:approvedTarget.sha256,
    mode:approvedTarget.mode,action:approvedTarget.action,target:approvedTarget.target,backup:'',deployedAt:new Date().toISOString()}
  const jobClaim={jobId:nextJob.id,token:nextJob.token}
  assert.equal(heartbeat({...jobClaim,status:'started',code:'ready'}).ack,'accepted')
  assert.equal(heartbeat({...jobClaim,status:'success',code:'applied',proof}).ack,'accepted')
  step='resolution, school follow-up, feedback and closure'
  await nav('service')
  await handle('resolve','已完成离线演练，请核实。')
  await p.getByText('解决方案已发送，等待校方评价结单或退回。').waitFor()
  const firstResult=readSchool().tickets[0]
  assert.equal(firstResult.state,'resolved')
  viaSchool('reply',{id:customerId,version:firstResult.version,text:'请再确认是否已切换正式版本。'})
  await click('[aria-label="刷新数据"]')
  await p.waitForSelector('#service-resolve:not([disabled])')
  await handle('resolve','本次为离线演练，正式版本保持不变。')
  const finalResult=readSchool()
  assert.ok(!JSON.stringify(finalResult).includes(internalNote))
  assert.ok(!JSON.stringify(finalResult).includes(nextJob.id))
  viaSchool('rate',{id:customerId,version:finalResult.tickets[0].version,rating:5,comment:'处理及时，已现场核实。'})
  await click('[aria-label="刷新数据"]')
  await p.waitForSelector('#service-feedback')
  assert.match(await p.innerText('#service-feedback'),/5 分/)
  assert.equal(await p.getByText('解决方案已提交，等待校方确认。').count(),0)
  assert.equal(await p.locator('#service-resolve,#service-reply').count(),0)
  await photo('service-feedback')
  await click('#logout')
  await login('finance')
  step='finance business report and month scope'
  await nav('business')
  await p.waitForSelector('#business-stats')
  await p.selectOption('#business-month',prior)
  await p.waitForSelector('#business-stats')
  assert.match(await p.innerText('#business-stats'),/暂无评分/)
  assert.match(await p.innerText('#business-monitor'),/暂无网关调用记录/)
  await p.selectOption('#business-month',month)
  await p.waitForSelector('#business-stats')
  assert.match(await p.innerText('#business-stats'),/5\.0 分/)
  assert.equal(await p.locator('#business-sites,[data-business=remote]').count(),0)
  await click('[data-business=failed]')
  assert.equal(await p.locator('tr[data-school]').count(),1)
  await click('[data-business=failed]')
  assert.equal(await p.getByText('客服',{exact:true}).count(),0)
  await photo('business')
  await click('[data-business=low]')
  assert.ok(await p.locator('#business-schools h2').evaluate(el=>el===document.activeElement))
  assert.equal(await p.locator('tr[data-school]').count(),1)
  assert.match(await p.innerText('tr[data-school]'),/800 \/ 10,000/)
  await p.setViewportSize({width:360,height:850})
  await photo('business-narrow')
  await p.setViewportSize(viewport)
  await click('#logout')
  await login('ops')
  await nav('service')
  await click('[data-service="'+schoolCode+'"]')
  await p.waitForSelector('#service-feedback')
  await handle('disable','校方已完成演练，停用临时客服接入凭据。')
  assert.throws(readSchool,e=>e.status===401)
  await click('#service-remote')
  await p.waitForSelector('#remote-status')
  console.log('PASS self-service credentials, school ticket, consent, remote upgrade, rating, role restrictions and business dashboard')
  assert.equal((await act('#remote-disable')).keyActive,false)
  console.log('PASS remote center, school scope, credential rotation, live monitoring, incident escalation, time-limited authorization, rollback evidence, audit and linked ticket closure')
  await click('#logout')
  await login('ops')
  await photo('overview')
  await p.setViewportSize({width:390,height:865})
  await photo('narrow')
  await click('[aria-label="打开导航"]')
  await nav('orders')
  await p.selectOption('#school-filter',schoolCode)
  assert.equal(await p.locator('tbody tr').count(),1)
  await photo('orders-narrow')
  await click('#logout')
  await p.waitForSelector('#login')
  assert.equal(failure,'')
  console.log('PASS isolated company console, five roles, scope, first password change, alerts, income, review, signed downloads, collection, monthly JSON, gateway keys, hold, billing, release, profit, rehearsal dispatch, digest, acceptance, upgrade cancellation, linked case, manual version and narrow viewport')
}

try{await run()}catch(e){
  console.error('FAIL',step,failure||e.name,e.stack?.match(/company-ui\.mjs:\d+:\d+/g)?.join(', ')||'')
  process.exitCode=1
}finally{
  await browser?.close()
  if(server?.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
  app?.close()
}
