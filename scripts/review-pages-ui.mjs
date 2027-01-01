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
const leader={id:42, name:'张老师', username:'test', unitId:1, unitName:'教学部', roles:['school_leader'],enabled:true}
const now='2026-12-15T01:00:00Z'

const issues=[], urls=[], decisions=[]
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
async function pageFor(mobile,role){
  const user=role ? {...leader,roles:[role]} : leader
  const page=await browser.newPage({viewport:mobile?{width:375,height:812}:{width:1366,height:768},
    serviceWorkers:'block', hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce',locale:'zh-CN'})
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>issues.push(e.message))
  if(!mobile)await page.addInitScript(()=>sessionStorage.setItem('campus-office.v1.session','offline-ledger'))
  const root=path.resolve(mobile?'apps/miniapp/dist/build/h5':'apps/web/dist')
  const original=role==='finance' && Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=720
    c.height=440
    const g=c.getContext('2d')
    g.fillStyle='white'
    g.fillRect(0,0,c.width,c.height)
    g.fillStyle='#234542'
    g.font='24px sans-serif'
    g.fillText('离线验收模拟发票',250,58)
    g.fillText('场地服务      1      120.00      120.00',95,205)
    return c.toDataURL('image/jpeg').split(',')[1]
  }),'base64')
  const file={id:8,label:'发票',name:'演示票据.pdf',size:12600,code:'invoice'}
  const pending=id=>({...row(id),revision:id,state:'in_review',canDecide:true,stage:role==='finance'?2:4,
    policyName:'教学服务',ruleVersion:3,attachments:[file],
    budget:{state:'held',year:2026,version:3,projectName:'教学经费',projectCode:'JX',heldAt:now,
      warning:false,amountCents:12000,availableAfterCents:36000}})
  const summary=id=>id===2 ? {...brief(id),revision:id,formal:true}
    : {...brief(id),overLimit:1,thresholdCents:12000,discrepancies:1}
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
      if(role==='finance' && endpoint==='claims/2/decisions' && req.method()==='POST'){
        decisions.push(req.postDataJSON())
        return respond({...pending(2),stage:3,canDecide:false})
      }
      if(role && req.method()==='GET'){
        const id=+endpoint.split('/')[1]
        if(endpoint==='claims' && url.searchParams.get('scope')==='pending'){
          const items=(role==='finance' && decisions.length?[1]:[1,2]).map(pending)
          const count=items.length,cents=String(12000*count)
          return respond({page:1,total:count,totalCents:cents,items,briefs:{1:summary(1),2:summary(2)},
            board:{units:[{name:'教学部',count,cents}],counts:{all:count,risk:1},focus:null}})
        }
        if(endpoint==='claims/'+id)return respond(pending(id))
        if(endpoint==='claims/'+id+'/brief')return respond(summary(id))
        if(endpoint==='claims/2/resubmissions')return respond({items:[{revision:2,reason:'请补齐票据',
          note:'已更新',before:{...pending(2),amountCents:14000},after:pending(2),
          files:[{change:'replaced',before:'原票.pdf',after:file.name}]}]})
        if(endpoint==='claims/'+id+'/material-previews')return respond({items:[]})
        if(endpoint==='claims/'+id+'/clearance')return respond({...summary(id),items:[],history:[],outstanding:0})
        if(endpoint==='claims/'+id+'/joint-review')return respond({status:'not_run',claimAmountCents:12000,
          policyName:'教学服务',ruleVersion:3,editVersion:0,token:'a'.repeat(64),confirmed:false,canConfirm:false,
          history:[],requirements:[],findings:[],documents:[{...file,state:'not_run',kind:'invoice',pages:0,
            amountCents:null,buyer:null,seller:null,date:null,duplicateOf:null,corrected:[],notices:[],
            contractReviewed:false,limit:false,evidence:[]}]})
        if(endpoint==='claims/'+id+'/review')return respond({claimAmountCents:12000,status:'warning',
          requiresManualReview:true,thresholdCents:summary(id).thresholdCents,thresholdBasis:'unit_price',editVersion:0,history:[],
          invoiceTotalCents:12000,receiptTotalCents:null,sourceToken:'b'.repeat(64),canEdit:false,
          issues:id===2?[]:[{level:'warning',code:'unit_price_at_or_above_limit',page:1,attachmentId:file.id,
            message:'第 1 项「场地服务」单价 120 元，达到或超过 120 元。'}],
          documents:[{id:file.id,kind:'invoice',pages:1,state:'ready',totalCents:12000,evidence:[],
            number:null,date:null,buyer:null,seller:null,invoiceCode:null,netCents:null,taxCents:null,
            lines:[{name:'场地服务',quantity:'1',unitPrice:'120',unitPriceCents:12000,amountCents:12000,
              taxRate:null,taxCents:null,page:1,line:8,confidence:0.98,box:[.11,.38,.8,.5],evidence:'场地服务 1 120.00'}]}]})
        if(endpoint==='claims/'+id+'/review/8/pages/1' && original)
          return route.fulfill({contentType:'image/jpeg',body:original})
      }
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
for (const role of ['finance','school_leader']){
  const p=await pageFor(false,role)
  try{
    await p.click('#nav-pending')
    await p.click('#review-density')
    assert.equal(await p.getAttribute('#review-density','aria-pressed'),'true')
    if(role==='school_leader'){
      assert.equal(await p.locator('#review-pro').count(),0)
      await p.click('#decision-lens summary')
      await p.locator('#decision-lens input').first().fill('120')
      assert.match(await p.innerText('#decision-lens summary'),/大额 2 笔/)
      assert.match(await p.innerText('[data-decide-id="1"]'),/25\.0%/)
      await p.screenshot({path:out+'/leader-decisions.png'})
      await p.click('[data-decide-id="1"]')
      await p.locator('.claim-summary').waitFor()
    }else{
      assert.equal(await p.locator('#decision-lens').count(),0)
      await p.click('#review-pro')
      const filtered=p.waitForResponse(r=>new URL(r.url()).searchParams.get('keyword')==='实验室')
      await p.fill('#claim-search','实验室')
      await filtered
      await p.click('[data-claim-id="1"] .claim-open')
      const pane=p.locator('.pro-layout')
      await pane.locator('.review-pair img').first().waitFor()
      await pane.focus()
      await p.keyboard.press('Alt+]')
      await p.locator('.risk-info').waitFor()
      await p.keyboard.press('Alt+o')
      await p.waitForFunction(()=>{
        const box=document.querySelector('.review-pair img')?.getBoundingClientRect()
        return box && box.bottom>0 && box.top<innerHeight
      })
      for(const part of ['.queue-nav','.review-dossier','.decision'])
        assert.ok(await pane.locator(part).evaluate(el=>el.scrollWidth<=el.clientWidth+1),part+' overflows')
      assert.ok(await pane.locator('.queue-nav button').evaluateAll(items=>items.every(el=>el.scrollHeight<=el.clientHeight+1)))
      await p.screenshot({path:out+'/finance-pro.png'})
      for(const width of [1160,860,390,1366]){
        await p.setViewportSize({width,height:768})
        await p.waitForFunction(()=>document.querySelector('.review-workspace').clientWidth===innerWidth)
        for(const part of ['.el-drawer__header','.el-drawer__body'])
          assert.ok(await p.locator('.review-workspace '+part).evaluate(el=>el.scrollWidth<=el.clientWidth+1),part+' overflows at '+width)
      }
      await pane.focus()
      await p.keyboard.press('Alt+ArrowDown')
      await p.locator('[data-queue="2"][aria-current=true]').waitFor()
      await p.locator('.revisions .delta').first().waitFor()
      await p.click('#review-corrections')
      assert.equal(await p.locator('.revisions .delta').count(),2)
      await pane.focus()
      await p.keyboard.press('Alt+ArrowUp')
      await p.locator('[data-queue="1"][aria-current=true]').waitFor()
      await p.locator('#opinion').press('Alt+ArrowDown')
      assert.match(await p.innerText('.decision'),/BX-1/)
      await p.selectOption('select[aria-label="选择补正模板"]','0')
      assert.equal(await p.inputValue('#return-file'),'1')
      assert.match(await p.innerText('#return-point option:checked'),/第 1 页第 8 行/)
      await p.click('#return-item-save')
      await p.click('#reject')
      await p.locator('.el-message-box').getByText('取消',{exact:true}).click()
      await p.click('#next-claim')
      await p.locator('.el-message-box').getByText('继续填写',{exact:true}).click()
      assert.match(await p.innerText('.decision'),/BX-1/)
      await p.click('#review-layout')
      await p.locator('.pro-layout').waitFor({state:'detached'})
      await p.click('#review-layout')
      await p.locator('#return-items').getByText('移除',{exact:true}).click()
      await p.click('#next-claim')
      await p.click('#approve-next')
      const confirm=p.locator('.el-message-box').getByText('确认同意',{exact:true})
      await confirm.waitFor()
      assert.deepEqual(decisions,[])
      await confirm.click()
      await p.locator('[data-queue="1"][aria-current=true]').waitFor()
      assert.equal(decisions.length,1)
      assert.equal(decisions[0].decision,'approved')
      assert.equal(await p.inputValue('#claim-search'),'实验室')
    }
    console.log('PASS Web',role,'review workspace')
  }catch(e){
    console.log(e.message,issues,(await p.innerText('body')).slice(-520))
    await p.screenshot({path:out+'/'+role+'-failed.png'})
    process.exitCode=1
  } finally {await p.close()}
}
for (const mobile of process.argv.includes('--workspace-only')?[]:[false,true]){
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
