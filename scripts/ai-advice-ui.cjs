// Compiled clients, one synthetic claim from material-preview-check --advice.
// Only advice and its scoped feedback may receive a POST. All sessions stay in this process.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
process.chdir(path.resolve(__dirname,'..'))
let browser,step='setup',failure=''

async function main(){
  const {port,id,claimNo,token,teacherToken,attachmentId}=JSON.parse(fs.readFileSync(0,'utf8'))
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080,15173,15174,18180,18181].includes(port))
  assert.equal(Number(process.env.CAMPUS_PORT),port)
  assert.ok([id,attachmentId].every(n=>Number.isSafeInteger(n)&&n>0)&&claimNo&&token&&teacherToken)
  const origin='http://127.0.0.1:'+port
  async function read(route,auth){
    const response=await fetch(origin+'/api/v1/'+route,{redirect:'error',signal:AbortSignal.timeout(10000),
      headers:auth?{Authorization:'Bearer '+auth}:{}})
    assert.equal(response.status,200)
    return response.json()
  }
  assert.equal((await read('status')).mode,'local')
  const claim=await read('claims/'+id,token)
  assert.ok(claim.canDecide&&claim.stage===2&&claim.claimNo===claimNo&&claim.attachments.some(f=>f.id===attachmentId&&f.code==='contract'))
  const {revision}=claim
  browser=await chromium.launch({channel:'msedge',headless:true})

  async function check(mobile,own=false){
    const name=own?'H5 teacher':mobile?'H5 finance':'Web finance'
    step=name+' setup'
    const session=own?teacherToken:token,user=await read('auth/me',session)
    assert.ok(own?user.id===claim.submitterId:user.roles.includes('finance'))
    const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
    assert.ok(fs.existsSync(path.join(root,'index.html')))
    const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
      viewport:mobile?{width:408,height:920}:{width:1480,height:1080}})
    p.setDefaultTimeout(16000)
    const requests=[]
    let body=mobile?{scene:'voucher',claimId:id,revision}:{scene:'contract',claimId:id,revision,attachmentId}
    let button=mobile?'#ai-voucher':'#ai-contract-'+attachmentId
    const result=button+'-result'
    const card=p.locator('.advice-card').filter({has:p.locator(button)})
    const reject=mobile?'#approval-opinion .return':'#reject'
    const approve=mobile?'#approval-opinion .approve .primary':'#approve'
    const manual=mobile?'#claim-review .doc':'.contract-choice'
    const press=target=>mobile?target.tap():target.click()
    p.on('pageerror',()=>{failure ||= name+' page script error'})
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),method=req.method(),endpoint=url.pathname
      const api=endpoint.startsWith('/api/v1/')
      try{
        assert.ok(url.origin===origin&&!url.username&&!url.password)
        if(mobile&&method==='POST'&&endpoint==='/api/v1/auth/login')return await route.fulfill({json:{token:session,user}})
        if(method==='POST'&&endpoint==='/api/v1/ai/advice/feedback'){
          assert.ok(!own&&!url.search)
          const vote=req.postDataJSON()
          assert.ok(Number.isSafeInteger(vote.adviceId)&&vote.adviceId>0)
          assert.deepEqual(vote,{adviceId:vote.adviceId,input:body,rating:'accurate',reason:null})
        }else if(method==='POST'){
          assert.ok(!own&&endpoint==='/api/v1/ai/advice'&&!url.search)
          assert.deepEqual(req.postDataJSON(),body)
          requests.push(req)
          // Check the actual controls while the response is still in flight, even for a cache hit.
          await p.waitForSelector(button+'[disabled]')
          await controls()
        }else assert.ok(['GET','HEAD'].includes(method))
        if(!api){
          const file=path.resolve(root,endpoint==='/'?'index.html':decodeURIComponent(endpoint.slice(1)))
          if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return await route.abort()
          return await route.fulfill({path:file})
        }
        const response=await route.fetch({maxRedirects:0,timeout:15000})
        assert.ok(response.ok())
        return await route.fulfill({response})
      }catch{
        if(!p.isClosed())failure ||= name+' unexpected request or unavailable review controls '+method+' '+endpoint
        await route.abort().catch(()=>{})
      }
    })
    async function controls(){
      await p.waitForSelector(reject+':not([disabled])')
      await p.waitForSelector(approve+'[disabled]')
      assert.ok(await p.locator(manual).first().isEnabled())
    }
    step=name+' open claim'
    if(mobile){
      await p.goto(origin+'/')
      await p.locator('input:visible').first().fill(user.username)
      await p.locator('input:visible').last().fill('session-placeholder')
      await p.getByText('登录',{exact:true}).last().tap()
      await p.waitForSelector('#desk-stat-todo')
      await p.goto(origin+'/#/pages/detail/index?id='+id)
      if(own){
        await p.waitForSelector('#claim-contracts .finding')
        assert.equal(await p.locator('.advice-card,#approval-opinion').count(),0)
        assert.ok(!failure)
        await p.close()
        console.log('PASS H5 submitter has no finance advice or decision controls')
        return
      }
      await p.waitForSelector(manual,{state:'attached'})
      if(!await p.locator('#claim-review .body').isVisible())await p.tap('#claim-review .group')
    }else{
      await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),session)
      await p.goto(origin+'/')
      await p.click('#nav-pending')
      await p.fill('#claim-search',claimNo)
      await p.click('tr[data-claim-id="'+id+'"] button.claim-open')
      await p.waitForSelector('#contract-required')
    }
    await p.waitForSelector(button)
    await controls()
    assert.equal(requests.length,0)
    for(let attempt=1;attempt<=2;attempt++){
      step=name+' advice '+attempt
      const count=requests.length
      await press(p.locator(button))
      await p.waitForSelector(result)
      if(await p.locator(result).getAttribute('data-state')==='pending'){
        assert.equal(await p.locator(result).getAttribute('data-source'),'rule')
        assert.equal((await card.locator('.advice-source').innerText()).trim(),'本地规则')
        await controls()
      }
      await p.waitForSelector(result+'[data-state="ready"][data-source="llm"]',{timeout:35000})
      assert.ok(requests.length>count)
      assert.equal((await card.locator('.advice-source').innerText()).trim(),'模型辅助')
      assert.match(await card.innerText(),/人工复核/)
      assert.ok((await card.locator('.advice-item').first().innerText()).trim())
      await controls()
      if(mobile)assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      else assert.equal(await p.inputValue('#contract-summary'),'')
      const correct=card.getByText('准确',{exact:true})
      if(attempt===1){
        step=name+' save feedback'
        await press(correct)
        await press(card.getByText(mobile?'金额':'判断逻辑',{exact:true}))
        const saved=p.waitForResponse(res=>res.url()===origin+'/api/v1/ai/advice/feedback'&&res.request().method()==='POST')
        await press(card.locator('.submit-rating'))
        assert.equal((await saved).status(),200)
        await card.locator('.submit-rating').waitFor({state:'detached'})
        await controls()
        const visible=await p.locator('body').innerText()
        assert.ok(!visible.includes(token)&&!visible.includes(teacherToken))
        assert.equal(await p.locator('input[type="password"]:visible').count(),0)
        const out='.local/verification/previews'
        fs.mkdirSync(out,{recursive:true})
        await card.screenshot({path:out+'/ai-advice-'+(mobile?'h5-voucher':'web-contract')+'.png',animations:'disabled'})
        if(!mobile){
          step='Web contract evidence page'
          await card.getByText('查看第 2 页',{exact:true}).first().click()
          await p.waitForSelector('#contract-review .document-page[data-page="2"] img')
          await p.waitForSelector('#contract-review .document-page[data-page="2"] .annotation')
          await controls()
          console.log('PASS Web advice opens annotated contract page 2 without changing any disposition')
        }
      }
      if(attempt===2){
        if(mobile)assert.ok(await card.locator('.choices').first().locator('.chosen').getByText('准确',{exact:true}).count() ||
          (await card.locator('.choices').first().locator('.chosen').innerText()).trim()==='准确')
        else assert.equal(await correct.getAttribute('aria-pressed'),'true')
        console.log('PASS',name,'feedback persisted across reopen without modifying review')
      }
      await press(card.locator('.advice-close'))
      await p.waitForSelector(result,{state:'detached'})
    }
    if(!mobile){
      step='Web joint evidence and supplement'
      if(await p.locator('[data-panel="joint"] .checked-panel[aria-expanded="false"]').count())
        await p.click('[data-panel="joint"] .checked-panel')
      await p.waitForSelector('#joint-toggle')
      if(await p.getAttribute('#joint-toggle','aria-expanded')==='false')await p.click('#joint-toggle')
      button='#ai-supplement'
      body={scene:'supplement',claimId:id,revision}
      await p.click(button)
      await p.waitForSelector('#ai-supplement-result[data-state="ready"][data-source="llm"] .advice-item')
      assert.match(await p.locator('#ai-supplement-result').innerText(),/人工复核/)
      await controls()
      console.log('PASS Web joint supplement linked to reviewed revision, manual decision still required')
    }
    await p.locator(reject).click({trial:true})
    assert.ok(!failure)
    await p.close()
    console.log('PASS',name,body.scene,'manual trigger, model source, close/reopen, manual controls and approval gate')
  }
  await check(false)
  await check(true)
  await check(true,true)
}
main().catch(e=>{
  console.error('FAIL',step,failure||e.name,e.stack?.match(/ai-advice-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
