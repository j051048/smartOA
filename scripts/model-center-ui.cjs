// Only the local synthetic fixture may change one switch and send a fixed probe. The parent restores the policy.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
process.chdir(path.resolve(__dirname,'..'))
let browser,step='pilot',failure=''
async function main(){
  const {port,token,teacherToken}=JSON.parse(fs.readFileSync(0,'utf8'))
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080,15173,15174,18180,18181].includes(port))
  assert.equal(Number(process.env.CAMPUS_PORT),port)
  assert.ok(token&&teacherToken&&token!==teacherToken)
  const origin='http://127.0.0.1:'+port,root=path.resolve('apps/web/dist')
  const out='.local/verification/previews'
  const status=await fetch(origin+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.equal((await status.json()).mode,'local')
  fs.mkdirSync(out,{recursive:true})
  let allowedPost
  browser=await chromium.launch({channel:'msedge',headless:true})
  async function open(session){
    const p=await browser.newPage({viewport:{width:1480,height:1050},serviceWorkers:'block'})
    p.setDefaultTimeout(16000)
    p.on('pageerror',()=>{failure ||= 'page error'})
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const r=route.request(),u=new URL(r.url())
      const business=u.pathname.startsWith('/api/v1/')
      try{
        assert.ok(u.origin===origin&&!u.username&&!u.password)
        if(r.method()==='POST'){
          assert.ok(session===token&&allowedPost&&u.pathname===allowedPost.path&&!u.search)
          assert.deepEqual(r.postDataJSON(),allowedPost.value)
          allowedPost=null
        }else assert.ok(['GET','HEAD'].includes(r.method()))
        if(business){
          assert.ok(session===token||!u.pathname.startsWith('/api/v1/admin/models'))
          const response=await route.fetch({maxRedirects:0,timeout:15000})
          assert.ok(response.ok())
          return await route.fulfill({response})
        }
        const file=path.resolve(root,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1)))
        if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return await route.abort()
        return await route.fulfill({path:file})
      }catch{
        if(!p.isClosed())failure ||= 'blocked request '+r.method()+' '+u.pathname
        await route.abort().catch(()=>{})
      }
    })
    await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),session)
    await p.goto(origin+'/')
    await p.waitForSelector('#nav-home')
    return p
  }
  step='teacher isolation'
  const teacher=await open(teacherToken)
  assert.equal(await teacher.locator('#nav-models,#model-center').count(),0)
  await teacher.close()
  step='overview'
  const p=await open(token)
  const response=path=>p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/admin/models'+path).then(r=>r.json())
  const [config,usage]=await Promise.all([response(''),response('/usage'),p.click('#nav-models')])
  async function compare(data){
    await p.waitForSelector('#model-metrics')
    assert.equal(await p.innerText('#model-calls'),data.summary.calls.toLocaleString('zh-CN'))
    assert.equal(await p.innerText('#model-accuracy'),data.summary.rated?
      (data.summary.accurate*100/data.summary.rated).toFixed(1)+'%':'—')
  }
  async function photo(id){
    const visible=await p.locator('body').innerText()
    assert.ok(!visible.includes(token)&&!visible.includes(teacherToken))
    assert.equal(await p.locator('input[type="password"],input[type="url"]').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    if(id.startsWith('quality-')) await p.locator('.el-message').first().waitFor({state:'hidden'})
    await p.locator('#model-center').screenshot({path:out+'/model-center-'+id+'.png',animations:'disabled'})
  }
  await compare(usage)
  assert.equal(await p.locator('[data-model-drill]').count(),usage.byScene.length)
  await photo('overview')
  await p.click('#model-by-slot')
  assert.equal(await p.locator('[data-model-drill]').count(),usage.byProvider.length)
  step='provider log drilldown'
  if(usage.byProvider.length){
    const slot=usage.byProvider[0].key
    const [subset]=await Promise.all([response('/usage'),p.click('[data-model-drill="'+slot+'"]')])
    await compare(subset)
    assert.equal(await p.inputValue('#model-slot'),slot)
    assert.ok(subset.logs.every(row=>row.slot===slot))
    const [all]=await Promise.all([response('/usage'),p.click('#model-reset')])
    await compare(all)
  }else await p.click('#models-logs')
  await p.waitForSelector('#model-log-table')
  await photo('logs')
  step='unrated filter'
  const [unrated]=await Promise.all([response('/usage'),p.selectOption('#model-rating','unrated')])
  await compare(unrated)
  assert.equal(unrated.summary.rated,0)
  assert.ok(unrated.logs.every(row=>!row.rating&&row.scene!=='probe'&&row.status==='OK'))
  step='trusted providers'
  await p.click('#models-settings')
  await p.waitForSelector('#model-settings')
  assert.equal(await p.locator('[data-provider]').count(),config.providers.length)
  for(const s of config.slots){
    const saved=config.providers.find(row=>row.slot===s.code)
    if(!saved){
      if(!s.configured)assert.ok(await p.isDisabled('#model-add-'+s.code))
      continue
    }
    assert.equal(await p.inputValue('#model-input-'+s.code),(saved.inputPrice/100).toFixed(2))
    assert.equal(await p.inputValue('#model-output-'+s.code),(saved.outputPrice/100).toFixed(2))
    const choices=await p.locator('#model-choice-'+s.code+' option:enabled').evaluateAll(opts=>opts.map(o=>o.value))
    assert.deepEqual(choices,s.models)
  }
  await p.setViewportSize({width:1480,height:1550})
  await photo('settings')
  assert.ok(config.slots.some(s=>s.code==='a'&&s.host==='a.models.invalid'&&s.configured))
  assert.ok(config.providers.some(s=>s.slot==='a'&&s.name==='测试 · 备用线路'))
  step='in-memory model connection test'
  await p.click('#model-probe-a')
  allowedPost={path:'/api/v1/admin/models/probe',value:{version:config.version,slot:'a'}}
  const tested=response('/probe')
  await p.locator('.el-message-box .el-button--primary').click()
  assert.equal((await tested).status,'OK')
  await p.waitForSelector('#model-probe-result')
  assert.match(await p.innerText('#model-probe-result'),/137.*11/)
  await p.waitForSelector('#model-refresh:not([disabled])')
  step='unsaved changes'
  await p.check('#model-limited')
  await p.fill('#model-budget','23.45')
  await p.click('#model-route-enabled-guide')
  await p.fill('#model-reason','离线验收草稿')
  assert.ok(await p.isEnabled('#model-publish'))
  assert.equal(await p.locator('[id^=model-probe-]:enabled').count(),0)
  await p.click('#models-overview')
  await p.locator('.el-message-box .el-button--primary').click()
  await p.waitForSelector('#model-analysis')
  await p.click('#models-settings')
  assert.equal(await p.locator('#model-route-enabled-guide').getAttribute('aria-checked'),
    String(config.routes.find(row=>row.scene==='guide').enabled))
  assert.ok(await p.isDisabled('#model-publish'))
  step='publish scene and verify'
  const reason='运营中心浏览器验收 · 停用引导'
  await p.click('#model-route-enabled-guide')
  await p.fill('#model-reason',reason)
  await p.click('#model-publish')
  allowedPost={path:'/api/v1/admin/models',value:{version:config.version,monthlyCents:config.monthlyCents,
    providers:config.providers,routes:config.routes.map(({scene,slot,enabled})=>({scene,slot,enabled:scene==='guide'?!enabled:enabled})),reason}}
  const published=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/admin/models' && r.request().method()==='POST')
  await p.locator('.el-message-box .el-button--primary').click()
  const saved=await (await published).json()
  assert.equal(saved.version,config.version+1)
  await p.waitForSelector('#model-route-enabled-guide[aria-checked="false"]')
  await p.waitForSelector('#model-publish[disabled]')
  assert.equal(allowedPost,null)
  await p.setViewportSize({width:400,height:850})
  await photo('narrow')
  await p.setViewportSize({width:1480,height:1590})
  step='review quality test set'
  const base='/api/v1/admin/models/quality'
  const [center]=await Promise.all([response('/quality'),p.click('#models-quality')])
  await p.click('#quality-samples')
  await p.waitForSelector('#quality-scope')
  await photo('quality-samples')
  const sample=center.dataset.samples.find(s=>s.source==='manual'&&s.field==='LIABILITY'&&!s.active)
  assert.ok(sample)
  async function send(action,value,reason){
    allowedPost={path:base+action,value}
    const result=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===base+action)
    if(reason) await p.locator('.el-message-box input').fill(reason)
    await p.locator('.el-message-box .el-button--primary').click()
    const data=await (await result).json()
    assert.equal(allowedPost,null)
    await p.waitForSelector('.el-message-box',{state:'hidden'})
    return data
  }
  for(const active of [true,false]){
    const row=center.dataset.samples.find(s=>s.id===sample.id)
    await p.click('[data-toggle-sample="'+sample.id+'"]')
    Object.assign(center,await send('/sample',{id:row.id,version:row.version,expected:true,active}))
    assert.equal(center.dataset.samples.find(s=>s.id===sample.id).active,active)
  }
  step='automatic quality alert'
  await p.click('#quality-comparison')
  await p.selectOption('#quality-slot','a')
  await p.selectOption('#quality-model','fixture-a-alt')
  await p.selectOption('#quality-run-scene','contract')
  await p.click('#quality-start')
  const alarm=await send('/run',{dataset:center.dataset.digest,version:saved.version,scene:'contract',slot:'a',model:'fixture-a-alt'})
  await p.waitForSelector('#quality-report[data-state="ALERT"]')
  assert.equal(await p.locator('#quality-publish').count(),0)
  await p.selectOption('#quality-filter','wrong')
  assert.equal(await p.locator('[data-case-id]').count(),2)
  await photo('quality-alert')
  const reasonAck='核对两条错例，暂停候选模型发布'
  await p.click('#quality-ack')
  await send('/ack',{id:alarm.id,reason:reasonAck},reasonAck)
  await p.waitForSelector('#quality-ack',{state:'detached'})
  step='automatic quality upgrade'
  await p.click('#models-settings')
  await p.selectOption('#model-route-contract','a')
  const note='合同场景升级回归演练'
  await p.fill('#model-reason',note)
  await p.click('#model-publish')
  const upgrade=await send('/run',{dataset:center.dataset.digest,config:{
    version:saved.version,monthlyCents:saved.monthlyCents,providers:saved.providers,
    routes:saved.routes.map(({scene,slot,enabled})=>({scene,slot:scene==='contract'?'a':slot,enabled})),reason:note}})
  await p.waitForSelector('#quality-report[data-state="PASSED"]')
  await photo('quality-pass')
  await p.click('#quality-publish')
  const promoted=await send('/publish',{id:upgrade.id,version:saved.version})
  assert.equal(promoted.routes.find(r=>r.scene==='contract').slot,'a')
  await p.waitForSelector('#quality-report[data-state="PUBLISHED"]')
  step='quality rollback'
  await p.click('#quality-versions')
  await p.waitForSelector('[data-rollback="'+saved.version+'"]')
  await photo('quality-versions')
  await p.click('[data-rollback="'+saved.version+'"]')
  const noteBack='演练恢复原合同模型'
  const reverted=await send('/rollback',{version:promoted.version,target:saved.version,reason:noteBack},noteBack)
  assert.deepEqual(reverted.routes,saved.routes)
  assert.equal(reverted.monthlyCents,saved.monthlyCents)
  await p.click('#quality-comparison')
  await p.setViewportSize({width:400,height:910})
  await photo('quality-mobile')
  assert.ok(!failure)
  console.log('PASS Web human labeling, alert, acknowledgment, pre-publish regression, approval, history and rollback with preserved limit')
  console.log('PASS Web admin center, teacher isolation, usage and feedback filters, trusted probe, discard and publish scene switch')
}
main().catch(e=>{
  console.error('FAIL',step,failure||e.name,e.stack?.match(/model-center-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
