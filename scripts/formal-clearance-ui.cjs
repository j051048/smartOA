// Only compiled web assets and a loopback-only isolated API. Sessions never go to disk.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
let browser,step='setup'
async function main(){
 let body=''
 for await (const chunk of process.stdin) body+=chunk
 const {port,token,id,claimNo,reject,readOnly,late,handoverTo,policy}=JSON.parse(body)
 assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![8080,5173,5174].includes(port))
 assert.ok(Number.isSafeInteger(id)&&id>0)
 const base='http://127.0.0.1:'+port,dist=path.resolve('apps/web/dist')
 const out='.local/verification/formal/'
 const root='/api/v1/claims/'+id
 const transfer='/api/v1/admin/approval-center/finance-handover'
 const policies='/api/v1/admin/material-policies'
 browser=await chromium.launch({channel:'msedge',headless:true})
 const p=await browser.newPage({viewport:{width:1540,height:1130},serviceWorkers:'block'})
 p.setDefaultTimeout(14000)
 let error
 p.on('pageerror',()=>error='page error')
 await p.route('**/*',async route=>{
   const r=route.request(),u=new URL(r.url())
   if(u.origin!==base||u.username||u.password)return route.abort()
   if(u.pathname.startsWith('/api/v1/')){
     const allowed=policy?[policies,policies+'/preview']:handoverTo?[transfer]:[root+'/clearance',root+'/decisions']
     if(r.method()!=='GET' && (readOnly || !(r.method()==='POST' && allowed.includes(u.pathname))))return route.abort()
     const response=await route.fetch({maxRedirects:0})
     if(!response.ok())error='HTTP '+response.status()+' '+u.pathname
     return route.fulfill({response})
   }
   const file=path.resolve(dist,u.pathname==='/'?'index.html':u.pathname.slice(1))
   if(!file.startsWith(dist+path.sep)||!fs.existsSync(file))return route.abort()
   return route.fulfill({path:file})
 })
 await p.addInitScript(t=>sessionStorage.setItem('campus-office.v1.session',t),token)
 async function shot(name,selector){
   await p.locator(selector).first().evaluate(el=>el.scrollIntoView({block:'center'}))
   await p.waitForTimeout(330)
   await p.screenshot({path:out+name+'.png',animations:'disabled'})
 }
 step='open pending'
 await p.goto(base+'/')
 if(policy){
   step='policy batch and undo'
   await p.click('#nav-policies')
   const allPending=async operation=>{
     await p.click('#policy-batch')
     await p.selectOption('#batch-category','all')
     await p.selectOption('#batch-status','pending')
     assert.equal(await p.locator('.batch-choice').count(),5)
     await p.check('#batch-select')
     await p.selectOption('#batch-operation',operation)
     if(operation==='set')await p.selectOption('#batch-material','minutes')
     await p.waitForSelector('#batch-apply:enabled')
     if(operation==='confirm')await shot('policy-batch','#batch-editor')
     await p.click('#batch-apply')
     await p.waitForSelector('#batch-editor',{state:'hidden'})
   }
   await allPending('set')
   await p.click('#batch-undo')
   await p.locator('.el-message').first().waitFor({state:'hidden'})
   await allPending('confirm')
   step='policy preview with active draft'
   await p.click('#policy-preview')
   await p.waitForSelector('#policy-impact')
   assert.ok(Number(await p.locator('[data-impact="drafts"] b').innerText())>=1)
   await p.locator('.el-message').first().waitFor({state:'hidden'})
   await shot('policy-impact','#policy-impact')
   await p.getByRole('button',{name:'返回编辑',exact:true}).click()
   assert.match(await p.innerText('#policy-version'),new RegExp('V'+policy+'\\b'))
   await p.click('#policy-publish')
   await p.waitForSelector('#policy-impact')
   const released=p.waitForResponse(r=>r.url()===base+policies && r.request().method()==='POST')
   await p.getByRole('button',{name:'确认按正式制度发布',exact:true}).click()
   const data=await (await released).json()
   assert.equal(data.version,policy+1)
   assert.ok(data.rules.every(r=>r.confirmed))
   assert.ok(!error,error)
   console.log('PASS Web bulk change and undo, confirm 5 bands, preview, cancel and publish once')
   return
 }
 if(handoverTo){
   step='archive finance handover'
   await p.click('#nav-approvals')
   await p.click('#approvals-finance')
   await p.fill('input[aria-label="查询财务风险交接"]',claimNo)
   await p.locator('.handover [data-revision="'+id+'"]').check()
   assert.ok((await p.innerText('.handover tr.selected')).includes('已归档'))
   await p.selectOption('#finance-transfer-to',String(handoverTo))
   const reason='已归档凭证的补充核查，保留原签名和预算流水。'
   await p.fill('#finance-transfer-reason',reason)
   await shot('handover','.handover')
   await p.click('#finance-transfer-save')
   const saved=p.waitForResponse(r=>r.url()===base+transfer&&r.request().method()==='POST')
   await p.click('.el-message-box .el-button--primary')
   const response=await saved
   const result=await response.json()
   assert.equal(response.status(),200,'交接未成功 HTTP '+response.status()+' '+(result.message??result.code??''))
   assert.ok(result.tasks.some(t=>t.revisionId===id && t.ownerId===handoverTo))
   await p.click('#approvals-history')
   await p.locator('.approval-center td').filter({hasText:reason}).first().waitFor()
   assert.ok(!error,error)
   console.log('PASS Web archived follow-up transfer and audit entry')
   return
 }
 await p.click('#nav-pending')
 await p.fill('#claim-search',claimNo)
 await p.click('tr[data-claim-id="'+id+'"] button.claim-open')
 step='approval summary'
 await p.waitForSelector('#approval-brief .signals button.red')
 await p.click('.approval-phrases button:first-child')
 assert.equal(await p.inputValue('#opinion'),'情况属实，同意')
 if(late){
   assert.equal(readOnly,true)
   await p.getByText(/请当前财务负责人完成跟进后刷新/).first().waitFor()
   assert.ok(await p.isDisabled('#approve'))
   assert.ok(await p.isEnabled('#reject'))
   assert.equal(await p.locator('#approve-next,#finance-review,.inspect').count(),0)
   assert.ok(!error,error)
   console.log('PASS Web late recognition blocks third approval but preserves return')
   return
 }
 if(readOnly){
   await p.click('#approval-brief [data-section="voucher"]')
   await p.click('#approval-brief .rows button.red')
   await p.waitForSelector('#approval-brief .annotation.high[aria-pressed="true"]')
   assert.ok((await p.innerText('#approval-brief .risk-headline')).includes('预警'))
   assert.equal(await p.locator('[data-clearance],#finance-review').count(),0)
   await shot('head-brief','#approval-brief')
   assert.ok(!error,error)
   console.log('PASS Web head receipt warning, readonly original and approval suggestion')
   return
 }
 await shot('finance-brief','#approval-brief')
 step='read finance review'
 await p.waitForSelector('[data-check^="receipt-"]')
 assert.ok(await p.isDisabled('#approve'))
 if(reject){
   await shot('returned','[data-clearance]')
 }else{
   step='verify changed attachments'
   const diff=await p.innerText('[data-resubmission="2"]')
   assert.ok(diff.includes('替换')&&diff.includes('保留')&&diff.includes('1800'))
   await shot('comparison','.revisions')
   step='clear open checks'
   const keys=await p.locator('[data-check]:has(select)').evaluateAll(nodes=>nodes.map(n=>n.dataset.check))
   for(const key of keys){
     const el=p.locator('[data-check="'+key+'"]')
     await el.locator('select').selectOption('manual')
     await el.locator('textarea').fill('已对照更正后的签收单、发票与明细，合计均为 2000 元。已核对设备单价预警。')
     const ok=p.waitForResponse(r=>r.url()===base+root+'/clearance'&&r.request().method()==='POST')
     await el.getByText('保存意见').click()
     assert.equal((await ok).status(),200)
     await el.locator('.record').waitFor({state:'visible'})
   }
   await p.waitForSelector('#approve:enabled')
   await shot('cleared','[data-clearance]')
 }
 step='decide'
 await p.fill('#opinion',reject?'签收单与发票金额不一致，请补交更正原件。':'补正原件已核实，确认提交分管领导审批。')
 await p.click(reject?'#reject':'#approve')
 const saved=p.waitForResponse(r=>r.url()===base+root+'/decisions')
 await p.click('.el-message-box .el-button--primary')
 const result=await (await saved).json()
 assert.equal(result.state,reject?'rejected':'in_review')
 if(!reject)assert.equal(result.stage,3)
 assert.ok(!error,error)
 console.log('PASS Web '+(reject?'risk gate and return':'replacement diff, financial clearance and approval'))
}
main().catch(err=>{console.error(step,err.message.slice(0,380));process.exitCode=1}).finally(()=>browser?.close())
