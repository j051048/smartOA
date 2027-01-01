// Edge tests use one synthetic pilot. Keep transferred sessions in memory.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/previews',web='http://127.0.0.1:5173'
const allowedPost=/^\/api\/v1\/(?:attachments|reimbursements\/precheck|material-previews(?:\/\d+\/corrections)?)$/
const buyer='示范学校教学部'
let browser,step='pilot configuration',failure=''
let input,api,draft,invoiceId,receiptId,contractId

async function pageFor(user) {
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:1550,height:1180},deviceScaleFactor:1})
  p.setDefaultTimeout(15000)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  if(p.routeWebSocket) await p.routeWebSocket('**/*',socket=>{
    if(new URL(socket.url()).origin===web.replace('http:','ws:')) socket.connectToServer()
    else socket.close()
  })
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method()
    const business=url.pathname.startsWith('/api/v1/')
    const allowed=url.origin===web
    const validPost=user==='teacher' && method==='POST' && (allowedPost.test(url.pathname) ||
      ['/api/v1/'+draft,'/api/v1/'+draft+'/submit'].includes(url.pathname))
    if(!allowed || url.username || url.password || (!['GET','HEAD'].includes(method) && !validPost)) {
      failure ||= 'blocked unexpected request '+(business?url.pathname:'asset')
      return route.abort()
    }
    if(!business && process.env.CAMPUS_QA_BUILD==='release'){
      const root=path.resolve('apps/web/dist')
      const file=path.resolve(root,url.pathname==='/'?'index.html':url.pathname.slice(1))
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.abort()
      return route.fulfill({path:file})
    }
    try{
      const options={maxRedirects:0,timeout:15000}
      if(business) options.url=api+url.pathname+url.search
      const response=await route.fetch(options)
      const code=response.status()
      if(code>=300 && code<400 && code!==304) {
        failure ||= 'blocked redirect'
        return route.abort()
      }
      if(business && code>=400) failure ||= 'API HTTP '+code+' '+url.pathname
      await route.fulfill({response})
    } catch {
      if(!p.isClosed() && business) failure ||= 'local route failure'
      await route.abort().catch(()=>{})
    }
  })
  await p.addInitScript(({origin,token})=>{
    if(location.origin===origin) sessionStorage.setItem('campus-office.v1.session',token)
  },{origin:web,token:input.tokens[user]})
  const auth=await result(p,'GET','auth/me',()=>p.goto(web+'/'))
  assert.ok(auth.roles.includes(user))
  return p
}

async function result(p,method,endpoint,action=async()=>{}) {
  const [response]=await Promise.all([
    p.waitForResponse(r=>r.request().method()===method && new URL(r.url()).pathname==='/api/v1/'+endpoint),action()
  ])
  assert.equal(response.status(),200)
  return response.json()
}

async function photo(p,name,selector) {
  await p.locator(selector).first().evaluate(el=>el.scrollIntoView({block:'center'}))
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden'})
  assert.equal(await p.locator('#login:visible, #wechat-login:visible, input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/page-'+name+'.png',animations:'disabled'})
}


const row=id=>'#material-previews [data-preview-id="'+id+'"]'
const ready=id=>row(id)+'[data-state="ready"]'
const correction='已核对购买方，请财务按原件复核。'
const fileType={'.pdf':'application/pdf','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png'}

async function report(p,match,action) {
  const [response]=await Promise.all([
    p.waitForResponse(async r=>{
      if(r.request().method()!=='POST'||new URL(r.url()).pathname!=='/api/v1/material-previews')return false
      if(!r.ok())return true
      const body=await r.json()
      if(body.items.some(t=>['failed','skipped'].includes(t.state)))return true
      return body.items.every(t=>t.state==='ready') && match(body.items)
    },{timeout:145000}),action()
  ])
  assert.equal(response.status(),200)
  const data=await response.json()
  for(const doc of data.items) {
    if(doc.state!=='ready')failure='preflight unavailable for upload '+Number(doc.id)
    assert.equal(doc.state,'ready')
    await p.waitForSelector(ready(doc.id))
  }
  return data.items
}

async function open(p,id,kind) {
  step='locate original '+kind
  await p.click('[data-preview-open="'+id+'"]')
  await p.waitForSelector('#preview-detail')
  const mark=p.locator('#preview-detail [data-preview-locate]').first()
  await mark.click()
  await p.waitForSelector('#preview-detail .annotation[aria-pressed="true"]')
  await p.waitForFunction(()=>{
    const image=document.querySelector('#preview-detail .document-page img')
    return image?.complete && image.naturalWidth>0
  })
  if(kind==='contract') {
    const selected=await mark.getAttribute('data-preview-locate')
    assert.equal(await p.getAttribute('#preview-detail .annotation[aria-pressed="true"]','data-mark-key'),selected)
  }
}

async function close(p) {
  await p.click('#preview-close')
  await p.waitForSelector('#preview-detail',{state:'hidden'})
}

async function inspect(p) {
  step='open WeChat cloud draft'
  await p.click('#nav-drafts')
  const initial=await report(p,items=>items.length===3,()=>p.click('[data-draft-open="'+input.draftId+'"]'))
  assert.equal(Number(await p.inputValue('#draft-amount')),2000)
  const receipt=initial.find(t=>t.id===receiptId),invoice=initial.find(t=>t.id===invoiceId)
  assert.ok(receipt?.history.some(e=>e.changes.some(c=>c.field==='totalCents' && c.after==='200000')))
  assert.equal(receipt.voucher.totalCents,200000)
  assert.equal(invoice.voucher.kind,'invoice')
  // A reused fixture may flag a duplicate first. A new fixture can flag the receipt mismatch.
  step='preview advice links back to the selected voucher'
  const targetAdvice=p.locator('[data-preview-advice] [data-advice-target]').first()
  const id=Number(await targetAdvice.getAttribute('data-advice-target'))
  assert.ok(id===invoiceId||id===receiptId)
  const task=initial.find(item=>item.id===id).taskId
  const [origin]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/api/v1/material-previews/'+task+'/pages/')),
    targetAdvice.click()
  ])
  assert.equal(origin.status(),200)
  await photo(p,'priority','#preview-detail')
  await p.waitForSelector('#preview-detail .document-page img')
  assert.match(await p.locator('#preview-detail').innerText(),/优先核对依据/)
  await close(p)
  console.log('PASS Web priority advice opens the selected original in this draft')
  if(input.scan){
    step='continue the scanned draft'
    const description=invoice.scan.find(r=>r.field==='description').value
    assert.equal(await p.inputValue('#draft-title'),'')
    assert.equal(await p.inputValue('#draft-description'),description)
    const source='[data-scan-source="'+contractId+'-project"]'
    const target='/api/v1/material-previews/'+initial.find(i=>i.id===contractId).taskId+'/pages/1'
    const [image]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===target),p.click(source)])
    assert.equal(image.status(),200)
    assert.match(image.headers()['content-type'],/^image\/jpeg/)
    await p.waitForSelector('#preview-detail .document-page img')
    await photo(p,'scan-origin','#preview-detail .document-page')
    await close(p)
    for(const field of ['project','partyA','partyB'])await p.check('[data-scan-field="'+field+'"]')
    assert.ok(await p.isDisabled('#scan-apply'))
    await p.check('#scan-confirm')
    await photo(p,'scan','#scan-fill')
    await result(p,'POST','material-previews',()=>p.click('#scan-apply'))
    await p.waitForFunction(()=>document.querySelector('#draft-title').value==='教学展示台采购')
    assert.equal(Number(await p.inputValue('#draft-amount')),2000)
    const merged=await p.inputValue('#draft-description')
    assert.ok(merged.startsWith(description)&&merged.includes('甲方：星河实验学校')&&merged.includes('乙方：星河设备有限公司'))
    await photo(p,'scan-fields','#draft-description')
    console.log('PASS Web continuation, contract page 1, project and A/B parties, preserved invoice fields')
  }
  assert.ok(initial.find(t=>t.id===contractId).contract.findings.length)
  await photo(p,'summary','#material-previews')
  await open(p,receiptId,'receipt')
  await p.waitForSelector('#preview-history')
  assert.equal(Number(await p.inputValue('[data-preview-field="totalCents"]')),2000)
  await photo(p,'receipt','#preview-history')
  await close(p)
  await open(p,contractId,'contract')
  await photo(p,'contract','#preview-detail .document-page')
  await close(p)
  await open(p,invoiceId,'invoice')
  step='correct buyer before submission'
  await p.fill('[data-preview-field="buyer"]',buyer)
  await p.fill('#preview-reason',correction)
  await photo(p,'invoice','[data-preview-field="buyer"]')
  const corrected=await report(p,items=>items.some(t=>t.id===invoiceId && t.version>invoice.version),
    ()=>result(p,'POST','material-previews/'+invoice.taskId+'/corrections',()=>p.click('#preview-save')))
  assert.equal(corrected.find(t=>t.id===invoiceId).voucher.buyer,buyer)
  await p.waitForSelector('#preview-detail',{state:'hidden'})
  console.log('PASS WeChat receipt correction visible in Web, three original annotations, buyer correction stored')
  return receipt
}

async function replace(p,prior) {
  step='replace receipt and wait for a new review'
  const ext=path.extname(input.replacement).toLowerCase()
  assert.ok(path.isAbsolute(input.replacement) && fileType[ext] && fs.statSync(input.replacement).isFile())
  const file={name:'补正签收单'+ext,mimeType:fileType[ext],buffer:fs.readFileSync(input.replacement)}
  let next
  const updated=await report(p,items=>!items.some(t=>t.id===receiptId) && items.length===3,async()=>{
    next=await result(p,'POST','attachments',()=>p.setInputFiles('[data-draft-replace="'+receiptId+'"]',file))
    await p.waitForSelector(row(receiptId),{state:'detached'})
  })
  const fresh=updated.find(t=>t.id===next.id)
  assert.ok(next.id!==receiptId && fresh && fresh.taskId!==prior.taskId)
  assert.equal(fresh.history.length,0)
  assert.equal(fresh.voucher.kind,'receipt')
  assert.ok(Number.isSafeInteger(fresh.voucher.totalCents) && fresh.voucher.totalCents>0)
  assert.equal(updated.find(t=>t.id===invoiceId).voucher.buyer,buyer)
  await open(p,next.id,'replacement')
  assert.equal(await p.locator('#preview-history').count(),0)
  await photo(p,'replacement','#preview-detail .document-page')
  await close(p)
  step='save updated draft'
  const description=input.scan?(await p.inputValue('#draft-description'))+'\n已核对原件并补换签收单。':'教学展示设备采购，已按原件核对发票并补换签收单。'
  await p.fill('#draft-description',description)
  const saved=await result(p,'POST',draft,()=>p.click('#draft-save'))
  assert.equal(saved.attachments.length,3)
  assert.equal(saved.description,description)
  if(input.scan)assert.equal(saved.title,'教学展示台采购')
  assert.ok(saved.attachments.some(f=>f.id===next.id && f.code==='voucher'))
  assert.ok(!saved.attachments.some(f=>f.id===receiptId))
  console.log('PASS replacement reviewed separately, no obsolete correction, new material saved')
  return next.id
}

async function submit(p,newReceipt) {
  step='submit teacher draft'
  const claim=await result(p,'POST',draft+'/submit',async()=>{
    await p.click('#draft-submit')
    await p.click('.el-message-box .el-button--primary')
  })
  assert.equal(claim.stage,1)
  assert.equal(claim.state,'in_review')
  assert.equal(claim.amountCents,200000)
  if(input.scan){
    assert.equal(claim.title,'教学展示台采购')
    assert.ok(claim.description.includes('星河设备有限公司'))
  }
  assert.deepEqual(new Set(claim.attachments.map(f=>f.id)),new Set([invoiceId,newReceipt,contractId]))
  await p.waitForSelector('.claim-summary')
  await p.close()
  step='approve department step'
  const res=await fetch(api+'/api/v1/claims/'+claim.id+'/decisions',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+input.tokens.head},
    body:JSON.stringify({stage:1,decision:'approved',opinion:'已按原件核对材料，同意转财务复核。'})
  })
  assert.equal(res.status,200)
  assert.equal((await res.json()).stage,2)
  return claim
}

async function review(claim,receipt) {
  step='finance reviews submission snapshot'
  const p=await pageFor('finance')
  await p.click('#nav-pending')
  await p.fill('#claim-search',claim.claimNo)
  const endpoint='claims/'+claim.id+'/material-previews'
  const {items}=await result(p,'GET',endpoint,()=>p.click('tr[data-claim-id="'+claim.id+'"] button.claim-open'))
  const snapshot=id=>'#preview-snapshots [data-preview-snapshot="'+id+'"][data-reused="true"]'
  for(const id of [invoiceId,receipt,contractId])await p.waitForSelector(snapshot(id))
  assert.equal(items.length,3)
  assert.equal(items.find(i=>i.id===receipt).history.length,0)
  const suggestion=await p.innerText(snapshot(invoiceId))
  assert.ok(suggestion.includes(buyer) && suggestion.includes(correction))
  await p.waitForSelector('#contract-required')
  assert.ok(await p.isDisabled('#approve'))
  await photo(p,'finance','#preview-snapshots')
  await p.close()
  console.log('PASS three original results reused, suggestions shown separately, finance contract review still required')
}

async function main() {
  let payload=''
  process.stdin.setEncoding('utf8')
  for await(const part of process.stdin) payload+=part
  input=JSON.parse(payload.replace(/^\uFEFF/,''))
  const port=input.port
  assert.ok(Number.isInteger(port) && port>1024 && port<=65535 && ![5173,5174,8080].includes(port))
  api='http://127.0.0.1:'+port
  draft='claim-drafts/'+input.draftId
  invoiceId=input.invoiceId
  receiptId=input.receiptId
  contractId=input.contractId
  assert.ok(input.tokens.teacher && input.tokens.head && input.tokens.finance)
  for(const id of [input.draftId,invoiceId,receiptId,contractId])assert.ok(Number.isSafeInteger(id)&&id>0)
  const status=await fetch(api+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok && (await status.json()).mode==='local')
  fs.mkdirSync(out,{recursive:true})
  browser=await chromium.launch({channel:'msedge',headless:true})
  const teacher=await pageFor('teacher')
  const prior=await inspect(teacher)
  const receipt=await replace(teacher,prior)
  const claim=await submit(teacher,receipt)
  await review(claim,receipt)
  assert.ok(!failure)
  fs.writeFileSync(out+'/ui-result.json',JSON.stringify({claimId:claim.id,receiptId:receipt}))
}

main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/material-preview-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
