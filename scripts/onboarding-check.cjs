// Release fixtures only, no delivery or cleanup against daily or school data.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process')
const {api,request,localUsers,clientOrigin,resultsDir,signOut}=require('./pilot-client.cjs')
const mode=process.argv[2],base=clientOrigin(false)
assert.equal(process.env.CAMPUS_RELEASE_QA,'1')
assert.equal(api,'http://127.0.0.1:'+process.env.CAMPUS_PORT+'/api/v1/')
assert.equal(base,'http://127.0.0.1:15173/')
assert.ok(['run','verify','check'].includes(mode))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const inspect='admin/onboarding',maintenance='admin/maintenance',transfer='admin/approval-center/finance-handover'
let step='permissions',browser
const errors=[]
async function check(){
  for(const route of [inspect,maintenance,transfer,'admin/runtime-health']){
    await request(null,route,null,401)
    for(const user of ['teacher','admin','finance']){
      await request(user,route,null,403)
      if(route===maintenance || route===transfer) await request(user,route,{action:'preview'},403)
    }
  }
  const health=await request('root','admin/runtime-health')
  assert.ok(health.database && health.ocr && health.risk)
  assert.ok(health.performance && health.forms && health.experience,'运行监测需能读取本校报账统计')
  assert.ok(health.performance.requests >= health.performance.serverErrors && health.forms.attempts >= health.forms.invalid)
  const {archived,meanSeconds,decided,returned,vouchers,corrected}=health.experience
  assert.ok(decided >= returned && vouchers >= corrected && (archived ? meanSeconds != null && meanSeconds >= 0 : meanSeconds == null))
  assert.deepEqual(health.queues.map(q=>q.code).sort(),['contract','finance','joint','preview'])
  assert.ok(!/password|username|jdbc:|[a-z]:\\\\|127\.0\.0\.1/i.test(JSON.stringify(health)))
  const report=await request('root',inspect),status=await request('root',maintenance),tasks=await request('root',transfer)
  if(report.preflight){
    assert.deepEqual(report.preflight.modules,await request('root','auth/modules'))
    assert.ok(!/username|password|token|cashierId|templateId|https?:|secret/i.test(JSON.stringify(report.preflight)))
    assert.equal(report.foodEnabled,report.preflight.modules.food)
    assert.equal(report.budgetEnabled,report.preflight.modules.budgets)
    for(const count of Object.values(report.preflight.hallsMissing))assert.ok(count>=0 && count<=report.halls)
  }
  assert.ok(!status.purgeEnabled && status.retentionDays===30)
  await request('root',maintenance,{action:'apply'},409)
  await request('root',maintenance,{action:'preview',unknown:1},400)
  assert.ok(!/limitCents|availableCents|spentCents|heldCents|projectCode|opinion|password/.test(JSON.stringify([report,tasks])))
  step='verify contract'
  const pick=report.units.find(u=>u.applicants.some(a=>a.username==='teacher'))
  assert.ok(pick && pick.routed>0)
  for(const u of report.units){
    assert.equal(u.applicants.length,u.teachers)
    assert.equal(u.routed,u.applicants.filter(a=>!a.problem).length)
    for(const person of u.applicants.filter(a=>!a.problem)){
      assert.equal(new Set(person.path).size,4)
      assert.equal(new Set(person.current).size,4)
      assert.ok(!person.current.some(n=>n.includes('（'+person.username+'）')))
    }
  }
  execFileSync('python',['-B','-c',`import sys,json,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: components=json.load(f)['components']
for name,data in json.load(sys.stdin.buffer):
    schema={'$ref':'#/components/schemas/'+name,'components':components}
    for e in jsonschema.Draft202012Validator(schema).iter_errors(data):
        raise AssertionError((name,e.json_path,e.validator))`],{windowsHide:true,stdio:['pipe','inherit','inherit'],
      input:JSON.stringify([['SchoolOnboarding',report],['MaintenanceReport',status],['FinanceHandover',tasks]])})
  console.log('PASS onboarding, maintenance, finance handover contracts and role isolation')
  step='open administrator desktop'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:1440,height:1040}})
  p.setDefaultTimeout(10000)
  p.on('pageerror',()=>errors.push('page error'))
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  await p.route('**/*',route=>{
    const q=route.request(),url=q.url()
    if(url.startsWith(base) && (['GET','HEAD'].includes(q.method()) || (q.method()==='POST' &&
        (url===base+'api/v1/auth/login' || (url===base+'api/v1/'+maintenance &&
         ['sync','preview'].includes(q.postDataJSON().action)))))) return route.continue()
    errors.push('blocked unexpected request')
    return route.abort()
  })
  p.on('response',r=>{if(r.url().startsWith(base+'api/v1/') && r.status()!==200) errors.push(r.status())})
  async function photo(name){
    await p.waitForTimeout(250)
    assert.equal(await p.locator('input[type="password"]:visible').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await p.screenshot({path:resultsDir+'setup-'+name+'.png',animations:'disabled'})
  }
  await p.goto(base)
  await p.fill('#username','root')
  await p.fill('#password',localUsers().get('root'))
  await p.click('#login')
  step='link to staff import'
  await p.click('#nav-onboarding')
  await p.click('#setup-step-0')
  await p.click('#setup-import')
  await p.waitForSelector('#staff-template')
  step='select department'
  await p.click('#nav-onboarding')
  await p.selectOption('#setup-unit',String(pick.id))
  if(report.preflight){
    step='check setup preflight and effective module version'
    await p.click('#setup-preflight-toggle')
    const find=key=>p.locator('[data-preflight="'+key+'"]')
    for(const key of ['modules','staff','route','policy','budget','payment','food','wechat','ai','backup']){
      assert.equal(await find(key).count(),1,key)
      assert.ok((await find(key).locator('.owner').innerText()).trim(),key)
    }
    assert.ok((await find('modules').innerText()).includes('V'+report.preflight.modules.version))
    assert.equal(await p.locator('#trial-state').innerText(),pick.ready?'可试办首单':'暂未满足试办条件')
    assert.equal(await p.locator('#setup-findings .state.block').count()>0,!pick.ready)
    assert.equal(await find('payment').locator('.state.block').count(),0)
    assert.equal(await find('wechat').locator('.state.ready').count(),0)
    assert.equal(await find('ai').locator('.state.ready').count(),0)
    await p.locator('#setup-preflight').evaluate(node=>node.scrollIntoView({block:'start'}))
    await photo('preflight')
    await find('modules').locator('button').click()
    await p.waitForSelector('#module-budgets')
    assert.equal(await p.getAttribute('#module-budgets','aria-checked'),String(report.budgetEnabled))
    await p.click('#nav-onboarding')
    await p.waitForSelector('#setup-unit')
    assert.equal(await p.inputValue('#setup-unit'),String(pick.id))
  }
  await p.click('#setup-step-1')
  await p.waitForSelector('#onboarding .detail tbody')
  assert.equal(await p.locator('#onboarding .detail tbody tr').count(),pick.teachers)
  await photo('approvals')
  step='check coverage by teacher and category'
  const teacher=pick.applicants.find(a=>a.username==='teacher')
  await p.selectOption('#coverage-owner',String(teacher.id))
  const rows=p.locator('#coverage tbody tr'),spans=pick.coverage.spans
  assert.equal(await rows.count(),Math.min(20,spans.length))
  await p.selectOption('#coverage-category','procurement')
  const count=spans.filter(s=>s.category==='procurement').length
  assert.ok(count>0)
  assert.equal(await rows.count(),Math.min(20,count))
  assert.ok((await rows.allInnerTexts()).every(text=>text.includes('采购') && text.includes(teacher.name+'（teacher）')))
  await p.locator('#coverage').evaluate(node=>node.scrollIntoView({block:'center'}))
  await photo('coverage')
  const [download]=await Promise.all([p.waitForEvent('download'),p.click('#coverage-export')])
  assert.equal(download.suggestedFilename(),'全校报账审批检查.csv')
  const csv=fs.readFileSync(await download.path(),'utf8')
  assert.ok(csv.startsWith('\ufeff部门,经办人,类别,') && csv.includes(teacher.name+'（teacher）'))
  assert.equal(csv.includes('"尚未锁定四级"'),report.requiredStages.join(',')!=='1,2,3,4')
  await p.click('#setup-routes')
  await p.waitForSelector('#approval-unit')
  assert.equal(await p.inputValue('#approval-unit'),String(pick.id))
  await p.click('#approvals-required')
  await p.waitForSelector('#required-impact')
  assert.equal(await p.locator('.stages label.fixed').count(),2)
  assert.equal(await p.locator('#required-stage-3,#required-stage-4').count(),2)
  assert.equal(await p.locator('#required-save').count(),1)
  step='finance handover'
  await p.click('#approvals-finance')
  await p.waitForSelector('.handover')
  await p.waitForSelector('#approvals-finance:enabled')
  assert.equal(await p.locator('.handover .error[role=alert]').count(),0)
  step='policy and budget'
  await p.click('#nav-onboarding')
  await p.click('#setup-step-2')
  assert.equal(await p.locator('#onboarding .detail tbody tr').count(),report.bands)
  await p.click('#setup-step-3')
  await p.waitForSelector('#trial-state')
  assert.equal((await p.innerText('#trial-state')).includes('可试办首单'),pick.ready)
  await p.click('#inspect-school')
  await p.waitForSelector('#inspect-school:not(.is-loading)')
  step='maintenance'
  await p.click('#nav-maintenance')
  await p.waitForSelector('#preview-cleanup')
  await p.waitForSelector('#runtime-health .checks')
  assert.equal(await p.locator('#runtime-health .checks span').count(),3)
  assert.equal(await p.locator('#runtime-health tbody tr').count(),4)
  assert.equal(await p.locator('#runtime-health .checks .warn').count(),0)
  if(mode==='verify') await p.getByText('演示环境 · 仅供体验，请勿上传真实合同、票据或个人资料。',{exact:true}).waitFor()
  assert.equal(await p.locator('#apply-cleanup').count(),0)
  if(mode==='run'){
    for(const action of ['preview','sync','sync']){
      const pending=p.waitForResponse(r=>r.url()===base+'api/v1/'+maintenance && r.request().method()==='POST')
      await p.click(action==='sync'?'#sync-venues':'#preview-cleanup')
      const value=await (await pending).json()
      assert.ok(value.last.dryRun && !value.last.automatic)
      assert.equal(value.last.uploads,status.uploads)
      if(action==='sync')assert.equal(value.bookings,0)
    }
  }
  if(mode!=='check') await p.getByText('最近一次手动试算',{exact:true}).waitFor()
  await p.locator('#runtime-health details:has(.tasks)').evaluate(node=>{node.open=true})
  await p.locator('#runtime-health tbody tr').first().waitFor()
  if(mode==='run') await p.locator('.el-message').first().waitFor({state:'hidden'})
  await photo('maintenance')
  assert.deepEqual(errors,[])
  console.log('PASS administrator wizard links, department routing, handover, maintenance '+mode)
}
check().catch(e=>{
  console.error('FAIL',step,e.name,e.stack?.match(/onboarding-check\.cjs:\d+:\d+/)?.[0]||'',errors)
  process.exitCode=1
}).finally(async()=>{await browser?.close();await signOut()})
