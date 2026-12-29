// Built clients run in a private Edge context. No requests to the daily pilot or to WeChat.
import {existsSync,mkdirSync} from 'node:fs'
import {strict as assert} from 'node:assert'
import {createRequire} from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')
const out='.local/verification/repair-partner', origin='http://127.0.0.1:18080'
export async function checkUi(role,token,r){
  const mobile=role==='entry'||role==='stale'
  const dist=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
  const browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:408,height:920}:{width:1550,height:1110},deviceScaleFactor:mobile?1.5:1})
  const work='/api/v1/repairs/'+r.id
  const allowed=role==='stale'?[]:role==='bind'?['/api/v1/repairs/official/start','/api/v1/repairs/official/confirm']
    :role==='admin'?[work+'/remind']:[work+'/actions',...(mobile?[]:['/api/v1/attachments'])]
  const errors=[]
  p.setDefaultTimeout(11000)
  p.on('pageerror',()=>errors.push('browser script error'))
  p.on('response',res=>{
    if(role==='stale' && res.status()===403 && new URL(res.url()).pathname===work)return
    if(res.url().startsWith(origin+'/api/') && res.status()>=400)errors.push(res.status()+' '+new URL(res.url()).pathname)
  })
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin||url.username||url.password)return route.abort()
    if(url.pathname.startsWith('/api/v1/')){
      if(mobile && url.pathname==='/api/v1/auth/login'){
        const identity=await fetch(origin+'/api/v1/auth/me',{headers:{Authorization:'Bearer '+token},redirect:'error'})
        const user=await identity.json()
        if(!user.roles?.includes('vendor'))return route.abort()
        return route.fulfill({json:{token,user}})
      }
      if(req.method()!=='GET'&&!(req.method()==='POST'&&allowed.includes(url.pathname))){
        errors.push('unexpected write '+url.pathname)
        return route.abort()
      }
      try{
        const response=await route.fetch({maxRedirects:0,timeout:10000})
        if(response.status()>=300&&response.status()<400)return route.abort()
        return await route.fulfill({response})
      }catch{
        if(!p.isClosed())await route.abort().catch(()=>{})
        return
      }
    }
    const file=path.resolve(dist,url.pathname==='/'?'index.html':url.pathname.slice(1))
    return file.startsWith(dist+path.sep) && existsSync(file)?route.fulfill({path:file}):route.abort()
  })
  async function photo(name,selector){
    if(selector)await p.locator(selector).first().evaluate(elem=>elem.scrollIntoView({block:'center'}))
    await p.waitForTimeout(480)
    await p.locator('.el-message:visible,uni-toast:visible').first().waitFor({state:'hidden'})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.ok(await p.locator('input[type="password"]').evaluateAll(nodes=>nodes.every(n=>!n.value)))
    await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  }
  async function post(action,index=0){
    const [response]=await Promise.all([p.waitForResponse(resp=>resp.request().method()==='POST'&&new URL(resp.url()).pathname===allowed[index]),action()])
    assert.equal(response.status(),200)
    return response.json()
  }
  try{
    mkdirSync(out,{recursive:true})
    if(mobile){
      const deep='/pages/repair/index?id='+r.id+'&assignment='+r.assignment
      await p.goto(origin+'/#'+deep)
      await p.locator('input:visible').first().fill('vendor')
      await p.locator('input:visible').last().fill('local-session')
      const [opened]=await Promise.all([p.waitForResponse(res=>{
        const url=new URL(res.url())
        return url.pathname===work&&url.searchParams.get('assignment')===String(r.assignment)
      }),p.getByText('登录',{exact:true}).last().tap()])
      if(role==='stale'){
        assert.equal(opened.status(),403)
        await p.getByText(/服务号链接已失效/).waitFor()
        assert.equal(await p.locator('#repair-summary').count(),0)
        await photo('mobile-stale')
        assert.deepEqual(errors,[])
        console.log('PASS expired official deep link blocked after login without exposing the repair')
        return
      }
      assert.equal(opened.status(),200)
      await p.waitForSelector('#repair-act-accept')
      await photo('mobile-entry')
      await p.tap('#repair-act-accept')
      const job=await post(async()=>{
        await p.tap('#repair-confirm')
        await p.getByText('确认',{exact:true}).last().tap()
      })
      assert.equal(job.state,'checking')
      await p.waitForSelector('#repair-act-quote')
      await photo('mobile-accepted')
    }else{
      await p.addInitScript(value=>sessionStorage.setItem('campus-office.v1.session',value),token)
      await p.goto(origin+'/')
      await p.click('#nav-repairs')
      if(role==='bind'){
        await p.waitForSelector('#official-start')
        await photo('before-binding','#repair-official')
        const auth=await post(()=>p.click('#official-start'))
        await p.waitForFunction(()=>document.querySelector('#official-qr')?.naturalWidth>0)
        const proof=await r.callback(new URL(auth.url).searchParams.get('state'))
        await p.fill('#official-code',proof)
        await p.fill('#official-password',r.password)
        const linked=await post(()=>p.click('#official-confirm'),1)
        assert.ok(linked.bound && linked.eligible)
        await p.waitForSelector('#official-unbind')
        await photo('after-binding','#repair-official')
        assert.deepEqual(errors,[])
        console.log('PASS Web official QR generated, OAuth callback, confirmation and binding')
        return
      }
      const row='[data-repair-id="'+r.id+'"]'
      if(role==='admin')await p.click('[data-repair-filter="overdue"]')
      else await p.waitForSelector('#repair-official')
      await p.fill('#repair-search',r.no)
      await p.waitForSelector(row)
      await photo(role==='admin'?'overdue-list':'bound-vendor',row)
      await p.click(row)
      assert.equal(await p.innerText('#repair-no'),r.no)
      if(role==='admin'){
        await p.waitForSelector('#repair-remind')
        await photo('dispatch-reminders','#repair-followup')
        await p.click('#repair-remind')
        const result=await post(()=>p.click('.el-message-box .el-button--primary'))
        assert.equal(result.followup.count,2)
        await p.waitForSelector('[data-repair-reminder]')
        await photo('after-reminder','#repair-followup')
      }else{
        await p.click('#repair-action-progress')
        await p.fill('#repair-note','配件已到，正在更换散热风扇。')
        // Match the local pilot's synthetic repair upload (a single placeholder pixel).
        await p.setInputFiles('#repair-files',{name:'风扇检修.png',mimeType:'image/png',
          buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')})
        await photo('feedback','#repair-note')
        const result=await post(()=>p.click('#repair-save'))
        assert.equal(result.events.at(-1).action,'progress')
        await p.waitForSelector('#repair-save',{state:'hidden'})
        await photo('feedback-record','[data-event="'+result.version+'"]')
      }
    }
    assert.deepEqual(errors,[])
    console.log('PASS browser '+role+' on isolated repair')
  }catch(error){
    if(role!=='bind' && !p.isClosed() && await p.locator('input[type="password"]').count()===0)
      await p.screenshot({path:out+'/failure-'+role+'.png',animations:'disabled'}).catch(()=>{})
    console.error('UI',role,error.name,errors)
    throw error
  }finally{await browser.close()}
}
