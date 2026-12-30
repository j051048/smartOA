// Offline browser acceptance. The QR, activation and one-time digits are never screenshotted.
import {randomBytes,generateKeyPairSync} from 'node:crypto'
import {createRequire} from 'node:module'
import {existsSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {phone} from './company-factor-fixture.mjs'
const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const out=fileURLToPath(new URL('../.local/verification/company/',import.meta.url))
mkdirSync(out,{recursive:true})
let now=Date.now()
const clock=()=>new Date(now)
const app=createCompany({path:':memory:',key:generateKeyPairSync('ed25519').privateKey,clock})
const password=randomBytes(20).toString('hex'),next=randomBytes(20).toString('hex')
const username='commission.admin'
app.provision([{role:'admin',username,name:'交付管理员',allSchools:true,schoolCodes:[],password}])
const activation=app.issueFactor(username)
const server=companyServer(app,{mfaKey:randomBytes(32),clock:()=>now})
let browser
try{
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const root='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN',serviceWorkers:'block'})
  const external=[],errors=[]
  p.setDefaultTimeout(8000)
  await p.route('**/*',r=>{
    if(r.request().url().startsWith(root+'/'))return r.continue()
    external.push('external')
    return r.abort()
  })
  p.on('pageerror',()=>errors.push('page exception'))
  const login=async pass=>{
    await p.fill('#username',username)
    await p.fill('#password',pass)
    await p.click('#login')
  }
  await p.goto(root)
  await login(password)
  await p.waitForSelector('#activation')
  assert.equal((await p.context().cookies()).length,0)
  await p.fill('#activation',activation)
  await p.click('#login')
  await p.waitForSelector('.factor-qr')
  assert.ok(await p.locator('.factor-qr').evaluate(i=>i.src.startsWith('data:image/')&&i.naturalWidth>0))
  const secret=await p.locator('.factor-setup code').textContent()
  assert.ok(secret?.length===32)
  assert.equal((await p.context().cookies()).length,0)
  await p.fill('#otp',phone(secret,now))
  await p.click('#login')
  await p.fill('[name=currentPassword]',password)
  await p.fill('[name=newPassword]',next)
  await p.fill('[name=confirmPassword]',next)
  await p.click('#save')
  await p.waitForSelector('#nav-home')
  await p.click('#nav-staff')
  await p.getByText('已绑定验证器',{exact:true}).waitFor()
  await p.click('#logout')
  await login(next)
  await p.waitForSelector('#otp')
  assert.equal(await p.locator('.factor-qr,.factor-setup').count(),0)
  await p.screenshot({path:join(out,'mfa-login.png')})
  await p.setViewportSize({width:390,height:844})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:join(out,'mfa-narrow.png')})
  now+=30000
  await p.fill('#otp',phone(secret,now))
  await p.click('#login')
  await p.waitForSelector('#logout',{state:'attached'})
  assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)
  assert.deepEqual([...errors,...external],[])
  console.log('PASS authentic company sign-in, local QR, first password change, logout, new TOTP, narrow screen and no third-party calls')
}catch(e){
  console.error('MFA browser step failed',e.name,String(e.stack).match(/company-mfa-ui\.mjs:\d+/)?.[0]??'')
  process.exitCode=1
}finally{
  await browser?.close()
  server.close()
  server.closeAllConnections()
  app.close()
}
