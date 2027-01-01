// Drive the H5 client with the isolated pilot's existing teacher session; no real account login.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const h5='http://127.0.0.1:5174',out='.local/verification/previews'
let browser,step='input',failure=''

async function photo(p,name,focus){
  if(focus) await focus.evaluate(e=>window.scrollBy(0,e.getBoundingClientRect().top-80))
  await p.waitForTimeout(420)
  assert.equal(await p.locator('input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/mobile-'+name+'.png',animations:'disabled'})
}

async function main(){
  const input=JSON.parse(fs.readFileSync(0,'utf8'))
  const {port,draftId,invoiceId,receiptId,contractId}=input
  const token=input.token||input.tokens?.teacher
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080].includes(port))
  assert.ok(token&&[draftId,invoiceId,receiptId,contractId].every(id=>Number.isSafeInteger(id)&&id>0))
  const api='http://127.0.0.1:'+port
  step='teacher session'
  const identity=await fetch(api+'/api/v1/auth/me',{headers:{Authorization:'Bearer '+token},redirect:'error'})
  assert.equal(identity.status,200)
  const user=await identity.json()
  assert.ok(user.roles.includes('teacher'))
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:408,height:920},
    isMobile:true,hasTouch:true,deviceScaleFactor:1.5})
  p.setDefaultTimeout(15000)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  if(p.routeWebSocket)await p.routeWebSocket('**/*',socket=>socket.close())
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method()
    const business=url.pathname.startsWith('/api/v1/')
    const allowPost=/^\/api\/v1\/(?:auth\/login|material-previews|reimbursements\/precheck)$/
    const save=input.scan&&url.pathname==='/api/v1/claim-drafts/'+draftId
    if(url.origin!==h5||url.username||url.password||(!['GET','HEAD'].includes(method)&&!(method==='POST'&&(save||allowPost.test(url.pathname))))){
      failure ||= 'blocked request '+(business?url.pathname:'asset')
      return route.abort()
    }
    if(!business && process.env.CAMPUS_QA_BUILD==='release'){
      const root=path.resolve('apps/miniapp/dist/build/h5')
      const file=path.resolve(root,url.pathname==='/'?'index.html':url.pathname.slice(1))
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.abort()
      return route.fulfill({path:file})
    }
    try{
      if(url.pathname==='/api/v1/auth/login')return route.fulfill({json:{token,user}})
      const options={maxRedirects:0,timeout:30000}
      if(business)options.url=api+url.pathname+url.search
      const response=await route.fetch(options)
      if(response.status()>=300&&response.status()!==304){
        failure ||= 'HTTP '+response.status()+' '+url.pathname
        return route.abort()
      }
      await route.fulfill({response})
    }catch{
      if(!p.isClosed()&&business)failure ||= 'local route failure'
      await route.abort().catch(()=>{})
    }
  })
  step='open H5 draft'
  await p.goto(h5+'/')
  await p.locator('input:visible').first().fill(user.username)
  await p.locator('input:visible').last().fill('session-placeholder')
  await p.getByText('登录',{exact:true}).last().tap()
  await p.tap('#desk-apps')
  await p.tap('#app-drafts')
  const [response]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/material-previews'),
    p.tap('#draft-'+draftId)
  ])
  step='automatic preview'
  await p.waitForSelector('#claim-step-2.active')
  const report=await response.json()
  assert.deepEqual(report.items.map(t=>t.id),[invoiceId,receiptId,contractId])
  assert.ok(report.items.every(t=>t.state==='ready'))
  const receipt=report.items[1],contract=report.items[2]
  const edit=receipt.history.find(h=>h.changes.some(c=>c.field==='totalCents'))
  assert.ok(edit&&contract.contract.findings.some(f=>f.level==='high'))
  const area=p.locator('#material-previews')
  const part=id=>p.locator('#preview-'+id)
  const open=id=>p.tap('#preview-open-'+id)
  await part(contractId).getByText(/高风险/).first().waitFor()
  await part(invoiceId).getByText(/单价/).first().waitFor()
  await photo(p,'risks',area)
  async function evidence(id,link,name){
    step=name+' locate'
    const [r]=await Promise.all([
      p.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/api/v1/material-previews/'+id+'/pages/'),{timeout:40000}),link.tap()
    ])
    assert.equal(r.status(),200)
    assert.match(r.headers()['content-type'],/^image\/jpeg/)
    const viewer=p.locator('.contract-viewer')
    await viewer.locator('.region.active').first().waitFor()
    await viewer.locator('.quote').waitFor()
    assert.match(await viewer.locator('.quote').innerText(),/第.*页/)
    await photo(p,name)
    await viewer.getByText('关闭',{exact:true}).tap()
    await viewer.waitFor({state:'hidden'})
  }
  const priority=p.locator('#preview-advice [id^="advice-target-"]').first()
  const id=Number((await priority.getAttribute('id')).slice('advice-target-'.length))
  assert.ok(id===invoiceId||id===receiptId)
  await evidence(report.items.find(t=>t.id===id).taskId,priority,'priority')
  console.log('PASS mobile priority advice shows the selected voucher with a marked region')
  if(input.scan){
    step='scan on mobile'
    const pick='#scan-pick-'+invoiceId+'-'
    await p.waitForSelector(pick+'amountCents')
    assert.equal(await p.inputValue('#claim-amount input'),'')
    assert.equal(await p.inputValue('#claim-description textarea'),'')
    await evidence(report.items[0].taskId,p.locator('#scan-source-'+invoiceId+'-amountCents-0'),'scan-origin')
    await p.tap(pick+'amountCents')
    await p.tap(pick+'description')
    await photo(p,'scan',p.locator('#scan-fill'))
    await p.tap('#scan-confirm')
    const [check,saved]=await Promise.all([
      p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/reimbursements/precheck'),
      p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/claim-drafts/'+draftId
        &&r.request().postDataJSON().amountCents===200000),
      p.tap('#scan-apply')
    ])
    assert.equal(check.status(),200)
    await p.waitForSelector('#scan-applied')
    assert.equal(Number(await p.inputValue('#claim-amount input')),2000)
    assert.equal(await p.inputValue('#claim-title input'),'')
    assert.equal(await p.inputValue('#claim-description textarea'),report.items[0].scan.find(r=>r.field==='description').value)
    await p.waitForSelector('#draft-saved')
    assert.equal(saved.status(),200)
    assert.equal((await saved.json()).amountCents,200000)
    await photo(p,'scan-saved',p.locator('#claim-amount'))
    console.log('PASS H5 scan, source, selected amount and description only, precheck and cloud save')
  }
  step='receipt adjustment'
  await open(receiptId)
  const history=part(receiptId).getByText(edit.reason,{exact:true})
  await history.waitFor()
  const delta=edit.changes.find(c=>c.field==='totalCents')
  const amount=value=>(Number(value)/100).toFixed(2)
  assert.ok((await part(receiptId).innerText()).includes(amount(delta.before)+' → '+amount(delta.after)))
  await photo(p,'correction',part(receiptId).locator('.evidence-link').last())
  await evidence(receipt.taskId,part(receiptId).locator('.evidence-link').first(),'receipt')
  step='contract risks'
  await open(contractId)
  await evidence(contract.taskId,part(contractId).locator('.evidence-link').filter({hasText:/第\s*2\s*页/}).first(),'contract')
  assert.ok(!failure)
  console.log('PASS H5 automatic draft review, price warning, corrected receipt and contract page 2 highlighted')
}

main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/material-preview-mobile\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
