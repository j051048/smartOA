// Exercise the isolated approval pilot in Edge. Receive its short-lived sessions via stdin.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const port=Number(process.env.CAMPUS_PORT)
assert.ok(Number.isInteger(port) && port>1024 && port<=65535 && ![5173,5174,8080].includes(port))
const out='.local/verification/approvals',api='http://127.0.0.1:'+port,web='http://127.0.0.1:5173'
const center='admin/approval-center'
const allowedPost=/^\/api\/v1\/admin\/(?:staff-import\/(?:preview|confirm)|approval-center\/(?:routes|delegates(?:\/\d+\/revoke)?|handover))$/
let browser,input,step='pilot configuration',failure=''

async function pageFor(user) {
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:1510,height:1150},deviceScaleFactor:1})
  p.setDefaultTimeout(15000)
  p.on('pageerror',()=>{failure ||= 'page script error'})
  if(p.routeWebSocket) await p.routeWebSocket('**/*',socket=>{
    if(new URL(socket.url()).origin===web.replace('http:','ws:')) socket.connectToServer()
    else socket.close()
  })
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method()
    const business=url.pathname.startsWith('/api/v1/')
    const allowed=url.origin===web
    if(!allowed || url.username || url.password || (!['GET','HEAD'].includes(method) &&
        !(method==='POST' && (allowedPost.test(url.pathname) || url.pathname==='/api/v1/claims/'+input.claimId+'/decisions')))) {
      failure ||= 'blocked unexpected request '+(business?url.pathname:'asset')
      return route.abort()
    }
    try {
      const options={maxRedirects:0,timeout:15000}
      if(business) options.url=api+url.pathname+url.search
      const response=await route.fetch(options)
      const code=response.status()
      if(code>=300 && code<400 && code!==304) {
        failure ||= 'blocked redirect'
        return route.abort()
      }
      if(business && code>=400) failure ||= 'API HTTP '+code+' '+url.pathname
      await route.fulfill({response})
    } catch {
      if(!p.isClosed() && business) failure ||= 'local route failure'
      await route.abort().catch(()=>{})
    }
  })
  await p.addInitScript(({origin,token})=>{
    if(location.origin===origin) sessionStorage.setItem('campus-office.v1.session',token)
  },{origin:web,token:input.tokens[user]})
  const auth=await result(p,'GET','auth/me',()=>p.goto(web+'/'))
  if(user==='root')assert.ok(auth.roles.includes('super_admin'))
  else assert.equal(auth.id,input.agentId)
  return p
}

async function result(p,method,endpoint,action=async()=>{}) {
  const [response]=await Promise.all([
    p.waitForResponse(r=>r.request().method()===method && new URL(r.url()).pathname==='/api/v1/'+endpoint),action()
  ])
  assert.equal(response.status(),200)
  return response.json()
}

async function photo(p,name) {
  await p.evaluate(()=>window.scrollTo(0,0))
  await p.waitForTimeout(480)
  await p.locator('.el-message:visible, uni-toast:visible').first().waitFor({state:'hidden'})
  assert.equal(await p.locator('#login:visible, #wechat-login:visible, input[type="password"]:visible').count(),0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
}


async function submit(p,button,endpoint,reason) {
  await p.click(button)
  if(reason) await p.fill('.el-message-box input',reason)
  const saved=await result(p,'POST',endpoint,()=>p.click('.el-message-box__btns .el-button--primary'))
  await p.locator('.el-message-box:visible').first().waitFor({state:'hidden'})
  return saved
}

function checkTask(data,owner,effective=owner) {
  const task=data.tasks.find(t=>t.module==='claim' && t.objectId===input.claimId && t.stage===1)
  assert.ok(task?.current)
  assert.equal(task.no,input.claimNo)
  assert.equal(task.unitId,input.unitId)
  assert.equal(task.userId,owner)
  assert.equal(task.effectiveId,effective)
}

function checkRoute(data,head) {
  const route=data.routes.find(r=>r.unitId===input.unitId)
  assert.deepEqual(route.approvers,[head,null,input.leaderId,null])
  checkTask(data,input.headId)
  return route.version
}

async function staff(p) {
  step='download spreadsheet template'
  await p.click('#approvals-import')
  const [download]=await Promise.all([p.waitForEvent('download'),p.click('#staff-template')])
  assert.match(download.suggestedFilename(),/\.xlsx$/)
  assert.equal(await download.failure(),null)
  step='preview spreadsheet'
  await p.waitForSelector('#staff-file:enabled')
  // A path-backed File omits its bytes from intercepted Chromium multipart requests.
  const file={name:'staff.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:fs.readFileSync(input.excel)}
  const preview=await result(p,'POST','admin/staff-import/preview',()=>p.setInputFiles('#staff-file',file))
  assert.ok(preview.valid===1 && preview.total===1 && preview.invalid===0 && preview.digest)
  const row=preview.rows[0]
  assert.ok(!('password' in row) && !row.errors.length)
  assert.ok((await p.innerText('[data-import-row="'+row.row+'"]')).includes(row.username))
  await photo(p,'web-staff-preview')
  step='confirm staff and reload directory'
  const [directory,created]=await Promise.all([
    result(p,'GET','admin/directory'),
    submit(p,'#staff-confirm','admin/staff-import/confirm')
  ])
  assert.equal(created.created,1)
  assert.ok(directory.users.some(user=>user.id===created.userIds[0] && user.username===row.username))
  await p.waitForSelector('#staff-result')
  await p.waitForSelector('#approvals-routes:enabled')
  await p.click('#staff-result button')
  console.log('PASS downloaded template, single-row Excel preview, confirmed staff and refreshed directory')
}

async function routes(p,version) {
  const {unitId,headId,agentId,leaderId}=input
  step='select department'
  await p.selectOption('#approval-unit',String(unitId))
  await p.waitForFunction(id=>document.querySelector('#approval-stage-1')?.value===String(id),headId)
  // The UI disables unchanged saves. Change the head, then restore it and verify the existing task each time.
  for(const head of [agentId,headId]) {
    step=head===agentId?'change route':'restore route'
    await p.selectOption('#approval-stage-1',String(head))
    await p.selectOption('#approval-stage-2',{index:0})
    await p.selectOption('#approval-stage-3',String(leaderId))
    await p.selectOption('#approval-stage-4',{index:0})
    await p.fill('#route-reason',head===headId?'教研活动结束，恢复原负责人审批':'教研活动期间调整部门负责人')
    const data=await submit(p,'#route-save',center+'/routes')
    const next=checkRoute(data,head)
    assert.ok(next>version)
    version=next
    if(head===headId) {
      await p.click('.approval-center .preview summary')
      await photo(p,'web-approval-routes')
      return data.now
    }
  }
}

function shift(value,minutes) {
  return new Date(Date.parse(value.slice(0,16)+'Z')+minutes*60000).toISOString().slice(0,16)
}

async function proxies(p,now) {
  const {unitId,headId,agentId}=input
  step='activate temporary delegation'
  await p.click('#approvals-proxies')
  await p.selectOption('#proxy-stage','1')
  await p.selectOption('#proxy-user',String(headId))
  await p.selectOption('#proxy-agent',String(agentId))
  await p.fill('#proxy-start',shift(now,-1))
  await p.fill('#proxy-end',shift(now,90))
  await p.fill('#proxy-reason','部门负责人外出教研，委托同岗人员办理')
  const data=await submit(p,'#proxy-save',center+'/delegates')
  const active=data.delegates.find(d=>d.unitId===unitId && d.stage===1 && d.userId===headId &&
    d.agentId===agentId && d.status==='active')
  assert.ok(active)
  checkTask(data,headId,agentId)
  await photo(p,'web-approval-proxy')
  step='revoke temporary delegation'
  const revoked=await submit(p,'[data-delegate="'+active.id+'"] .proxy-revoke',
    center+'/delegates/'+active.id+'/revoke','教研结束，恢复本人审批')
  assert.ok(revoked.delegates.some(d=>d.id===active.id && d.status==='revoked'))
  checkTask(revoked,headId)
  console.log('PASS changed and restored route, active proxy and revocation reassign pending item')
}

async function handover(p) {
  step='transfer current claim'
  await p.click('#approvals-transfer')
  await p.fill('input[aria-label="查询在途审批"]',input.claimNo)
  await p.getByRole('checkbox',{name:input.claimNo+' 第1级',exact:true}).check()
  assert.equal(await p.locator('.transfer-check:checked').count(),1)
  await p.selectOption('#transfer-to',String(input.agentId))
  const reason='本笔报账由同岗负责人接手，其他审批保持不变'
  await p.fill('#transfer-reason',reason)
  await photo(p,'web-approval-handover')
  const data=await submit(p,'#transfer-save',center+'/handover')
  checkTask(data,input.agentId)
  await p.click('#approvals-history')
  await p.locator('.approval-center td').filter({hasText:reason}).first().waitFor()
  await photo(p,'web-approval-history')
  await p.close()
  console.log('PASS single-item handover and visible audit record')
}

async function approve() {
  step='agent opens transferred task'
  const p=await pageFor('agent')
  await p.click('#nav-pending')
  await p.fill('#claim-search',input.claimNo)
  const path='claims/'+input.claimId
  const claim=await result(p,'GET',path,()=>p.click('tr[data-claim-id="'+input.claimId+'"] button.claim-open'))
  assert.ok(claim.stage===1 && claim.canDecide && claim.claimNo===input.claimNo)
  step='agent approves'
  const opinion='已接收交接并核对报账材料，同意转财务审核。'
  await p.fill('#opinion',opinion)
  await photo(p,'web-approval-received')
  const saved=await submit(p,'#approve',path+'/decisions')
  assert.equal(saved.state,'in_review')
  assert.equal(saved.stage,2)
  assert.equal(saved.records.at(-1).opinion,opinion)
  assert.equal(saved.records.at(-1).decision,'approved')
  await p.waitForSelector('#opinion',{state:'hidden'})
  console.log('PASS recipient approved transferred claim at stage 1, now pending finance',saved.id)
}

async function main() {
  let payload=''
  process.stdin.setEncoding('utf8')
  for await(const part of process.stdin) payload+=part
  input=JSON.parse(payload.replace(/^\uFEFF/,''))
  assert.ok(input.tokens.root && input.tokens.agent && input.claimNo)
  for(const key of ['unitId','headId','agentId','leaderId','claimId'])
    assert.ok(Number.isSafeInteger(input[key]) && input[key]>0)
  assert.ok(path.isAbsolute(input.excel) && /\.xlsx$/i.test(input.excel) && fs.statSync(input.excel).isFile())
  const status=await fetch(api+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(10000)})
  assert.ok(status.ok && (await status.json()).mode==='local')
  fs.mkdirSync(out,{recursive:true})
  step='start Edge and open approval center'
  browser=await chromium.launch({channel:'msedge',headless:true})
  const p=await pageFor('root')
  const initial=await result(p,'GET',center,()=>p.click('#nav-approvals'))
  const version=checkRoute(initial,input.headId)
  await staff(p)
  const now=await routes(p,version)
  await proxies(p,now)
  await handover(p)
  await approve()
  assert.ok(!failure)
}

// Keep the session credentials and uploaded account data out of the test logs.
main().catch(error=>{
  console.error('FAIL',step,failure||error.name,error.stack?.match(/approval-ui\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
}).finally(async()=>{await browser?.close()})
