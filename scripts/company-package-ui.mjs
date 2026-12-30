// Isolated customer and real signatures, synthetic image exports. Do not capture enrollment secrets.
import {createRequire} from 'node:module'
import {existsSync,readFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {phone} from './company-factor-fixture.mjs'
import {rehearsal} from './company-package-fixture.mjs'

const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const f=await rehearsal()
let browser
try{
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:{width:1300,height:980},acceptDownloads:true,serviceWorkers:'block'})
  p.setDefaultTimeout(12000)
  await p.clock.setFixedTime(new Date(f.clock()))
  const errors=[]
  p.on('pageerror',()=>errors.push('page error'))
  await p.route('**/*',route=>{
    if(route.request().url().startsWith(f.origin+'/'))return route.continue()
    errors.push('external request')
    return route.abort()
  })
  await p.goto(f.origin)
  await p.fill('#username','ops')
  await p.fill('#password',f.passwords.ops)
  await p.click('#login')
  await p.fill('#activation',f.activation)
  await p.click('#login')
  const seed=await p.locator('.factor-setup code').textContent()
  await p.fill('#otp',phone(seed,f.clock()))
  await p.click('#login')
  await p.click('#nav-dispatch')
  const packageButton=p.locator('[data-action="package"]')
  await packageButton.waitFor()
  const output=fileURLToPath(new URL('../.local/verification/company/',import.meta.url))
  mkdirSync(output,{recursive:true})
  await p.screenshot({path:join(output,'school-package.png'),fullPage:true})
  const [download]=await Promise.all([p.waitForEvent('download'),packageButton.click()])
  assert.match(download.suggestedFilename(),/^school-north9-1-[0-9a-f-]+\.tar$/)
  assert.equal(await download.failure(),null)
  const bytes=readFileSync(await download.path())
  assert.ok(bytes.includes(f.app.dispatch(f.order.id,'ops')))
  assert.ok(bytes.includes(Buffer.from('mysql/mysql.tar')))
  await p.setViewportSize({width:390,height:860})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  console.log('PASS one-click MFA school package, download, desktop and mobile')
}finally{
  await browser?.close()
  f.close()
}
