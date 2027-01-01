// Local compiled Web assets, real HTTP reads, no network outside the test process.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {join,resolve,sep} from 'node:path'
const require=createRequire(import.meta.url)
const runtime=join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(existsSync(runtime)?runtime:'playwright')

export async function verifyUI({port,tokens,dir,report}){
  const home='http://127.0.0.1:'+port, dist=resolve('apps/web/dist')
  const browser=await chromium.launch({channel:'msedge',headless:true})
  const errors=[]
  async function open(who){
    const p=await browser.newPage({viewport:{width:1440,height:980},serviceWorkers:'block'})
    p.setDefaultTimeout(18000)
    p.on('pageerror',()=>errors.push('Web script error'))
    p.on('response',r=>{
      const u=new URL(r.url())
      if(u.pathname.startsWith('/api/v1/')&&!r.ok())errors.push('HTTP '+r.status()+' '+u.pathname)
    })
    await p.route('**/*',async route=>{
      const r=route.request(),u=new URL(r.url())
      if(u.origin!==home || r.method()!=='GET')return route.abort()
      if(u.pathname.startsWith('/api/v1/')){
        if(u.pathname==='/api/v1/claims'&&['archive','processed'].includes(u.searchParams.get('scope'))){
          errors.push('Unbounded archive read');return route.abort()
        }
        return route.continue()
      }
      const file=resolve(dist,u.pathname==='/'?'index.html':u.pathname.slice(1))
      if(!file.startsWith(dist+sep)||!existsSync(file))return route.abort()
      return route.fulfill({path:file})
    })
    await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),tokens[who])
    await p.goto(home+'/')
    return p
  }
  try{
    const p=await open('root')
    await p.click('#nav-users')
    const rows=p.locator('tr[data-user-id]')
    await rows.first().waitFor()
    assert.equal(await rows.count(),50)
    const first=await rows.first().getAttribute('data-user-id')
    await p.click('.directory-pager .btn-next')
    assert.notEqual(await rows.first().getAttribute('data-user-id'),first)
    await p.fill('[aria-label="搜索目录"]','scale_t9999')
    await p.waitForSelector('[data-user-id="19999"]')
    assert.equal(await rows.count(),1)
    await p.click('#nav-roles')
    await p.waitForSelector('[data-role="teacher"]')
    await p.click('#routing-check')
    const unit=p.locator('[data-route-unit="100"]')
    await unit.waitFor()
    assert.equal(await p.locator('[data-route-unit] li').count(),0)
    await unit.locator('summary').click()
    const routes=unit.locator('li > span:first-child')
    await routes.first().waitFor()
    assert.equal(await routes.count(),50)
    await unit.locator('.btn-next').click()
    assert.match(await routes.first().innerText(),/scale_t5000/)
    await p.screenshot({path:dir+'/routing.png'})
    await p.close()
    const f=await open('finance')
    await f.click('#nav-archive')
    const claims=f.locator('tr[data-claim-id]')
    await claims.first().waitFor()
    assert.equal(await claims.count(),12)
    const volume=f.locator('[aria-label="导出卷号"]')
    await volume.waitFor()
    assert.ok(Number(await volume.getAttribute('max'))>=50)
    await volume.fill('50')
    await f.screenshot({path:dir+'/volumes.png'})
    await f.fill('#claim-search','DA-S00000000001')
    await f.waitForSelector('tr[data-claim-id="100001"]')
    assert.equal(await claims.count(),1)
    await f.screenshot({path:dir+'/archive.png'})
    await f.click('#nav-processed')
    await f.waitForSelector('tr[data-claim-id]')
    assert.equal(await claims.count(),12)
    const jump=f.locator('#ledger-page')
    await jump.fill('123')
    await jump.press('Enter')
    await f.locator('.ledger-pages').getByText(/^123 \/ /).waitFor()
    const prior=await claims.last().getAttribute('data-claim-id')
    const request=f.waitForRequest(r=>r.url().includes('claims/archive/page') && new URL(r.url()).searchParams.get('page')==='124')
    await f.click('.ledger-pages button[aria-label="下一页"]')
    assert.equal(new URL((await request).url()).searchParams.get('afterId'),prior)
    await f.locator('.ledger-pages').getByText(/^124 \/ /).waitFor()
    assert.ok(Number(await claims.first().getAttribute('data-claim-id'))<Number(prior))
    await jump.scrollIntoViewIfNeeded()
    await f.screenshot({path:dir+'/processed-page.png'})
    await f.fill('#claim-search','BX-S00000000001')
    await f.waitForSelector('tr[data-claim-id="100001"]')
    assert.equal(await claims.count(),1)
    assert.deepEqual(errors,[])
    report.web={directory:50,expandedDepartment:50,archive:12,processed:12,jump:123,continued:124,exactMatch:1}
    console.log('PASS Web paged directory, reviewer coverage, archive paging and exact lookup')
  }finally{await browser.close()}
}
