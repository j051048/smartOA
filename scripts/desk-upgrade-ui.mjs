// Launch with material-preview-check.mjs --desk. All business traffic stays in the isolated preview pilot.
import { strict as assert } from 'node:assert'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const output='.local/verification/desk-upgrade'
const apiPath='/api/v1/'
export async function verifyDesk({raw,port,tokens,files,multi,api,ready,dir,experience=false,sampleBudget,webReview=false,leavePilot,meetingPilot}){
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080].includes(port))
  const officePilot=leavePilot||meetingPilot
  if(officePilot) assert.equal(port,18080)
  mkdirSync(output,{recursive:true})
  const browser=await chromium.launch({channel:'msedge',headless:true})
  const errors=[]
  let active,step='login'
  async function page(mobile=false,role='teacher'){
    const url='http://127.0.0.1:'+(mobile?5174:5173)
    const p=await browser.newPage({serviceWorkers:'block',viewport:mobile?{width:393,height:866}:{width:1440,height:940},
      isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?1.25:1})
    active=p
    p.setDefaultTimeout(11000)
    const user=await raw(role,'auth/me')
    p.on('pageerror',()=>errors.push('page exception'))
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const req=route.request(), u=new URL(req.url()), business=u.pathname.startsWith(apiPath)
      if(u.origin!==url || u.username || u.password) return route.abort()
      if(!business) {
        const queueBuild=webReview && process.env.CAMPUS_QA_BUILD==='pending'
        if(!officePilot && !queueBuild && process.env.CAMPUS_QA_BUILD!=='release') return route.continue()
        const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':queueBuild?'.local/verification/pending-queue-web':'apps/web/dist')
        const file=path.resolve(root,u.pathname==='/'?'index.html':u.pathname.slice(1))
        if(!file.startsWith(root+path.sep)||!existsSync(file)) return route.abort()
        return route.fulfill({path:file})
      }
      const endpoint=u.pathname.slice(apiPath.length)
      if(endpoint==='auth/login')return route.fulfill({json:{user,token:tokens[role]}})
      const edit=multi && req.method()==='POST' && (role==='teacher' && /^material-previews\/\d+\/corrections$/.test(endpoint) ||
        role==='finance' && /^claims\/\d+\/review\/(preview|corrections)$/.test(endpoint))
      const returnRequest=(experience && role==='finance' || webReview && ['finance','leader','principal'].includes(role))
        && req.method()==='POST' && /^claims\/\d+\/decisions$/.test(endpoint)
      // Only the mobile exercise customizes this teacher's service tiles. No other role or view may write.
      const favorites=experience && mobile && role==='teacher' && endpoint==='workbench/preferences' &&
        req.method()==='POST' && req.headers().authorization==='Bearer '+tokens[role] &&
        req.postDataJSON()?.view==='all'
      const write=meetingPilot ? req.method()==='POST' && (
        role==='admin' && /^(?:attachments|announcements|meetings|meetings\/\d+\/minutes|meetings\/tasks\/\d+\/actions)$/.test(endpoint) ||
        role==='teacher' && /^(?:attachments|meetings\/tasks\/\d+\/actions|announcements\/\d+\/(?:open|ack))$/.test(endpoint)
      ) : leavePilot ? req.method()==='POST' && (
        role==='teacher' && /^(?:attachments|leaves(?:\/check|\/\d+\/actions)?)$/.test(endpoint) ||
        ['head','leader','principal'].includes(role) && /^leaves\/\d+\/actions$/.test(endpoint) ||
        role==='admin' && endpoint==='leaves/policy'
      ) : edit || returnRequest || favorites || role==='teacher' && req.method()==='POST' &&
        /^(?:reimbursements\/precheck|attachments|material-previews|claim-drafts(?:\/\d+(?:\/submit)?)?)$/.test(endpoint)
      if(req.method()!=='GET' && !write){
        errors.push('unexpected '+endpoint);return route.abort()
      }
      try {
        const response=await route.fetch({url:'http://127.0.0.1:'+port+u.pathname+u.search,maxRedirects:0})
        if(!response.ok() && !(webReview && role==='leader' && returnRequest && response.status()===409))errors.push(response.status()+' '+endpoint)
        await route.fulfill({response})
      }catch{await route.abort().catch(()=>{})}
    })
    if(!mobile) await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),tokens[role])
    await p.goto(url+'/')
    if(mobile){
      await p.locator('input:visible').first().fill(user.username)
      await p.locator('input:visible').last().fill('pilot')
      await p.getByText('登录',{exact:true}).last().tap()
    }
    await p.waitForSelector(mobile?'#desk-stat-todo':'#desk-count-todo')
    return p
  }
  async function photo(p,name){
    await p.waitForTimeout(420)
    await p.locator('uni-toast:visible,.el-message:visible').first().waitFor({state:'hidden'})
    assert.equal(await p.locator('input[type=password]:visible').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
    await p.screenshot({path:output+'/'+name+'.png',animations:'disabled'})
  }
  async function post(p,pattern,action,inspect){
    const [r]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST' && pattern.test(new URL(r.url()).pathname)),action()])
    assert.equal(r.status(),200)
    if(inspect)inspect(r.request().postDataJSON())
    return r.json()
  }
  // OCR can finish before or after the initial photo autosave. Wait for the snapshot carrying the edit.
  async function autoSave(p,matches,action){
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.request().method()==='POST'&&/^\/api\/v1\/claim-drafts(?:\/\d+)?$/.test(new URL(r.url()).pathname)
        &&matches(r.request().postDataJSON())),
      action(),
    ])
    assert.equal(response.status(),200)
    return response.json()
  }
  const progress=async (p,mobile=false)=>Number((await p.innerText(mobile?'#desk-stat-progress .number':'#desk-count-progress b')).trim())
  try{
    if(officePilot){
      step=meetingPilot?'meeting tasks':'leave attendance'
      await officePilot({page,post,photo})
      assert.deepEqual(errors,[])
      return
    }
    if(webReview){
      step='web review'
      await (await import('./web-review-check.mjs')).verifyWeb({raw,page,post,photo,autoSave,api,ready,sampleBudget})
      assert.deepEqual(errors,[])
      return
    }
    if(experience){
      step='mobile experience'
      await (await import('./mobile-experience-check.mjs')).verifyMobile({raw,page,post,photo,api,ready,sampleBudget,tokens})
      assert.deepEqual(errors,[])
      return
    }
    if(multi) {
      step='multi invoice'
      await (await import('./multi-invoice-check.mjs')).verifyMulti({raw,page,photo,post,autoSave,api,ready,files,dir})
      assert.deepEqual(errors,[])
      return
    }
    const m=await page(true)
    step='mobile directory'
    assert.equal(await m.locator('.shortcuts .tile').count(),8)
    assert.equal(await m.locator('#desk-agents,#desk-scan').count(),0)
    const count=await progress(m,true)
    await photo(m,'mobile-home')
    await m.tap('#desk-apps')
    await m.waitForSelector('#app-scan')
    await photo(m,'mobile-apps')
    await m.fill('#app-search input','ocr')
    await m.waitForSelector('#app-submit',{state:'hidden'})
    await m.tap('#app-scan')
    await m.waitForSelector('#claim-step-1.active')
    await m.waitForSelector('#scan-choose')
    await photo(m,'mobile-scan')
    step='mobile invoice OCR'
    const number='2690000'+Date.now()
    const pdf=execFileSync('python',['-B','-m','services.risk.tests.digital_invoice_fixture',number],{windowsHide:true})
    const [chooser]=await Promise.all([m.waitForEvent('filechooser'),m.tap('#attachment-pdf')])
    // The intercepted multipart request must carry the actual file bytes across origins.
    const draft=await autoSave(m,data=>data.amountCents===250000&&!!data.description&&!!data.title,
      ()=>post(m,/\/attachments$/,()=>chooser.setFiles({name:'teaching.pdf',mimeType:'application/pdf',buffer:pdf})))
    await m.waitForSelector('#scan-undo')
    assert.match(await m.innerText('#scan-fill'),/教学设备运输及安装/)
    assert.match(await m.innerText('#scan-fill'),/2500\.00/)
    await m.locator('#scan-fill').evaluate(el=>el.scrollIntoView({block:'center'}))
    await photo(m,'mobile-check')
    await m.tap('#scan-manual')
    await m.waitForSelector('#claim-step-2.active')
    await m.waitForSelector('#draft-saved')
    assert.equal(Number(await m.inputValue('#claim-amount input')),2500)
    assert.equal(await m.inputValue('#claim-title input'),'教学设备运输及安装费用报账')
    assert.equal(draft.description,'报销教学设备运输及安装费用')
    await photo(m,'mobile-digital-invoice')
    assert.equal(draft.amountCents,250000)
    assert.ok(draft.description && draft.attachments.length===1)
    console.log('PASS H5 catalog search, scan, digital PDF automatic title, total and description, cloud save')
    await m.close()

    step='mobile draft selection'
    const mobile=await page(true)
    await mobile.tap('#home-scan')
    await mobile.tap('#scan-choose')
    await mobile.tap('#draft-'+draft.id)
    await mobile.waitForSelector('#attachment-'+draft.attachments[0].id)
    await mobile.tap('#scan-manual')
    await mobile.waitForSelector('#claim-step-2.active')
    await mobile.fill('#claim-title input','')
    await mobile.tap('#sentence-example')
    await mobile.tap('#sentence-parse')
    await mobile.waitForSelector('#sentence-title')
    await photo(mobile,'mobile-sentence')
    const edited=await autoSave(mobile,data=>data.title==='采购实验课用品',()=>mobile.tap('#sentence-apply'))
    assert.equal(edited.id,draft.id)
    assert.ok(edited.version>draft.version)
    await mobile.waitForSelector('#draft-saved')
    await mobile.waitForFunction(()=>document.querySelector('#claim-title input')?.value==='采购实验课用品')
    assert.equal(await mobile.inputValue('#claim-title input'),'采购实验课用品')
    assert.equal(Number(await mobile.inputValue('#claim-amount input')),2500)
    assert.equal(await mobile.inputValue('#claim-description textarea'),draft.description)
    await mobile.close()
    console.log('PASS mobile draft selection and autosave, sentence did not replace scanned amount')

    step='web home and catalog'
    const w=await page()
    assert.equal(await w.locator('.shortcuts .services button').count(),8)
    assert.equal(await w.locator('#desk-count-agents,#service-scan').count(),0)
    assert.equal(await progress(w),count)
    await photo(w,'web-home')
    await w.setViewportSize({width:390,height:844})
    await photo(w,'web-narrow')
    await w.setViewportSize({width:1440,height:940})
    await w.click('#desk-apps')
    await w.waitForSelector('#app-scan')
    await photo(w,'web-apps')
    await w.fill('#desk-query','OCR')
    await w.waitForSelector('#app-claim',{state:'hidden'})
    await w.click('#app-scan')
    step='web scan and cross-device continuation'
    await w.waitForSelector('#scan-choose')
    await w.waitForSelector('#draft-steps[data-step="1"]')
    await photo(w,'web-scan')
    await w.selectOption('#scan-choose',String(draft.id))
    await w.waitForSelector('[data-draft-code="'+draft.attachments[0].id+'"]')
    await w.click('#scan-manual')
    await w.waitForSelector('#draft-steps[data-step="2"]')
    assert.equal(await w.inputValue('#draft-description'),draft.description)
    assert.equal(await w.inputValue('#draft-title'),edited.title)
    await w.fill('#draft-title','')
    await w.fill('#sentence-input','采购教学展示台，合计 1260 元')
    await w.click('#sentence-parse')
    assert.equal(await w.isChecked('#sentence-amount'),false)
    assert.equal(await w.isChecked('#sentence-title'),true)
    await photo(w,'web-sentence')
    await w.selectOption('#draft-project',{index:1})
    const saved=await autoSave(w,data=>data.title==='采购教学展示台'&&!!data.projectCode,()=>w.click('#sentence-apply'))
    await w.waitForSelector('#draft-version[data-state="saved"]')
    assert.equal(saved.id,draft.id)
    assert.ok(saved.version>edited.version)
    assert.equal(await w.inputValue('#draft-title'),'采购教学展示台')
    assert.equal(Number(await w.inputValue('#draft-amount')),2500)
    assert.equal(await w.inputValue('#draft-description'),draft.description)
    step='web submission'
    const claim=await post(w,/\/submit$/,async()=>{
      await w.click('#draft-submit')
      await w.waitForSelector('#draft-steps[data-step="3"]')
      await w.waitForSelector('#draft-confirmation')
      await w.click('.el-message-box .el-button--primary')
    })
    assert.equal(claim.amountCents,250000)
    assert.equal(claim.attachments[0].id,draft.attachments[0].id)
    assert.equal(claim.budget.state,'held')
    await w.waitForSelector('.claim-summary')
    await w.close()
    console.log('PASS Web catalog search, invoice draft, selective sentence adoption and submission',claim.claimNo)

    step='in-progress across devices'
    const desk=await page()
    assert.equal(await progress(desk),count+1)
    await desk.click('#desk-count-progress')
    await desk.fill('#desk-filter',claim.claimNo)
    await desk.waitForSelector('[data-row="claim-'+claim.id+'"]')
    await photo(desk,'web-progress')
    await desk.close()
    const phone=await page(true)
    assert.equal(await progress(phone,true),count+1)
    await phone.tap('#desk-stat-progress')
    await phone.waitForSelector('#applications-progress.chosen')
    await phone.waitForSelector('[data-claim-id="'+claim.id+'"]')
    await photo(phone,'mobile-progress')
    await phone.close()
    step='approval'
    let accepted
    for(const [i,role] of ['head','finance','leader','principal'].entries()){
      if(role==='finance'){
        const path='claims/'+claim.id
        const preview=await raw(role,path+'/material-previews')
        assert.equal(preview.items[0].reused,true)
        const review=await raw(role,path+'/review'), [doc]=review.documents
        assert.ok(doc.cached && review.canEdit)
        assert.equal(doc.number,number)
        assert.equal(doc.invoiceCode,null)
        assert.deepEqual([doc.buyer,doc.seller,doc.date],['示范实验学校','示例商贸部','2026-12-29'])
        assert.deepEqual([doc.netCents,doc.taxCents,doc.totalCents],[247525,2475,250000])
        assert.equal(doc.lines.length,1)
        assert.match(doc.lines[0].name,/教学设备运输及安装/)
        assert.equal(doc.lines[0].unitPrice,'2475.24752475248')
        assert.equal(doc.lines[0].amountCents,247525)
        assert.ok(doc.lines[0].box?.length===4)
        const corrected=await raw(role,path+'/review/corrections',{baseVersion:review.editVersion,sourceToken:review.sourceToken,
          attachmentId:doc.id,changes:[{field:'name',lineIndex:0,value:'生活服务 · 教学设备运输及安装'}],reason:'测试按原件整理分类与品名'})
        assert.equal(corrected.editVersion,1)
        assert.equal(corrected.documents[0].lines[0].unitPrice,doc.lines[0].unitPrice)
        assert.equal(corrected.invoiceTotalCents,250000)
        assert.ok(!corrected.issues.some(i=>['price_precision','line_amount_mismatch'].includes(i.code)))
        console.log('PASS 20 digit identifier without code, both parties, wrapped line, exact price, finance reuse and correction')
      }
      accepted=await raw(role,'claims/'+claim.id+'/decisions',{stage:i+1,decision:'approved',opinion:'教学用品采购联调，已核对票据'})
    }
    assert.equal(accepted.state,'archived')
    assert.equal(accepted.budget.state,'spent')
    const home=await page()
    assert.equal(await progress(home),count)
    console.log('PASS matching progress list, four approvals, spent budget, active count restored',accepted.archiveNo,count,'->',count+1,'->',count)
    step='web invoice from home'
    await home.click('#home-scan')
    await home.waitForSelector('#draft-file',{state:'attached'})
    // Generate a fresh original each run. Reusing the static archived invoice must suppress autofill.
    const fixture=await browser.newPage({viewport:{width:1500,height:940}})
    await fixture.setContent('<style>body{margin:40px 72px;font:36px/1.8 "Microsoft YaHei";color:#172631}</style>'+
      '<h2>电子发票（普通发票）</h2>发票号码：2690001'+Date.now()+'<br>购买方：示范实验学校<br>销售方：教学设备测试中心<br>'+
      '项目名称　 数量　 单价　　 金额　　 税率　 税额<br>展示台　　 2　　 1000.00　 2000.00　 0%　　0.00<br>'+
      '合计 ￥2000.00 ￥0.00<br>价税合计（小写）￥2000.00<br>合成样张 · 无效凭据')
    const png=await fixture.screenshot()
    await fixture.close()
    await post(home,/\/attachments$/,()=>home.setInputFiles('#draft-file',{name:'invoice.png',mimeType:'image/png',buffer:png}))
    await home.waitForSelector('#draft-auto-summary',{timeout:85000})
    await home.click('#scan-manual')
    await home.waitForSelector('#draft-steps[data-step="2"]')
    await home.waitForSelector('#draft-version[data-state="saved"]')
    assert.equal(Number(await home.inputValue('#draft-amount')),2000)
    assert.ok((await home.inputValue('#draft-title')).trim())
    await photo(home,'web-auto')
    await home.close()
    step='mobile new claim sentence'
    const fresh=await page(true)
    assert.equal(await progress(fresh,true),count)
    await fresh.tap('#desk-submit')
    await fresh.waitForSelector('#claim-step-1.active')
    await fresh.tap('#claim-next')
    await fresh.waitForSelector('#claim-step-2.active')
    await fresh.tap('#sentence-example')
    await fresh.tap('#sentence-parse')
    await post(fresh,/reimbursements\/precheck$/,()=>fresh.tap('#sentence-apply'))
    await fresh.waitForSelector('#draft-saved')
    assert.equal(Number(await fresh.inputValue('#claim-amount input')),1260)
    assert.equal(await fresh.inputValue('#claim-title input'),'采购实验课用品')
    await photo(fresh,'mobile-filled')
    await fresh.close()
    console.log('PASS Web OCR, restored mobile count, new claim from one sentence and cloud draft')

    step='role isolation'
    const vendor=await page(true,'vendor')
    await vendor.tap('#desk-apps')
    await vendor.waitForSelector('#app-repairs')
    assert.equal(await vendor.locator('#app-scan,#app-submit').count(),0)
    await vendor.close()
    const finance=await page(false,'finance')
    await finance.click('#desk-apps')
    await finance.waitForSelector('#app-budgets')
    assert.equal(await finance.locator('#app-scan,#app-claim').count(),0)
    await finance.close()
    assert.deepEqual(errors,[])
    console.log('PASS vendor and finance directories, no teacher scan grants')
  } catch(e) {
    if(active && !active.isClosed() && !await active.locator('input[type=password]:visible').count())
      await active.screenshot({path:output+'/failure.png'}).catch(()=>{})
    console.error('Desk step:',step,errors,e.stack?.split('\n').find(t=>t.includes('desk-upgrade-ui.mjs')))
    throw e
  }finally{await browser.close()}
}
