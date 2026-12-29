// Local demonstration school only. "run" refuses any existing budget, "verify" never publishes or approves.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {claim,request,signOut,localUsers}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/budgets',state=out+'/test.json',mode=process.argv[2]||'verify'
const data=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{}
const save=v=>{Object.assign(data,v);fs.writeFileSync(state,JSON.stringify(data,null,2))}
const web='http://127.0.0.1:5173/',mobile='http://127.0.0.1:5174/'
let browser,p,step='startup'
const marker='本机演示 · 教学与总务年度经费',reason='本机演示 · 复核实验耗材额度及预警线'
const overview=(version)=>request('finance','budgets?year='+data.year+(version?'&version='+version:''))
const ledger=(filters='',status)=>request('finance','budgets/ledger?year='+data.year+filters,null,status)
const read=id=>request('teacher',claim(id))
const photo=async name=>{await p.waitForTimeout(410);await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})}
const findLab=plan=>plan.units.find(u=>u.unitId===2).projects.find(x=>x.code==='LAB-01')
const plan=()=>({year:data.year,baseVersion:0,limitCents:5000000,reason:marker,warningPercent:80,units:[
  {unitId:2,limitCents:2600000,projects:[{code:'LAB-01',name:'科学实验耗材',limitCents:250000},{code:'EDU-01',name:'日常教学与教研',limitCents:2200000}]},
  {unitId:5,limitCents:2000000,projects:[{code:'AFF-01',name:'校园设施维护',limitCents:1800000}]}
]})
async function login(user) {
  p=await browser.newPage({viewport:{width:1480,height:1070}})
  p.setDefaultTimeout(11000)
  await p.route('**/*',r=>r.request().url().startsWith(web)?r.continue():r.abort())
  await p.goto(web)
  await p.fill('#username',user)
  await p.fill('#password',localUsers().get(user))
  await p.click('#login')
  await p.waitForSelector('#logout')
}
async function close() {await p.click('#logout');await p.close()}
async function guards() {
  for(const u of ['teacher','head','principal','admin','root']) {
    await request(u,'budgets',null,403)
    await request(u,'budgets',{},403)
    await request(u,'budgets/ledger?year='+data.year,null,403)
  }
  await request('finance','budgets/options',null,403)
  await ledger('&size=51',400)
  await ledger('&kind=edit',400)
  await ledger('&q='+('a'.repeat(61)),400)
  console.log('PASS finance-only plan/ledger, teacher options, query validation')
}
async function initialize(current) {
  assert.ok(!data.year && !current.years.length && !current.required)
  assert.equal(current.directory.find(x=>x.unitId===1)?.unitName,'示范学校')
  assert.equal((await request('teacher','budgets/options')).unitId,2)
  assert.equal((await request('other','budgets/options')).unitId,5)
  save({year:current.year,key:'6800000'+Date.now()})
}
async function publish() {
  step='plan'
  if(!(await overview()).version) {
    await request('finance','budgets',{...plan(),limitCents:4599999},409)
    const bad=plan();bad.units[0].limitCents=2449999
    await request('finance','budgets',bad,409)
    await request('finance','budgets',{...plan(),warningPercent:1.2},400)
    await request('finance','budgets',{...plan(),year:data.year-1},400)
    const created=await request('finance','budgets',plan())
    assert.equal(created.version,1)
  }
  const current=await overview()
  assert.equal(current.history.at(-1).reason,marker)
  assert.ok(current.version===1 || current.version===2 && current.history[0].reason===reason)
  await request('finance','budgets',plan(),409)
  assert.deepEqual((await request('other','budgets/options')).projects.map(p=>p.code),['AFF-01'])
  console.log('PASS plan, nested caps, version & department isolation')
}
async function submit(previous=false) {
  step='compiled miniapp '+(previous?'resubmit':'parallel holds')
  const {compiledClient,teacherAccount}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const {api,office}=compiledClient(file=>fs.readFileSync(file),()=>{})
  await api.login(...teacherAccount())
  try {
    const options=await api.getBudgetOptions(),rules=await api.precheck('procurement',200000)
    assert.equal(options.version,previous?2:1)
    assert.deepEqual(Array.from(options.projects,p=>p.code),['EDU-01','LAB-01'])
    assert.equal(office.materialIssue([{code:'voucher'}],rules.requirements),'')
    if(!data.forms) {
      const page=await browser.newPage(),forms=[]
      await page.route('**/*',r=>r.abort())
      for(const i of [0,1]) {
        const file=out+'/lab-'+i+'.pdf'
        await page.setContent('<meta charset="UTF-8"><style>body{font:26px/2 Microsoft YaHei;color:#164655;margin:50px}</style><h2>电子发票（普通发票）</h2>发票号码：'+(BigInt(data.key)+BigInt(i))+'<br>开票日期：'+data.year+'-01-05<br>购买方：星河实验学校<br>销售方：星河实验用品有限公司<br>科学实验耗材　4 组　单价 500.00 元<br>价税合计（小写）￥2000.00<hr>合成测试材料 · 仅供本机预算联调')
        await page.pdf({path:file})
        forms.push({requestId:office.requestId(),title:'预算联调 · 科学实验耗材 '+data.key.slice(-4),description:'合成演示，购置实验耗材四组。',
          category:'procurement',amountCents:200000,ruleVersion:rules.ruleVersion,materialCodes:['voucher'],
          attachmentIds:[(await api.uploadAttachment(file)).id],projectCode:'LAB-01',budgetYear:options.year,budgetVersion:1})
      }
      await page.close()
      save({forms})
    }
    if(!previous) {
      const {projectCode,budgetYear,budgetVersion,...plain}=data.forms[0]
      await request('teacher','claims',plain,409)
      await request('teacher','claims',{...plain,projectCode},400)
      await request('teacher','claims',{...data.forms[0],projectCode:'AFF-01'},409)
      await request('teacher','claims',{...data.forms[0],budgetYear:data.year+1},409)
      const results=await Promise.allSettled(data.forms.map(f=>api.submitClaim(f)))
      const i=results.findIndex(x=>x.status==='fulfilled')
      assert.ok(i>=0)
      const c=results[i].value
      save({id:c.id,no:c.claimNo,win:i})
      assert.equal(results[1-i].reason?.status,409)
      assert.match(results[1-i].reason.message,/额度不足/)
      assert.equal(c.budget.state,'held');assert.equal(c.budget.warning,true)
      assert.equal(c.budget.availableAfterCents,50000)
      await request('teacher','claims',{...data.forms[i],projectCode:'EDU-01'},409)
      console.log('PASS concurrent compiled requests, one hold + one 409 at 80%',c.claimNo)
    } else {
      const form=data.forms[data.win]
      if(!data.retry) save({retry:{...form,previousId:data.id,budgetVersion:2,requestId:office.requestId(),description:'经财务核对后重新提交，沿用原票据。'}})
      const [a,b]=await Promise.all([api.submitClaim(data.retry),api.submitClaim(data.retry)])
      assert.equal(a.id,b.id);assert.equal(a.claimNo,data.no);assert.equal(a.revision,2)
      save({second:a.id})
      assert.equal(a.budget.availableAfterCents,0)
      assert.equal(a.budget.state,'held')
      console.log('PASS resubmission double click, one new revision at exact limit',a.id)
    }
  } finally { await api.logout() }
}
async function mobileCheck() {
  step='H5 preview'
  p=await browser.newPage({viewport:{width:410,height:884},isMobile:true,hasTouch:true,deviceScaleFactor:1.5})
  p.setDefaultTimeout(11000)
  await p.route('**/*',r=>r.request().url().startsWith(mobile)?r.continue():r.abort())
  await p.goto(mobile)
  await p.locator('input').first().fill('teacher')
  await p.locator('input').last().fill(localUsers().get('teacher'))
  await p.getByText('登录',{exact:true}).last().tap()
  await p.locator('uni-navigator.hero').tap()
  await p.locator('.budget-option[data-project-code="LAB-01"]').tap()
  const amount=p.locator('#claim-amount input')
  await amount.fill('2500.01')
  await p.locator('#budget-error').filter({hasText:/超出.*0\.01/}).waitFor()
  await p.locator('.actions .primary[disabled]').waitFor()
  await amount.fill('2000')
  await p.locator('#budget-warning').filter({hasText:'80%'}).waitFor()
  await p.locator('#budget-after').filter({hasText:'¥500.00'}).waitFor()
  await p.locator('#budget-panel').evaluate(el=>el.scrollIntoView({block:'center'}))
  await photo('mobile')
  await p.close()
  console.log('PASS H5 pilot one-fen overage and projected warning')
}
async function adjust() {
  step='Web adjustment'
  const current=await overview()
  assert.equal(current.balance.heldCents,200000)
  if(current.version===1) {
    const bad=plan();bad.baseVersion=1
    bad.units[0].projects[0].limitCents=199999
    await request('finance','budgets',bad,409)
    await login('finance')
    await p.click('#nav-budgets')
    await p.waitForSelector('#budget-summary')
    await photo('hold')
    await p.click('#budget-edit')
    await p.fill('#budget-percent','85')
    await p.fill('#budget-reason',reason)
    const index=(await p.locator('.project-code').evaluateAll(es=>es.map(e=>e.value))).indexOf('LAB-01')
    assert.ok(index>=0)
    const input=p.locator('.project-limit').nth(index)
    await input.fill('1999.99')
    assert.ok(await p.isDisabled('#budget-publish'))
    await input.fill('2000')
    await p.click('#budget-publish')
    const pending=p.waitForResponse(r=>r.url().endsWith('/budgets') && r.request().method()==='POST')
    await p.locator('.el-message-box').getByRole('button',{name:'确认发布',exact:true}).click()
    assert.equal((await pending).status(),200)
    await p.locator('#budget-version').filter({hasText:'V2'}).waitFor()
    await close()
  }
  assert.equal((await overview()).warningPercent,85)
  assert.equal((await overview(1)).balance.heldCents,0)
  assert.equal((await overview(2)).balance.heldCents,200000)
  assert.equal((await request('teacher','claims',data.forms[data.win])).id,data.id)
  await request('teacher','claims',data.forms[1-data.win],409)
  console.log('PASS held floor, V2 via Web, immutable snapshots, stale version blocked and retry idempotent')
}
async function decide(c,reject) {
  const role=['head','finance','leader','principal'][c.stage-1]
  step='Web decision '+role+' R'+c.revision
  assert.ok(mode!=='verify' && c.claimNo===data.no && c.title.startsWith('预算联调') && c.state==='in_review')
  await login(role)
  await p.click('#nav-pending')
  await p.fill('#claim-search',data.no)
  await p.click('tr[data-claim-id="'+c.id+'"] .claim-open')
  await p.waitForSelector('#opinion')
  assert.match(await p.innerText('#claim-budget'),/LAB-01/)
  if(c.stage===2 && reject) await photo('review')
  await p.fill('#opinion',reject?'演示退回，请复核年度经费分配后重提。':'已核对合成票据、项目和预算占用，同意。')
  await p.click(reject?'#reject':'#approve')
  const pending=p.waitForResponse(r=>r.url().endsWith('/claims/'+c.id+'/decisions'))
  await p.locator('.el-message-box').getByRole('button',{name:reject?'确认退回':'确认同意',exact:true}).click()
  const response=await pending
  assert.equal(response.status(),200)
  const after=await response.json()
  assert.equal(after.budget.state,reject?'released':c.stage===4?'spent':'held')
  await p.locator('#opinion').waitFor({state:'hidden'})
  await close()
  await request(role,claim(c.id)+'/decisions',{stage:c.stage,decision:'approved'},409)
  return after
}
async function drive() {
  await publish()
  if(!data.id) {if(!data.forms) await mobileCheck();await submit()}
  let c=await read(data.id)
  if(c.state==='in_review') {
    await adjust()
    if(c.stage===1) c=await decide(c,false)
    assert.equal(c.stage,2)
    c=await decide(c,true)
  }
  assert.equal(c.budget.state,'released')
  if(!data.second) {
    if(!data.retry) {
      const balance=findLab(await overview()).balance
      assert.equal(balance.availableCents,200000)
      assert.equal(balance.heldCents+balance.spentCents,0)
      console.log('PASS rejection releases full original hold against updated cap')
    }
    await submit(true)
  }
  c=await read(data.second)
  while(c.state==='in_review') {
    const before=await overview()
    assert.equal(before.balance.heldCents,200000)
    assert.equal(before.balance.spentCents,0)
    c=await decide(c,false)
  }
  assert.equal(c.state,'archived')
  save({archive:c.archiveNo})
}
async function verify() {
  step='ledger verification'
  const first=await read(data.id),last=await read(data.second),current=await overview()
  assert.equal(first.budget.state,'released');assert.equal(first.budget.version,1)
  assert.equal(last.state,'archived');assert.equal(last.archiveNo,data.archive)
  assert.equal(last.budget.state,'spent');assert.equal(last.budget.version,2)
  assert.equal(last.budget.amountCents,200000);assert.equal(last.records.length,6)
  assert.equal(last.budget.availableAfterCents,0);assert.ok(last.budget.settledAt)
  const legacy=(await request('teacher','claims?scope=mine')).find(x=>x.id<data.id && x.budget===null)
  if(legacy) assert.equal((await read(legacy.id)).budget,null)
  const notices=(await request('teacher','notifications')).items.filter(n=>n.claimNo===data.no)
  assert.ok(notices.some(n=>n.kind==='rejected' && n.body.includes('已释放')))
  assert.ok(notices.some(n=>n.kind==='archived' && n.body.includes('已扣减')))
  assert.ok((await request('finance','notifications')).items.some(n=>n.claimNo===data.no && n.body.includes('预警线')))
  const filter='&q='+data.no+'&projectCode=LAB-01&unitId=2'
  const entries=await ledger(filter)
  assert.equal(entries.total,4)
  assert.deepEqual(entries.rows.map(r=>r.kind),['spend','hold','release','hold'])
  assert.deepEqual(entries.rows.map(r=>r.availableAfterCents),[0,0,200000,50000])
  assert.equal((await ledger(filter+'&page=2&size=2')).rows[0].kind,'release')
  assert.equal((await ledger(filter+'&kind=spend')).total,1)
  assert.equal((await ledger('&q='+data.no+'&unitId=5')).total,0)
  if(current.version===2 && (await ledger()).total===4) {
    assert.equal(current.balance.heldCents,0);assert.equal(current.balance.spentCents,200000)
    assert.equal(current.balance.availableCents,4800000)
    assert.equal(current.units[0].balance.availableCents,2400000)
    assert.equal(findLab(current).balance.status,'exhausted')
    if(mode!=='verify') {
      const bad=plan();bad.baseVersion=2;bad.units[0].projects[0].limitCents=199999
      await request('finance','budgets',bad,409)
    }
  }
  const xlsx=await request('finance','claims/archive/export',{ids:[last.id]})
  fs.writeFileSync(out+'/budget.xlsx',xlsx)
  console.log('PASS four journal entries, archive, legacy claim, balances, ledger filters & Excel',data.no,data.archive)
  step='Web ledger'
  await login('finance')
  await p.click('#nav-budgets')
  await p.waitForSelector('#budget-summary')
  if(Number(await p.inputValue('#budget-year'))!==data.year) await p.selectOption('#budget-year',String(data.year))
  await p.getByText('LAB-01',{exact:true}).first().waitFor()
  await photo('summary')
  await p.click('#budget-history')
  await p.getByText(reason,{exact:true}).first().waitFor()
  await p.click('#budget-ledger')
  await p.fill('#ledger-q',data.no)
  await p.click('#ledger-search')
  await p.locator('#ledger-table tbody tr').filter({hasText:data.no}).nth(3).waitFor()
  await photo('ledger')
  await close()
  console.log('PASS Web budget dashboard, plan history and ledger')
}
async function main() {
  assert.ok(['run','resume','verify'].includes(mode))
  assert.equal((await request(null,'status')).mode,'local')
  fs.mkdirSync(out,{recursive:true})
  const current=await request('finance','budgets')
  if(mode==='run') await initialize(current)
  assert.ok(data.year && data.key)
  if(mode!=='verify') assert.equal(current.currentYear,data.year)
  await guards()
  browser=await chromium.launch({channel:'msedge',headless:true})
  if(mode!=='verify') await drive()
  await verify()
}
main().catch(async err=>{
  if(p && !p.isClosed() && !await p.locator('input[type=password]:visible').count()) await photo('debug').catch(()=>{})
  console.error('FAIL '+step,err.message,err.stack?.split('\n').filter(line=>line.includes('budget-check.cjs')).slice(0,2))
  process.exitCode=1
}).finally(async()=>{await browser?.close();await signOut()})
