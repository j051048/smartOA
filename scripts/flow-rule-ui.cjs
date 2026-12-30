// Only the synthetic approval-check fixture may publish one rule and simulate it.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const port=Number(process.env.CAMPUS_PORT)
const origin='http://127.0.0.1:'+port,dist=path.resolve('apps/web/dist')
const out='.local/verification/approvals',center='/api/v1/admin/approval-center'
let browser,step='isolated fixture',failure=''

async function main(){
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&![5173,5174,8080,15173,15174,18180,18181].includes(port))
  const {tokens,unitId,ownerId,coId,name}=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))
  assert.ok(tokens.root&&typeof name==='string'&&name.trim()===name&&name.length>0&&name.length<=40)
  for(const id of [unitId,ownerId,coId])assert.ok(Number.isSafeInteger(id)&&id>0)
  assert.notEqual(ownerId,coId)
  const status=await fetch(origin+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok&&(await status.json()).mode==='local')
  fs.mkdirSync(out,{recursive:true})
  const reason='小额采购报账由部门会签后交财务审批'
  const rule={id:0,version:0,unitId,name,category:'procurement',enabled:true,minCents:12850,maxCents:20000,
    stages:[1,2],coSigners:[{stage:1,userId:coId}]}
  const preview={ownerId,category:'procurement',amountCents:12850}
  step='launch Edge'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await browser.newPage({viewport:{width:1480,height:1060},serviceWorkers:'block'})
  p.setDefaultTimeout(16000)
  p.on('pageerror',()=>{failure ||= 'page error'})
  if(p.routeWebSocket)await p.routeWebSocket('**/*',s=>s.close())
  let allowedPost
  await p.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url())
    try{
      assert.ok(u.origin===origin&&!u.username&&!u.password)
      if(r.method()==='POST'){
        assert.ok(allowedPost&&u.pathname===allowedPost.path&&!u.search)
        assert.deepEqual(r.postDataJSON(),allowedPost.value)
        allowedPost=null
      }else assert.ok(['GET','HEAD'].includes(r.method()))
      if(u.pathname.startsWith('/api/v1/')){
        const response=await route.fetch({maxRedirects:0,timeout:15000})
        if(!response.ok())failure ||= 'API HTTP '+response.status()+' '+u.pathname
        assert.ok(response.ok())
        return await route.fulfill({response})
      }
      const file=path.resolve(dist,u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1)))
      assert.ok(file.startsWith(dist+path.sep)&&fs.statSync(file).isFile())
      return await route.fulfill({path:file})
    }catch{
      if(!p.isClosed())failure ||= 'blocked request '+r.method()+' '+u.pathname
      await route.abort().catch(()=>{})
    }
  })
  await p.addInitScript(({origin,token})=>{
    if(location.origin===origin)sessionStorage.setItem('campus-office.v1.session',token)
  },{origin,token:tokens.root})
  const result=async(method,path,act)=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()===method&&r.url()===origin+path),act()])
    assert.ok(response.ok()&&!allowedPost)
    return response.json()
  }
  step='load rule editor'
  const root=await result('GET','/api/v1/auth/me',()=>p.goto(origin+'/'))
  assert.ok(root.roles.includes('super_admin'))
  const initial=await result('GET',center,()=>p.click('#nav-approvals'))
  assert.ok(!initial.rules.some(r=>r.unitId===unitId&&r.name===name))
  await p.click('#approvals-rules:enabled')
  await p.selectOption('#approval-unit',String(unitId))
  await p.waitForFunction(id=>document.querySelector('#rule-owner option[value="'+id+'"]'),ownerId)
  await p.click('#rule-new')
  await p.fill('#rule-name',name)
  await p.selectOption('#rule-category',rule.category)
  await p.fill('#rule-min','128.50')
  await p.fill('#rule-max','200')
  await p.uncheck('#rule-stage-3')
  await p.uncheck('#rule-stage-4')
  await p.selectOption('#rule-co-1',String(coId))
  await p.fill('#rule-reason',reason)
  step='publish rule'
  await p.click('#rule-save')
  allowedPost={path:center+'/rules',value:{...rule,reason}}
  const data=await result('POST',allowedPost.path,()=>p.click('.el-message-box__btns .el-button--primary'))
  const saved=data.rules.find(r=>r.unitId===unitId&&r.name===name)
  assert.ok(saved?.id>0)
  assert.deepEqual(saved,{...rule,id:saved.id,version:1})
  await p.waitForSelector('[data-rule="'+saved.id+'"]')
  step='simulate lower bound'
  await p.selectOption('#rule-owner',String(ownerId))
  await p.selectOption('#rule-preview-category',preview.category)
  await p.fill('#rule-amount','128.50')
  allowedPost={path:center+'/preview',value:preview}
  const plan=await result('POST',allowedPost.path,()=>p.click('#rule-preview'))
  assert.equal(plan.ruleName,name)
  assert.deepEqual(plan.steps.map(s=>[s.stage,s.kind]),[[1,'primary'],[1,'co'],[2,'primary']])
  assert.equal(plan.steps[1].userId,coId)
  assert.equal(new Set([ownerId,...plan.steps.map(s=>s.userId)]).size,4)
  await p.waitForSelector('#rule-path')
  const text=await p.innerText('#rule-path')
  assert.ok(text.includes(name)&&plan.steps.every(s=>text.includes(s.name)))
  step='verify rendered path'
  await p.locator('.el-message,.el-message-box').first().waitFor({state:'hidden'})
  assert.ok(!(await p.innerText('body')).includes(tokens.root))
  assert.equal(await p.locator('input[type=password]').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.locator('.approval-center').screenshot({path:out+'/flow-rule.png',animations:'disabled'})
  assert.ok(!failure)
  console.log('PASS Web approval rule publish, department countersign and inclusive lower bound preview',saved.id)
}

main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/flow-rule-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
