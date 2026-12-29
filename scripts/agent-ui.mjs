// Built clients only. All API calls use the same isolated 18080 service as agent-check.mjs.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/agents'

export async function verifyUi({origin,call,people,sessions,visitor,id,price,unitId}){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const url=new URL(origin).origin,errors=[]
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let stage='launch',active,handoffFile
  mkdirSync(out,{recursive:true})
  async function open(user,page='agents',mobile=false){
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
        const save=mobile&&user===visitor&&handoffFile&&req.method()==='POST'&&/^claim-drafts(?:\/\d+)?$/.test(endpoint)
          &&JSON.stringify(req.postDataJSON()?.attachmentIds)===JSON.stringify([handoffFile])
        if(!save&&req.method()!=='GET'&&!(req.method()==='POST'&&/^(?:attachments|agents\/runs|admin\/agents|material-previews|reimbursements\/precheck)$/.test(endpoint))){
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

      await p.waitForSelector('#desk-apps')
    }else{
      await p.click('#nav-'+page)
      await p.waitForSelector('#agent-stats')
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

  async function finish(m,id,state){
    await m.waitForSelector('#agent-result[data-id="'+id+'"][data-state="'+state+'"]',{timeout:145000})
    return call(visitor,'agents/runs/'+id)
  }
  async function openCenter(user=visitor){
    const m=await open(user,'desk',true)
    await m.tap('#desk-apps')
    await m.tap('#app-agents')
    await m.waitForSelector('#agent-usage')
    return m
  }
  try{
    stage='Web member points'
    const admin=await open('root')
    await admin.click('#agent-policy-tab')
    await admin.waitForSelector('#agent-price-guide')
    await photo(admin,'web-pricing')
    await admin.click('#agent-members-tab')
    const member='[data-agent-member="'+id+'"]'
    await admin.fill('#agent-member-search',visitor)
    await admin.waitForSelector(member)
    const before=await call(visitor,'agents')
    const quota=before.wallet.quota+20
    await admin.click('#agent-quota-'+id)
    await admin.fill('#agent-points',String(quota))
    await admin.fill('#agent-reason','实验教学专项 · 提高本人的每月额度')
    await photo(admin,'web-quota')
    const after=await post(admin,'admin/agents',()=>admin.click('#agent-save'))
    assert.equal(after.people.find(p=>p.id===id).wallet.quota,quota)
    await admin.waitForSelector('#agent-save',{state:'hidden'})
    await admin.click('#agent-bonus-'+id)
    await admin.fill('#agent-points','8')
    await admin.fill('#agent-reason','补发当月教学材料整理积分')
    await photo(admin,'web-bonus')
    const topped=await post(admin,'admin/agents',()=>admin.click('#agent-save'))
    const balance=topped.people.find(p=>p.id===id).wallet.balance
    assert.equal(balance,before.wallet.balance+28)
    await admin.waitForSelector('#agent-save',{state:'hidden'})
    await admin.waitForSelector(member+'[data-balance="'+balance+'"]')
    await photo(admin,'web-member',member)
    await admin.close()
    console.log('PASS Web pricing, personal quota and bonus',balance)

    stage='mobile center'
    const m=await open(visitor,'desk',true)
    assert.equal(await m.locator('#desk-agents').count(),0)
    await photo(m,'mobile-home')
    await m.tap('#desk-apps')
    await m.tap('#app-agents')
    await m.waitForSelector('#agent-guide')
    assert.equal(Number(await m.innerText('#agent-balance')),balance)
    await photo(m,'mobile-center')
    stage='guide'
    await m.tap('#agent-guide')
    await m.fill('#agent-input textarea','采购实验用品合计 1260 元')
    await photo(m,'mobile-request')
    const answer=await post(m,'agents/runs',()=>m.tap('#agent-run'))
    const valid=await finish(m,answer.call.id,'success')
    assert.equal(valid.wallet.balance,balance-price)
    assert.equal(valid.call.userId,id)
    await photo(m,'mobile-guide','#agent-lines')
    await m.close()

    stage='automatic refund'
    const retry=await openCenter()
    await retry.tap('#agent-guide')
    await retry.fill('#agent-input textarea','采购实验用品')
    const failed=await post(retry,'agents/runs',()=>retry.tap('#agent-run'))
    const returned=await finish(retry,failed.call.id,'refunded')
    assert.equal(returned.wallet.balance,valid.wallet.balance)
    assert.equal(returned.call.refunded,price)
    await photo(retry,'mobile-refund','#agent-error')
    await retry.tap('#agent-history')
    await retry.waitForSelector('#usage-totals')
    await photo(retry,'mobile-personal')
    await retry.close()
    console.log('PASS H5 guide answer and failed invocation refunded',valid.call.id,failed.call.id)
    if(!process.argv.includes('--skip-docs')){
      stage='synthetic PDF by phone'
      const doc=await openCenter()
      await doc.tap('#agent-invoice')
      const [chooser]=await Promise.all([doc.waitForEvent('filechooser'),doc.tap('#attachment-pdf')])
      // Pass a memory-backed File so Playwright can forward the full multipart body through route.fetch.
      const upload=await post(doc,'attachments',()=>chooser.setFiles({name:'invoice.pdf',mimeType:'application/pdf',
        buffer:readFileSync('output/图文财务审核联调/invoice.pdf')}))
      await doc.waitForSelector('#remove-'+upload.id)
      const task=await post(doc,'agents/runs',()=>doc.tap('#agent-run'))
      const scan=await finish(doc,task.call.id,'success')
      assert.equal(scan.wallet.balance,valid.wallet.balance-scan.call.charged)
      assert.ok(scan.lines.length)
      await photo(doc,'mobile-invoice','#agent-lines')
      stage='carry the paid invoice to the free claim form'
      handoffFile=scan.uploadId
      await doc.tap('#agent-to-claim')
      await doc.waitForSelector('#claim-step-1.active')
      await doc.waitForSelector('#material-previews')
      await doc.waitForSelector('#attachment-'+scan.uploadId+':visible')
      await doc.waitForSelector('#scan-fill',{timeout:90000})
      await doc.waitForSelector('#draft-saved')
      await photo(doc,'mobile-claim','#scan-fill')
      assert.equal((await call(visitor,'agents')).wallet.balance,scan.wallet.balance)
      await doc.close()
      console.log('PASS H5 synthetic invoice to paid scan and free handoff to claim',scan.call.id)
    }

    stage='Web statistics and authorized drilldown'
    const web=await open('root')
    for(const [group,k] of [['unit',unitId],['user',id],['agent','guide']]){
      stage='Web '+group
      await web.click('#agent-group-'+group)
      const selector='#agent-'+group+'-'+k
      await web.waitForSelector(selector)
      await photo(web,'web-'+group,selector)
      if(group==='user'){
        const [exported]=await Promise.all([web.waitForEvent('download'),web.click('#agent-export')])
        assert.match(exported.suggestedFilename(),/\.csv$/)
        const bytes=[]
        for await(const part of await exported.createReadStream())bytes.push(part)
        const csv=Buffer.concat(bytes).toString('utf8')
        assert.ok(csv.includes('净消耗')&&csv.includes('苏映雪'))
        assert.ok(!csv.includes('采购实验用品'))
      }
      await web.click(selector)
      await web.waitForSelector('#agent-stats[aria-busy="false"]',{state:'attached'})
      const detail='[data-agent-call="'+valid.call.id+'"]'
      await web.waitForSelector(detail)
      await web.waitForSelector('[data-agent-call="'+failed.call.id+'"]')
      assert.ok(!(await web.innerText('body')).includes('采购实验用品合计'))
      if(group==='user')await photo(web,'web-detail',detail)
    }
    await web.close()
    stage='campus supervisor'
    const principal=await openCenter('principal')
    await principal.tap('#agent-usage')
    await principal.tap('#usage-unit')
    await principal.waitForSelector('.usage-group')
    await photo(principal,'mobile-supervisor')
    await principal.close()
    assert.deepEqual(errors,[])
    console.log('PASS Web department / teacher / agent drilldown and CSV, H5 school-level report and result privacy')
  }catch(error){
    if(active&&!active.isClosed()&&!await active.locator('input[type="password"]:visible').count())
      await active.screenshot({path:out+'/failure.png'}).catch(()=>{})
    console.error('Agent UI step',stage,errors)
    throw error
  }finally{await browser.close()}
}
