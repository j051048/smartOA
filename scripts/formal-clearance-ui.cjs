// Only compiled web assets and a loopback-only isolated API. Sessions never go to disk.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const runtime=path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
let browser,step='setup'
async function main(){
 let body=''
 for await (const chunk of process.stdin) body+=chunk
 const {port,token,id,claimNo,reject}=JSON.parse(body)
 assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![8080,5173,5174].includes(port))
 assert.ok(Number.isSafeInteger(id)&&id>0)
 const base='http://127.0.0.1:'+port,dist=path.resolve('apps/web/dist')
 const out='.local/verification/formal/'
 const root='/api/v1/claims/'+id
 browser=await chromium.launch({channel:'msedge',headless:true})
 const p=await browser.newPage({viewport:{width:1540,height:1130},serviceWorkers:'block'})
 p.setDefaultTimeout(14000)
 let error
 p.on('pageerror',()=>error='page error')
 await p.route('**/*',async route=>{
   const r=route.request(),u=new URL(r.url())
   if(u.origin!==base||u.username||u.password)return route.abort()
   if(u.pathname.startsWith('/api/v1/')){
     if(r.method()!=='GET' && !(r.method()==='POST' && [root+'/clearance',root+'/decisions'].includes(u.pathname)))return route.abort()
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
 await p.click('#nav-pending')
 await p.fill('#claim-search',claimNo)
 await p.click('tr[data-claim-id="'+id+'"] button.claim-open')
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
