// Uses the isolated WeChat pilot. The only writes allowed are login, read and announcement open.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/wechat',api='http://127.0.0.1:18080'
const web='http://127.0.0.1:5173',h5='http://127.0.0.1:5174'
const allowedPost=/^\/api\/v1\/(?:auth\/login|messages\/\d+\/read|announcements\/\d+\/open)$/
let browser,users,step='pilot accounts',failure=''

async function pageFor(origin) {
  const mobile=origin===h5
  const p=await browser.newPage({serviceWorkers:'block',viewport:mobile?{width:408,height:920}:{width:1490,height:1024},
    isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?1.5:1})
  p.setDefaultTimeout(15000)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
  if(p.routeWebSocket) await p.routeWebSocket('**/*',socket=>socket.close())
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method()
    const business=url.pathname.startsWith('/api/v1/')
    const allowed=business?[origin,api,'http://127.0.0.1:8080'].includes(url.origin):url.origin===origin
    if(!allowed || url.username || url.password || (!['GET','HEAD'].includes(method) &&
        !(method==='POST' && allowedPost.test(url.pathname)))) {
      failure ||= 'blocked unexpected request'
      return route.abort()
    }
    try {
      // Fulfil the exact local builds. Do not depend on or contact the developer's daily preview servers.
      if(!business) {
        const file=path.resolve(root,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1)))
        if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()) {
          failure ||= 'static resource missing'
          return route.abort()
        }
        return route.fulfill({path:file})
      }
      const options={maxRedirects:0,timeout:15000,url:api+url.pathname+url.search}
      const response=await route.fetch(options)
      const code=response.status()
      if(code>=300 && code<400 && code!==304) {
        failure ||= 'blocked redirect'
        return route.abort()
      }
      if(business && code>=400) failure ||= 'API HTTP '+code
      await route.fulfill({response})
    } catch {
      if(!p.isClosed()) failure ||= 'local route failure'
      await route.abort().catch(()=>{})
    }
  })
  return p
}

async function result(p,endpoint,action) {
  const [response]=await Promise.all([
    p.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/'+endpoint),action()
  ])
  assert.equal(response.status(),200)
  return response.json()
}

async function photo(p,name) {
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden'})
  assert.equal(await p.locator('#login:visible, #wechat-login:visible, input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
}

async function webAccount(user) {
  step='Web '+user+' login'
  const p=await pageFor(web)
  await p.goto(web+'/')
  await p.fill('#username',user)
  await p.fill('#password',users.get(user))
  await p.click('#login')
  step='Web '+user+' binding'
  const account=await result(p,'auth/wechat',()=>p.click('#wechat-account'))
  assert.equal(account.bound,true)
  assert.equal(await p.innerText('#wechat-binding'),'微信已绑定')
  assert.equal(await p.locator('#wechat-delivery').count(),user==='root'?1:0)
  return p
}

async function teacherWeb() {
  const p=await webAccount('teacher')
  await photo(p,'web-binding')
  step='Web teacher messages'
  const {items}=await result(p,'messages',()=>p.click('#wechat-messages'))
  const find=module=>items.find(item=>item.module===module && item.openable)
  const meeting=find('meeting'),notice=find('announcement')
  assert.ok(meeting && notice)
  const row=item=>'[data-wechat-message="'+item.id+'"]'
  for(const item of [meeting,notice]) assert.ok((await p.innerText(row(item))).includes(item.title))
  await photo(p,'web-messages')
  step='Web announcement from message'
  const detail=await result(p,'announcements/'+notice.objectId+'/open',()=>p.click(row(notice)))
  assert.equal(detail.id,notice.objectId)
  assert.ok(detail.readAt && !detail.ackAt)
  await p.waitForSelector('#announcement-ack')
  await p.locator('.el-drawer h2').filter({hasText:detail.title}).first().waitFor()
  await photo(p,'web-announcement')
  await p.close()
  console.log('PASS teacher Web binding, messages and pending announcement')
  return {meeting,notice}
}

async function teacherMobile({meeting,notice}) {
  step='H5 message deep link to login'
  const p=await pageFor(h5)
  await p.goto(h5+'/#/pages/messages/index?id='+meeting.id)
  await p.waitForSelector('#wechat-login')
  await p.waitForURL(url=>new URLSearchParams(url.hash.split('?')[1]).get('message')===String(meeting.id))
  await p.getByText('请登录后查看业务消息。',{exact:true}).waitFor()
  await p.locator('input:visible').first().fill('teacher')
  await p.locator('input:visible').last().fill(users.get('teacher'))
  step='H5 authenticated return to meeting'
  const detail=await result(p,'meetings/'+meeting.objectId,()=>p.getByText('登录',{exact:true}).last().tap())
  assert.equal(detail.id,meeting.objectId)
  assert.ok(!detail.signedAt)
  assert.equal((await p.innerText('#meeting-title')).trim(),detail.title.trim())
  await photo(p,'h5-meeting')
  step='H5 back to messages'
  await p.goBack()
  await p.waitForSelector('#messages-home')
  await p.waitForSelector('#message-'+notice.id)
  assert.ok((await p.innerText('#message-'+meeting.id)).includes('已读'))
  await photo(p,'h5-messages')
  step='H5 announcement from message'
  const announcement=await result(p,'announcements/'+notice.objectId+'/open',()=>p.tap('#message-'+notice.id))
  assert.equal(announcement.id,notice.objectId)
  assert.ok(announcement.readAt && !announcement.ackAt)
  await p.waitForSelector('#announcement-ack')
  assert.equal((await p.textContent('#announcement-body')).trim(),announcement.body.trim())
  await photo(p,'h5-announcement')
  await p.close()
  console.log('PASS teacher H5 login from deep link, meeting, messages and pending announcement')
}

async function adminWeb() {
  const p=await webAccount('root')
  step='Web root summary'
  const overview=await result(p,'admin/wechat/overview',()=>p.click('#wechat-delivery'))
  assert.ok(overview.bound>=3)
  for(const module of ['meeting','announcement']) assert.ok(overview.modules.some(x=>x.module===module && x.total>0))
  for(const key of ['inbox','queued','sending','retry','sent','failed','skipped','unknown']) {
    assert.equal(await p.innerText('[data-delivery="'+key+'"]'),String(overview.counts[key]))
  }
  assert.equal(await p.locator('.el-drawer:visible tbody tr').count(),overview.modules.length)
  await photo(p,'web-overview')
  await p.close()
  console.log('PASS root Web school delivery summary')
}

async function main() {
  users=new Map(fs.readFileSync(out+'/pilot/.local/campus-accounts.txt','utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(line=>line.split('\t')))
  assert.ok(users.get('teacher') && users.get('root'))
  step='isolated local API'
  const status=await fetch(api+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok && (await status.json()).mode==='local')
  step='launch Edge'
  browser=await chromium.launch({channel:'msedge',headless:true})
  await teacherMobile(await teacherWeb())
  await adminWeb()
  assert.ok(!failure)
}
// Playwright traces and exception messages can contain filled credentials. Keep diagnostics structural.
main().catch(error=>{
  console.error('FAIL',step,failure || error.name,error.stack?.match(/wechat-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
