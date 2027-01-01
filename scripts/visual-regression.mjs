// Offline visual tests on production builds. No local server, credentials or live API.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const local = path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(local) ? local : 'playwright')
const mode = process.argv[2] ?? '--compare'
assert.ok(['--compare', '--update', '--capture'].includes(mode) && process.argv.length <= 3)
const reference = 'qa/visual/expected'
const output = '.local/verification/visual'
const builds = { web:'apps/web/dist', company:'apps/web/company/dist', h5:'apps/miniapp/dist/build/h5' }
const captures = new Map()
const problems = []
const unexpected = new Set()
const today = '2026-12-16'
const user = { id:16, username:'preview', name:'唐若宁', roles:['teacher'], unitName:'教学部', unitId:1, enabled:true }
const modules = { version:1, food:true, meals:true, purchases:true, budgets:true }
const meal = { id:5, hall:'第一食堂', hallId:1, date:today, meal:'lunch', state:'scheduled', mine:true,
  person:user.name, post:'teacher', todo:true, canSubmit:true, reminders:0, version:1 }
const work = { today, todayCount:0, tasks:[], pending:[], mine:[], meals:[meal] }
const responses = {
  status:{status:'ok', service:'campus-office', mode:'school', rulesReady:true},
  'auth/me':user, 'auth/modules':modules, 'auth/wechat/config':{ enabled:false },
  'notifications/unread':{ unread:0 }, 'workbench/preferences':{revision:0,keys:[]}, workbench:work, schedules:[],
}
const origin = 'http://127.0.0.1:5173'
const browser = await chromium.launch(process.platform==='win32'?{channel:'msedge',headless:true}:{headless:true})
const engine = browser.version()
mkdirSync(output,{recursive:true})

async function pageFor(kind, width, height, {signedIn=false,reduced=true,intercept}={}) {
  const mobile = kind==='h5'
  const page = await browser.newPage({serviceWorkers:'block',locale:'zh-CN',timezoneId:'Asia/Shanghai',
    reducedMotion:reduced?'reduce':'no-preference',isMobile:mobile,hasTouch:mobile,
    viewport:{width,height},deviceScaleFactor:1})
  page.setDefaultTimeout(6000)
  page.on('pageerror', e=>problems.push(kind+' '+e.message))
  await page.clock.setFixedTime(new Date(today+'T03:35:00Z'))
  if(signedIn) await page.addInitScript(()=>sessionStorage.setItem('campus-office.v1.session','offline-visual'))
  const root = path.resolve(builds[kind])
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url())
    if(kind==='company' && url.origin===origin && url.pathname==='/ops/view' && req.method()==='GET')
      return route.fulfill({status:401,json:{message:'请登录'}})
    const endpoint=url.pathname.split('/api/v1/')[1]
    if(url.hostname==='127.0.0.1' && endpoint==='workbench/preferences' && intercept && await intercept(endpoint,route)) return
    if(url.hostname==='127.0.0.1' && endpoint && req.method()==='GET'){
      if(intercept && await intercept(endpoint,route)) return
      if(Object.hasOwn(responses,endpoint))return route.fulfill({json:responses[endpoint]})
    } else if(url.origin===origin && req.method()==='GET'){
      const relative=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1))
      const file=path.resolve(root,relative)
      if(file.startsWith(root+path.sep)&&existsSync(file))return route.fulfill({path:file})
    }
    unexpected.add(kind+' '+req.method()+' '+url.pathname)
    return route.abort()
  })
  await page.goto(origin+'/'+(mobile?'#/pages/login/index':''))
  return page
}

// Audit visible solid text surfaces. Images, gradients, offscreen cells and disabled controls need separate inspection.
const checks=[]
async function audit(page,name){
  const result=await page.evaluate(()=>{
    const rgb=value=>(value.match(/[.\d]+/g)||[]).map(Number)
    const luminance=([r,g,b])=>[r,g,b].reduce((v,c,i)=>{
      const n=c/255
      return v+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
    },0)
    const failures=new Set()
    let texts=0,buttons=0
    for(const el of document.querySelectorAll('body *')){
      if(el.closest('[disabled],[aria-disabled=true],[inert],[aria-hidden=true],svg,script,style')) continue
      const rect=el.getBoundingClientRect()
      if(!rect.width||!rect.height||rect.top>=innerHeight||rect.left>=innerWidth||rect.right<0||rect.bottom<0)continue
      const style=getComputedStyle(el)
      if(style.visibility!=='visible'||!el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)))continue
      if(el.matches('button,[role=button]')){
        buttons++
        if(!(el.innerText.trim()||el.title||el.getAttribute('aria-label')||el.getAttribute('aria-labelledby')||el.querySelector('img[alt]')))
          failures.add('button '+el.id+' '+el.className)
      }
      if(!Array.from(el.childNodes).some(n=>n.nodeType===3 && n.textContent.trim()))continue
      let bg=[255,255,255], skip=false
      for(let parent=el;parent;parent=parent.parentElement){
        const css=getComputedStyle(parent), fill=rgb(css.backgroundColor)
        if(css.opacity!=='1'||css.backgroundImage!=='none'||(fill.length===4&&fill[3]>0)){skip=true;break}
        if(fill.length===3){bg=fill;break}
      }
      const fg=rgb(style.color)
      if(skip||fg.length!==3)continue
      const a=luminance(fg),b=luminance(bg)
      const contrast=(Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      const large=parseFloat(style.fontSize)>=(Number(style.fontWeight)>=700?18.67:24)
      texts++
      if(contrast<(large?3:4.5)) failures.add([el.localName,el.className,style.color,bg,contrast.toFixed(2)].join(' '))
    }
    return {texts,buttons,failures:[...failures]}
  })
  checks.push({name,...result})
}
async function shot(page,name){
  await page.mouse.move(1,1)
  await page.evaluate(async()=>{
    await document.fonts.ready
    await Promise.all([...document.images].filter(i=>i.src&&i.getBoundingClientRect().width).map(i=>i.decode()))
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
  })
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
  assert.ok(overflow<=1,name+' overflows '+overflow+'px')
  await audit(page,name)
  const image=await page.screenshot({animations:'disabled',caret:'hide'})
  writeFileSync(path.join(output,name+'.png'),image)
  captures.set(name,image)
}

async function exercise(){
  const login=await pageFor('web',1280,800)
  await login.locator('#username').fill('preview')
  const entry=await login.evaluate(()=>[...document.querySelectorAll('script[type=module][src],link[rel=modulepreload],link[rel=stylesheet]')].map(node=>new URL(node.href||node.src).pathname))
  const bytes=entry.filter(path=>path.startsWith('/assets/')).reduce((total,file)=>total+readFileSync(path.join(builds.web,file)).length,0)
  assert.ok(bytes>0 && bytes<400000,'Initial JS + CSS exceeded 400 KB: '+bytes)
  assert.equal(await login.evaluate(()=>performance.getEntriesByType('resource').some(item=>/\/(Workspace|Claims|BudgetsView)-/.test(item.name))),false)
  console.log('Login entry assets:',bytes,'bytes')
  await login.keyboard.press('Tab')
  await login.locator('#password').focus()
  await shot(login,'school-login')
  assert.equal(await login.locator('.el-input__wrapper:focus-within').evaluate(el=>getComputedStyle(el).outlineStyle),'solid')
  await login.close()

  const company=await pageFor('company',1280,800)
  await company.locator('#login').waitFor()
  await company.locator('input[name=username]').first().focus()
  await shot(company,'company-login')
  await company.close()

  const mobile=await pageFor('h5',390,844)
  await mobile.locator('.field input').first().focus()
  await mobile.waitForTimeout(400)
  await shot(mobile,'mobile-login')
  let finishLogin, attempts=0
  const response = new Promise(resolve=>{finishLogin=resolve})
  await mobile.route(origin+'/api/v1/auth/login',async route=>{
    attempts++
    await response
    await route.fulfill({status:401,json:{message:'账号或密码错误'}})
  })
  const fields=mobile.locator('.field input')
  const submit=mobile.locator('.primary[role=button]').first()
  await fields.first().fill('preview')
  await fields.nth(1).fill('offline-test')
  const brand=await submit.evaluate(el=>getComputedStyle(el).backgroundColor)
  await submit.press('Enter')
  await mobile.waitForSelector('.primary[aria-busy=true] .busy-ring')
  await submit.dispatchEvent('keydown',{key:'Enter',code:'Enter'})
  await submit.dispatchEvent('click')
  assert.equal(await submit.evaluate(el=>getComputedStyle(el).backgroundColor),brand)
  assert.equal(await submit.evaluate(el=>getComputedStyle(el).opacity),'1')
  await shot(mobile,'mobile-busy')
  finishLogin()
  await mobile.waitForSelector('.error')
  assert.equal(attempts,1)
  assert.equal(await submit.getAttribute('aria-busy'),'false')
  for(const width of [320,393,768,1024,1440]){
    await mobile.setViewportSize({width,height:844})
    assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'H5 overflow: '+width)
  }
  await mobile.close()

  const p=await pageFor('web',1440,940,{signedIn:true})
  await p.waitForSelector('#desk-count-todo')
  await p.waitForSelector('#calendar-add')
  await p.waitForSelector('#nav-food')
  await p.waitForTimeout(170)
  await shot(p,'workbench')
  assert.equal(await p.locator('#nav-food').getAttribute('title'),'校园食安')
  await p.focus('#desk-apps')
  await p.click('#desk-apps')
  await p.waitForSelector('#desk-query:focus')
  assert.equal(await p.locator('#desk-query').evaluate(el=>getComputedStyle(el.parentElement).outlineStyle),'solid')
  await shot(p,'applications')
  await p.keyboard.press('Escape')
  await p.locator('#desk-query').waitFor({state:'hidden'})
  await p.waitForSelector('#desk-apps:focus')
  await p.click('#calendar-add')
  await p.fill('#schedule-title','教研组备课 · 教材与实验材料核对')
  await p.focus('#schedule-place')
  await p.waitForTimeout(360)
  await shot(p,'schedule')
  await p.locator('.el-drawer__close-btn:visible').focus()
  await p.keyboard.press('/')
  assert.equal(await p.locator('#desk-query').count(),0)
  await p.click('.el-drawer__close-btn:visible')
  await p.waitForSelector('.el-message-box')
  await p.waitForTimeout(360)
  assert.equal(await p.locator('.el-message-box .el-button--primary:focus').count(),0)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(65)
  assert.ok(await p.locator('.el-message-box').isVisible())
  await shot(p,'confirm')
  await p.locator('.el-message-box').getByText('继续编辑').click()
  await p.locator('.el-message-box').waitFor({state:'hidden'})
  assert.match(await p.inputValue('#schedule-title'),/教研组/)
  await p.close()
}


// Deferred reads are controlled by this test, not by a fixed network delay.
async function loadingAndFocus(){
  let release, count=0
  const p=await pageFor('web',1366,820,{signedIn:true,reduced:false,intercept:async (endpoint,route)=>{
    if(endpoint!=='workbench')return false
    count++
    const result=await new Promise(resolve=>{release=resolve})
    await route.fulfill(result)
    return true
  }})
  await p.waitForSelector('.feed[aria-busy=true] .desk-loading')
  await p.waitForSelector('#calendar-add')
  assert.equal(await p.locator('#desk-count-todo').count(),0)
  await shot(p,'loading')
  release({json:work})
  await p.waitForSelector('.feed[aria-busy=false] .desk-row')
  await p.click('#desk-refresh')
  await p.waitForSelector('.feed[aria-busy=true] .desk-row')
  assert.ok(await p.isDisabled('#desk-refresh'))
  assert.equal(count,2)
  release({status:503,json:{message:'当前服务繁忙，请稍后重试。'}})
  await p.waitForSelector('.feed [role=alert]')
  assert.equal(await p.locator('.feed .desk-loading').count(),0)
  await shot(p,'unavailable')
  await p.click('.feed [role=alert] button')
  await p.waitForSelector('.feed .desk-loading')
  release({json:work})
  await p.waitForSelector('.feed[aria-busy=false] .desk-row')
  await p.locator('#desk-refresh').dispatchEvent('keydown',{key:'/',isComposing:true})
  await p.locator('#desk-refresh').dispatchEvent('keydown',{key:'/',repeat:true})
  assert.equal(await p.locator('#desk-query').count(),0)
  const action=p.locator('#calendar-add')
  await action.hover()
  await p.mouse.down()
  await p.waitForTimeout(160)
  assert.ok(Number(await action.evaluate(el=>getComputedStyle(el).scale))<1)
  await p.mouse.up()
  await p.waitForSelector('#schedule-title')
  await p.waitForTimeout(270)
  await p.focus('#schedule-title')
  await p.keyboard.press('/')
  assert.equal(await p.inputValue('#schedule-title'),'/')
  await p.fill('#schedule-title','')
  await p.keyboard.press('Escape')
  await p.locator('#schedule-title').waitFor({state:'hidden'})
  await p.setViewportSize({width:390,height:844})
  await p.click('button[aria-controls=business-nav]')
  await p.waitForSelector('#business-nav .mobile-only:focus')
  assert.equal(await p.locator('.workspace').evaluate(el=>el.inert),true)
  await shot(p,'compact-nav')
  await p.keyboard.press('Escape')
  await p.waitForSelector('button[aria-controls=business-nav]:focus')
  for(const width of [320,375,390,600,768,940,941,1024,1280,1440,1920]){
    await p.setViewportSize({width,height:840})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow: '+width)
  }
  await p.emulateMedia({reducedMotion:'reduce'})
  await action.hover()
  await p.mouse.down()
  assert.equal(await action.evaluate(el=>getComputedStyle(el).scale),'none')
  await p.mouse.up()
  await p.waitForSelector('#schedule-title')
  assert.equal(await p.locator('.el-drawer:visible').evaluate(el=>getComputedStyle(el).transitionDuration),'0s')
  await p.close()
}


// Same products and role checks, using a synthetic teacher with department approval duties.
async function formGuides(){
  for(const [page,kind,label,target] of [['repairs','repair','地点','place'],['leaves','leave','事由','reason']]){
    const p=await pageFor('web',1366,900,{signedIn:true,intercept:async (path,route)=>{
      if(path!==page)return false
      await route.fulfill({json:[]})
      return true
    }})
    if(kind==='leave') await p.route(origin+'/api/v1/leaves/check',async route=>{
      assert.equal(route.request().method(),'POST')
      const {start,end}=route.request().postDataJSON()
      const minutes=(Date.parse(end)-Date.parse(start))/60000
      await route.fulfill({json:{minutes,conflicts:[],schedules:[],estimate:{
        workMinutes:Math.min(480,minutes),workDays:1,skippedDays:0,proofRequired:false,stages:[1],balances:[],issue:'',policyVersion:1
      }}})
    })
    await p.click('#nav-'+page)
    await p.click('#'+kind+'-create')
    const guide=p.locator('#'+kind+'-form .field-guide')
    if(kind==='leave') await p.waitForSelector('#leave-review')
    await guide.getByRole('button',{name:'填写'+label}).click()
    const field='#'+kind+'-'+target
    await p.waitForSelector(field+':focus')
    await p.waitForTimeout(350)
    await shot(p,kind+'-guide')
    await p.fill(field,'校内合成样本')
    assert.equal(await guide.getByRole('button',{name:'填写'+label}).count(),0)
    await p.setViewportSize({width:360,height:780})
    await p.waitForTimeout(250)
    assert.ok(await p.locator('.el-drawer__body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await p.close()
  }
}
async function frequentActions(){
  const claim={id:23,claimNo:'BX-20261216-012',title:'实验教学耗材采购',category:'procurement',
    submitterName:'林老师',unitName:'教学部',amountCents:268000,revision:1,stage:1,
    createdAt:'2026-12-15T06:30:00Z',canDecide:true,canResubmit:false,state:'in_review'}
  const inbox={...work,reviewDays:[{date:today,approved:2,rejected:1,elapsedSeconds:2700},
    ...[1,2,5,4,2,3,6,4,2,4].map((n,i)=>({date:today.slice(0,8)+String([1,2,3,4,7,8,9,10,11,14][i]).padStart(2,'0'),
      approved:n,rejected:i===3?1:0,elapsedSeconds:1200*n}))],announcements:[{id:4,no:'TZ-200',title:'期末教学工作安排通知',unitName:'校办',
    publisher:'周老师',due:'2026-12-15',unread:true,remindCount:1,overdue:true}],
    tasks:[{id:9,title:'备课材料核对',date:today,start:'09:00',end:'09:30',place:'教研室',state:'open',inTodo:true}],
    pending:[claim],todayCount:1}
  for(const [role,stage,label] of [['finance',2,'最早提交'],['school_leader',4,'最高单笔']]){
    const p=await pageFor('web',1440,940,{signedIn:true,intercept:async(endpoint,route)=>{
      if(role==='finance' && endpoint==='budgets'){
        const balance={limitCents:5000000,heldCents:168000,spentCents:520000,availableCents:4312000,status:'normal'}
        await route.fulfill({json:{year:2026,currentYear:2026,version:1,warningPercent:80,required:true,balance,
          units:[{unitId:1,unitName:'教学部',balance,projects:[{code:'TEACH',name:'教学教研',balance}]}],
          directory:[{unitId:1,unitName:'教学部'}],history:[],years:[2026]}})
        return true
      }
      if(role==='finance' && endpoint==='budgets/ledger'){
        const monthly=[{month:'2026-10',hold:320000,release:0,spend:320000,entries:2},
          {month:'2026-11',hold:260000,release:60000,spend:200000,entries:3},
          {month:'2026-12',hold:168000,release:0,spend:0,entries:1}]
        const rows=monthly.flatMap(m=>['hold','release','spend'].filter(k=>m[k]).map(kind=>({kind,month:m.month,amountCents:m[kind]})))
          .reverse().map((entry,i)=>({...entry,id:i+1,year:2026,unitId:1,unitName:'教学部',
            projectCode:'TEACH',projectName:'教学教研',claimNo:'BX-2026-'+(121-i),revision:1,
            actor:'演示人员',createdAt:entry.month+'-04T04:00:00Z',availableAfterCents:4312000,warning:false}))
        await route.fulfill({json:{page:1,total:rows.length,size:15,rows,monthly}})
        return true
      }
      if(!['workbench','auth/me'].includes(endpoint))return false
      const json=endpoint==='auth/me'?{...user,roles:[role]}:{...inbox,pending:[
        {...claim,stage},{...claim,stage,id:24,unitName:'教务处',claimNo:'BX-20261216-013',amountCents:598000,title:'科学实践活动器材',createdAt:'2026-12-16T02:00:00Z'}]}
      await route.fulfill({json})
      return true
    }})
    await p.waitForSelector('#review-overview .priorities button')
    const task=await p.innerText('#review-overview .priorities')
    assert.ok(task.includes(label) && task.includes(stage===2?claim.title:'科学实践活动器材'))
    await p.waitForSelector('#calendar-add')
    await p.waitForTimeout(200)
    await shot(p,role+'-overview')
    if(role==='finance'){
      await p.click('#nav-budgets')
      await p.click('#budget-ledger')
      await p.waitForSelector('#ledger-table')
      await p.getByRole('button',{name:'支出（元）',exact:true}).click()
      await p.locator('.activity .plot button').nth(1).focus()
      assert.match(await p.innerText('.activity p'),/2026-11.*2,000/)
      await shot(p,'budget-month')
    }
    await p.close()
  }
  let signed={...user,roles:['teacher','department_head']}
  let list=inbox
  const sample={
    'auth/me':()=>signed,workbench:()=>list,
    'claims/archive/page':()=>({items:[],page:1,size:100,total:0,totalCents:'0',snapshot:0}),
    food:()=>({rows:[]}),meals:()=>({shifts:[]}),purchases:()=>({rows:[]}),travels:()=>({rows:[]}),schedules:()=>list.tasks
  }
  const preferences=new Map()
  let rejectSync=false
  const empty=['claims','schedules','repairs','leaves','bookings','announcements/inbox','meetings/mine','meetings/tasks']
  const p=await pageFor('web',1440,940,{signedIn:true,intercept:async (endpoint,route)=>{
    if(endpoint==='workbench/preferences'){
      const saved=preferences.get(signed.id)??{revision:0,keys:[]}
      if(route.request().method()==='POST'){
        const data=route.request().postDataJSON()
        if(rejectSync || data.revision!==saved.revision){
          rejectSync=false
          await route.fulfill({status:409,json:{message:'其他设备已修改，请刷新'}})
          return true
        }
        preferences.set(signed.id,{revision:saved.revision+1,keys:data.keys})
      }
      await route.fulfill({json:preferences.get(signed.id)??saved})
      return true
    }
    if(!Object.hasOwn(sample,endpoint) && !empty.includes(endpoint)) return false
    await route.fulfill({json:sample[endpoint]?.()??[]})
    return true
  }})
  await p.waitForSelector('[data-quick-claim="23"]')
  await p.waitForSelector('#calendar-add')
  await p.waitForTimeout(150)
  assert.deepEqual(await p.locator('.feed [data-row]').evaluateAll(els=>els.map(el=>el.dataset.row)),
    ['announcement-4','task-9','meal-5','claim-23'])
  await shot(p,'desk-priorities')
  await p.click('#review-overview summary')
  await p.click('#review-overview header button:nth-child(2)')
  await p.waitForSelector('#review-overview .plot')
  assert.match(await p.innerText('#review-overview .activity p'),/已办 3/)
  await shot(p,'review-month')
  await p.click('#review-overview summary')
  await p.click('[data-priority="今日"]')
  assert.equal(await p.locator('.feed [data-row]').count(),2)
  await p.click('[data-priority="待审批"]')
  assert.equal(await p.locator('.feed [data-row]').count(),1)
  await p.click('#desk-clear-priority')
  await p.click('[data-priority="今日"]')
  await p.click('#desk-all')
  await p.waitForSelector('#desk-filter')
  await p.waitForSelector('[data-priority="今日"][aria-pressed="true"]')
  // Check the filter strip itself: a clipped last category does not overflow the document.
  const filters=p.locator('.tools .switch')
  for(const width of [1512,1024]){
    await p.setViewportSize({width,height:940})
    assert.ok(await filters.evaluate(el=>el.scrollWidth<=el.clientWidth+1), 'Hidden task filters at '+width+'px')
  }
  await p.setViewportSize({width:390,height:844})
  await p.click('[data-filter="task"]')
  await p.waitForSelector('[data-filter="task"][aria-pressed="true"]')
  await p.waitForSelector('[data-row="task-9"]')
  assert.ok(await filters.evaluate(el=>{
    const strip=el.getBoundingClientRect()
    const selected=el.querySelector('[aria-pressed="true"]').getBoundingClientRect()
    return selected.left>=strip.left-1 && selected.right<=strip.right+1 && document.documentElement.scrollWidth<=innerWidth
  }), 'The selected task filter must be reachable on a narrow screen')
  await p.setViewportSize({width:1440,height:940})
  await p.click('#nav-home')
  await p.waitForSelector('#desk-order')
  await p.click('#desk-order')
  await p.waitForSelector('.priorities p')
  await p.click('#desk-order')

  const keys=()=>p.locator('.services button').evaluateAll(nodes=>nodes.map(el=>el.id.slice(8)))
  const initial=await keys()
  await p.click('#desk-customize')
  await p.waitForSelector('#favorite-search')
  assert.ok(await p.isDisabled('#favorite-scan'))
  const handles=p.locator('[data-pin] .grip')
  const order=()=>p.locator('[data-pin]').evaluateAll(nodes=>nodes.map(n=>n.dataset.pin))
  const original=await order()
  await handles.nth(0).dragTo(handles.nth(1))
  assert.deepEqual(await order(),[original[1],original[0],...original.slice(2)])
  await handles.nth(0).dragTo(handles.nth(1))
  assert.deepEqual(await order(),original)
  await p.click('#favorite-remove-claim')
  await p.click('#favorite-scan')
  await p.click('#favorite-up-scan')
  await p.waitForTimeout(160)
  await shot(p,'desk-favorites')
  await p.click('#favorite-save')
  await p.locator('#favorite-search').waitFor({state:'hidden'})
  const chosen=await keys()
  assert.equal(chosen.length,8)
  assert.equal(chosen.at(-2),'scan')
  assert.ok(!chosen.includes('claim'))
  assert.deepEqual(preferences.get(signed.id).keys,chosen)
  await p.evaluate(()=>localStorage.clear())
  await p.reload()
  await p.waitForSelector('#service-scan')
  assert.deepEqual(await keys(),chosen)
  // A second login in the very same browser must not inherit the first person's order.
  signed={...signed,id:94}
  await p.reload()
  await p.waitForSelector('#service-claim')
  assert.deepEqual(await keys(),initial)
  signed={...signed,id:user.id}
  await p.reload()
  await p.waitForSelector('#service-scan')
  assert.deepEqual(await keys(),chosen)
  await p.click('#desk-customize')
  await p.click('#favorite-defaults')
  rejectSync=true
  await p.click('#favorite-save')
  await p.waitForSelector('.favorite-editor [role=alert],.el-drawer__footer [role=alert]')
  await p.click('#favorite-cancel')
  await p.locator('#favorite-search').waitFor({state:'hidden'})
  assert.deepEqual(await keys(),chosen)
  await p.reload()
  await p.waitForSelector('#service-scan')
  await p.keyboard.press('Control+k')
  const field=p.locator('#desk-query')
  await p.waitForSelector('#desk-query:focus')
  await p.waitForSelector('#found-meal-5')
  await p.keyboard.press('ArrowDown')
  assert.equal(await field.getAttribute('aria-activedescendant'),'app-'+chosen[0])
  await p.keyboard.press('ArrowUp')
  assert.equal(await field.getAttribute('aria-activedescendant'),'found-meal-5')
  await shot(p,'desk-palette')
  await field.fill('林老师 实验')
  await p.waitForSelector('#desk-results[data-phase=ready]')
  await p.waitForSelector('#found-claim-23')
  assert.equal(await field.getAttribute('aria-activedescendant'),'found-claim-23')
  await p.waitForTimeout(350)
  await shot(p,'desk-find-record')
  await field.fill('待办中心')
  await p.waitForSelector('#app-todo[aria-selected=true]')
  await field.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  assert.ok(await field.isVisible())
  await p.keyboard.press('Enter')
  await p.waitForSelector('#desk-filter')
  await field.waitFor({state:'hidden'})
  await p.focus('#desk-filter')
  await p.keyboard.press('/')
  assert.equal(await p.inputValue('#desk-filter'),'/')
  await p.click('#nav-home')
  await p.waitForSelector('#desk-customize')
  await p.keyboard.press('Meta+k')
  await p.waitForSelector('#desk-query:focus')
  await p.keyboard.press('Escape')
  await field.waitFor({state:'hidden'})
  await p.click('#desk-customize')
  await p.click('#favorite-defaults')
  await p.click('#favorite-save')
  await p.locator('#favorite-search').waitFor({state:'hidden'})
  assert.deepEqual(await keys(),initial)
  for(const width of [320,390,720,841,941,1180,1280,1440]){
    await p.setViewportSize({width,height:844})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'review width '+width)
    if(width===390){
      await shot(p,'desk-narrow')
      await p.keyboard.press('/')
      await p.waitForSelector('#desk-query:focus')
      await shot(p,'desk-narrow-search')
      await p.keyboard.press('Escape')
      await field.waitFor({state:'hidden'})
    }
  }
  const count=p.locator('#desk-count-todo b')
  list=work
  await p.click('#desk-refresh')
  await p.waitForSelector('#desk-count-todo [data-change=down]')
  assert.equal(await count.textContent(),'1')
  assert.equal(await count.locator('span').evaluate(el=>getComputedStyle(el).animationName),'none')
  await p.emulateMedia({reducedMotion:'no-preference'})
  list=inbox
  await p.click('#desk-refresh')
  await p.waitForSelector('#desk-count-todo [data-change=up]')
  assert.equal(await count.textContent(),'4')
  assert.match(await count.locator('span').evaluate(el=>getComputedStyle(el).animationName),/desk-tick/)
  await p.close()
}

// Compare decoded pixels, independent of PNG compression. Ignore tiny per-channel
// rounding differences. Keep the reference read-only unless --update is explicit.
async function compare(){
  const decoder=await browser.newPage()
  const failures=[]
  for (const [name,actual] of captures) {
    const file=path.join(reference,name+'.png')
    if(!existsSync(file)){
      failures.push(name+' missing baseline')
      continue
    }
    const expected=readFileSync(file)
    const ratio=expected.equals(actual) ? 0 : await decoder.evaluate(async images=>{
      const [a,b]=await Promise.all(images.map(async data=>{
        const image=new Image()
        image.src='data:image/png;base64,'+data
        await image.decode()
        const canvas=document.createElement('canvas')
        canvas.width=image.width
        canvas.height=image.height
        const ctx=canvas.getContext('2d')
        ctx.drawImage(image,0,0)
        return ctx.getImageData(0,0,canvas.width,canvas.height)
      }))
      if(a.width!==b.width || a.height!==b.height) return 1
      let changed=0
      for(let i=0;i<a.data.length;i+=4){
        for(let channel=i;channel<i+4;channel++){
          if(Math.abs(a.data[channel]-b.data[channel])>16){ changed++; break }
        }
      }
      return changed / (a.width*a.height)
    },[expected.toString('base64'),actual.toString('base64')])
    console.log(name,(100*ratio).toFixed(4)+'% changed')
    if(ratio>0.0003)failures.push(name)
  }
  assert.deepEqual(failures,[],'Review differences in '+output+' for '+failures.join(', '))
}
try {
  await exercise()
  await loadingAndFocus()
  await formGuides()
  await frequentActions()
  writeFileSync(path.join(output,'accessibility.json'),JSON.stringify(checks,null,2))
  const violations=[...new Set(checks.flatMap(item=>item.failures))]
  console.log('Contrast and accessible names:',checks.reduce((n,c)=>n+c.texts,0),'texts,',checks.reduce((n,c)=>n+c.buttons,0),'buttons')
  if(violations.length) console.log(violations)
  if(mode!=='--capture') assert.deepEqual(violations,[])
  assert.deepEqual(problems,[],'Page exceptions: '+problems.join(', '))
  assert.deepEqual([...unexpected],[],'Unexpected requests: '+[...unexpected].join(', '))
  if(mode==='--update'){
    mkdirSync(reference,{recursive:true})
    for(const [name,image] of captures) writeFileSync(path.join(reference,name+'.png'),image)
  } else if(mode==='--compare') await compare()
  console.log('PASS',mode,captures.size,'screens, keyboard, loading, motion, viewport, offline requests',process.platform,engine)
} finally {
  await browser.close()
}
