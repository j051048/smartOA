// Local-only synthetic fixtures. Use the compiled browser to generate selectable PDF text
// and independent raster images. No school names, real tax numbers or external resources.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {sampleBudgetFor} = require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out=process.argv[2]==='preview'?'.local/verification/finance-preview':'.local/verification/finance'
fs.mkdirSync(out,{recursive:true})
const url='http://127.0.0.1:8080/api/v1/'
const web='http://127.0.0.1:5173/'
let browser,step='start'
async function generate(run) {
  const p=await browser.newPage({viewport:{width:1500,height:940}})
  await p.route('**/*',r=>r.abort())
  for(const [file,title,lines] of [
    ['invoice.pdf','电子发票（普通发票）',[
      '发票号码：'+run,'开票日期：2026年12月10日','购买方：模拟学校','销售方：教学设备测试中心',
      '项目名称　 数量　 单价　　 金额　　 税率　 税额','展示台　　 2　　 1000.00　 2000.00　 0%　　0.00',
      '合计 ￥2000.00 ￥0.00','价税合计（小写）￥2000.00']],
    ['receipt.png','物资签收单',[
      '单据编号：QS-'+run.slice(-9),'签收日期：2026年12月10日','展示台　 数量：1　 单价：1000.00　 金额：1000.00',
      '合计金额：1000.00元','签收人：测试经办人']],
    ['corrected.pdf','物资签收单',[
      '单据编号：QS-'+run.slice(-9),'签收日期：2026年12月10日','品名　　　 数量　　 单价　　　 金额',
      '展示台　　 2　　　 1000.00　　 2000.00','合计金额：2000.00元','签收人：测试经办人']],
    ['copy.pdf','电子发票（普通发票）',[
      '发票号码：'+run,'开票日期：2026年12月10日','购买方：模拟学校','销售方：教学设备测试中心',
      '展示台 数量：2 单价：1000.00 金额：2000.00','合计 ￥2000.00 ￥0.00','价税合计（小写）￥2000.00']]
  ]) {
    await p.setContent('<meta charset="utf-8"><style>@page{size:1500px 940px;margin:0}body{margin:40px 72px;font:36px/1.8 "Microsoft YaHei";color:#172631}h1{font-size:54px;text-align:center;margin:0;padding-bottom:12px;border-bottom:2px solid #496376}footer{border-top:2px solid #496376;font-size:30px;margin-top:22px;padding-top:12px;color:#655b54}</style><h1>'+title+'</h1>'+lines.map(line=>'<div>'+line+'</div>').join('')+'<footer>校园联调样张 · 合成数据 · 不作凭证</footer>')
    if(file.endsWith('.pdf')) await p.pdf({path:out+'/'+file,preferCSSPageSize:true})
    else await p.screenshot({path:out+'/'+file})
    if(file==='invoice.pdf') await p.screenshot({path:out+'/invoice.png'})
  }
  fs.writeFileSync(out+'/invalid.pdf','%PDF-1.7\nSynthetic unreadable document\n%%EOF')
  await p.close()
}
function preview() {
  for(const file of ['invoice.pdf','corrected.pdf','copy.pdf','receipt.png','invoice.png']) {
    const result=JSON.parse(execFileSync('.local/ocr-venv/Scripts/python.exe',['-B','-m','services.risk.finance_worker','voucher'],{
      input:fs.readFileSync(out+'/'+file),timeout:110000
    }))
    console.log(file,result.engine,result.kind,result.number,result.totalCents,result.lines?.map(l=>[l.name,l.quantity,l.unitPriceCents,l.amountCents]),result.issues?.map(i=>i.code),result.error)
    assert.equal(result.kind,['receipt.png','corrected.pdf'].includes(file)?'receipt':'invoice')
    assert.equal(result.totalCents,file==='receipt.png'?100000:200000)
    assert.equal(result.lines.length,1)
    assert.equal(result.lines[0].unitPriceCents,100000)
    assert.equal(result.lines[0].amountCents,result.totalCents)
    assert.ok(result.evidence.every(e=>e.page===1 && e.text.length>0 && e.confidence>0))
    if(file.endsWith('.png')) assert.match(result.engine,/Paddle/)
  }
}

const credentials=()=>new Map(fs.readFileSync('.local/campus-accounts.txt','utf8').trim().split(/\r?\n/).map(row=>row.split('\t')))
const sessions=new Map()
async function api(user,route,body,expected=200) {
  if(user && !sessions.has(user)) {
    const login=await api(null,'auth/login',{username:user,password:credentials().get(user)})
    sessions.set(user,login.token)
  }
  const headers=user?{Authorization:'Bearer '+sessions.get(user)}:{}
  const options={headers,signal:AbortSignal.timeout(12000),redirect:'error'}
  if(body) {
    options.method='POST'
    if(body instanceof FormData) options.body=body
    else { headers['Content-Type']='application/json'; options.body=JSON.stringify(body) }
  }
  const response=await fetch(url+route,options)
  assert.equal(response.status,expected,route+' expected '+expected+' got '+response.status)
  return response.json()
}
async function upload(name) {
  const form=new FormData()
  form.append('file',new Blob([fs.readFileSync(out+'/'+name)],{type:name.endsWith('.pdf')?'application/pdf':'image/png'}),name)
  return (await api('teacher','attachments',form)).id
}
async function submit(run,files,previous,copy=false) {
  const {ruleVersion,requirements}=await api('teacher','reimbursements/precheck',{category:'procurement',amountCents:200000})
  assert.ok(requirements.some(r=>r.code==='voucher' && r.min<=files.length && r.max>=files.length))
  assert.ok(requirements.every(r=>r.code==='voucher' || r.min===0))
  const budget=await sampleBudgetFor(200000,api)
  const attachmentIds=[]
  for(const f of files) attachmentIds.push(typeof f==='number'?f:await upload(f))
  const body={...budget,requestId:'audit-'+run+(copy?'-copy':previous?'-supplement':'-initial'),category:'procurement',
    amountCents:200000,title:(copy?'查重联调样例 · ':'展示台采购 · 识别联调 ')+run.slice(-6),
    description:'校园财务识别联调，所附票据为合成测试数据，不作真实凭证。',attachmentIds,
    ruleVersion,materialCodes:files.map(()=> 'voucher'),previousId:previous?.id}
  const claim=await api('teacher','claims',body)
  console.log('Submitted',claim.id,claim.claimNo,'R'+claim.revision)
  assert.equal((await api('teacher','claims',body)).id,claim.id)
  return claim
}
const decide=(name,claim,reason)=>api(name,'claims/'+claim.id+'/decisions',{stage:claim.stage,
  decision:reason?'rejected':'approved',opinion:reason||'合成数据联调，已核对测试材料。'})
async function review(id) {
  const target='claims/'+id+'/review'
  const before=await api('finance',target)
  if(before.status==='not_run' || before.documents.some(d=>d.state==='failed'))
    await api('finance',target,{})
  for(let i=0;i<180;i++) {
    const result=await api('finance',target)
    if(result.status!=='running') {
      assert.equal(result.requiresManualReview,true)
      console.log('Review',id,result.status,result.documents.map(d=>[d.kind,d.engine,d.totalCents,d.cached]),result.issues.map(i=>i.code))
      return result
    }
    await new Promise(resolve=>setTimeout(resolve,1000))
  }
  throw Error('Review timeout')
}
async function panel(id,screen,expected) {
  const p=await browser.newPage({viewport:{width:1440,height:1320}})
  p.setDefaultTimeout(10000)
  await p.route('**/*',route=>route.request().url().startsWith(web)?route.continue():route.abort())
  await p.goto(web)
  await p.fill('#username','finance')
  await p.fill('#password',credentials().get('finance'))
  await p.click('#login')
  await p.waitForSelector('#logout')
  const data=await api('finance','claims/'+id)
  await p.click(data.canDecide?'#nav-pending':'#nav-processed')
  await p.fill('#claim-search',data.claimNo)
  const row=p.locator('tr[data-claim-id="'+id+'"]')
  await row.locator('.claim-open').click()
  const review=p.locator('#finance-review')
  await p.waitForSelector('#finance-review[data-status="warning"]')
  assert.ok(await review.locator('.review-issue[data-code="'+expected+'"]').count())
  await review.scrollIntoViewIfNeeded()
  await p.waitForTimeout(400)
  await p.screenshot({path:out+'/'+screen+'.png',animations:'disabled'})
  if(screen==='comparison') {
    assert.ok(await review.locator('.review-line.over-limit').count()>=2)
    await review.locator('.review-evidence > summary').first().click()
    const original=p.waitForEvent('download')
    await review.locator('.review-original').first().click()
    assert.ok(fs.readFileSync(await (await original).path()).equals(fs.readFileSync(out+'/invoice.pdf')))
    await review.locator('.review-evidence').first().scrollIntoViewIfNeeded()
    await p.screenshot({path:out+'/evidence.png',animations:'disabled'})
  }
  await p.keyboard.press('Escape')
  await p.locator('.claim-detail').waitFor({state:'hidden'})
  await p.click('#logout')
  await p.close()
}
function has(result,code) { return result.issues.some(i=>i.code===code) }
async function test() {
  const info=out+'/test.json'
  if(process.argv[2]!=='preview') assert.equal((await api(null,'status')).mode,'local')
  let state
  if(['verify','resume'].includes(process.argv[2])) {
    state=JSON.parse(fs.readFileSync(info,'utf8'))
    if(process.argv[2]==='verify') assert.ok(state.finished)
  } else {
    state={run:'2690000000'+Math.floor(Date.now()/1000)}
    await generate(state.run)
    if(process.argv[2]==='preview') return preview()
  }
  const remember=(key,value)=>{state[key]=value;fs.writeFileSync(info,JSON.stringify(state))}
  async function get(key,create) {
    if(!state[key]) remember(key,(await create()).id)
    const sample=await api('teacher','claims/'+state[key])
    assert.ok(sample.title.endsWith(state.run.slice(-6)) && sample.description.startsWith('校园财务识别联调'))
    assert.equal(sample.amountCents,200000)
    return sample
  }
  async function head(c) {
    const target='claims/'+c.id+'/review'
    await api(null,target,undefined,401)
    for(const name of ['teacher','head','other','root','admin','principal']) await api(name,target,undefined,403)
    await api('teacher',target,{},403)
    if(c.state==='in_review' && c.stage===1) {
      await api('finance',target,undefined,403)
      return decide('head',c)
    }
    return c
  }
  step='initial submission and data isolation'
  const first=await head(await get('first',()=>submit(state.run,['invoice.pdf','receipt.png'])))
  step='compare invoice and raster receipt'
  const prev=await review(first.id)
  assert.equal(prev.status,'warning')
  assert.equal(prev.invoiceTotalCents,200000)
  assert.equal(prev.receiptTotalCents,100000)
  assert.equal(prev.documents[0].number,state.run)
  assert.match(prev.documents[1].engine,/Paddle/)
  assert.equal(prev.documents[1].lines[0].unitPriceCents,100000)
  assert.equal(prev.thresholdCents,100000)
  for(const code of ['unit_price_at_or_above_limit','document_amount_mismatch','receipt_amount_mismatch','quantity_mismatch']) assert.ok(has(prev,code),code)
  await api('finance','claims/'+first.id+'/review',{amountCents:100},400)
  step='Web comparison and authorized download'
  await panel(first.id,'comparison','quantity_mismatch')
  if(first.state==='in_review') await decide('finance',first,'签收数量与发票数量不一致，请补充更正后的签收单。')
  step='corrected resubmission'
  let next=await head(await get('next',()=>submit(state.run,[first.attachments[0].id,'corrected.pdf'],first)))
  assert.equal(next.claimNo,first.claimNo)
  const fixed=await review(next.id)
  assert.ok(fixed.documents[0].cached)
  assert.equal(fixed.invoiceTotalCents,200000)
  assert.equal(fixed.receiptTotalCents,200000)
  assert.ok(!fixed.issues.some(i=>/duplicate|mismatch/.test(i.code)))
  assert.ok(has(fixed,'unit_price_at_or_above_limit'))
  if(next.state==='in_review') {
    for(let i=next.stage;i<=4;i++) next=await decide(['','head','finance','leader','principal'][i],next)
  }
  assert.equal(next.state,'archived')
  console.log('Archive',next.id,next.archiveNo)
  step='cross-claim duplicate, invalid document and retry'
  const copy=await head(await get('copy',()=>submit(state.run,['copy.pdf','corrected.pdf','invalid.pdf'],undefined,true)))
  const repeated=await review(copy.id)
  assert.ok(has(repeated,'duplicate_file'))
  assert.ok(has(repeated,'duplicate_invoice'))
  assert.ok(has(repeated,'recognition_failed'))
  assert.ok(!JSON.stringify(repeated).includes(first.claimNo))
  assert.equal(repeated.documents[2].state,'failed')
  assert.equal(repeated.invoiceTotalCents,null)
  assert.equal(repeated.receiptTotalCents,null)
  assert.equal(repeated.documents[1].cached,true)
  await panel(copy.id,'duplicate','duplicate_invoice')
  if(copy.state==='in_review') {
    const mirror=await api('finance','claims/'+next.id+'/review')
    assert.ok(has(mirror,'duplicate_invoice'))
    await decide('finance',copy,'联调模拟重复报账，票号及附件与已归档单据重复，请勿重报。')
  }
  assert.ok(!has(await api('finance','claims/'+next.id+'/review'),'duplicate_invoice'))
  remember('finished',true)
  console.log('PASS OCR, per-item threshold, corrections, cache, historical comparison, review privacy, retry, original and archive')
}
async function check() {
  assert.ok([undefined,'preview','resume','verify'].includes(process.argv[2]),'Allowed modes are preview, resume, verify or no argument.')
  browser=await chromium.launch({channel:'msedge',headless:true})
  try { await test() } finally {
    await browser.close()
    for(const user of sessions.keys()) await api(user,'auth/logout',{})
  }
}
check().catch(e=>{
  console.error('FAILED',step,e.name,String(e.stack).split('\n').filter(s=>s.includes('finance-check.cjs:')).slice(0,3))
  if(e.code==='ERR_ASSERTION') console.error(String(e.message).slice(0,160))
  process.exitCode=1
})
