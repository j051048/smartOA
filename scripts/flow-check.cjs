// One local pilot claim. The miniapp transport calls the API and Edge operates the real Web UI.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const runtime = path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(fs.existsSync(runtime) ? runtime : 'playwright')
const web = 'http://127.0.0.1:5173/'
const url = 'http://127.0.0.1:8080/api/v1/'
const accounts = new Map(fs.readFileSync(path.join(root,'.local/campus-accounts.txt'),'utf8').trim().split(/\r?\n/).map(row=>row.split('\t')))
const out = path.join(root,'.local','verification')
fs.mkdirSync(out,{recursive:true})
let step='start'
function miniapp(operation,id) {
  step = 'miniapp ' + operation
  const command = ['apps/miniapp/scripts/accept.mjs', operation]
  if(id) command.push(String(id))
  const result = JSON.parse(execFileSync(process.execPath,command,{cwd:root,encoding:'utf8'}))
  console.log(step,result.id,result.state,'R'+result.revision,result.claimNo)
  return result
}
async function request(route, token, body, expected=200) {
  const options = {headers:{},redirect:'error',signal:AbortSignal.timeout(10000)}
  if (token) options.headers.Authorization = 'Bearer '+ token
  if (body) {
    options.body=JSON.stringify(body)
    options.method='POST'
    options.headers['Content-Type']='application/json'
  }
  const res=await fetch(url+route,options)
  assert.equal(res.status,expected, route+' expected '+expected+' got '+res.status)
  return res.json()
}
async function asUser(name, action) {
  const login = await request('auth/login',null,{username:name,password:accounts.get(name)})
  try { return await action(login.token) }
  finally { await request('auth/logout',login.token,{}) }
}
async function restrictions(id) {
  step='check owner, roles, department and attachment access'
  const claim=await asUser('teacher',async t=>{
    const c=await request('claims/'+id,t)
    assert.match(c.title,/^教研组办公用品 · 联调 /)
    assert.equal(c.amountCents,12850)
    assert.equal(c.state,'in_review')
    assert.equal(c.stage,1)
    await request('claims/'+id+'/decisions',t,{stage:1,decision:'approved'},403)
    const data={category:c.category,amountCents:c.amountCents,title:c.title,description:c.description,
      attachmentIds:[],requestId:'negative-fixture-'+id}
    await request('claims',t,data,400)
    await request('claims',t,{...data,attachmentIds:[c.attachments[0].id],state:'approved'},400)
    return c
  })
  for(const name of ['other','otherhead','otherleader','root','admin','principal']) {
    await asUser(name,async t=>{
      await request('claims/'+id,t,null,403)
      await request('attachments/'+claim.attachments[0].id,t,null,403)
      if (['other','root','admin'].includes(name)) await request('claims?scope=pending',t,null,403)
      else assert.ok(!(await request('claims?scope=pending',t)).some(c=>c.id===id))
    })
  }
  await asUser('head',async t=>{
    await request('claims/'+id+'/decisions',t,{stage:4,decision:'approved'},409)
    await request('claims/'+id+'/decisions',t,{stage:1,decision:'rejected',opinion:'  '},400)
  })
  console.log('PASS access, attachments, request fields, self-approval, stage and return reason')
}
async function verify() {
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try {
    const p=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true})
    p.setDefaultTimeout(8000)
    await p.route('**/*', route=>route.request().url().startsWith(web)?route.continue():route.abort())
    await p.goto(web)
    const photo=async name=>p.screenshot({path:path.join(out,name+'.png'),animations:'disabled',fullPage:true})
    await p.locator('#login').waitFor()
    await photo('login')
    async function login(name) {
      step='Web login '+name
      await p.fill('#username',name)
      await p.fill('#password',accounts.get(name))
      await p.click('#login')
      await p.locator('#logout').waitFor()
    }
    async function logout() {
      await p.click('#logout')
      await p.locator('#login').waitFor()
    }
    await login('root')
    await p.click('#nav-users')
    await p.waitForSelector('[data-user-id]')
    await photo('directory')
    await p.click('#nav-units')
    await p.waitForSelector('[data-unit-id]')
    await photo('units')
    await p.click('#nav-roles')
    await p.waitForSelector('[data-role=teacher]')
    assert.equal(await p.locator('[data-role]').count(),9)
    await p.click('#routing-check')
    await p.waitForSelector('[data-route-unit]')
    await logout()
    const supplied=process.argv[2]
    assert.ok(!supplied || /^[1-9]\d*$/.test(supplied))
    const initial=supplied?miniapp('detail',Number(supplied)):miniapp('submit')
    let current=initial
    await asUser('teacher',async token=>{
      const sample=await request('claims/'+initial.id,token)
      assert.match(sample.title,/^教研组办公用品 · 联调 [a-f0-9]{6}$/)
      assert.equal(sample.amountCents,12850)
      assert.equal(sample.attachments[0].name,'example.pdf')
      if(sample.state==='rejected' && !sample.canResubmit) {
        current=(await request('claims?scope=mine',token)).find(c=>c.claimNo===sample.claimNo)
        assert.ok(current && current.revision===2)
      }
    })
    if(current.state==='in_review' && current.stage===1) await restrictions(current.id)
    const users=['head','finance','leader','principal']
    const opinions=['核验采购用途和教学安排一致。','已复核金额及补充凭证。','同意列支本项教学经费。','同意，按本次审批结果归档。']
    while(current.state!=='archived') {
      if(current.state==='rejected') {
        current=miniapp('resubmit',current.id)
        assert.equal(current.claimNo,initial.claimNo)
        assert.equal(current.stage,1)
        assert.equal(current.revision,2)
        continue
      }
      assert.equal(current.state,'in_review')
      const {stage,id,revision}=current
      const reject=revision===1 && stage===2
      const name=users[stage-1]
      await login(name)
      step='Web decision '+name+' R'+revision
      await p.click('#nav-pending')
      await p.fill('#claim-search',current.claimNo)
      const row=p.locator('tr[data-claim-id="'+id+'"]')
      await row.waitFor()
      assert.match(await row.innerText(),/教研组办公用品 · 联调 /)
      assert.match(await row.innerText(),/128\.50/)
      await row.locator('button.claim-open').click()
      await p.locator('#opinion').waitFor()
      assert.match(await p.locator('.claim-summary').innerText(),/教研组办公用品 · 联调 /)
      assert.equal(await p.locator('.download-file').count(),revision)
      if(stage===2) {
        const pending=p.waitForEvent('download')
        await p.locator('.download-file').last().click()
        const download=await pending
        const bytes=fs.readFileSync(await download.path())
        assert.ok(bytes.toString('ascii').includes('TEST ONLY R'+revision))
      }
      const opinion=reject?'请补充采购凭证后重新提交。':opinions[stage-1]
      await p.fill('#opinion',opinion)
      if(stage===2 && !reject) await photo('review')
      await p.click(reject?'#reject':'#approve')
      const amount=p.locator('.el-message-box__message strong')
      assert.equal(await amount.innerText(),'¥ 128.50')
      assert.equal(await amount.evaluate(el=>el.getClientRects().length),1,'金额与货币符号应保持在同一行')
      const pending=p.waitForResponse(r=>r.url().endsWith('/claims/'+id+'/decisions'))
      await p.locator('.el-message-box').getByRole('button',{name:reject?'确认退回':'确认同意',exact:true}).click()
      const response=await pending
      assert.equal(response.status(),200)
      current=await response.json()
      assert.equal(current.state,reject?'rejected':stage===4?'archived':'in_review')
      assert.equal(current.records.at(-1).opinion,opinion)
      await p.locator('#opinion').waitFor({state:'hidden'})
      console.log(step,current.state)
      if(current.state==='archived') {
        await p.click('#nav-archive')
        await p.fill('#claim-search',current.claimNo)
        await row.waitFor()
        assert.ok((await row.innerText()).includes(current.archiveNo))
        await row.locator('button.claim-open').click()
        await p.waitForSelector('.records li')
        assert.equal(await p.locator('.records li').count(),6)
        await photo('archive')
        await p.keyboard.press('Escape')
        await p.locator('.records').waitFor({state:'hidden'})
        await logout()
      } else await logout()
      await asUser(name,t=>request('claims/'+id+'/decisions',t,{stage,decision:'approved',opinion},409))
    }
    const final=miniapp('archive',current.id)
    assert.equal(final.records,6)
    assert.equal(final.attachments,2)
    assert.equal(final.downloads,2)
    const original=await asUser('finance',async token=>{
      const records=await request('claims?scope=processed',token)
      const entries=records.filter(c=>c.claimNo===final.claimNo)
      assert.equal(entries.length,2)
      return entries.find(c=>c.revision===1)
    })
    await asUser('teacher',async t=>{
      const mine=await request('claims?scope=mine',t)
      assert.equal(mine.filter(c=>c.claimNo===final.claimNo).length,1)
      assert.equal(mine.find(c=>c.id===final.id).canResubmit,false)
      const first=await request('claims/'+original.id,t)
      assert.equal(first.state,'rejected')
      assert.equal(first.canResubmit,false)
      assert.equal(first.attachments.length,1)
    })
    console.log('PASS archived once, all six decisions, old revision retained',JSON.stringify(final))
  } finally { await browser.close() }
}
verify().catch(error=>{
  console.error('FAILED',step,error.name,error.code || '',String(error.stack).split('\n').filter(l=>l.includes('flow-check.cjs:')).slice(0,2))
  process.exitCode=1
})
