// Edge UI exercise for a synthetic teacher draft in the isolated local API.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/drafts',api='http://127.0.0.1:18090'
const web='http://127.0.0.1:5173',h5='http://127.0.0.1:5174'
const allowedPost=/^\/api\/v1\/(?:auth\/login|attachments|material-previews|reimbursements\/precheck|claim-drafts(?:\/\d+(?:\/submit)?)?|claims\/\d+\/decisions)$/
let stalePage
let browser,users,step='pilot accounts',failure=''

// Closing a page while the post-submit refresh is being proxied can abort route.fetch
// before Playwright reports the page as closed. Drain business traffic without dropping API errors.
const refresh=new WeakMap()
async function closeAfterRefresh(p) {
  const state=refresh.get(p),deadline=Date.now()+15000
  do {
    assert.ok(Date.now()<deadline,'business requests did not finish before page close')
    await p.waitForTimeout(100)
  } while(state.pending || Date.now()-state.last<100)
  await p.close()
}

async function pageFor(origin) {
  const mobile=origin===h5
  const p=await browser.newPage({serviceWorkers:'block',viewport:mobile?{width:408,height:920}:{width:1490,height:1310},
    isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?1.5:1})
  p.setDefaultTimeout(15000)
  const state={pending:0,last:Date.now()}
  refresh.set(p,state)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  if(p.routeWebSocket) await p.routeWebSocket('**/*',socket=>{
    if(new URL(socket.url()).origin===origin.replace('http:','ws:')) socket.connectToServer()
    else socket.close()
  })
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method()
    const business=url.pathname.startsWith('/api/v1/')
    const allowed=business?[origin,api,'http://127.0.0.1:8080'].includes(url.origin):url.origin===origin
    if(!allowed || url.username || url.password || (!['GET','HEAD'].includes(method) &&
        !(method==='POST' && allowedPost.test(url.pathname)))) {
      failure ||= 'blocked unexpected request '+(business?url.pathname:'asset')
      return route.abort()
    }
    if(business)state.pending++
    try {
      if(!business && process.env.CAMPUS_QA_BUILD==='release'){
        const dist=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
        const file=path.resolve(dist,url.pathname==='/'?'index.html':url.pathname.slice(1))
        if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort()
        return route.fulfill({path:file})
      }
      const options={maxRedirects:0,timeout:15000}
      if(business) options.url=api+url.pathname+url.search
      const response=await route.fetch(options)
      const code=response.status()
      if(code>=300 && code<400 && code!==304) {
        failure ||= 'blocked redirect'
        return route.abort()
      }
      const expectedConflict=p===stalePage && code===409 && method==='POST' && url.pathname==='/api/v1/'+detail(draftId)
      if(business && code>=400 && !expectedConflict) failure ||= 'API HTTP '+code+' '+url.pathname
      await route.fulfill({response})
    } catch {
      if(!p.isClosed() && business) failure ||= 'local route failure '+method+' '+url.pathname
      await route.abort().catch(()=>{})
    } finally {
      if(business){state.pending--;state.last=Date.now()}
    }
  })
  return p
}

async function result(p,method,endpoint,action) {
  const [response]=await Promise.all([
    p.waitForResponse(r=>r.request().method()===method && new URL(r.url()).pathname==='/api/v1/'+endpoint),action()
  ])
  assert.equal(response.status(),200)
  return response.json()
}

async function photo(p,name) {
  if(name.startsWith('h5-'))await p.evaluate(()=>window.scrollTo(0,0))
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden'})
  assert.equal(await p.locator('#login:visible, #wechat-login:visible, input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled',fullPage:name==='h5-supplement'})
}

const draftId=Number(process.argv[2])
const title='教研组采购报账 · 跨端续填 '+draftId
const opinion='请补充采购凭证后重新提交。'
const drafts='claim-drafts'
const detail=id=>drafts+'/'+id
const draftFile=id=>'#attachment-'+id
const row=id=>'[data-draft-open="'+id+'"]'

async function login(origin,user='teacher') {
  const mobile=origin===h5
  step=(mobile?'H5 ':'Web ')+user+' login'
  const p=await pageFor(origin)
  await p.goto(origin+'/')
  if(mobile){
    await p.locator('input:visible').first().fill(user)
    await p.locator('input:visible').last().fill(users.get(user))
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('#desk-todo')
  }else{
    await p.fill('#username',user)
    await p.fill('#password',users.get(user))
    await p.click('#login')
    await p.waitForSelector(user==='head'?'#nav-pending':'#nav-drafts')
  }
  return p
}

async function mobileDraft(previous) {
  const p=await login(h5)
  step='H5 inspect '+(previous?'edited':'initial')+' cloud draft'
  let item
  if(previous){
    item=await result(p,'GET',detail(draftId),()=>p.tap('#desk-resume[data-id="'+draftId+'"]'))
  }else{
    await p.tap('#desk-apps')
    const list=await result(p,'GET',drafts,()=>p.tap('#app-drafts'))
    item=list.find(d=>d.id===draftId)
    await p.tap('#draft-'+draftId)
  }
  assert.ok(item && item.id===draftId && item.category==='procurement' && item.amountCents===12850)
  assert.equal(item.attachments.length,1)
  const file=item.attachments[0]
  assert.equal(file.code,'voucher')
  if(previous){
    assert.equal(item.title,title)
    assert.equal(item.version,previous.version)
    assert.deepEqual(item.attachments,previous.attachments)
  }
  await p.waitForSelector('#claim-step-2.active')
  await p.waitForSelector(draftFile(file.id))
  assert.equal(await p.inputValue('#claim-title input'),item.title)
  assert.equal(Number(await p.inputValue('#claim-amount input')),128.50)
  assert.ok((await p.innerText(draftFile(file.id))).includes(file.name))
  if(previous)await photo(p,'h5-continued')
  else{
    step='H5 retrieve original image'
    const [download]=await Promise.all([
      p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/attachments/'+file.id),
      p.tap(draftFile(file.id))
    ])
    assert.equal(download.status(),200)
    assert.match(download.headers()['content-type'],/^image\//)
    assert.equal((await download.body()).length,file.size)
    await p.waitForSelector('.preview img')
  }
  await closeAfterRefresh(p)
  return item
}

async function openWeb(item,fromDesk=true) {
  const p=await login(web)
  step='Web open draft '+item.id
  if(fromDesk){
    const button='#desk-resume[data-id="'+item.id+'"]'
    assert.ok((await p.innerText(button)).includes(item.previousId?'继续补件':'继续填写'))
    const current=await result(p,'GET',detail(item.id),()=>p.click(button))
    assert.equal(current.version,item.version)
  }else{
    await p.click('#nav-drafts')
    await p.click(row(item.id))
  }
  await p.waitForSelector('#draft-title')
  await p.waitForSelector('#draft-steps[data-step="2"]')
  await p.waitForFunction(expected=>document.querySelector('#draft-title')?.value===expected,item.title)
  assert.equal(Number(await p.inputValue('#draft-amount')),128.50)
  await p.waitForFunction(()=>!document.querySelector('#draft-submit')?.disabled && !!document.querySelector('#draft-submit'))
  if(item.projectCode) assert.equal(await p.inputValue('#draft-project'),item.projectCode)
  return p
}

async function submit(p,id,count) {
  step='Web confirm draft '+id+' submission'
  const claim=await result(p,'POST',detail(id)+'/submit',async()=>{
    await p.click('#draft-submit')
    await p.waitForSelector('#draft-confirmation')
    await p.waitForSelector('#draft-steps[data-step="3"]')
    assert.ok((await p.textContent('#draft-confirmation')).includes(title))
    await p.click('.el-message-box .el-button--primary')
  })
  assert.ok(claim.id>0 && claim.title===title && claim.amountCents===12850)
  assert.equal(claim.attachments.length,count)
  assert.ok(claim.attachments.every(a=>a.code==='voucher'))
  assert.equal(claim.state,'in_review')
  assert.equal(claim.stage,1)
  await p.waitForSelector('.claim-summary')
  assert.ok((await p.innerText('.claim-summary')).includes(title))
  if(count===2)await photo(p,'web-resubmitted')
  await closeAfterRefresh(p)
  return claim
}

async function reject(first) {
  const p=await login(web,'head')
  step='Web department return'
  await p.click('#nav-pending')
  await p.fill('#claim-search',first.claimNo)
  await p.click('tr[data-claim-id="'+first.id+'"] button.claim-open')
  await p.fill('#opinion',opinion)
  await p.click('#reject')
  const returned=await result(p,'POST','claims/'+first.id+'/decisions',()=>
    p.locator('.el-message-box').getByRole('button',{name:'确认退回',exact:true}).click())
  assert.equal(returned.state,'rejected')
  assert.equal(returned.records.at(-1).opinion,opinion)
  await p.waitForSelector('#opinion',{state:'hidden'})
  await closeAfterRefresh(p)
}

async function supplement(first) {
  const {samplePdf}=await import('../apps/miniapp/scripts/sample-pdf.mjs')
  const p=await login(h5)
  step='H5 inspect return and retained attachment'
  await p.tap('#desk-all')
  await p.waitForSelector('#scope-todo')
  await p.locator('.desk-entry[data-claim-id="'+first.id+'"]:visible').last().tap()
  await p.tap('#claim-resubmit')
  await p.waitForSelector('#claim-step-1.active')
  await p.waitForSelector('#claim-rejection')
  assert.ok((await p.innerText('#claim-rejection')).includes(opinion))
  await p.tap('#correction-split')
  await p.tap('#correction-reply-1')
  await p.fill('#correction-note-1 textarea','已补传采购凭证')
  await p.tap('#correction-save-1')
  await p.waitForSelector('#correction-1 .reply:has-text("已补传采购凭证")')
  const fileId=first.attachments[0].id
  await p.waitForSelector(draftFile(fileId))
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-step-2.active')
  await p.waitForFunction(()=>Array.from(document.querySelectorAll('#claim-resubmission-note textarea'))
    .some(field=>field.offsetWidth>0 && field.value.includes('已补传采购凭证')))
  await p.tap('#correction-expand')
  await p.waitForSelector('#correction-1')
  await p.tap('#correction-expand')
  if(first.budget){
    const project=p.locator('.budget-option[data-project-code="'+first.budget.projectCode+'"]')
    await project.waitFor()
    assert.ok(!(await project.getAttribute('class')).includes('selected'))
    await project.tap()
    await p.waitForSelector('#budget-after')
  }
  step='H5 upload supplementary PDF'
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.tap('#attachment-pdf')])
  // Choosing the project may already have created the supplement. Match the save containing both files.
  const [sync,upload]=await Promise.all([
    p.waitForResponse(r=>{
      if(r.request().method()!=='POST'||!/^\/api\/v1\/claim-drafts(?:\/\d+)?$/.test(new URL(r.url()).pathname))return false
      const data=r.request().postDataJSON()
      return data.previousId===first.id&&data.attachmentIds.length===2
    }),
    result(p,'POST','attachments',()=>chooser.setFiles({
      name:'supplement.pdf',mimeType:'application/pdf',buffer:samplePdf(2),
    }))
  ])
  await p.waitForSelector(draftFile(upload.id))
  step='H5 automatic supplement save'
  assert.equal(sync.status(),200)
  const saved=await sync.json()
  assert.match(saved.resubmissionNote,/已补传采购凭证/)
  await p.waitForSelector('#draft-saved')
  await photo(p,'h5-supplement')
  assert.equal(saved.previousId,first.id)
  if(first.budget)assert.equal(saved.projectCode,first.budget.projectCode)
  assert.equal(saved.title,title)
  assert.deepEqual(saved.attachments.map(a=>a.id),[fileId,upload.id])
  await p.tap('#claim-next')
  await p.waitForSelector('#claim-step-3.active')
  assert.ok((await p.innerText('#claim-summary')).includes(title))
  assert.ok((await p.innerText('#claim-summary')).includes('supplement.pdf'))
  await p.tap('#claim-back')
  await p.waitForSelector('#claim-step-2.active')
  assert.equal(await p.inputValue('#claim-title input'),title)
  await closeAfterRefresh(p)
  return saved
}

async function main() {
  assert.ok(Number.isSafeInteger(draftId) && draftId>0)
  users=new Map(fs.readFileSync(out+'/pilot/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(line=>line.split('\t')))
  assert.ok(users.get('teacher') && users.get('head'))
  const status=await fetch(api+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok && (await status.json()).mode==='local')
  step='start Edge'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const initial=await mobileDraft()
  const p=await openWeb(initial)
  stalePage=await openWeb(initial,false)
  step='Web autosave draft after typing'
  const saved=await result(p,'POST',detail(draftId),()=>p.fill('#draft-title',title))
  await p.waitForSelector('#draft-version[data-state="saved"]')
  assert.equal(saved.version,initial.version+1)
  assert.equal(saved.title,title)
  assert.deepEqual(saved.attachments,initial.attachments)
  await photo(p,'web-continued')
  step='Web stale version keeps edits'
  const localTitle='另一设备尚未同步的标题'
  const [conflict]=await Promise.all([
    stalePage.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/v1/'+detail(draftId)),
    stalePage.fill('#draft-title',localTitle)
  ])
  assert.equal(conflict.status(),409)
  await stalePage.waitForSelector('#draft-refresh-conflict')
  await stalePage.waitForSelector('#draft-version[data-state="conflict"]')
  assert.ok(await stalePage.isDisabled('#draft-submit'))
  assert.equal(await stalePage.inputValue('#draft-title'),localTitle)
  await photo(stalePage,'web-conflict')
  await stalePage.click('#draft-refresh-conflict')
  await stalePage.click('.el-message-box .el-button--primary')
  await stalePage.waitForFunction(t=>document.querySelector('#draft-title')?.value===t,title)
  await stalePage.waitForSelector('#draft-version[data-state="saved"]')
  await closeAfterRefresh(stalePage)
  console.log('PASS Web autosave and stale device conflict, local edits retained until explicit reload')
  await mobileDraft(saved)
  console.log('PASS H5 cloud photo and amount, Web edit, H5 reload and same attachment')
  const first=await submit(p,draftId,1)
  assert.equal(first.revision,1)
  await reject(first)
  console.log('PASS Web submission and department return',first.id)
  const next=await supplement(first)
  const editor=await openWeb(next)
  await photo(editor,'web-supplement')
  const revised=await submit(editor,next.id,2)
  assert.notEqual(revised.id,first.id)
  assert.equal(revised.claimNo,first.claimNo)
  assert.equal(revised.revision,2)
  assert.equal(revised.records[0].opinion,opinion)
  assert.deepEqual(revised.attachments.map(a=>a.id),next.attachments.map(a=>a.id))
  assert.ok(!failure)
  const resultIds={originalId:first.id,claimId:revised.id,claimNo:first.claimNo,draftId,supplementId:next.id}
  fs.writeFileSync(out+'/ui-result.json',JSON.stringify(resultIds))
  console.log('PASS H5 saved PDF and original photo, Web revision two with original approval history',revised.id)
}

// Only emit structural diagnostics. Browser errors can include passwords typed into input fields.
main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/claim-draft-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
