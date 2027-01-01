// Built clients only. All API calls use the same isolated 18080 service as meal-check.mjs.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/meals'
const reply='餐具架防尘罩已更换并复查，谢谢您的陪餐反馈。'

export async function verifyUi({origin,call,people,sessions,today,visitor,agent,workers,todo,role,blocked,img,sample:apiSample,
  ledger,nextMonth,published,leaders}){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const url=new URL(origin).origin,errors=[]
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let stage='launch',active
  mkdirSync(out,{recursive:true})
  async function open(user,page="meals",mobile=false){
    const dist=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
    const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
      viewport:mobile?{width:393,height:895}:{width:1510,height:1020},deviceScaleFactor:mobile?1.5:1})
    active=p
    const token=sessions[user],identity=await call(user,'auth/me')
    assert.equal(people[user],identity.id)
    p.setDefaultTimeout(13000)
    p.on('pageerror',()=>errors.push('script error '+user))
    p.on('response',r=>{if(r.url().startsWith(origin)&&r.status()>=400)errors.push(r.status()+' '+new URL(r.url()).pathname)})
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const req=route.request(),target=new URL(req.url())
      if(target.origin!==url||target.password||target.username)return route.abort()
      if(req.url().startsWith(origin)){
        const endpoint=target.pathname.slice('/api/v1/'.length)
        if(mobile&&endpoint==='auth/login')return route.fulfill({json:{token,user:identity}})
        if(req.method()!=='GET'&&!(req.method()==='POST'&&/^(?:attachments|food(?:\/roles|\/\d+\/actions)|meals(?:\/rotation|\/requirements\/\d+\/notify|\/\d+\/(?:submit|remind|change))?|messages\/\d+\/read)$/.test(endpoint))){
          errors.push('unexpected write '+endpoint)
          return route.abort()
        }
        try{
          const response=await route.fetch({maxRedirects:0,timeout:12000})
          return await route.fulfill({response})
        }catch{return route.abort().catch(()=>{})}
      }
      const file=path.resolve(dist,target.pathname==='/'?'index.html':target.pathname.slice(1))
      return file.startsWith(dist+path.sep)&&existsSync(file)?route.fulfill({path:file}):route.abort()
    })
    if(!mobile)await p.addInitScript(value=>sessionStorage.setItem('campus-office.v1.session',value),token)
    await p.goto(url+'/')
    if(mobile){
      await p.locator('input:visible').first().fill(identity.username)
      await p.locator('input:visible').last().fill('local-session')
      await p.getByText('登录',{exact:true}).last().tap()
      if(page==='inbox'){
        await p.tap('#desk-apps')
        await p.tap('#app-messages')
        return p
      }
      if(page==='desk')return p
      await p.tap('#desk-food')
      await p.tap('#food-meals')
    }else if(user==='root'){
      await p.click('#nav-meals')
    }else{
      await p.click('#nav-food')
      await p.waitForSelector('#meal-tab-mine')
      if(page==='food'){
        await p.click('#meal-tab-issues')
        await p.waitForSelector('#food-board')
      }else if(page==='meals')await p.click('#meal-tab-manage')
    }
    return p
  }
  async function photo(p,name,selector){
    if(selector)await p.locator(selector).first().evaluate(elem=>elem.scrollIntoView({block:'center'}))
    await p.waitForTimeout(450)
    await p.locator('.el-message:visible,uni-toast:visible').first().waitFor({state:'hidden'})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
    assert.equal(await p.locator('input[type="password"]:visible').count(),0)
    await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  }
  async function post(p,endpoint,action){
    const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+endpoint),action()])
    assert.equal(response.status(),200,endpoint+' HTTP '+response.status())
    return response.json()
  }
  async function sample(name,text){
    // A clearly labelled synthetic test image. No personal photos or external resources.
    const p=await browser.newPage({viewport:{width:860,height:430}})
    await p.route('**/*',r=>r.abort())
    await p.setContent('<body style="margin:0;padding:74px;font:26px Microsoft YaHei;background:#eef8f1;color:#0f5947">'+
      '<b>第一食堂 · 自助取餐区</b><h1>'+text+'</h1><p>食安联调　/　合成测试图片</p>')
    const file={name:name+'.png',mimeType:'image/png',buffer:await p.screenshot()}
    await p.close()
    return file
  }
  async function row(p,r){
    await p.fill('#food-search',r.no)
    const item='[data-food-id="'+r.id+'"]'
    await p.waitForSelector(item)
    await p.click(item)
    await p.waitForSelector('#food-no')
    assert.ok((await p.innerText('#food-no')).includes(r.no))
  }
  async function save(p,r,state){
    const updated=await post(p,'food/'+r.id+'/actions',()=>p.click('#food-submit'))
    assert.equal(updated.state,state)
    assert.ok(updated.version>r.version)
    return updated
  }
  const visitorId=people[visitor],agentId=people[agent]
  const action=async(p,note)=>{
    await p.fill('#duty-reason',note)
    return post(p,'food/roles',()=>p.click('#duty-save'))
  }
  try{
    stage='Web authorization'
    const director=await open('root')
    await director.click('#meal-grant')
    await director.selectOption('#duty-hall','2')
    await director.selectOption('#duty-person',String(agentId))
    await director.selectOption('#duty-role','fix')
    const reason='第二食堂增设一名整改负责人，负责现场问题复查与处置。'
    await director.fill('#duty-reason',reason)
    await photo(director,'web-grant','#duty-reason')
    const granted=await action(director,reason)
    assert.ok(granted.duties.some(d=>d.hallId===2&&d.userId===agentId&&d.duty==='fix'))
    await director.waitForSelector('#duty-revoke-2-'+agentId)
    await director.click('#duty-revoke-2-'+agentId)
    await action(director,'试点任务结束，回收第二食堂整改授权。')
    assert.ok(!(await workers(2)).includes(agentId))

    stage='Web lunch schedule'
    await director.click('#meal-tab-shifts')
    await director.click('#meal-plan')
    await director.selectOption('#meal-hall','1')
    await director.fill('#meal-date',today)
    await director.selectOption('#meal-kind','lunch')
    await director.selectOption('#meal-person',String(visitorId))
    await photo(director,'web-plan','#meal-person')
    const lunch=await post(director,'meals',()=>director.click('#meal-save'))
    assert.equal(lunch.userId,visitorId)
    assert.equal(lunch.date,today)
    assert.equal(lunch.meal,'lunch')
    assert.equal(lunch.hallId,1)
    assert.ok(await todo(visitor,lunch.id))
    await director.close()
    console.log('PASS Web food manager authorization, revocation and lunch plan',lunch.id)

    stage='teacher first-level food entry and personal duty'
    const teacher=await open(visitor,'mine')
    await teacher.waitForSelector('#meal-write')
    const hero=await teacher.locator('#meal-today').boundingBox()
    assert.ok(hero&&hero.y<310,'the personal duty card should be visible below a single row of tabs')
    assert.equal(await teacher.innerText('.sidebar .office-nav > #nav-food .nav-count'),'1')
    assert.match(await teacher.innerText('#meal-today'),/午餐/)
    assert.equal(await teacher.locator('#meal-tab-manage').count(),0)
    assert.equal(await teacher.locator('#nav-meals').count(),0)
    await photo(teacher,'web-teacher')
    await teacher.click('#meal-write')
    await teacher.waitForSelector('.meal-body .facts')
    assert.ok((await teacher.innerText('.meal-body .facts')).includes('#'+lunch.id))
    await teacher.close()

    stage='Web supervisor'
    const principal=await open('principal')
    const entry='#meal-row-'+lunch.id
    await principal.fill('#meal-search',String(lunch.id))
    await principal.waitForSelector(entry)
    assert.ok(!(await principal.innerText(entry)).includes('唐若宁'))
    await principal.click(entry)
    await principal.click('#meal-remind')
    await photo(principal,'web-supervisor','#meal-save')
    const reminded=await post(principal,'meals/'+lunch.id+'/remind',()=>principal.click('#meal-save'))
    assert.ok(!reminded.person&&!reminded.userId&&!reminded.canRemind&&reminded.reminders>=1)
    await principal.close()

    stage='mobile schedule links from workbench and inbox'
    const mealRow='[data-meal-id="'+lunch.id+'"]'
    const home=await open(visitor,'desk',true)
    await home.waitForSelector('.desk-entry'+mealRow)
    await photo(home,'mobile-home')
    await home.tap('.desk-entry'+mealRow)
    await home.waitForSelector('#meal-summary'+mealRow)
    await home.close()
    const nudge=(await call(visitor,'messages')).items.find(m=>m.module==='meal'&&m.objectId===lunch.id&&m.openable)
    assert.ok(nudge)
    const messages=await open(visitor,'inbox',true)
    await messages.tap('#message-'+nudge.id)
    await messages.waitForSelector('#meal-summary'+mealRow)
    await messages.close()
    console.log('PASS mobile meal task opens from both the workbench and the inbox')
    stage='mobile shift, photos and abnormal report'
    const m=await open(visitor,'meals',true)
    await m.waitForSelector(mealRow)
    assert.equal(await m.locator('#meals-lead').count(),0)
    await photo(m,'mobile-list')
    await m.tap(mealRow)
    await m.waitForSelector('#meal-summary'+mealRow)
    await m.tap('#meal-normal')
    await m.tap('#meal-quick-0')
    await m.waitForFunction(()=>document.querySelector('#meal-note textarea')?.value.includes('餐具清洁'))
    await m.tap('#meal-abnormal')
    const description='午餐陪餐时发现自助取餐区的餐具架防尘罩破损，请安排检查更换。'
    await m.fill('#meal-note textarea',description)
    const site=await sample('meal-site','餐具架防尘罩破损')
    const [chooser]=await Promise.all([m.waitForEvent('filechooser'),m.tap('#attachment-image')])
    const attachment=await post(m,'attachments',()=>chooser.setFiles(site))
    await m.waitForSelector('#remove-'+attachment.id)
    await photo(m,'mobile-record','#meal-note')
    const recorded=await post(m,'meals/'+lunch.id+'/submit',async()=>{
      await m.tap('#meal-submit')
      await m.tap('.uni-modal__btn_primary')
    })
    assert.equal(recorded.state,'abnormal')
    assert.equal(recorded.note,description)
    assert.equal(recorded.files[0].id,attachment.id)
    assert.equal(recorded.caseState,'triage')
    assert.ok(recorded.caseId&&recorded.caseNo)
    assert.ok(!await todo(visitor,lunch.id))
    await m.waitForSelector('#meal-case')
    await photo(m,'mobile-linked')
    const ticket=await call('admin','food/'+recorded.caseId)
    assert.equal(ticket.no,recorded.caseNo)
    assert.ok(ticket.events.some(e=>e.files.length>0))
    assert.ok(ticket.description.includes('餐具架'))
    assert.ok((await call('admin','workbench')).food.some(r=>r.id===ticket.id&&r.todo))
    const redacted=await call('principal','meals/'+lunch.id)
    assert.ok(!JSON.stringify(redacted).includes('餐具架')&&!redacted.note&&!redacted.files.length&&!redacted.person)
    await img('principal',attachment.id,403)
    await m.close()
    console.log('PASS Web supervision without staff identity, H5 meal record, evidence and linked ticket',ticket.no)

    stage='Web dispatch'
    const admin=await open('admin','food')
    await row(admin,ticket)
    await admin.click('#food-assign')
    await admin.selectOption('#food-worker',String(people.head))
    await admin.fill('#food-hours','24')
    await admin.fill('#food-note','已核对陪餐记录和现场照片，请更换防尘罩并上传安装后的照片。')
    await photo(admin,'web-dispatch','#food-note')
    const assigned=await save(admin,ticket,'rectify')
    await admin.close()
    const work=async user=>(await call(user,'workbench')).food.some(r=>r.id===ticket.id&&r.todo)
    assert.ok(await work('head')&&!await work(agent))

    stage='Web handoff of active food task to temporary agent'
    const root=await open('root')
    const end='-1-'+people.head
    await root.click('#duty-delegate'+end)
    await root.selectOption('#duty-target',String(agentId))
    await root.fill('#duty-start',today)
    await root.fill('#duty-end',today)
    const change='第一食堂负责人临时外出，委托当日值班老师办理整改。'
    await root.fill('#duty-reason',change)
    await photo(root,'web-delegate','#duty-reason')
    const delegated=await action(root,change)
    assert.ok(delegated.duties.some(d=>d.hallId===1&&d.userId===people.head&&d.agentId===agentId&&d.delegated))
    await root.waitForSelector('#duty-restore'+end)
    await photo(root,'web-duties','#duty-restore'+end)
    assert.ok((await workers(1)).includes(agentId)&&!(await workers(1)).includes(people.head))
    assert.ok(!(await work('head'))&&await work(agent))
    const current=await call(agent,'food/'+assigned.id)
    assert.ok(current.todo&&current.actions.includes('fix'))
    stage='agent completes assigned rectification'
    const fix=await open(agent,'food')
    await row(fix,current)
    await fix.click('#food-fix')
    await fix.fill('#food-note','已更换防尘罩并检查开合和固定情况，餐具架可正常使用。')
    await fix.setInputFiles('#food-photos',await sample('repaired','餐具架防尘罩已更换'))
    await photo(fix,'web-fix','#food-note')
    const review=await save(fix,current,'verify')
    await fix.close()
    const proof=review.events.find(e=>e.action==='fix').files[0]
    await img(agent,proof.id,200)

    stage='restore principal worker and block agent history'
    await root.click('#duty-restore'+end)
    await action(root,'负责人返岗，结束第一食堂临时代理。')
    await root.close()
    const casePath='food/'+ticket.id
    await blocked(agent,casePath)
    await img(agent,proof.id,403)
    await img('head',proof.id,200)
    assert.ok(!(await workers(1)).includes(agentId)&&(await workers(1)).includes(people.head))
    assert.ok((await call('leader','workbench')).food.some(r=>r.id===ticket.id&&r.todo))
    stage='a former agent still cannot review their own correction'
    await role({action:'grant',hallId:1,userId:agentId,duty:'review'})
    assert.ok(!await work(agent))
    await blocked(agent,casePath+'/actions',{version:review.version,action:'pass',note:'不能复核本人整改',reply})
    await role({action:'revoke',hallId:1,userId:agentId})
    console.log('PASS Web active duty delegation, agent rectification, restoration and self-review blocked after a role change')

    stage='independent acceptance'
    const leader=await open('leader','food')
    await row(leader,review)
    await leader.click('#food-pass')
    await leader.fill('#food-note','核对陪餐记录、现场核实意见以及更换后的照片，验收通过。')
    await leader.fill('#food-reply',reply)
    await photo(leader,'web-accept','#food-note')
    const done=await save(leader,review,'done')
    assert.equal(done.reply,reply)
    await leader.close()

    stage='reporter follows meal to closed issue'
    const returned=await open(visitor,'meals',true)
    await returned.tap(mealRow)
    await returned.waitForSelector('#meal-summary'+mealRow)
    await returned.waitForSelector('#meal-case')
    const result=await call(visitor,'meals/'+lunch.id)
    apiSample('meals/{id}',null,result)
    assert.equal(result.caseId,ticket.id)
    assert.equal(result.caseState,'done')
    assert.equal((await call('principal','meals/'+lunch.id)).caseState,'done')
    await photo(returned,'mobile-closed')
    await returned.tap('#meal-case')
    await returned.waitForSelector('#food-summary[data-food-id="'+ticket.id+'"][data-food-state="done"]')
    assert.ok((await returned.innerText('#food-reply')).includes(reply))
    await photo(returned,'mobile-reply')
    await returned.close()

    stage='redacted monthly ledger and CSV'
    const manager=await open('principal','mine')
    await manager.click('#meal-tab-ledger')
    await manager.waitForSelector('#meal-scope')
    if(await manager.inputValue('#meal-scope')!=='1')await manager.selectOption('#meal-scope','1')
    await manager.waitForSelector('#meal-export:not([disabled])')
    assert.equal(await manager.inputValue('#meal-month'),today.slice(0,7))
    await photo(manager,'web-supervisor-ledger','#meal-export')
    const [download]=await Promise.all([manager.waitForEvent('download'),manager.click('#meal-export')])
    assert.match(download.suggestedFilename(),/\.csv$/i)
    const csv=readFileSync(await download.path(),'utf8')
    assert.match(csv,/午餐/)
    assert.match(csv,/提交时间/)
    assert.match(csv,/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
    assert.ok(csv.includes(today))
    assert.doesNotMatch(csv,/唐若宁|餐具架|隐私标记/)
    await manager.close()

    stage='mobile leadership oversight and ledger privacy'
    const mobileLead=await open('principal','meals',true)
    await mobileLead.tap('#meals-lead')
    await mobileLead.waitForSelector('#meal-ledger-today')
    const more=mobileLead.locator('#meal-ledger .more').filter({hasText:'查看更多'})
    for(let i=0;i<10 && !await mobileLead.locator(mealRow).count() && await more.count();i++)await more.tap()
    await mobileLead.waitForSelector(mealRow)
    assert.doesNotMatch(await mobileLead.innerText('body'),/唐若宁|餐具架/)
    await photo(mobileLead,'mobile-supervisor')
    await mobileLead.tap('#meals-mine')
    await mobileLead.waitForSelector(mealRow,{state:'hidden'})
    await mobileLead.close()

    stage='Web publish one service with one vacancy'
    const future=[10,11,12].map(d=>nextMonth+'-'+d).find(date=>![0,6].includes(new Date(date).getUTCDay()))
    const match=r=>r.date===future&&r.meal==='lunch'
    const baseline=await ledger('root',nextMonth,1)
    assert.ok(!baseline.requirements.some(match)&&!baseline.shifts.some(r=>match(r)&&r.state!=='cancelled'))
    const planner=await open('root')
    await planner.click('#meal-tab-shifts')
    await planner.click('#meal-rotation')
    await planner.selectOption('#rotation-hall','1')
    await planner.fill('#rotation-start',future)
    await planner.fill('#rotation-end',future)
    await planner.selectOption('#rotation-teacher',String(visitorId))
    await planner.click('#add-teacher')
    await photo(planner,'web-rotation','#rotation-save')
    const rotation=await post(planner,'meals/rotation',async()=>{
      await planner.click('#rotation-save')
      await planner.getByRole('button',{name:'确认发布',exact:true}).click()
    })
    const req=(await ledger('root',nextMonth,1)).requirements.find(match)
    assert.ok(req)
    published.add(req.id)
    assert.deepEqual(rotation,{services:1,created:1,vacancies:1})
    assert.equal(req.missingLeaders,1)
    await planner.close()

    stage='H5 supervisor requests a replacement and planner follows the scoped inbox link'
    const lead=await open('principal','meals',true)
    await lead.tap('#meals-lead')
    await lead.tap('#meals-lead-1')
    await lead.waitForSelector('#meal-ledger-today')
    await lead.getByText('下月 ›',{exact:true}).tap()
    const gap='#meal-gap-'+req.id
    await lead.waitForSelector(gap)
    await photo(lead,'mobile-gap',gap)
    await post(lead,'meals/requirements/'+req.id+'/notify',async()=>{
      await lead.tap(gap)
      await lead.tap('.uni-modal__btn_primary')
    })
    await lead.waitForSelector(gap,{state:'hidden'})
    await lead.close()
    const item=(await call('admin','messages')).items.find(m=>m.openable&&m.mealGap?.hallId===1&&m.objectId===req.id)
    assert.ok(item)
    const recipient=await open('admin','inbox',true)
    await recipient.tap('#message-'+item.id)
    await recipient.waitForSelector('#meal-ledger .focused')
    const label=await recipient.innerText('#meal-ledger .focused')
    assert.ok(label.includes(future.slice(5))&&label.includes('已通知'))
    await photo(recipient,'mobile-gap-inbox','#meal-ledger .focused')
    await recipient.close()
    if(leaders){
      stage='Web planner fills and replaces the leader on the published service'
      const officer=await open('admin')
      await officer.selectOption('#meal-scope','1')
      await officer.fill('#meal-day',future)
      const slot=officer.locator('[data-requirement="'+req.id+'"]')
      await slot.getByText('补负责人',{exact:true}).click()
      assert.equal(await officer.inputValue('#meal-post'),'leader')
      assert.equal(await officer.inputValue('#meal-date'),future)
      assert.equal(await officer.inputValue('#meal-kind'),'lunch')
      await officer.selectOption('#meal-person',String(people[leaders[0]]))
      const filled=await post(officer,'meals',()=>officer.click('#meal-save'))
      assert.equal(filled.post,'leader')
      await slot.getByText('已排齐',{exact:true}).waitFor()
      await officer.fill('#meal-search',String(filled.id))
      await officer.click('#meal-row-'+filled.id)
      await officer.click('#meal-change')
      await officer.selectOption('#meal-person',String(people[leaders[1]]))
      await officer.fill('#meal-reason','临时调整负责人轮值，已确认交接。')
      await photo(officer,'web-change','#meal-save')
      const moved=await post(officer,'meals/'+filled.id+'/change',()=>officer.click('#meal-save'))
      assert.equal(moved.userId,people[leaders[1]])
      assert.equal(moved.changes,1)
      assert.ok(!(await ledger(leaders[0],nextMonth)).shifts.some(s=>s.id===filled.id))
      assert.ok((await ledger(leaders[1],nextMonth)).shifts.some(s=>s.id===filled.id))
      assert.ok(!(await call('admin','messages')).items.find(m=>m.id===item.id)?.openable)
      await officer.close()
      console.log('PASS Web gap filling and same-post substitution, old inbox target invalidated')
    }
    console.log('PASS published rotating meal, H5 gap reminder, planner message deep link and anonymized monthly export')
    assert.deepEqual(errors,[])
    console.log('PASS independent acceptance, meal progress synchronized and H5 linked reply',done.no)
  }catch(error){
    if(active&&!active.isClosed()&&!await active.locator('input[type="password"]:visible').count())
      await active.screenshot({path:out+'/failure.png'}).catch(()=>{})
    console.error('Meal UI step',stage,errors)
    throw error
  }finally{await browser.close()}
}
