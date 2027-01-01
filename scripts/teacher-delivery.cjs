// Release sandbox only. The restart pass checks that the original school settings survived.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {request,clientOrigin,resultsDir,localUsers,signOut,api}=require('./pilot-client.cjs')
const mode=process.argv[2]
assert.equal(process.env.CAMPUS_RELEASE_QA,'1')
assert.equal(api,'http://127.0.0.1:'+process.env.CAMPUS_PORT+'/api/v1/')
assert.ok(['run','verify','check'].includes(mode))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const marker=resultsDir+'teacher-delivery.json'
const keys=['food','meals','purchases','budgets']
const read=(role='root')=>request(role,'auth/modules')
const post=(value,status=200,role='root')=>request(role,'admin/modules',value,status)
const flags=value=>Object.fromEntries(keys.map(key=>[key,value[key]]))
const errors=[]
let step='release guard',browser

async function open(user,mobile=false) {
  const base=clientOrigin(mobile)
  assert.equal(base,'http://127.0.0.1:'+(mobile?15174:15173)+'/')
  const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:393,height:866}:{width:1480,height:1100}})
  p.setDefaultTimeout(10000)
  p.on('pageerror',()=>errors.push('page error'))
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  await p.route('**/*',route=>{
    const req=route.request(),target=new URL(req.url())
    if(!req.url().startsWith(base)||!(['GET','HEAD'].includes(req.method())||req.method()==='POST'&&
      (target.pathname==='/api/v1/auth/login'||(user==='root'&&target.pathname==='/api/v1/admin/modules')))){
      errors.push('unexpected request')
      return route.abort()
    }
    return route.continue()
  })
  p.on('response',r=>{
    const url=new URL(r.url())
    if(url.pathname.startsWith('/api/v1/')&&r.status()!==200)errors.push(url.pathname+' '+r.status())
  })
  await p.goto(base)
  const password=localUsers().get(user)
  assert.ok(password)
  const modules=p.waitForResponse(r=>r.url()===base+'api/v1/auth/modules')
  const login=async()=>{
    if(mobile){
      await p.locator('input:visible').first().fill(user)
      await p.locator('input:visible').last().fill(password)
      await p.getByText('登录',{exact:true}).last().tap()
    }else{
      await p.fill('#username',user)
      await p.fill('#password',password)
      await p.click('#login')
    }
  }
  const [response]=await Promise.all([modules,login()])
  assert.equal(response.status(),200)
  assert.deepEqual(await response.json(),await read(user))
  await p.waitForSelector(mobile?'#desk-stat-todo':'#desk-count-todo')
  return p
}

async function photo(p,name){
  await p.waitForTimeout(310)
  assert.equal(await p.locator('input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:resultsDir+'teacher-'+name+'.png',animations:'disabled'})
}

async function teacher(config,mobile,label){
  step=(mobile?'mobile ':'web ')+label
  const p=await open('teacher',mobile)
  const prefix=mobile?'desk-':'service-'
  const common=[mobile?'submit':'claim','leaves','repairs','venues','announcements','meetings']
  const expected=[...common,...(config.food?['food']:[]),mobile?'applications':'mine']
  if(!config.food)expected.push(mobile?'schedule':'calendar')
  await p.waitForSelector('#'+prefix+expected.at(-1))
  assert.equal(await p.locator('#home-scan').count(),1)
  const shortcuts=await p.locator(mobile?'.shortcuts .tile':'.shortcuts .services button').evaluateAll(rows=>rows.map(row=>row.id))
  assert.deepEqual(shortcuts,expected.map(key=>prefix+key))
  assert.equal(await p.locator('#desk-agents,#desk-count-agents,#nav-modules,#nav-risk,#nav-agents,#nav-expense').count(),0)
  await photo(p,step.replace(' ','-'))
  if(mobile)await p.tap('#desk-apps')
  else await p.click('#desk-apps')
  await p.waitForSelector('#app-scan')
  for(const key of [...common,'scan','agents','drafts'])
    assert.equal(await p.locator('#app-'+key).count(),1,key)
  for(const key of ['food','purchases'])assert.equal(await p.locator('#app-'+key).count(),Number(config[key]),key)
  // Web joins the teacher's meal roster and food reports under one campus safety entry.
  // The phone retains a separate shortcut. Verify that the consolidated entry actually opens.
  assert.equal(await p.locator('#app-meals').count(),Number(mobile && config.meals),'meal shortcut')
  if(!mobile && config.food){
    await p.click('#app-food')
    await p.waitForSelector('#meal-tab-mine')
    await p.waitForSelector('#food-feedback')
    assert.equal(await p.locator('#meal-grant').count(),0)
    await p.click('#nav-home')
    await p.click('#desk-apps')
    await p.waitForSelector('#app-claim')
  }
  assert.equal(await p.locator('#app-budgets,#app-modules,#app-users,#app-pending').count(),0)
  await photo(p,step.replace(' ','-')+'-apps')
  // Both editions must reach the upload screen without an intermediate draft list.
  if(mobile)await p.tap('#app-submit')
  else await p.click('#app-claim')
  await p.waitForSelector(mobile?'#claim-step-1.active':'#draft-steps[data-step="1"]')
  const manual=p.locator(mobile?'#claim-next':'#scan-manual')
  await manual.filter({hasText:'直接手填'}).waitFor()
  if(mobile)await manual.tap()
  else await manual.click()
  await p.waitForSelector(mobile?'#claim-step-2.active':'#draft-steps[data-step="2"]')
  await p.locator(mobile?'#claim-next':'#draft-submit').filter({hasText:'填写报账金额'}).waitFor()
  await photo(p,step.replace(' ','-')+'-manual')
  await p.close()
}

async function publish(p,before,enabled){
  step=enabled?'publish extended':'publish core'
  const label=enabled?'extended':'core'
  await p.click('#choose-'+label)
  for(const key of keys)assert.equal(await p.getAttribute('#module-'+key,'aria-checked'),String(enabled))
  await p.click('#save-modules')
  const [response]=await Promise.all([
    p.waitForResponse(r=>r.url()===clientOrigin(false)+'api/v1/admin/modules'&&r.request().method()==='POST'),
    p.getByRole('button',{name:'确认发布',exact:true}).click(),
  ])
  assert.equal(response.status(),200)
  const after=await response.json()
  assert.deepEqual(after,{version:before.version+1,food:enabled,meals:enabled,purchases:enabled,budgets:enabled})
  await p.waitForSelector('#save-modules:disabled')
  await post(before,409)
  assert.deepEqual(await read('teacher'),after)
  assert.deepEqual(await post(after),after)
  await photo(p,'settings-'+label)
  return after
}

async function checkDelivery(config,label){
  step='check permissions '+label
  const baseline=await request('teacher','budgets/options')
  const board=await request('teacher','purchases')
  assert.equal(board.canApply,config.purchases)
  if(!config.food)assert.deepEqual(board.halls,[])
  // Existing records and published budget controls remain readable. Only new business is gated.
  for(const [key,user,route] of [['food','teacher','food'],['food','admin','food/publish'],['food','root','food/roles'],
      ['meals','admin','meals'],['purchases','teacher','purchases'],['budgets','finance','budgets']]){
    if(!config[key])assert.match((await request(user,route,{},403)).message,/尚未开通/)
  }
  await teacher(config,false,label)
  await teacher(config,true,label)
  console.log('PASS',label,'teacher shortcuts and catalog, school permissions, active budget checks')
  return baseline
}

async function main(){
  assert.equal((await request(null,'status')).mode,'local')
  await request(null,'auth/modules',null,401)
  const original=await read()
  assert.ok(Number.isSafeInteger(original.version)&&original.version>0)
  for(const key of keys)assert.equal(typeof original[key],'boolean')
  assert.deepEqual(await read('teacher'),original)
  if(mode==='verify')assert.deepEqual(original,JSON.parse(fs.readFileSync(marker,'utf8')))
  try{
    step='root settings'
    browser=await chromium.launch({channel:'msedge',headless:true})
    const p=await open('root')
    await p.click('#nav-modules')
    await p.waitForSelector('#choose-core')
    for(const key of keys)assert.equal(await p.getAttribute('#module-'+key,'aria-checked'),String(original[key]))
    if(mode==='run'){
      step='role and dependency checks'
      for(const user of ['teacher','admin','finance'])await post(original,403,user)
      await post({...original,meals:true,food:false},400)
      await post({...original,purchases:true,budgets:false},400)
      await post({...original,unknown:true},400)
      assert.deepEqual(await read(),original)
      await p.click('#choose-core')
      for(const [child,parent] of [['meals','food'],['purchases','budgets']]){
        await p.click('#module-'+child)
        assert.equal(await p.getAttribute('#module-'+parent,'aria-checked'),'true')
        await p.click('#module-'+parent)
        assert.equal(await p.getAttribute('#module-'+child,'aria-checked'),'false')
      }
      const first=keys.every(key=>!original[key])
      let current=original
      const budget=await request('teacher','budgets/options')
      for(const enabled of [first,!first]){
        current=await publish(p,current,enabled)
        assert.deepEqual(await checkDelivery(current,enabled?'extended':'core'),budget)
        if(!enabled) {
          await p.click('#module-handover')
          await p.waitForSelector('#duty-history')
          assert.equal(await p.locator('#meal-grant').count(),0)
          await p.click('#meal-tab-shifts')
          await p.waitForSelector('#meal-refresh:not([disabled])')
          assert.equal(await p.locator('#meal-plan').count(),0)
          await p.click('#nav-modules')
          await p.waitForSelector('#choose-core')
        }
      }
      step='independent food roles'
      const standalone=await post({...current,food:true,meals:false})
      assert.equal(standalone.food,true)
      assert.equal(standalone.meals,false)
      await p.reload()
      await p.click('#nav-meals')
      await p.waitForSelector('#meal-grant')
      await p.click('#meal-tab-shifts')
      await p.waitForSelector('#meal-refresh:not([disabled])')
      assert.equal(await p.locator('#meal-plan').count(),0)
      console.log('PASS disabled extensions preserve staffing handover and standalone food roles')
    }else await checkDelivery(original,'restored')
    assert.deepEqual(errors,[])
  }finally{
    try{
      if(mode==='run'){
        const previousStep=step
        step='restore school configuration'
        const current=await read()
        if(keys.some(key=>original[key]!==current[key]))await post({...original,version:current.version})
        const restored=await read()
        assert.deepEqual(flags(restored),flags(original))
        fs.writeFileSync(marker,JSON.stringify(restored))
        console.log('PASS school configuration restored, version',restored.version)
        step=previousStep
      }
    }finally{await browser?.close()}
  }
}

// Playwright diagnostic messages may include login fields. Print only the stage and source location.
main().catch(error=>{
  console.error('FAIL',step,error.name,error.stack?.match(/teacher-delivery\.cjs:\d+:\d+/)?.[0]||'',errors)
  process.exitCode=1
}).finally(async()=>{await signOut()})
