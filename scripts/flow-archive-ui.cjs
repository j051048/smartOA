// Synthetic local school only. The print audit is the only permitted write.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const port=Number(process.env.CAMPUS_PORT),origin='http://127.0.0.1:'+port
const dist=path.resolve('apps/web/dist'),out='.local/verification/approvals'
let browser,step='isolated fixture',failure=''

async function main(){
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080,15173,15174,18180,18181].includes(port))
  const {tokens,claimId,claimNo,archiveNo,ruleName}=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))
  assert.ok(typeof tokens.finance==='string'&&tokens.finance.length>0)
  assert.ok(Number.isSafeInteger(claimId)&&claimId>0&&/^BX-[A-Z0-9-]+$/.test(claimNo))
  assert.equal(archiveNo,'DA-'+claimNo.slice(3))
  assert.ok(typeof ruleName==='string'&&ruleName.trim()===ruleName&&ruleName.length>0&&ruleName.length<=40)
  const status=await fetch(origin+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok&&(await status.json()).mode==='local')
  fs.mkdirSync(out,{recursive:true})
  step='launch Edge'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:{width:1480,height:1280},serviceWorkers:'block'})
  p.setDefaultTimeout(16000)
  p.on('pageerror',()=>{failure ||= 'page error'})
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  const detail='/api/v1/claims/'+claimId,print=detail+'/archive-document'
  let allowPrint=false
  await p.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url())
    try{
      assert.ok(u.origin===origin&&!u.username&&!u.password)
      if(r.method()==='POST'){
        assert.ok(allowPrint&&u.pathname===print&&!u.search)
        assert.deepEqual(r.postDataJSON(),{kind:'print'})
        allowPrint=false
      }else assert.ok(['GET','HEAD'].includes(r.method()))
      if(u.pathname.startsWith('/api/v1/')){
        const response=await route.fetch({maxRedirects:0,timeout:15000})
        if(!response.ok())failure ||= 'API HTTP '+response.status()+' '+u.pathname
        assert.ok(response.ok())
        return await route.fulfill({response})
      }
      const file=path.resolve(dist,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1)))
      assert.ok(file.startsWith(dist+path.sep)&&fs.statSync(file).isFile())
      return await route.fulfill({path:file})
    }catch{
      if(!p.isClosed())failure ||= 'blocked request '+r.method()+' '+u.pathname
      await route.abort().catch(()=>{})
    }
  })
  await p.addInitScript(({origin,token})=>{
    if(location.origin===origin)sessionStorage.setItem('campus-office.v1.session',token)
  },{origin,token:tokens.finance})
  const result=async(method,path,act)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()===method&&r.url()===origin+path),act()])
    assert.ok(response.ok()&&!allowPrint)
    return response.json()
  }
  step='finance archive search'
  const me=await result('GET','/api/v1/auth/me',()=>p.goto(origin+'/'))
  assert.ok(me.roles.includes('finance'))
  await p.click('#nav-archive')
  await p.fill('#claim-search',claimNo)
  const c=await result('GET',detail,()=>p.click('tr[data-claim-id="'+claimId+'"] button.claim-open'))
  assert.ok(c.id===claimId&&c.claimNo===claimNo&&c.archiveNo===archiveNo&&c.state==='archived'&&!c.canDecide)
  assert.equal(c.flow.ruleName,ruleName)
  assert.deepEqual(c.flow.steps.map(s=>[s.stage,s.kind,s.state]),[
    [1,'primary','approved'],[1,'co','approved'],[1,'added','approved'],[2,'primary','approved'],
  ])
  step='rendered signatures and progress'
  const flow=p.locator('#claim-flow')
  await flow.waitFor()
  assert.ok((await flow.locator('header').innerText()).includes(ruleName))
  assert.deepEqual(await flow.locator('li b').allTextContents(),['部门负责人','财务人员'])
  assert.deepEqual(await flow.locator('li .member small').allTextContents(),['主审','会签','加签'])
  assert.equal(await flow.locator('li .member strong.approved').count(),4)
  assert.ok((await flow.innerText()).includes('3/3 已同意'))
  const names=c.flow.steps.map(s=>s.name)
  assert.deepEqual(await flow.locator('.member > span').evaluateAll(nodes=>nodes.map(n=>n.firstChild.textContent.trim())),names)
  assert.equal(await p.locator('#claim-add-signer,#approve,#reject,input[type=password]').count(),0)
  assert.ok(!(await p.innerText('body')).includes(tokens.finance))
  await flow.screenshot({path:out+'/flow-progress.png',animations:'disabled'})
  step='archive print audit and A4 preview'
  allowPrint=true
  const sheet=await result('POST',print,()=>p.click('#archive-print'))
  assert.equal(sheet.claim.archiveNo,archiveNo)
  assert.deepEqual(sheet.claim.records,c.records)
  const paper=p.locator('.approval-paper')
  await paper.locator('img').evaluate(img=>img.decode())
  const text=await paper.innerText()
  assert.ok([archiveNo,claimNo,ruleName].every(v=>text.includes(v))&&!text.includes(tokens.finance))
  const rows=await paper.locator('.signatures tr').evaluateAll(nodes=>nodes.map(row=>[
    row.cells[0].textContent.trim(),row.cells[2].firstChild.textContent.trim(),row.cells[1].querySelector('b').textContent,
  ]))
  // A pair of concurrent votes may arrive in either order.
  const expected=['部门负责人','部门负责人 · 会签','部门负责人 · 加签','财务人员'].map((label,i)=>[label,names[i],'同意'])
  assert.deepEqual(rows.sort(),expected.sort())
  await paper.screenshot({path:out+'/flow-print.png',animations:'disabled'})
  const pdf=await p.pdf({format:'A4',preferCSSPageSize:true,printBackground:true})
  assert.ok(pdf.length>10000&&pdf.toString('ascii',0,5)==='%PDF-')
  assert.ok(!failure)
  console.log('PASS finance Web archive, two stages, four named signatures including co-sign and added signer, A4 print')
}

main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/flow-archive-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
