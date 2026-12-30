// Release rehearsal only. Exercise packaged assets against the disposable school fixture, never the daily preview.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {localUsers,request,signOut,resultsDir,clientOrigin}=require('./pilot-client.cjs')
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
process.chdir(path.resolve(__dirname,'..'))
const mode=process.argv[2],out=resultsDir+'console',base=clientOrigin(false),api=base+'api/v1/'
const commercial='admin/commercial',marker=out+'/plan.json',desktop={width:1500,height:1050}
let browser,step='isolated release',failure='',allowed

async function main(){
  assert.ok(process.env.CAMPUS_RELEASE_QA==='1' && base==='http://127.0.0.1:15173/')
  assert.ok(['seed','verify','check'].includes(mode))
  const status=await request(null,'status')
  assert.equal(status.mode,'local')
  if(mode==='seed')assert.equal(status.environment,undefined)
  fs.mkdirSync(out,{recursive:true})
  step='role isolation'
  for(const route of ['admin/console','admin/delivery',commercial,commercial+'/usage']){
    await request(null,route,null,401)
    await request('teacher',route,null,403)
  }
  await signOut()
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:desktop,serviceWorkers:'block',acceptDownloads:true})
  p.setDefaultTimeout(14500)
  p.on('pageerror',()=>{failure ||= 'page error'})
  p.on('response',r=>{
    if(r.url().startsWith(api)&&r.status()!==200)failure ||= r.status()+' '+new URL(r.url()).pathname
  })
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  await p.route('**/*',async route=>{
    const req=route.request(),url=req.url()
    try{
      assert.ok(url.startsWith(base))
      if(req.method()==='POST'){
        if(url===api+'auth/login')assert.equal(req.postDataJSON().username,'root')
        else if(url!==api+'auth/logout'){
          assert.ok(mode==='seed'&&allowed&&url===api+commercial)
          const {requestId,...data}=req.postDataJSON()
          assert.match(requestId,/^[0-9a-f-]{36}$/i)
          assert.deepEqual(data,allowed)
          allowed=null
        }
      }else assert.ok(['GET','HEAD'].includes(req.method()))
      return await route.continue()
    }catch{
      failure ||= 'unexpected request '+req.method()+' '+new URL(url).pathname
      await route.abort().catch(()=>{})
    }
  })
  const response=(route,method='GET')=>p.waitForResponse(r=>r.request().method()===method&&
    r.url().split('?')[0]===api+route).then(r=>r.json())
  async function photo(name,selector){
    await p.locator(selector).waitFor()
    await p.locator('.el-message:visible').first().waitFor({state:'hidden'})
    await p.waitForTimeout(300)
    assert.equal(await p.locator('input[type="password"]:visible').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.ok(await p.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.ok(!failure)
    await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  }
  async function overview(selector){
    const [summary,pool]=await Promise.all([response('admin/console'),response(commercial),p.click(selector)])
    await p.waitForSelector('#admin-overview[aria-busy="false"] #admin-pool button')
    assert.equal(await p.innerText('#admin-staff strong'),String(summary.staff))
    assert.equal(await p.innerText('#admin-overview h1'),summary.school)
    assert.equal(await p.locator('#admin-pool progress').count(),Number(pool.enabled))
    return pool
  }
  step='administrator login'
  await p.goto(base)
  await p.fill('#username','root')
  await p.fill('#password',localUsers().get('root'))
  await overview('#login')
  await p.click('#admin-desk')
  await p.waitForSelector('#nav-home[aria-current="page"]')
  await overview('#admin-desk')
  for(const key of ['console','billing','maintenance','users','approvals','policies','models','agents']){
    assert.equal(await p.locator('#nav-'+key).count(),1)
  }
  step='staff shortcut and grouped navigation'
  await p.click('#admin-staff')
  await p.waitForSelector('#nav-users[aria-current="page"]')
  await p.waitForSelector('[data-user-id]')
  const group=p.locator('.admin-folder:has(#nav-users)>button')
  await group.click()
  assert.equal(await p.locator('#nav-users').isVisible(),false)
  await group.click()
  await overview('#nav-console')
  await p.click('#nav-users')
  await p.waitForSelector('#import-staff:enabled')
  step='billing'
  const [initial]=await Promise.all([response(commercial),p.click('#nav-billing')])
  let board=initial
  await p.waitForSelector('#school-billing #billing-plan')
  assert.equal(await p.inputValue('#billing-month'),board.currentMonth)
  async function save(action,amount,reason){
    await p.click('#billing-'+action)
    await p.fill('#billing-amount',String(amount))
    allowed={action,amount,month:board.month,version:board.version,reason}
    if(action==='plan'){
      await p.fill('#billing-guide','2')
      for(const field of ['guide','invoice','receipt','contract','inputPrice','outputPrice'])
        allowed[field]=Number(await p.inputValue('#billing-'+field))
      await p.click('#billing-save')
      await p.waitForSelector('#billing-edit [role="alert"]')
    }
    await p.fill('#billing-reason',reason)
    const [updated]=await Promise.all([response(commercial,'POST'),p.click('#billing-save')])
    assert.equal(allowed,null)
    assert.equal(updated.version,board.version+1)
    assert.equal(updated.base,action==='plan'?amount:board.base)
    assert.equal(updated.extra,board.extra+(action==='add'?amount:0))
    assert.equal(updated.guide,2)
    assert.equal(updated.history[0].reason,reason)
    board=updated
    await p.waitForSelector('#billing-edit',{state:'hidden'})
  }
  if(mode==='seed'){
    step='plan and simulated addition'
    await save('plan',10000,'本月校内试算')
    await p.click('#billing-orders')
    await save('add',2000,'教研活动模拟追加')
    await p.locator('#school-billing details summary').first().click()
    assert.match(await p.innerText('#school-billing'),/教研活动模拟追加/)
    fs.writeFileSync(marker,JSON.stringify({month:board.month,version:board.version,base:board.base,extra:board.extra}))
  }else if(mode==='verify'){
    const saved=JSON.parse(fs.readFileSync(marker,'utf8'))
    if(saved.month!==board.month){
      const [historical]=await Promise.all([response(commercial),p.fill('#billing-month',saved.month)])
      board=historical
      assert.equal(await p.locator('#billing-plan').count(),0)
    }
    for(const key of ['month','version','base','extra'])assert.equal(board[key],saved[key])
    assert.equal(board.guide,2)
  }
  if(board.enabled){
    step='reload and compare balances'
    await p.click('#billing-overview')
    const [latest]=await Promise.all([response(commercial),p.click('#billing-refresh')])
    assert.equal(latest.version,board.version)
    await p.waitForSelector('#billing-available')
    for(const key of ['available','settled','reserved','overage']){
      assert.equal((await p.innerText('#billing-'+key)).replaceAll(',',''),latest.totals[key])
    }
    await photo('billing','#school-billing')
    step='usage groups'
    for(const group of ['user','unit','event']){
      const [data]=await Promise.all([response(commercial+'/usage'),p.click(group==='user'?'#billing-usage':'#billing-group-'+group)])
      assert.equal(data.month,latest.month)
      assert.equal(data.group,group)
      await p.waitForSelector('#billing-report[aria-busy="false"]')
    }
    step='monthly CSV'
    await p.click('#billing-statement')
    const [download]=await Promise.all([p.waitForEvent('download'),p.click('#billing-export')])
    assert.equal(download.suggestedFilename(),'AI试算-月度对账-'+latest.month+'.csv')
    const text=fs.readFileSync(await download.path(),'utf8')
    assert.ok(text.startsWith('\ufeff"学校 AI 试算对账单（不产生应收）","'+latest.month+'"'))
    for(const [name,value] of [['试算版本',latest.version],['基础额度',latest.base],['追加额度',latest.extra]]){
      assert.ok(text.split('\r\n').includes('"'+name+'",'+value))
    }
    await download.delete()
  }
  step='delivery status'
  const [report]=await Promise.all([response('admin/delivery'),p.click('#nav-maintenance')])
  await p.waitForSelector('#maintenance-log')
  await p.waitForSelector('#runtime-health [role="status"]')
  await p.waitForSelector('#delivery-status button:enabled')
  assert.ok(report.expectedSchema>=46)
  assert.ok((await p.innerText('#delivery-status')).includes('目标 '+report.expectedSchema+' 项'))
  await photo('delivery','#delivery-status')
  step='overview refresh'
  const pool=await overview('#nav-console')
  if(pool.month===board.month)assert.equal(pool.version,board.version)
  await photo('overview','#admin-overview')
  step='narrow viewport'
  await p.setViewportSize({width:390,height:880})
  await photo('narrow','#admin-overview')
  await p.click('#admin-pool button')
  await p.waitForSelector('#billing-plan')
  await photo('billing-narrow','#school-billing')
  await p.click('[aria-label="打开导航"]')
  await p.click('#nav-maintenance')
  await p.waitForSelector('#maintenance-log')
  await p.waitForSelector('#delivery-status button:enabled')
  await photo('delivery-narrow','#delivery-status')
  await p.setViewportSize(desktop)
  await p.click('#logout')
  await p.waitForSelector('#login')
  assert.ok(!failure)
  console.log('PASS release console',mode,'role isolation, staff, simulated points, usage, monthly CSV and delivery desktop/mobile layout')
}
main().catch(e=>{
  console.error('FAIL',step,failure||e.name,e.stack?.match(/console-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
