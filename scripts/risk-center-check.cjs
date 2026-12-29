// Local synthetic pilot only. "run" changes the configuration temporarily, "verify" only reads.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {request,claim,route,decision,localUsers,signOut,resultsDir,clientOrigin}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const web=clientOrigin(false),center='risk/center',policy='admin/risk-policies'
const mode=process.argv[2]||'inspect',out=resultsDir+'risk-center',sample=resultsDir+'contracts/'
if(process.env.CAMPUS_RELEASE_QA==='1')assert.equal(mode,'inspect')
const file=out+'/test.json',pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
fs.mkdirSync(out,{recursive:true})
const data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}
function save(values) { Object.assign(data,values); fs.writeFileSync(file,JSON.stringify(data)) }
let browser,page,step='service check'
const payload=p=>({baseVersion:p.version,thresholdCents:p.thresholdCents,reason:'试点参数验证',
  paymentDays:p.paymentDays,warrantyMonths:p.warrantyMonths,checks:p.checks})
const active=async()=> (await request('root',policy))[0]
const finance=(path,body,status)=>request('finance',path,body,status)
async function shot(name) {
  await page.waitForTimeout(500)
  await page.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
}
async function enter(user) {
  step='open '+user
  page=await browser.newPage({viewport:{width:1512,height:1080}})
  page.setDefaultTimeout(12500)
  await page.route('**/*',r=>r.request().url().startsWith(web)?r.continue():r.abort())
  await page.goto(web)
  await page.fill('#username',user)
  await page.fill('#password',localUsers().get(user))
  await page.click('#login')
  await page.click('#nav-risk')
  await page.waitForSelector('#risk-total')
  if(user==='root') {
    await page.waitForSelector('#risk-version')
    assert.equal(await page.locator('#risk-records').count(),0)
  } else assert.equal(await page.locator('#risk-threshold').count(),0)
}
async function leave() {
  const response=page.waitForResponse(r=>r.url().endsWith('/auth/logout'))
  await page.click('#logout')
  await response
  await page.close()
  page=null
}
async function basic() {
  step='authorization'
  // OCR jobs can finish between the two HTTP responses. Compare only a stable reporting window.
  let f,root
  for(let attempt=0;attempt<8;attempt++){
    const before=await finance(center)
    root=await request('root',center)
    assert.equal(root.rows.length,0,'administrator must not see individual risk rows')
    assert.doesNotMatch(JSON.stringify(root),/BX-|DA-|revisionId|reviewNote|unitName|actor|attachmentId/)
    f=await finance(center)
    if(before.total===f.total && before.rows[0]?.key===f.rows[0]?.key)break
    await pause(300)
  }
  assert.ok(root.total>=f.total,'school risk count must cover authorized finance rows')
  for(const key of ['levels','kinds','statuses'])
    assert.equal(Object.values(f[key]).reduce((a,b)=>a+b,0),f.total)
  for(const actor of ['teacher','admin','head','principal','leader']) await request(actor,center,null,403)
  await request('root',center+'?kind=contract',null,403)
  await finance(policy,null,403)
  await finance(policy,{},403)
  for(const suffix of ['size=51','level=bogus','page=0','page=1&page=2','from=2026-02-30','from=2026-04-02&to=2026-03-03'])
    await finance(center+'?'+suffix,null,400)
  const base=await active()
  assert.deepEqual(await finance('risk/current'),{version:base.version,thresholdCents:base.thresholdCents,thresholdBasis:base.thresholdBasis})
  if(f.rows.length>1) {
    const key=f.rows[0].key
    assert.equal((await finance(center+'?size=1&page=2')).rows[0].key,f.rows[1].key)
    await request('root','risk/records/'+key,null,403)
    await request('teacher','risk/records/'+key+'/feedback',{},403)
  }
  const form=payload(base)
  await request('root',policy,form,409)
  await request('root',policy,{...form,thresholdCents:0},400)
  const checks=structuredClone(base.checks)
  checks[0].keywords=['延迟付款','延迟 付款']
  await request('root',policy,{...form,checks},400)
  console.log('PASS privacy, role isolation, filters, pagination, validation', f.total, 'records, V'+base.version)
}
async function inspect() {
  await enter('root')
  await shot('rules')
  await leave()
  await enter('finance')
  await shot('dashboard')
  await leave()
}

const marker='联调验证补充词、付款期限和单价边界'
async function publish(form) {
  const path='/'+policy
  await page.fill('#risk-reason',form.reason)
  await page.click('#risk-publish')
  const after=page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==='POST')
  await page.locator('.el-message-box').getByRole('button',{name:'确认发布',exact:true}).click()
  const r=await after
  assert.equal(r.status(),200)
  const saved=await r.json()
  assert.equal(saved.version,form.baseVersion+1)
  assert.equal(saved.thresholdCents,form.thresholdCents)
  assert.deepEqual(saved.checks,form.checks)
  await page.locator('#risk-version').filter({hasText:'V'+saved.version}).waitFor()
  return saved
}
async function trial() {
  step='policy publication'
  const old=await active()
  assert.ok(old.thresholdCents===100000 && old.checks.every(x=>x.enabled&&!x.keywords.length)
    && old.paymentDays===7 && old.warrantyMonths===12,'Expected original local demo settings')
  assert.ok(!data.id,'Use resume or verify for the existing test')
  assert.ok(fs.existsSync(sample+'revision.pdf') && JSON.parse(fs.readFileSync(sample+'test.json')).done)
  const form={...payload(old),thresholdCents:100001,paymentDays:35,warrantyMonths:30,reason:marker}
  form.checks=structuredClone(form.checks)
  Object.assign(form.checks.find(x=>x.code==='warranty'),{keywords:['设备维修联系人'],level:'high'})
  form.checks.find(x=>x.code==='jurisdiction').enabled=false
  await enter('root')
  assert.equal(await page.inputValue('#risk-threshold'),'1000.00')
  await page.fill('#risk-threshold','1000.01')
  await page.fill('#risk-days','35')
  await page.fill('#risk-months','30')
  await page.fill('#risk-keywords-warranty','设备维修联系人')
  await page.selectOption('#risk-level-warranty','high')
  await page.uncheck('#risk-enabled-jurisdiction')
  try {
    const saved=await publish(form)
    save({version:saved.version})
    await request('root',policy,form,409)
    step='threshold preview'
    for(const amount of [100000,100001,100002]) {
      const result=await finance('risk/receipt-preview',{unitPriceCents:amount})
      assert.equal(result.thresholdCents,100001)
      assert.equal(result.status,amount>=100001?'warning':'manual_review')
    }
    await page.click('#risk-preview')
    await page.fill('#unit-price','1000.01')
    await page.getByRole('button',{name:'开始试算'}).click()
    await page.locator('.results .result-body').waitFor()
    assert.match(await page.locator('.results').innerText(),/单价预警/)
    await shot('threshold')
    await page.click('#risk-preview')
    await page.locator('.risk-settings').evaluate(el=>el.scrollIntoView({block:'start'}))
    await shot('publication')
    step='submit with active version'
    const row=JSON.parse(execFileSync(process.execPath,['apps/miniapp/scripts/contract-accept.mjs',
      sample+'revision.pdf',sample+'voucher.pdf'],{encoding:'utf8',timeout:60000}))
    save({id:row.id,no:row.claimNo})
    console.log('PASS published V'+saved.version,'threshold trial, compiled WeChat submission',row.claimNo)
    step='restore as a new version'
    await page.click('[data-policy-version="'+old.version+'"]')
    await page.click('#risk-restore')
    await publish({...payload(old),baseVersion:saved.version,reason:'恢复联调前参数，保留版本记录'})
    await leave()
  } finally {
    // Only restore our own temporary version. Never overwrite a concurrent administrator edit.
    const current=await active()
    if(current.version===old.version+1 && current.reason===marker) {
      await request('root',policy,{...payload(old),baseVersion:current.version,reason:'联调结束，恢复原参数'})
    }
  }
  const now=await active()
  assert.equal(now.version,old.version+2)
  assert.deepEqual({...payload(now),baseVersion:old.version},payload(old))
}
async function settled(endpoint) {
  for(let i=0;i<100;i++) {
    const r=await finance(endpoint)
    if(r.status!=='running') return r
    await pause(1000)
  }
  throw Error('OCR timeout')
}
async function check() {
  step='policy pinning'
  const id=data.id
  assert.ok(id && data.version)
  const initial=await request('teacher',claim(id))
  assert.equal(initial.claimNo,data.no)
  assert.match(initial.title,/^采购合同 · 联调 [a-f0-9]{6}$/)
  if(initial.state==='in_review' && initial.stage===1) {
    assert.equal((await finance(center+'?q='+data.no)).total,0)
    await decision('head',initial)
  }
  const contract=(await settled(route(id))).documents[0]
  assert.equal(contract.state,'ready')
  const flags=contract.analysis.findings
  assert.equal(flags[4].level,'high')
  assert.match(flags[4].reason,/设备维修联系人/)
  assert.ok(flags[4].evidence.some(e=>e.page===2 && e.text.includes('设备维修联系人')))
  assert.equal(flags[5].level,'manual')
  assert.match(flags[5].reason,/停用/)
  assert.equal(flags[2].level,'medium')
  const invoices=await settled(claim(id)+'/review')
  assert.equal(invoices.thresholdCents,100001)
  assert.ok(invoices.documents[0].lines.some(l=>l.unitPriceCents===100000))
  assert.ok(!invoices.issues.some(i=>i.code==='unit_price_at_or_above_limit'))
  const previous=JSON.parse(fs.readFileSync(sample+'test.json')).next
  const old=await finance(route(previous))
  assert.equal(old.documents[0].analysis.findings[4].level,'low')
  assert.equal((await finance(claim(previous)+'/review')).thresholdCents,100000)
  const all=await finance(center+'?q='+data.no+'&kind=contract')
  assert.equal(all.total,6)
  assert.ok(all.rows.every(row=>row.policyVersion===data.version))
  const row=all.rows.find(r=>r.code==='warranty')
  const list=await finance(center+'?q='+data.no+'&kind=contract&level=high')
  assert.ok(list.rows.some(r=>r.key===row.key))
  assert.equal(row.page,2)
  console.log('PASS original V1 preserved, V'+data.version+' PDF keyword, payment, disabled rule and invoice pinned')
  return row
}
async function feedback(row) {
  step='feedback guard'
  const key='risk/records/'+row.key,endpoint=key+'/feedback'
  const old=await finance(key)
  assert.equal(old.record.revisionId,data.id)
  const baseId=old.history[0]?.id??0
  await finance(endpoint,{baseId,action:'correct',note:' '},400)
  await request('root',endpoint,{baseId,action:'correct',note:'越权校验'},403)
  if(!old.history.length) {
    assert.notEqual(mode,'verify')
    const yes=await finance(endpoint,{baseId,action:'confirm',note:'试点复查，原文存在该关键词。'})
    assert.equal(yes.record.status,'reviewed')
    await finance(endpoint,{baseId,action:'dismiss',note:'校验旧版冲突'},409)
    const back=await finance(endpoint,{baseId:yes.history[0].id,action:'withdraw',note:'撤回初步判断，进一步核对质保期限。'})
    assert.equal(back.record.status,'open')
  }
  await enter('finance')
  step='Web filter'
  await page.fill('#risk-query',data.no)
  await page.selectOption('#risk-kind','contract')
  await page.selectOption('#risk-level','high')
  const searched=page.waitForResponse(r=>r.url().includes('risk/center?')&&r.url().includes(data.no))
  await page.click('#risk-search')
  await searched
  const button=page.locator('tr[data-risk-key="'+row.key+'"] .risk-open')
  await button.waitFor()
  await shot('search')
  await button.click()
  await page.waitForSelector('#feedback-note')
  step='Web correction'
  const note='第 2 页明确质保 24 个月。联系人条款仅说明维修联络方式，建议删除该补充词，期限按采购约定另核。'
  if(old.history[0]?.action!=='correct') {
    assert.notEqual(mode,'verify')
    await page.click('[data-feedback=correct]')
    await page.fill('#feedback-note',note)
    await page.click('#feedback-submit')
    const posted=page.waitForResponse(r=>r.url().endsWith('/'+endpoint))
    await page.locator('.el-message-box').getByRole('button',{name:'确认提交',exact:true}).click()
    assert.equal((await posted).status(),200)
  }
  await page.locator('.risk-detail .history-line').first().getByText(note,{exact:true}).waitFor()
  await page.waitForTimeout(2700)
  await shot('feedback')
  const after=await finance(key)
  assert.equal(after.record.status,'corrected')
  assert.deepEqual(after.history.map(i=>i.action),['correct','withdraw','confirm'])
  assert.equal(after.record.message,row.message)
  const corrected=await finance(center+'?q='+data.no+'&status=corrected')
  assert.ok(corrected.rows.some(item=>item.key===row.key))
  step='return to source'
  await page.click('#risk-original')
  await page.waitForSelector('.claim-detail #contract-review')
  await page.locator('.contract-risk[data-code="warranty"] .contract-evidence').last().click()
  await page.waitForSelector('.contract-page[data-page="2"] img')
  await page.locator('.contract-page img').first().evaluate(img=>img.decode())
  await page.locator('#contract-review').evaluate(el=>el.scrollIntoView({block:'start'}))
  await shot('evidence')
  await page.keyboard.press('Escape')
  await page.locator('.claim-detail').waitFor({state:'hidden'})
  await leave()
  const c=await finance(claim(data.id))
  assert.equal((await finance(route(data.id))).complete,false)
  if(c.canDecide) {
    assert.notEqual(mode,'verify')
    await decision('finance',c,'',409)
    await decision('finance',c,'本机风控联调已完成，测试材料退回。')
  }
  assert.equal((await request('teacher',claim(data.id))).state,'rejected')
  console.log('PASS manual confirm, stale write rejection, withdraw, Web correction, source page, independent review gate')
}
async function exercise() {
  if(mode==='run') await trial()
  if(mode==='verify') assert.ok(data.done)
  const row=await check()
  await feedback(row)
  await inspect()
  if(mode!=='verify') save({done:true})
  console.log('PASS risk center',data.no,'current V'+(await active()).version)
}
async function start() {
  assert.ok(['run','inspect','verify','resume'].includes(mode))
  assert.equal((await request(null,'status')).mode,'local')
  browser=await chromium.launch({channel:'msedge',headless:true})
  await basic()
  if(mode==='inspect') return inspect()
  await exercise()
}
start().catch(async e=>{
  console.error('FAILED',step,e.name,String(e.stack).split('\n').filter(s=>s.includes('risk-center-check.cjs:')).slice(0,3))
  if(e.code==='ERR_ASSERTION') console.error(String(e.message).slice(0,200))
  if(page && await page.locator('#risk-overview').count()) await shot('debug').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{if(browser) await browser.close();await signOut()})
