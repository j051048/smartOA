// Build Web and H5 first. All HTTP traffic is intercepted and all rows are synthetic.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
const require = createRequire(import.meta.url)
const runtime = path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const browser = await chromium.launch({ ...(process.platform === 'win32' && {channel:'msedge'}), headless:true })
const origin='http://127.0.0.1:35173'
const out='.local/verification/p2-ledger'
mkdirSync(out,{recursive:true})
const user={id:42, name:'张老师', username:'test', unitId:1, unitName:'教学部', roles:['school_leader'],enabled:true}
const now='2026-12-15T01:00:00Z'

const issues=[], urls=[]
function row(id,archived=false){
  return {id,claimNo:'BX-'+id,revision:1,submitterId:6,submitterName:'李老师',unitName:'教学部',category:'service',
    amountCents:12000,title:'实验室服务 '+id,state:archived?'archived':'rejected',stage:4,createdAt:now,
    archivedAt:archived?now:null,archiveNo:archived?'DA-'+id:null,canDecide:false,
    records:[],attachments:[],description:'课堂演示',canResubmit:false}
}
function brief(id){
  return {id,revision:1,waiting:false,late:false,formal:false,pendingChecks:0,materialGaps:0,
    discrepancies:0,needsVerification:false,contracts:0,high:0,medium:0,manual:0,contractsPending:0,
    receipts:0,pendingReceipts:0,incompleteReceipts:0,overLimit:0,thresholdCents:100000,
    thresholdBasis:'unit_price',receiptPages:[]}
}
async function pageFor(mobile){
  const page=await browser.newPage({viewport:mobile?{width:375,height:812}:{width:1366,height:768},
    serviceWorkers:'block', hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce',locale:'zh-CN'})
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>issues.push(e.message))
  if(!mobile)await page.addInitScript(()=>sessionStorage.setItem('campus-office.v1.session','offline-ledger'))
  const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url())
    const endpoint=url.pathname.split('/api/v1/')[1]
    if(url.origin!==origin) {issues.push('Unexpected origin');return route.abort()}
    if(endpoint){
      const respond=(json,status=200)=>route.fulfill({json,status})
      const replies={
        status:{status:'ok',service:'campus-office',mode:'school',rulesReady:true},
        'auth/login':{token:'offline-ledger',user},'auth/me':user,'auth/modules':{version:1,food:true,meals:true,purchases:true,budgets:true},
        'auth/wechat/config':{enabled:false},'notifications/unread':{unread:0},
        'workbench/preferences':{revision:0,keys:[]},
        workbench:{today:'2026-12-15',todayCount:0,pending:[],mine:[],tasks:[],latestDraft:null},
        schedules:[],
      }
      if(Object.hasOwn(replies,endpoint))return respond(replies[endpoint])
      if(endpoint==='claims/archive/page'){
        const page=+url.searchParams.get('page'),size=+url.searchParams.get('size')
        const archived=url.searchParams.get('scope')!=='processed'
        urls.push(Object.fromEntries(url.searchParams))
        return respond({page,size,snapshot:archived?Date.parse(now):12000,total:10024,totalCents:'120288000',
          items:Array.from({length:size},(_,i)=>row(12000-(page-1)*size-i,archived))})
      }
      if(/^claims\/\d+\/brief$/.test(endpoint))return respond(brief(+endpoint.split('/')[1]))
      if(/^claims\/\d+$/.test(endpoint))return respond(row(+endpoint.split('/')[1]))
    } else if(req.method()==='GET'){
      const file=path.resolve(root,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1)))
      if(file.startsWith(root+path.sep)&&existsSync(file))return route.fulfill({path:file})
    }
    issues.push(req.method()+' '+url.pathname)
    await route.abort()
  })
  await page.goto(origin+'/'+(mobile?'#/pages/login/index':''))
  if(mobile){
    const inputs=page.locator('.field input')
    await inputs.first().fill('test')
    await inputs.last().fill('offline-preview')
    await page.locator('.primary[role=button]').first().tap()
  }

  return page
}
for (const mobile of [false,true]){
  urls.length=0
  const p=await pageFor(mobile)
  try{
    if(mobile){
      await p.tap('#desk-stat-todo')
      await p.tap('#scope-processed')
    }else{
      await p.waitForSelector('button#nav-processed',{state:'attached'})
      await p.click('#nav-processed')
    }
    const jump=p.locator(mobile?'#ledger-page input':'#ledger-page')
    await jump.fill('123')
    if(mobile)await p.screenshot({path:out+'/h5-jump.png'})
    if(mobile)await p.locator('.jump-page').getByText('跳转',{exact:true}).tap()
    else await jump.press('Enter')
    const first=12000-122*(mobile?20:12)
    await p.getByText('实验室服务 '+first,{exact:true}).first().waitFor()
    assert.equal(urls.at(-1).page,'123')
    assert.equal(urls.at(-1).scope,'processed')
    assert.equal(urls.at(-1).afterId,undefined)
    if(mobile)await p.tap('#archive-next')
    else await p.click('button[aria-label="下一页"]')
    const next=first-(mobile?20:12)
    await p.getByText('实验室服务 '+next,{exact:true}).first().waitFor()
    assert.equal(urls.at(-1).page,'124')
    assert.equal(urls.at(-1).afterId,''+(next+1))
    if(mobile){
      await p.tap('#ledger-row-'+(next-7))
      await p.waitForSelector('.subject.wrap')
      await p.goBack()
      await p.waitForSelector('#ledger-row-'+(next-7)+'.recent')
      await p.waitForFunction(()=>document.querySelector('.recent')?.getBoundingClientRect().top<innerHeight-40)
      const box=await p.locator('#ledger-row-'+(next-7)).boundingBox()
      assert.ok(box.y>=-2 && box.y<790,'return y='+box.y)
      assert.equal(urls.at(-1).snapshot,'12000')
    } else {
      await Promise.all([p.waitForResponse(r=>r.url().includes('claims/archive/page')),
        p.locator('.panel-title').getByText('刷新',{exact:true}).click()])
      await jump.scrollIntoViewIfNeeded()
      assert.equal(urls.at(-1).snapshot,undefined)
    }
    assert.equal(urls.at(-1).page,'124')
    await p.screenshot({path:out+'/'+(mobile?'h5':'web')+'.png'})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await Promise.all([p.waitForResponse(r=>r.url().includes('claims/archive/page')),
      p.fill(mobile?'#task-search input':'#claim-search','实验室')])
    assert.equal(urls.at(-1).page,'1')
    assert.equal(urls.at(-1).keyword,'实验室')
    assert.equal(urls.at(-1).snapshot,undefined)
    if(mobile)await p.tap('#scope-archive')
    else await p.click('#nav-archive')
    await jump.fill('123')
    await jump.press('Enter')
    await p.getByText('实验室服务 '+first,{exact:true}).first().waitFor()
    assert.equal(urls.at(-1).page,'123')
    assert.equal(urls.at(-1).scope,undefined)
    assert.equal(urls.at(-1).snapshot,String(Date.parse(now)))
    assert.equal(urls.at(-1).keyword,undefined)
    if(mobile)await p.tap('#archive-next')
    else await p.click('button[aria-label="下一页"]')
    await p.getByText('实验室服务 '+next,{exact:true}).first().waitFor()
    assert.equal(urls.at(-1).afterTime,String(Date.parse(now)))
    assert.equal(urls.at(-1).afterId,''+(next+1))
    console.log('PASS',mobile?'H5':'Web','ledger',urls.length,'reads')
  }catch(e){
    console.log(e.message,issues,urls.slice(-2))
    console.log((await p.innerText('body')).slice(0,200))
    await p.screenshot({path:out+'/'+(mobile?'h5':'web')+'-failed.png'})
    process.exitCode=1
  } finally { await p.close() }
}
await browser.close()
assert.deepEqual(issues,[])
