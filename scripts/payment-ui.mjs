// Built Web app and real API. Only requests made by the isolated approval-check
// fixture are allowed, including one explicitly armed action at a time.
import {strict as assert} from 'node:assert'
import {existsSync,readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const dist=path.resolve('apps/web/dist'),out='.local/verification/approvals'

export async function paymentUi({origin,tokens,claim,cashierId,bankRef,day,receipt,entry,read}){
  const url=new URL(origin)
  assert.equal(origin,'http://127.0.0.1:'+process.env.CAMPUS_PORT+'/api/v1/')
  assert.ok(Number(url.port)>1024&&![5173,5174,8080,15173,15174,18180,18181].includes(Number(url.port)))
  const status=await fetch(origin+'status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.equal((await status.json()).mode,'local')
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let step='initialization',armed,failed
  async function open(who,batch){
    step='open '+who
    const p=await browser.newPage({viewport:{width:1500,height:1000},serviceWorkers:'block'})
    p.setDefaultTimeout(14000)
    p.on('pageerror',()=>{failed ||= 'page error'})
    if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url())
      try{
        assert.ok(u.origin===url.origin&&!u.username&&!u.password)
        if(req.method()==='POST'){
          assert.ok(armed&&armed.p===p&&armed.url===u.href)
          if(armed.check)armed.check(req.postDataJSON())
          armed=null
        }else assert.ok(['GET','HEAD'].includes(req.method()))
        if(req.url().startsWith(origin)){
          const response=await route.fetch({maxRedirects:0,timeout:12000})
          if(!response.ok())failed ||= 'HTTP '+response.status()+' '+u.pathname
          return await route.fulfill({response})
        }
        const file=path.resolve(dist,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1)))
        assert.ok(file.startsWith(dist+path.sep)&&existsSync(file))
        await route.fulfill({path:file})
      }catch{
        if(!p.isClosed())failed ||= 'blocked '+req.method()+' '+u.pathname
        await route.abort().catch(()=>{})
      }
    })
    await p.addInitScript(({host,token})=>{
      if(location.origin===host)sessionStorage.setItem('campus-office.v1.session',token)
    },{host:url.origin,token:tokens[who]})
    await p.goto(url.origin+'/')
    await p.click('#nav-payments')
    if(batch){
      await p.click('#pay-batches')
      await p.fill('#pay-search',claim.claimNo)
      await p.click('#pay-open-'+batch.id)
    }
    return p
  }
  async function photo(p,name){
    await p.locator('.el-message:visible').first().waitFor({state:'hidden'})
    assert.equal(await p.locator('input[type=password]:visible').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'viewport overflow')
    const text=await p.innerText('body')
    assert.ok(!Object.values(tokens).some(t=>text.includes(t)))
    assert.ok(!failed)
    await p.screenshot({path:out+'/pay-'+name+'.png',animations:'disabled'})
  }
  async function download(p,selector,name){
    step='download '+name
    const [file]=await Promise.all([p.waitForEvent('download'),p.click(selector)])
    assert.equal(file.suggestedFilename(),name)
    return readFileSync(await file.path())
  }
  async function post(p,endpoint,check,selector='#pay-submit'){
    step=endpoint
    const target=origin+'payments/'+endpoint
    armed={url:target,p,check}
    const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&r.url()===target),p.click(selector)])
    assert.ok(response.ok()&&!armed&&!failed)
    return response.json()
  }
  try{
    let p=await open('finance')
    const note='教研采购 · 批次核对'
    step='select archived claim'
    await p.click('#pay-waiting')
    await p.fill('#pay-search',claim.claimNo)
    await p.check('#pay-select-'+claim.id)
    await p.click('#pay-create')
    await p.selectOption('#pay-cashier',String(cashierId))
    await p.fill('#pay-note',note)
    await photo(p,'create')
    const {id}=await post(p,'batches',body=>{
      assert.ok(body.requestId)
      assert.deepEqual(body,{revisionIds:[claim.id],requestId:body.requestId,cashierId,note})
    })
    const batch=(await read()).batches.find(b=>b.id===id)
    assert.equal(batch.items.length,1)
    const item=batch.items[0]
    assert.equal(item.revisionId,claim.id)
    const prefix='items/'+item.id+'/'
    p=await open('principal',batch)
    await p.fill('#pay-opinion','凭证一致，同意付款')
    await photo(p,'approve')
    await post(p,'batches/'+id+'/decision',b=>assert.equal(b.approve,true),'#pay-approve')
    p=await open('newfinance',batch)
    await p.click('#pay-register-'+item.id)
    await p.fill('#pay-bank-ref',bankRef)
    await p.fill('#pay-bank-amount','128.50')
    await p.fill('#pay-date',day)
    await photo(p,'register')
    await post(p,prefix+'register',b=>assert.ok(b.success&&b.bankRef===bankRef&&b.paidOn===day&&b.bankAmountCents===12850))
    await p.click('#pay-receipt-'+item.id)
    await p.setInputFiles('#pay-file',{name:'银行回单.pdf',mimeType:'application/pdf',buffer:receipt})
    await post(p,prefix+'receipt')
    p=await open('finance',batch)
    await p.click('#pay-post-'+item.id)
    assert.deepEqual(await download(p,'.pay-detail .claim-summary button.action-link','银行回单.pdf'),receipt)
    await p.fill('#pay-debit',entry.debitCode)
    await p.fill('#pay-credit',entry.creditCode)
    await p.fill('#pay-date',entry.entryDate)
    await p.fill('#pay-summary',entry.summary)
    await photo(p,'post')
    await post(p,prefix+'post',b=>assert.deepEqual(b,{version:b.version,...entry}))
    p=await open('finance')
    step='reconciliation'
    await p.click('#pay-check')
    await p.fill('#pay-search',claim.claimNo)
    const row=p.locator('#pay-row-'+claim.id)
    await row.waitFor()
    assert.ok((await row.innerText()).includes('已对平'))
    await photo(p,'reconciled')
    const workbook=await download(p,'#pay-export','会计凭证与四方对账.xlsx')
    console.log('PASS Web finance batch -> principal -> cashier register + receipt -> posting -> reconciliation',claim.archiveNo)
    return {id:item.id,workbook}
  }catch(error){
    console.error('FAIL Web payment',step,failed||error.name)
    throw error
  }finally{await browser.close()}
}
