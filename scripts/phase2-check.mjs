// Dedicated localhost pilot only. Publishes one temporary test matrix and restores the
// previous one as a new version. No truncation, rewrites, external requests or real files.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const root=fileURLToPath(new URL('../',import.meta.url))
process.chdir(root)
const runtime=path.join(process.env.USERPROFILE||'', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(fs.existsSync(runtime)?runtime:'playwright')
const users=new Map(fs.readFileSync('.local/campus-accounts.txt','utf8').trim().split(/\r?\n/).map(row=>row.split('\t')))
const out='.local/verification/phase2'
fs.mkdirSync(out,{recursive:true})
const api='http://127.0.0.1:8080/api/v1/', policies='admin/material-policies', inbox='notifications', excel='claims/archive/export'
const tokens=new Map()
let step='local checks', browser
async function request(user,route,body,expected=200) {
  if(user && !tokens.has(user)) {
    const result=await request(null,'auth/login',{username:user,password:users.get(user)})
    tokens.set(user,result.token)
  }
  const options={redirect:'error',headers:{},signal:AbortSignal.timeout(10000)}
  if(user) options.headers.Authorization='Bearer '+tokens.get(user)
  if(body) {
    options.method='POST'
    options.body=JSON.stringify(body)
    options.headers['Content-Type']='application/json'
  }
  const result=await fetch(api+route,options)
  assert.equal(result.status,expected,route+' expected '+expected+' got '+result.status)
  return result.json()
}
const history=()=>request('root',policies)
const precheck=cents=>request('teacher','reimbursements/precheck',{category:'procurement',amountCents:cents})
const photo=(p,name)=>p.screenshot({path:out+'/'+name+'.png',animations:'disabled',fullPage:true})
async function page(user,mobile=false) {
  const url='http://127.0.0.1:'+(mobile?'5174':'5173')+'/'
  const p=await browser.newPage(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1440,height:1030},acceptDownloads:true})
  p.setDefaultTimeout(8500)
  await p.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
  await p.goto(url)
  await p.locator('input').nth(0).fill(user)
  await p.locator('input').nth(1).fill(users.get(user))
  if(mobile) {
    await p.getByText('登录',{exact:true}).last().tap()
    await p.waitForSelector('.inbox')
  } else {
    await p.click('#login')
    await p.waitForSelector('#logout')
  }
  return p
}
async function publish(p,restore) {
  const done=p.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/'+policies))
  await p.locator('.el-message-box').getByRole('button',{name:restore?'确认恢复':'确认发布',exact:true}).click()
  const response=await done
  assert.equal(response.status(),200)
  const data=await response.json()
  await p.locator('#policy-version').filter({hasText:'V'+data.version+' 生效中'}).waitFor()
  return data
}
async function publishTrial(base,name) {
  const p=await page('root')
  await p.click('#nav-policies')
  await p.locator('#policy-version').filter({hasText:'V'+base.version+' 生效中'}).waitFor()
  await p.fill('#policy-name',name)
  await p.click('#policy-category-procurement')
  await p.click('#policy-add-band')
  await p.fill('.band-upper','128.49')
  const band=p.locator('.policy-band').last()
  await band.locator('.material-code').first().selectOption('invoice')
  await band.locator('.material-max').first().fill('2')
  if(await band.locator('.material-code').count()===1) await band.locator('.material-add').click()
  await band.locator('.material-code').last().selectOption('contract')
  await band.locator('.material-min').last().fill('0')
  await band.locator('.material-max').last().fill('1')
  await p.click('#policy-publish')
  const trial=await publish(p,false)
  await p.evaluate(()=>window.scrollTo(0,0))
  await p.waitForTimeout(400)
  await photo(p,'rules')
  await p.click('#logout')
  await p.close()
  return trial
}
async function restore(base,name) {
  const [active]=await history()
  if(active.version===base.version) return
  assert.ok(active.version===base.version+1 && active.name===name,'Rule changed outside this run. Do not overwrite.')
  try {
    const p=await page('root')
    await p.click('#nav-policies')
    await p.click('[data-policy-version="'+base.version+'"] .policy-restore')
    await publish(p,true)
    await p.click('#logout')
    await p.close()
  } finally {
    const [latest]=await history()
    if(latest.version===active.version && latest.name===name)
      await request('root',policies,{baseVersion:active.version,name:base.name,rules:base.rules})
    const [restored]=await history()
    assert.deepEqual(restored.rules,base.rules)
    assert.equal(restored.version,base.version+2)
    console.log('PASS restored previous trial rules as V'+restored.version)
  }
}
async function negatives(base,trial) {
  const version=trial.version
  assert.equal(version,base.version+1)
  for(const cents of [1,12849,12850,12851,99999999999]) {
    const check=await precheck(cents)
    assert.equal(check.ruleVersion,version)
    assert.deepEqual(check.requirements.map(r=>r.code),cents<12850?base.rules.find(r=>r.category==='procurement').requirements.map(r=>r.code):['invoice','contract'])
  }
  await request('root',policies,{baseVersion:base.version,name:'过期',rules:base.rules},409)
  const form={title:'合成测试',description:'验证材料数量',category:'procurement',amountCents:12850,requestId:'negative-trial-'+version}
  const check=(codes,v=version,expected=400)=>request('teacher','claims',{...form,materialCodes:codes,ruleVersion:v,attachmentIds:codes.map((_,i)=>1000001+i)},expected)
  await check(['voucher'],base.version,409)
  await request('teacher','claims',{...form,attachmentIds:[1000001]},409)
  await check(['contract'])
  await check(['invoice','other'])
  await check(['invoice','invoice','invoice'])
  await check(['invoice','contract','contract'])
  console.log('PASS boundary, missing invoice, caps, unknown type and stale versions')
}
async function pending(initial) {
  const p=await page('head')
  await p.click('#notifications')
  const button=p.locator('[data-notice-claim="'+initial.id+'"]')
  await button.waitFor()
  assert.ok((await button.innerText()).includes(initial.claimNo))
  await button.click()
  await p.waitForSelector('#opinion')
  assert.match(await p.locator('.claim-detail .policy-summary').innerText(),new RegExp('V'+initial.ruleVersion))
  await p.keyboard.press('Escape')
  await p.locator('#opinion').waitFor({state:'hidden'})
  await p.click('#logout')
  await p.close()
  console.log('PASS approval opened via Web notification')
}
async function mobileForm(version) {
  const p=await page('teacher',true)
  await p.tap('#desk-submit')
  await p.tap('#claim-next')
  await p.fill('#claim-amount input','128.50')
  await p.tap('#materials-check')
  await p.tap('#claim-checklist')
  await p.locator('#claim-files').filter({hasText:'V'+version}).waitFor()
  assert.equal(await p.locator('.requirement').count(),2)
  await p.evaluate(()=>window.scrollTo(0,0))
  await photo(p,'mobile-rules')
  await p.close()
}
async function verifyArchive(first,version) {
  const teacher=await request('teacher',inbox)
  const notices=teacher.items.filter(n=>n.claimNo===first.claimNo)
  assert.deepEqual(notices.map(n=>n.kind),['archived','progress','progress','progress','rejected','progress'])
  assert.equal(teacher.unread,(await request('teacher',inbox+'/unread')).unread)
  assert.ok(!notices.some(n=>n.body.includes('采购凭证')))
  assert.ok(notices[0].body.includes('第 2 版') && notices[4].body.includes('第 1 版'))
  const final=await request('teacher','claims/'+notices[0].claimId)
  assert.equal(final.state,'archived')
  assert.equal(final.ruleVersion,version)
  assert.equal(final.records.length,6)
  assert.deepEqual(final.attachments.map(f=>f.code),['invoice','invoice'])
  assert.deepEqual(final.attachments.map(f=>f.label),['发票','发票'])
  const original=await request('teacher','claims/'+first.id)
  assert.equal(original.ruleVersion,first.ruleVersion)
  assert.equal(original.attachments[0].code,'voucher')
  for(const [name,count] of Object.entries({head:2,finance:2,leader:1,principal:1,other:0,otherhead:0,otherleader:0})) {
    const items=(await request(name,inbox)).items.filter(n=>n.claimNo===first.claimNo)
    assert.equal(items.length,count)
    assert.ok(items.every(n=>n.kind==='pending' && n.read))
  }
  const focus=inbox+'/'+notices[0].id+'/open'
  for(const u of ['other','head','finance','root','admin']) await request(u,focus,{},403)
  for(const u of ['teacher','head','principal','other','root','admin']) await request(u,excel,{ids:[final.id]},403)
  for(const ids of [[],[final.id,final.id],['1'],[0],Array.from({length:2001},(_,i)=>i+1)]) await request('finance',excel,{ids},400)
  await request('finance',excel,{ids:[final.id,first.id]},403)
  console.log('PASS immutable labels, distinct per-event notices, recipient isolation, finance-only export')

  step='historical rules'
  const rootPage=await page('root')
  await rootPage.click('#nav-policies')
  await rootPage.locator('[data-policy-version="'+version+'"] .policy-view').waitFor()
  await photo(rootPage,'current-rules')
  await rootPage.click('[data-policy-version="'+version+'"] .policy-view')
  await rootPage.waitForSelector('.policy-history')
  assert.match(await rootPage.locator('.policy-history').innerText(),/发票/)
  assert.equal(await rootPage.locator('.policy-history .policy-summary').count(),6)
  await rootPage.waitForTimeout(400)
  await photo(rootPage,'rule-history')
  await rootPage.keyboard.press('Escape')
  await rootPage.locator('.policy-history').waitFor({state:'hidden'})
  await rootPage.click('#logout')
  await rootPage.close()
  console.log('PASS historic rule matrix and version list')

  step='H5 inbox and navigation'
  const m=await page('teacher',true)
  await m.locator('.inbox').tap()
  const card=m.locator('.notice-item').filter({hasText:first.claimNo}).first()
  await card.waitFor()
  await m.waitForTimeout(380)
  await photo(m,'mobile-notices')
  await card.tap()
  await m.locator('.policy').filter({hasText:'V'+version}).waitFor()
  await m.getByText(new RegExp(final.archiveNo)).waitFor()
  await m.waitForTimeout(350)
  await photo(m,'mobile-detail')
  await m.close()
  assert.equal((await request('teacher',inbox+'/unread')).unread,teacher.unread-(notices[0].read?0:1))
  assert.equal((await request('teacher',focus,{})).id,final.id)
  assert.equal((await request('teacher',inbox+'/'+notices[4].id+'/open',{})).id,first.id)
  // Do not mark unrelated notifications read.
  if(!teacher.items.some(n=>!n.read && n.claimNo!==first.claimNo)) {
    assert.equal((await request('teacher',inbox+'/read-all',{})).ok,true)
    assert.equal((await request('teacher',inbox+'/unread')).unread,0)
  }
  step='finance filtered download'
  const f=await page('finance')
  await f.click('#notifications')
  const selected=f.locator('[data-notice-claim="'+final.id+'"]')
  await selected.waitFor()
  await f.waitForTimeout(400)
  await photo(f,'web-notices')
  await selected.click()
  await f.waitForSelector('.claim-detail')
  assert.equal(await f.locator('.material-label').count(),2)
  await f.keyboard.press('Escape')
  await f.locator('.claim-detail').waitFor({state:'hidden'})
  await f.click('#nav-archive')
  await f.fill('#claim-search',final.claimNo)
  await f.waitForSelector('[data-claim-id="'+final.id+'"]')
  assert.equal(await f.locator('tr[data-claim-id]').count(),1)
  const download=f.waitForEvent('download')
  await f.click('#archive-export')
  const file=await download
  assert.match(file.suggestedFilename(),/\.xlsx$/)
  await file.saveAs(out+'/ledger.xlsx')
  await photo(f,'web-archive')
  await f.click('#logout')
  await f.close()
  // Inspect the actual binary from the Web UI without adding runtime dependencies.
  execFileSync('.local/venv/Scripts/python.exe',['-B','-c',`
import zipfile, sys
from xml.etree import ElementTree as ET
from decimal import Decimal
book = zipfile.ZipFile(sys.argv[1])
assert book.testzip() is None
def rows(i):
    data = ET.fromstring(book.read(f'xl/worksheets/sheet{i}.xml'))
    assert not data.findall('.//{*}f')
    return [[ ''.join(cell.itertext()) for cell in row ] for row in data.findall('.//{*}row')]
ledger, history = rows(1), rows(2)
assert len(ledger)==3 and len(history)==7
assert ledger[1][:2]==sys.argv[2:4]
assert all(row[:2]==ledger[1][:2] for row in history[1:])
assert Decimal(ledger[1][6])==Decimal(ledger[2][6])==Decimal("128.50")
assert [int(row[2]) for row in history[1:]]==[1,1,2,2,2,2]
`,out+'/ledger.xlsx',final.archiveNo,final.claimNo])
  console.log('PASS H5 notice links, read state, Web filter and XLSX totals',final.id,final.claimNo,final.archiveNo)
}
async function main() {
  assert.equal((await request(null,'status')).mode,'local')
  await request(null,inbox,undefined,401)
  for(const u of ['admin','root']) await request(u,inbox,undefined,403)
  for(const u of ['admin','teacher','finance']) {
    await request(u,policies,undefined,403)
    await request(u,policies,{},403)
  }
  const [base]=await history()
  browser=await chromium.launch({channel:'msedge',headless:true})
  if(process.argv[2]==='verify') {
    const first=await request('teacher','claims/'+Number(process.argv[3]))
    assert.match(first.title,/^教研组办公用品 · 联调 [a-f0-9]{6}$/)
    const last=(await request('teacher','claims?scope=archive')).find(c=>c.claimNo===first.claimNo)
    return verifyArchive(first,last.ruleVersion)
  }
  assert.equal(base.rules.length,5)
  assert.ok(base.rules.every(r=>r.requirements[0].code==='voucher' &&
    (r.requirements.length===1 || (r.requirements.length===2 && r.requirements[1].code==='contract' && r.requirements[1].min===0)) &&
    r.requirements[0].min===1 && r.requirements[0].max===8),'Expected the initial generic voucher pilot')
  const broken=structuredClone(base.rules)
  broken[0].fromCents=2
  await request('root',policies,{baseVersion:base.version,name:'区间缺口',rules:broken},400)
  step='submit with compiled miniapp'
  const first=JSON.parse(execFileSync(process.execPath,['apps/miniapp/scripts/accept.mjs',process.argv[2]?'detail':'submit',...(process.argv[2]?[process.argv[2]]:[])],{encoding:'utf8'}))
  console.log('Pilot R1',first.id,first.claimNo,'V'+first.ruleVersion)
  const original=await request('teacher','claims/'+first.id)
  assert.match(original.title,/^教研组办公用品 · 联调 [a-f0-9]{6}$/)
  assert.equal(first.revision,1)
  if(first.state==='in_review' && first.stage===1) {
    step='Web pending notification'
    await pending(first)
  }
  const name='联调示例 · 采购分档 '+first.claimNo.slice(-6)
  const version=base.version+1
  try {
    step='Web publish'
    const trial=await publishTrial(base,name)
    step='validate published rules'
    await negatives(base,trial)
    step='mobile checklist'
    await mobileForm(trial.version)
    step='reject, supplement, four approvals and archive'
    execFileSync(process.execPath,['scripts/flow-check.cjs',String(first.id)],{stdio:'inherit'})
  } finally { await restore(base,name) }
  step='verify archive and permissions'
  await verifyArchive(first,version)
}
try {
  await main()
} catch(err) {
  console.error('FAILED',step,err.name,String(err.stack).split('\n').filter(l=>l.includes('phase2-check.mjs:')).slice(0,3))
  if(err.code==='ERR_ASSERTION') console.error(String(err.message).slice(0,200))
  process.exitCode=1
} finally {
  if(browser) await browser.close()
  for(const user of tokens.keys()) await request(user,'auth/logout',{})
}
