// Local synthetic finance, approver or teacher session from isolated regression fixtures. No credentials saved.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
let browser,step='input',failure=''
async function main(){
  const {id,token,port,receiptId,invoiceId,contractId,approve=false,late=false,head=false,flow=false,payment=false,h5Port=5174}=JSON.parse(fs.readFileSync(0,'utf8'))
  assert.ok(Number.isSafeInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080,15173,15174,18180,18181].includes(port))
  assert.equal(Number(process.env.CAMPUS_PORT),port)
  assert.ok(token&&[id,...(late||flow?[]:approve||head?[receiptId]:[invoiceId,contractId,receiptId])].every(n=>Number.isSafeInteger(n)&&n>0))
  assert.ok([5174,15174].includes(h5Port))
  const formal=approve||late||head
  const dir='.local/verification/'+(flow?'approvals':formal?'formal':'previews')
  assert.equal(JSON.parse(fs.readFileSync(dir+'/pilot/.local/mysql-local.json','utf8')).port,flow?13336:formal?13356:13346)
  const api='http://127.0.0.1:'+port,h5='http://127.0.0.1:'+h5Port,base='/api/v1/claims/'+id
  const read=async route=>{
    const r=await fetch(api+route,{headers:{Authorization:'Bearer '+token},redirect:'error'})
    assert.equal(r.status,200)
    return r.json()
  }
  const user=await read('/api/v1/auth/me')
  if(payment)assert.ok(flow&&!head)
  assert.ok(user.roles.includes(payment?'teacher':head?'department_head':late?'supervising_leader':'finance'))
  const claim=await read(base)
  if(payment)assert.ok(claim.state==='archived' && claim.submitterId===user.id)
  else if(flow) assert.ok(head && claim.canDecide && claim.stage===1 && claim.flow.steps.some(s=>s.kind==='co'&&s.state==='pending'&&s.name===user.name))
  else assert.ok(claim.canDecide && (late ? claim.stage===3 : claim.stage===(head?1:2) && claim.attachments.some(f=>f.id===receiptId)))
  const allowed=new Set((payment?[]:flow?['decisions']:late||head?[]:approve?['clearance','decisions']:['review/preview','review/corrections','contracts/'+contractId+'/review']).map(p=>base+'/'+p))
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:408,height:920},isMobile:true,hasTouch:true,deviceScaleFactor:1.5})
  p.setDefaultTimeout(16000)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  await p.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),method=request.method()
    const business=url.pathname.startsWith('/api/v1/'),login=url.pathname==='/api/v1/auth/login'
    if(url.origin!==h5||url.username||url.password||(!['GET','HEAD'].includes(method)&&!(method==='POST'&&(login||allowed.has(url.pathname))))){
      failure ||= 'blocked request'
      return route.abort()
    }
    try{
      if(login)return route.fulfill({json:{token,user}})
      if(!business) {
        // Exercise built assets, even on a machine without a Vite dev server.
        const root=path.resolve('apps/miniapp/dist/build/h5')
        const file=path.resolve(root,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1)))
        if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort()
        return route.fulfill({path:file})
      }
      const options={maxRedirects:0,timeout:30000}
      if(business)options.url=api+url.pathname+url.search
      const response=await route.fetch(options)
      if(response.status()>=300&&response.status()!==304)failure ||= 'HTTP '+response.status()+' '+url.pathname
      return await route.fulfill({response})
    }catch{
      if(!p.isClosed()&&business)failure ||= 'local route failure'
      await route.abort().catch(()=>{})
    }
  })
  async function photo(name,focus){
    if(focus)await focus.evaluate(e=>window.scrollBy(0,e.getBoundingClientRect().top-80))
    await p.waitForTimeout(400)
    assert.equal(await p.locator('input[type="password"]:visible').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await p.screenshot({path:dir+'/phone-'+name+'.png',animations:'disabled'})
  }
  async function post(path,selector){
    const [r]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===base+'/'+path),p.tap(selector)])
    assert.equal(r.status(),200)
    return r.json()
  }
  async function expand(key){
    const section=p.locator('#claim-'+key)
    await section.waitFor()
    if(!await section.locator('.body').isVisible())await section.locator('.group').tap()
    await section.locator('.body').waitFor()
    return section
  }
  async function locate(target,kind,file){
    step='view '+kind
    const [r]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname.startsWith(base+'/'+kind+'/'+file+'/pages/')),target.tap()])
    assert.equal(r.status(),200)
    assert.match(r.headers()['content-type'],/^image\/jpeg/)
    const viewer=p.locator('.contract-viewer:visible')
    await viewer.locator('.region.active').first().waitFor()
    await viewer.locator('.quote').waitFor()
    assert.ok((await viewer.locator('.risk-headline').innerText()).trim())
    await photo(kind==='brief/receipts'?'head':kind)
    await viewer.getByText('关闭',{exact:true}).tap()
    await viewer.waitFor({state:'hidden'})
  }
  step='open finance detail'
  await p.goto(h5+'/')
  await p.locator('input:visible').first().fill(user.username)
  await p.locator('input:visible').last().fill('session-placeholder')
  await p.getByText('登录',{exact:true}).last().tap()
  await p.waitForSelector('#desk-stat-todo')
  await p.goto(h5+'/#/pages/detail/index?id='+id)
  if(payment) {
    step='teacher payment status'
    const card=p.locator('#claim-payment')
    if(payment==='failed'){
      await card.locator('.status.warning').waitFor()
      assert.match(await card.locator('.approved').innerText(),/审批已通过.*128\.50/)
      await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===base+'/payment'&&r.request().method()==='GET'&&r.ok()),
        card.getByText('刷新进度',{exact:true}).tap()])
      await card.locator('.status.warning').waitFor()
      assert.equal(await card.locator('.step').count(),0)
      assert.equal(await card.locator('.status').innerText(),'付款未成功')
      assert.match(await card.innerText(),/无需重复报账/)
      assert.doesNotMatch(await card.innerText(),/银行流水|收款账号|开户行|下载回单|TEST-|\.pdf/i)
      await photo('teacher-failed',card)
      assert.ok(!failure)
      console.log('PASS mobile H5 teacher warning persists after refresh, no duplicate claim or bank details')
      return
    }
    await card.locator('.status.complete').waitFor()
    assert.equal(await card.locator('.status').innerText(),'已入账')
    const progress=await read(base+'/payment')
    assert.equal(progress.state,'posted')
    assert.deepEqual(await card.locator('.step.done .value').allInnerTexts(),[progress.paidOn,'已上传',progress.entryDate])
    assert.doesNotMatch(await card.innerText(),/银行流水|收款账号|开户行|下载回单|TEST-|\.pdf/i)
    await photo('teacher-posted',card)
    assert.ok(!failure)
    console.log('PASS mobile H5 teacher progress after posting, receipt indicator and no bank data')
    return
  }
  await p.waitForSelector('#approval-brief .signal')
  assert.ok(await p.locator('#approval-brief .signal').count()>=3)
  if(flow) {
    step='mobile counter-signature and independent pending slots'
    const board=p.locator('#claim-flow')
    await board.waitFor()
    const text=await board.innerText()
    assert.ok(text.includes(claim.flow.ruleName)&&text.includes('会签')&&text.includes(user.name))
    assert.equal(await board.locator('.member .status.pending').count(),2)
    await photo('flow',board)
    await p.tap('#claim-add-signer')
    await p.waitForSelector('#claim-signer')
    assert.ok(await p.locator('#approval-opinion .approve .primary[disabled]').count())
    await board.locator('.form .buttons .link').tap()
    await p.waitForSelector('#claim-signer',{state:'detached'})
    await p.fill('#approval-opinion textarea','已代理核对本次采购')
    await p.tap('#approval-opinion .approve .primary:not([disabled])')
    const result=await post('decisions','.uni-modal__btn_primary')
    assert.equal(result.stage,1)
    assert.equal(result.canDecide,false)
    assert.equal(result.records.at(-1).kind,'co')
    assert.equal(result.records.at(-1).actorName,user.name)
    await board.getByText('1/2 已同意',{exact:true}).waitFor()
    assert.equal(await p.locator('#approval-opinion,#claim-add-signer').count(),0)
    assert.ok(!failure)
    console.log('PASS mobile H5 co-signer status, add-signer interlock, proxy signs without advancing stage')
    return
  }
  if(head){
    await p.locator('.receipt-link').tap()
    await locate(p.locator('#approval-brief .line.danger').first(),'brief/receipts',receiptId)
    assert.equal(await p.locator('.audit-head,.audit-submit').count(),0)
    assert.ok(!failure)
    console.log('PASS first reviewer readonly receipt, alert and protected original on phone')
    return
  }
  if(late){
    await p.getByText(/请当前财务负责人完成跟进后刷新/).first().waitFor()
    // uni-button is a custom element. Check the actual flag and a touch, not HTMLButtonElement semantics.
    const decision=await p.waitForSelector('#approval-opinion .approve .primary[disabled]')
    await p.waitForSelector('#approval-opinion .return:not([disabled])')
    await decision.scrollIntoViewIfNeeded()
    const bounds=await decision.boundingBox()
    await p.touchscreen.tap(bounds.x+bounds.width/2,bounds.y+bounds.height/2)
    await p.waitForTimeout(250)
    assert.equal(await p.locator('.uni-modal:visible,.uni-modal__btn_primary:visible').count(),0)
    assert.equal(await p.locator('.audit-head,.receipt-link').count(),0)
    await photo('late',p.locator('#approval-opinion'))
    assert.ok(!failure)
    console.log('PASS phone late result blocks approval, allows return, withholds receipt page')
    return
  }
  await photo('brief',p.locator('#approval-brief'))
  await p.waitForSelector('.audit-head')
  await p.waitForSelector('#voucher-'+receiptId,{state:'attached'})
  await p.waitForSelector('.approve .primary[disabled]')
  await photo('overview',p.locator('.audit-head'))
  const review=await expand('review')
  await p.tap('#voucher-'+receiptId)
  await locate(review.getByText(/定位第.*页/).first(),'review',receiptId)
  if(!approve){
    step='invoice correction preview'
    await p.tap('#voucher-'+invoiceId)
    await p.tap('#voucher-edit-'+invoiceId)
    await p.fill('#voucher-buyer input','示范学校教学部')
    await p.fill('#voucher-reason textarea','财务核对原件后独立记录修正')
    const trial=await post('review/preview','#voucher-preview')
    assert.equal(trial.documents.find(d=>d.id===invoiceId).buyer,'示范学校教学部')
    step='save invoice'
    const updated=await post('review/corrections','#voucher-save')
    assert.equal(updated.editVersion,1)
    assert.equal(updated.documents.find(d=>d.id===invoiceId).buyer,'示范学校教学部')
    await p.waitForSelector('#voucher-save',{state:'hidden'})
    const contracts=await expand('contracts')
    await locate(contracts.locator('.evidence-link').last(),'contracts',contractId)
    step='review six contract terms'
    const choices=p.locator('[id^="contract-'+contractId+'-"][id$="-confirmed"]')
    await choices.first().waitFor()
    assert.equal(await choices.count(),6)
    const low=contracts.locator('#low-risks-'+contractId)
    if(await low.isVisible()){
      await low.tap()
      assert.ok(await contracts.locator('.finding:has(.risk.low) .chosen').count()>0)
      assert.equal(await contracts.locator('.finding:not(:has(.risk.low)) .chosen').count(),0)
    }
    for(let n=0;n<6;n++){
      if(!await choices.nth(n).evaluate(el=>el.classList.contains('chosen')))await choices.nth(n).tap()
    }
    await p.fill('#contract-summary-'+contractId+' textarea','联调人工核对六类条款与原件，已登记风险。')
    const result=await post('contracts/'+contractId+'/review','#contract-submit-'+contractId)
    assert.ok(result.complete)
    assert.equal(result.documents.find(d=>d.id===contractId).review.decisions.length,6)
    await p.waitForSelector('.approve .primary:not([disabled])')
    console.log('PASS phone H5 annotated receipt and contract, invoice recheck and correction, six decisions, approval unlocked')
  }else{
    step='formal clearance'
    const report=await read(base+'/clearance')
    assert.ok(report.formal&&report.canReview&&report.outstanding>0)
    await expand('clearance')
    for(const item of report.items){
      if(item.level==='info'||report.history.some(e=>e.item.token===item.token))continue
      assert.notEqual(item.level,'block')
      const selector='#check-submit-'+item.key
      await p.tap('#check-'+item.key+'-manual:not([disabled])')
      await p.fill('#check-note-'+item.key+' textarea','已逐行核对签收原件、金额及相关材料。')
      await post('clearance',selector)
      await p.waitForSelector(selector,{state:'hidden'})
    }
    const after=await read(base+'/clearance')
    assert.equal(after.outstanding,0)
    assert.ok(after.history.some(e=>e.item.key==='receipt-'+receiptId))
    step='approve after clearance'
    await p.tap('.approve .primary:not([disabled])')
    const next=await post('decisions','.uni-modal__btn_primary')
    assert.equal(next.stage,3)
    console.log('PASS phone H5 second review locked until receipt and risks cleared, approval advances to stage 3')
  }
  assert.ok(!failure)
}
main().catch(e=>{
  console.error('FAIL',step,failure||e.name,e.stack?.match(/phone-finance-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(()=>browser?.close())
