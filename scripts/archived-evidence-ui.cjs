// Synthetic records only. Allow audited print and one in-memory ZIP export for this claim.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
let browser,phase='setup',error=''
async function run() {
  const {port,id,token,archiveNo,claimNo,sha256}=JSON.parse(fs.readFileSync(0,'utf8'))
  assert.ok(Number.isInteger(port) && port>1024 && port<=65535 && ![8080,5173,5174].includes(port))
  assert.ok(Number.isSafeInteger(id) && id>0 && /^DA-[A-Z0-9-]+$/.test(archiveNo))
  const home='http://127.0.0.1:'+port,out='.local/verification/previews/'
  const dist=path.resolve(process.env.CAMPUS_QA_BUILD==='archive'?'.local/verification/rc-export-web':'apps/web/dist')
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:{width:1490,height:1210},serviceWorkers:'block'})
  p.setDefaultTimeout(16000)
  p.on('pageerror',()=>error='page script error')
  p.on('response',response=>{
    const u=new URL(response.url())
    if(u.origin===home && u.pathname.startsWith('/api/v1/') && !response.ok())
      error='HTTP '+response.status()+' '+u.pathname
  })
  await p.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url())
    if(u.origin!==home||u.username||u.password)return route.abort()
    if(u.pathname.startsWith('/api/v1/')){
      if(r.method()!=='GET' && !(r.method()==='POST' && ['/archive-document','/archive-evidence/exports']
        .some(suffix=>u.pathname==='/api/v1/claims/'+id+suffix)))return route.abort()
      // Use the actual same-origin test API. No second request context can outlive the page.
      return route.continue()
    }
    const file=path.resolve(dist,u.pathname==='/'?'index.html':u.pathname.slice(1))
    if(!file.startsWith(dist+path.sep)||!fs.existsSync(file))return route.abort()
    return route.fulfill({path:file})
  })
  await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),token)
  phase='open archived claim'
  await p.goto(home+'/')
  await p.click('#nav-archive')
  await p.fill('#claim-search',claimNo)
  await p.click('tr[data-claim-id="'+id+'"] button.claim-open')
  phase='approval print'
  await p.click('#archive-print')
  await p.waitForSelector('#archive-preview img')
  await p.locator('#archive-preview img').evaluate(img=>img.decode())
  assert.equal(await p.locator('.approval-paper .signatures tr').count(),4)
  assert.ok((await p.innerText('.approval-paper')).includes(archiveNo))
  const sheet=await p.pdf({format:'A4',preferCSSPageSize:true,printBackground:true,path:out+'approval.pdf'})
  assert.ok(sheet.length>10000)
  assert.equal((sheet.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1)
  await p.getByText('返回档案',{exact:true}).click()
  phase='annotated evidence'
  const [download]=await Promise.all([p.waitForEvent('download',{timeout:42000}),p.click('#archive-evidence')])
  assert.equal(download.suggestedFilename(),archiveNo+'-标注凭证.pdf')
  await download.saveAs(out+'annotated.pdf')
  const pdf=fs.readFileSync(out+'annotated.pdf').toString('latin1')
  assert.ok(pdf.startsWith('%PDF-1.4'))
  const pages=(pdf.match(/\/Type \/Page\b/g)||[]).length
  assert.ok(pages>=3)
  phase='frozen evidence and ZIP'
  await p.click('#archive-verify')
  await p.waitForSelector('#archive-integrity[data-state="sealed"]')
  assert.equal(await p.innerText('#archive-fingerprint'),sha256)
  await p.locator('#archive-originals summary').click()
  await p.getByText('查看标注',{exact:true}).first().click()
  await p.locator('#archive-page img').first().evaluate(img=>img.decode())
  await p.locator('#archive-page').scrollIntoViewIfNeeded()
  await p.screenshot({path:out+'archive-highlight.png'})
  await p.locator('#archive-originals summary').click()
  await p.locator('#archive-reviews summary').first().click()
  await p.locator('#archive-payments').waitFor()
  await p.locator('#archive-integrity').evaluate(e=>e.scrollIntoView({block:'start'}))
  await p.screenshot({path:out+'archive-snapshot.png'})
  phase='print the same approval with a separate settlement appendix'
  await p.click('#archive-print-settlement')
  await p.waitForSelector('#archive-preview .settlement')
  assert.ok((await p.innerText('.settlement-paper')).includes(sha256))
  assert.equal(await p.locator('#archive-preview .settlement .el-button').count(),0)
  const reprint=await p.pdf({format:'A4',preferCSSPageSize:true,printBackground:true,path:out+'settlement.pdf'})
  assert.ok((reprint.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length>=2)
  await p.getByText('返回档案',{exact:true}).click()
  phase='download ZIP'
  const [bundle]=await Promise.all([p.waitForEvent('download'),p.click('#archive-package')])
  await bundle.saveAs(out+'archive.zip')
  const {execFileSync}=require('node:child_process')
  execFileSync('python',['-B','scripts/verify-archive.py',out+'archive.zip','--sha256',sha256],
    {windowsHide:true,stdio:'inherit'})
  phase='offline portable index'
  // Serve only the in-memory, already verified synthetic HTML and JPEGs. No API, cookies or session.
  const entries=JSON.parse(execFileSync('python',['-B','-c',
    'import base64,json,sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps({k:base64.b64encode(z.read(k)).decode() for k in z.namelist() if k=="index.html" or k.startswith("pages/")}))',
    out+'archive.zip'],{windowsHide:true,maxBuffer:16*1024*1024}))
  const viewer=await browser.newPage({viewport:{width:1140,height:960},serviceWorkers:'block'})
  await viewer.route('**/*',route=>{
    const u=new URL(route.request().url()),name=u.pathname.slice(1)
    if(u.origin!==home || !Object.hasOwn(entries,name))return route.abort()
    return route.fulfill({contentType:name.endsWith('.jpg')?'image/jpeg':'text/html;charset=utf-8',body:Buffer.from(entries[name],'base64')})
  })
  await viewer.goto(home+'/index.html')
  assert.ok((await viewer.innerText('body')).includes(archiveNo))
  assert.ok((await viewer.innerText('body')).includes('合同复核'))
  assert.ok((await viewer.innerText('body')).includes('票据修正'))
  assert.equal(await viewer.locator('figure img').count(),pages)
  assert.ok(await viewer.locator('figure i').count()>0)
  await viewer.locator('figure img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())))
  await viewer.screenshot({path:out+'archive-offline.png'})
  await viewer.close()
  console.log('PASS sealed OCR, annotations, finance review panel, download and independent ZIP verification')
  phase='queue ZIP, leave the archive and receive a single validated download'
  const [started]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/claims/'+id+'/archive-evidence/exports'),
    p.click('#archive-queue')
  ])
  const task=await started.json()
  assert.equal(task.archiveNo,archiveNo)
  await p.keyboard.press('Escape')
  await p.waitForSelector('#archive-queue',{state:'hidden'})
  await p.click('#nav-home')
  await p.click('#archive-jobs')
  await p.locator('#archive-job-list .receive').waitFor({timeout:60000})
  assert.ok((await p.locator('#archive-job-list').innerText()).includes(archiveNo))
  await p.screenshot({path:out+'archive-jobs.png',animations:'disabled'})
  const [queued]=await Promise.all([p.waitForEvent('download'),p.click('#archive-job-list .receive')])
  await queued.saveAs(out+'archive-queued.zip')
  execFileSync('python',['-B','scripts/verify-archive.py',out+'archive-queued.zip','--sha256',sha256],
    {windowsHide:true,stdio:'inherit'})
  const again=await fetch(home+'/api/v1/claims/'+id+'/archive-evidence/exports/'+task.job+'/file',
    {headers:{Authorization:'Bearer '+token},redirect:'error'})
  assert.equal(again.status,404)
  await p.waitForSelector('#archive-jobs',{state:'hidden'})
  console.log('PASS background ZIP across navigation, integrity verification, consumed link refused')
  phase='authenticated link'
  await p.goto(home+'/?verify=1#archive/'+id+'/'+archiveNo)
  await p.waitForSelector('#archive-print')
  assert.ok((await p.innerText('.el-drawer__body')).includes(archiveNo))
  // The drawer becomes visible before the authenticated evidence thumbnails complete.
  // Wait for network completion with a deadline before inspecting the response statuses.
  await p.waitForLoadState('networkidle',{timeout:16000})
  assert.equal(error,'')
  console.log('PASS archive access, four approvals, A4 print, authenticated QR target, marked PDF pages',pages)
}
run().catch(e=>{
  console.error('FAIL',phase,error||e.name,e.stack?.match(/archived-evidence-ui\.cjs:\d+:\d+/)?.[0])
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
