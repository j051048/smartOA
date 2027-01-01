// Built clients only. All API calls use the same isolated 18080 service as food-check.mjs.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {setTimeout as wait} from 'node:timers/promises'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/food'
const reply='洗手液分配器已更换并复测，感谢您的反馈！'

export async function verifyUi({origin,call,people,sessions}){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const url=new URL(origin).origin,errors=[]
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let stage='launch',active
  mkdirSync(out,{recursive:true})
  async function open(user,mobile=false,inbox=false,tab='issues'){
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
        if(req.method()!=='GET'&&!(req.method()==='POST'&&/^(?:attachments|food(?:\/publish|\/\d+\/actions)?|messages\/\d+\/read)$/.test(endpoint))){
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
      if(inbox){
        await p.tap('#desk-apps')
        await p.tap('#app-messages')
        return p
      }
      await p.tap('#desk-food')
      await p.waitForSelector('#food-feedback')
    }else{
      await p.click('#nav-food')
      await p.click('#meal-tab-'+tab)
      await p.waitForSelector('#food-board')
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
      '<b>第一食堂 · 一楼洗手区</b><h1>'+text+'</h1><p>食安联调　/　合成测试图片</p>')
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
  async function remind(r){
    stage='overdue and redacted supervisor view'
    const deadline=Date.now()+18000
    const before=r.events.filter(e=>e.action==='auto').length
    while((await call('admin','food/'+r.id)).events.filter(e=>e.action==='auto').length<=before){
      if(Date.now()>=deadline)throw Error('Expected a reminder from the four-second isolated pilot timer')
      await wait(300)
    }
    const p=await open('principal')
    await row(p,r)
    assert.equal(await p.locator('[data-food-event]').count(),0)
    assert.ok(!(await p.innerText('.food-details')).includes('分配器损坏'))
    await p.click('#food-remind')
    await photo(p,'web-supervisor','#food-submit')
    const updated=await post(p,'food/'+r.id+'/actions',()=>p.click('#food-submit'))
    assert.ok(updated.reminders>=2 && !updated.actions.includes('remind'))
    assert.equal(updated.version,r.version)
    await p.close()
  }
  async function fix(r,again){
    stage=again?'resubmit evidence':'rectification and evidence'
    const p=await open('head')
    await row(p,r)
    await p.click('#food-fix')
    await p.fill('#food-note',again?'补充现场试用记录，连续按压五次均能正常出液。':'已更换分配器，清洁安装区域并补充洗手液。')
    const file=again?await sample('retest','复测通过，按压出液正常'):await sample('fixed','分配器更换完成')
    await p.setInputFiles('#food-photos',file)
    await photo(p,again?'web-resubmit':'web-fix','#food-note')
    const result=await save(p,r,'verify')
    await p.close()
    return result
  }
  async function review(r,approve){
    stage=approve?'independent acceptance':'return for more evidence'
    const p=await open('leader')
    await row(p,r)
    await p.click(approve?'#food-pass':'#food-reject')
    await p.fill('#food-note',approve?'已复核更换照片和现场试用记录，验收通过。':'请补充按压出液测试记录，核实实际使用情况。')
    if(approve)await p.fill('#food-reply',reply)
    await photo(p,approve?'web-accept':'web-return','#food-note')
    const result=await save(p,r,approve?'done':'rectify')
    await p.close()
    return result
  }

  try{
    stage='Web bulletin'
    const publisher=await open('admin',false,false,'notices')
    await publisher.click('#food-publish-2')
    const number=(await call('admin','food')).halls.find(h=>h.id===2).publicationVersion+1
    const bulletin='午餐公示 · 时蔬、菌菇豆腐、紫菜汤（联调第 '+number+' 版）'
    await publisher.fill('#food-bulletin',bulletin)
    await photo(publisher,'web-publish','#food-bulletin')
    const published=await post(publisher,'food/publish',()=>publisher.click('#food-submit'))
    assert.equal(published.halls.find(h=>h.id===2).bulletin,bulletin)
    await publisher.close()

    stage='H5 daily inspection'
    const officer=await open('admin',true)
    await officer.tap('#food-inspection')
    await officer.tap('#food-normal')
    await officer.fill('#food-description textarea','午餐消毒记录已核对，签字齐全。')
    await photo(officer,'mobile-inspection')
    const log=await post(officer,'food',async()=>{
      await officer.tap('#food-submit')
      await officer.tap('.uni-modal__btn_primary')
    })
    assert.equal(log.state,'recorded')
    await officer.waitForSelector('#food-summary[data-food-id="'+log.id+'"]')
    await officer.close()

    stage='H5 feedback'
    const m=await open('teacher',true)
    assert.ok((await m.innerText('#food-stats')).includes(bulletin))
    assert.equal(await m.locator('#food-inspection').count(),0)
    await photo(m,'mobile-board')
    await m.tap('#food-feedback')
    await m.tap('#food-category-3')
    await m.fill('#food-description textarea','第一食堂一楼洗手区的洗手液分配器无法出液，请协助检修。')
    const site=await sample('site','洗手液分配器无法出液')
    const [chooser]=await Promise.all([m.waitForEvent('filechooser'),m.tap('#attachment-image')])
    const uploaded=await post(m,'attachments',()=>chooser.setFiles(site))
    await m.waitForSelector('#remove-'+uploaded.id)
    await photo(m,'mobile-feedback')
    const ticket=await post(m,'food',async()=>{
      await m.tap('#food-submit')
      await m.tap('.uni-modal__btn_primary')
    })
    assert.equal(ticket.state,'triage')
    assert.equal(ticket.hallId,1)
    assert.equal(ticket.category,'设备设施')
    await m.waitForSelector('#food-summary[data-food-id="'+ticket.id+'"]')
    await photo(m,'mobile-submitted')
    await m.close()
    console.log('PASS mobile home entry, feedback and photo submitted',ticket.no)

    stage='Web assignment'
    const admin=await open('admin')
    await photo(admin,'web-board')
    await row(admin,ticket)
    assert.ok((await call('admin','food/'+ticket.id)).events.some(e=>e.files.some(f=>f.id===uploaded.id)))
    await admin.click('#food-assign')
    await admin.selectOption('#food-worker',String(people.head))
    await admin.fill('#food-hours','24')
    await admin.fill('#food-note','已确认分配器损坏，请第一食堂负责人更换并上传整改佐证。')
    await photo(admin,'web-assign','#food-note')
    const assigned=await save(admin,ticket,'rectify')
    await admin.close()
    await remind(assigned)
    const first=await fix(assigned,false)
    const fileId=first.events.find(e=>e.action==='fix').files[0].id
    const evidence=async expected=>{
      const res=await fetch(origin+'attachments/'+fileId,{headers:{Authorization:'Bearer '+sessions.leader},
        signal:AbortSignal.timeout(10000),redirect:'error'})
      assert.equal(res.status,expected)
      const bytes=await res.arrayBuffer()
      if(expected===200)assert.ok(bytes.byteLength>100)
    }
    await evidence(200)
    const returned=await review(first,false)
    await evidence(403)
    const second=await fix(returned,true)
    await evidence(200)
    const accepted=await review(second,true)
    assert.equal(accepted.events.filter(e=>e.action==='fix'&&e.files.length===1).length,2)
    assert.equal(accepted.events.filter(e=>e.action==='reject').length,1)
    console.log('PASS Web dispatch, two sets of evidence, independent return and acceptance',accepted.no)

    stage='reporter progress and published statistics'
    const phone=await open('teacher',true)
    await phone.fill('#food-search input',ticket.no)
    await phone.tap('[data-food-id="'+ticket.id+'"]')
    await phone.waitForSelector('#food-summary[data-food-state="done"]')
    assert.ok((await phone.innerText('#food-reply')).includes(reply))
    await photo(phone,'mobile-result')
    await phone.close()
    stage='mobile progress message opens correct food case'
    const progress=(await call('teacher','messages')).items.find(m=>m.module==='food'&&m.objectId===ticket.id&&m.openable)
    assert.ok(progress)
    const messages=await open('teacher',true,true)
    await messages.tap('#message-'+progress.id)
    await messages.waitForSelector('#food-summary[data-food-id="'+ticket.id+'"][data-food-state="done"]')
    assert.ok((await messages.innerText('#food-reply')).includes(reply))
    await messages.close()
    console.log('PASS mobile inbox opening the correct food case and reporter reply')
    stage='closed statistics on the food safety bulletin'
    const desk=await open('admin',false,false,'notices')
    const hall=(await call('admin','food')).halls.find(h=>h.id===1)
    const closed=await desk.innerText('[data-food-hall="1"] [data-stat="closed"]')
    assert.equal(Number(closed.trim()),hall.stats.closed)
    await photo(desk,'web-statistics')
    await desk.close()
    assert.deepEqual(errors,[])
    console.log('PASS mobile final reply, Web published figures and no browser errors')
  }catch(error){
    if(active&&!active.isClosed()&&!await active.locator('input[type="password"]:visible').count())
      await active.screenshot({path:out+'/failure.png'}).catch(()=>{})
    console.error('Food UI step',stage,errors)
    throw error
  }finally{await browser.close()}
}
