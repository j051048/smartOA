// Local-only, synthetic books. "verify" reads the previous run, "resume" continues it.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
process.chdir(path.resolve(__dirname,'..'))
const {request,claim,localUsers,signOut,sampleBudgetFor}=require('./pilot-client.cjs')
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const mode=process.argv[2]||'verify',out='.local/verification/vouchers',web='http://127.0.0.1:5173/'
fs.mkdirSync(out,{recursive:true})
const state=out+'/test.json',data=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{}
const save=patch=>{Object.assign(data,patch);fs.writeFileSync(state,JSON.stringify(data))}
const finance=(p,b,s)=>request('finance',p,b,s),review=()=>claim(data.id)+'/review'
let browser,p,step='launch'
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const shot=async name=>{await wait(430);await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})}
const has=(r,code)=>r.issues.some(i=>i.code===code)
async function create() {
  assert.ok(!data.id,'A test already exists. Use verify or resume.')
  const r=await request('teacher','reimbursements/precheck',{category:'procurement',amountCents:200000})
  assert.ok(r.requirements.every(i=>i.code==='voucher'||i.min===0))
  assert.equal((await finance('risk/current')).thresholdCents,100000)
  const budget=await sampleBudgetFor(200000)
  const key='2695000000'+Math.floor(Date.now()/1000)
  p=await browser.newPage({viewport:{width:1330,height:810}})
  await p.route('**/*',r=>r.abort())
  const style='<meta charset="utf-8"><style>@page{size:1330px 810px;margin:0}body{margin:0;color:#132f38;font:34px/1.8 "Microsoft YaHei";}section{padding:40px 76px;box-sizing:border-box;height:810px;position:relative;break-after:page}section:last-child{break-after:auto}h1{color:#165d60;font-size:51px;margin:0 0 35px;text-align:center;border-bottom:3px solid #418486}footer{position:absolute;bottom:50px;width:1170px;border-top:2px solid #9cabad;padding-top:16px;color:#587278;font-size:26px}</style>'
  const section=(name,lines,page)=>'<section><h1>'+name+'</h1>'+lines.map(l=>'<div>'+l+'</div>').join('')+'<footer>校园联调　 /　 合成样张　 ·　 不作真实凭证　　　　　　　　　　　　　'+page+'</footer></section>'
  await p.setContent(style+section('电子发票（普通发票）',[
    '发票号码：'+key,'填开时间：2026-12-18','购买方：星河实验学校','销售方：星河设备有限公司','项目：教学展示台采购','明细和价税合计见次页。'],'1 / 2')+
    section('教学展示台采购明细',['项目名称　 　 数量　 　 单价　　　 金额　　　 税率　　 税额',
      '展示台　　　  2　　　 1000.00　　 2000.00　　 0%　　 0.00','合计 ￥2000.00   ￥0.00','价税合计（小写）￥2000.00'],'2 / 2'))
  await p.pdf({path:out+'/invoice.pdf',preferCSSPageSize:true})
  await p.setContent(style+section('物资签收单',['单据编号：QS-'+key.slice(-9),'签收日期：2026年12月19日','收货单位：星河实验学校',
    '展示台　 数量：2　 单价：1000.00　 金额：2000.00','本次实收：人民币贰仟元整（￥2000.00）','签收人：测试经办人'],'1 / 1'))
  await p.screenshot({path:out+'/receipt.png'})
  await p.close()
  p=null
  const attachmentIds=[]
  for(const name of ['invoice.pdf','receipt.png']) {
    const form=new FormData()
    form.append('file',new Blob([fs.readFileSync(out+'/'+name)],{type:name.endsWith('png')?'image/png':'application/pdf'}),name)
    attachmentIds.push((await request('teacher','attachments',form)).id)
  }
  const c=await request('teacher','claims',{...budget,requestId:'voucher-'+key,category:'procurement',amountCents:200000,
    title:'图文审核联调 · 展示台 '+key.slice(-6),description:'本机合成样张，用于人工补录开票时间与签收合计。',attachmentIds,
    ruleVersion:r.ruleVersion,materialCodes:['voucher','voucher']})
  save({id:c.id,no:c.claimNo,key})
  console.log('Submitted synthetic case',c.claimNo,c.id)
}
async function current() {
  for(let i=0;i<140;i++) {
    const v=await finance(review())
    if(v.status!=='running') return v
    await wait(1000)
  }
  throw Error('OCR did not finish')
}
const edit=(v,index,changes)=>({baseVersion:v.editVersion,attachmentId:v.documents[index].id,sourceToken:v.sourceToken,
  reason:'合成票据试算，校验金额与单价边界',changes})
const delta=(field,value,lineIndex=null)=>({field,value,lineIndex})
async function source() {
  step='permissions and source checks'
  let c=await request('teacher',claim(data.id))
  assert.ok(c.claimNo===data.no && c.title.startsWith('图文审核联调'))
  if(c.state==='in_review' && c.stage===1) {
    assert.notEqual(mode,'verify')
    await finance(review(),null,403)
    await request('head',claim(c.id)+'/decisions',{stage:1,decision:'approved',opinion:'合成票据联调，材料已提交。'})
  }
  const v=await current(),[i,r]=v.documents
  console.log('Facts',v.documents.map(d=>[d.kind,d.pages,d.lines.length,d.evidence.length,d.totalCents]),'version',v.editVersion)
  assert.ok(i.pages===2 && i.kind==='invoice' && r.pages===1 && r.kind==='receipt' && r.engine.includes('Paddle'))
  assert.equal(i.number,data.key)
  assert.equal(i.lines[0].page,2)
  assert.equal(r.lines[0].amountCents,200000)
  for(const d of [i,r]) for(const e of [...d.lines,...d.evidence]) {
    assert.ok(e.line>0 && e.box.length===4 && e.box[2]>e.box[0] && e.box[3]>e.box[1])
  }
  for(const other of ['teacher','root','leader','admin','head','principal','other']) {
    for(const url of ['/export','/'+i.id+'/pages/1']) await request(other,review()+url,null,403)
    await request(other,review()+'/corrections',{},403)
  }
  await request(null,review()+'/export',null,401)
  await finance(review()+'/'+r.id+'/pages/2',null,400)
  await finance(review()+'/999999/pages/1',null,403)
  assert.equal((await finance(review()+'/'+i.id+'/pages/2'))[0],255)
  return v
}
async function preview(v) {
  step='validation, trial recalculation, duplicate and policy binding'
  if(v.editVersion!==0) return
  assert.ok(v.canEdit && v.documents[0].date===null && v.receiptTotalCents===null)
  const target=review()+'/preview',save=review()+'/corrections'
  const body=edit(v,0,[delta('quantity','3',0),delta('taxRate','13',0),delta('amountCents','200000',0),
    delta('taxCents','0',0),delta('totalCents','201000')])
  const result=await finance(target,body)
  for(const code of ['line_amount_mismatch','tax_sum_mismatch','line_tax_mismatch','invoice_amount_mismatch']) assert.ok(has(result,code),code)
  assert.equal(result.editVersion,0)
  const below=await finance(target,edit(v,1,[delta('unitPrice','999.99',0)]))
  assert.equal(below.issues.filter(i=>i.code==='unit_price_at_or_above_limit').length,1)
  const sample='.local/verification/finance/test.json'
  if(fs.existsSync(sample)) {
    const old=JSON.parse(fs.readFileSync(sample))
    assert.ok(has(await finance(target,edit(v,0,[delta('number',old.run)])),'duplicate_invoice'))
  } else console.log('SKIP duplicate number probe without finance-check fixture')
  await finance(save,{...body,reason:' '},400)
  await finance(save,{...body,actorId:1},400)
  await finance(save,{...body,sourceToken:'0'.repeat(64)},409)
  await finance(save,{...body,baseVersion:1},409)
  await finance(target,edit(v,1,[delta('taxRate','13',0)]),400)
  await finance(target,edit(v,0,[delta('box','123',0)]),400)
  await finance(target,edit(v,0,[delta('quantity','2',22)]),400)
  await finance(target,edit(v,0,[delta('number','12345678'),delta('number','12345678')]),400)
  await finance(target,{...body,attachmentId:999999},403)
  const unchanged=await current()
  assert.equal(unchanged.editVersion,0)
  assert.deepEqual(unchanged.documents,v.documents)
  console.log('PASS no-write preview, unit price, tax, totals, duplicate number, stale version, permissions')
}

async function exercise(v) {
  step='open review'
  let c=await finance(claim(data.id))
  const originals=v.documents.map(d=>d.evidence)
  p=await browser.newPage({viewport:{width:1600,height:1120}})
  p.setDefaultTimeout(10000)
  await p.route('**/*',r=>r.request().url().startsWith(web)?r.continue():r.abort())
  await p.goto(web)
  await p.fill('#username','finance')
  await p.fill('#password',localUsers().get('finance'))
  await p.click('#login')
  await p.waitForSelector('#logout')
  await p.click(c.canDecide?'#nav-pending':'#nav-processed')
  await p.fill('#claim-search',data.no)
  await p.locator('tr[data-claim-id="'+data.id+'"] .claim-open').click()
  const visible=p.locator('.review-document:visible')
  await visible.waitFor()
  const capture=async(selector,name)=>{
    await p.locator(selector).evaluate(el=>el.scrollIntoView({block:'center'}))
    await shot(name)
  }
  for(const [index,d] of v.documents.entries()) {
    step='locate '+d.kind
    await p.click('.voucher-tab[data-id="'+d.id+'"]')
    await visible.locator('[data-locate="line-0"]').click()
    const page=visible.locator('.voucher-page[data-page="'+d.lines[0].page+'"]')
    await page.locator('img').evaluate(img=>img.decode())
    const mark=page.locator('[data-mark-key="line-0"][aria-pressed=true]')
    await mark.waitFor()
    const a=await page.boundingBox(),b=await mark.boundingBox(),box=d.lines[0].box
    const pos=[(b.x-a.x)/a.width,(b.y-a.y)/a.height,(b.x+b.width-a.x)/a.width,(b.y+b.height-a.y)/a.height]
    assert.ok(pos.every((n,i)=>Math.abs(n-box[i])<0.015))
    if(index===0) {
      await page.locator('[data-code=totalCents]').click()
      await visible.locator('.cell.current[data-field=totalCents]').waitFor()
      await visible.locator('[data-locate="line-0"]').click()
    }
    await capture('.review-document:visible',index?'receipt-view':'invoice')
    if(index!==v.editVersion) continue
    assert.notEqual(mode,'verify')
    step='correct '+d.kind
    if(!index) {
      await visible.locator('[aria-label^=上一页]').click()
      await visible.locator('.voucher-page[data-page="1"] img').evaluate(img=>img.decode())
    }
    await p.click('#voucher-edit')
    const field=index?'totalCents':'date',value=index?'2000.00':'2026-12-18'
    await p.fill('#voucher-'+field,value)
    await p.fill('#voucher-reason',index?'据签收单第 1 页「本次实收」补录合计，核对展示台 2 台，每台 1000 元。':'据发票第 1 页「填开时间」补录开票日期。')
    assert.ok(await p.isDisabled('#voucher-save'))
    const trial=p.waitForResponse(r=>r.url().endsWith('/'+review()+'/preview'))
    await p.click('#voucher-preview')
    assert.equal((await trial).status(),200)
    await p.waitForSelector('#voucher-result')
    if(index) {
      const content=await p.locator('#voucher-result').innerText()
      assert.ok(content.includes('invoice.pdf') && content.includes('receipt.png'))
      await p.locator('.el-message').first().waitFor({state:'hidden'})
      await capture('#voucher-result','preview')
    }
    const pending=p.waitForResponse(r=>r.url().endsWith('/'+review()+'/corrections'))
    await p.click('#voucher-save')
    await p.locator('.el-message-box').getByRole('button',{name:'确认保存',exact:true}).click()
    assert.equal((await pending).status(),200)
    await p.waitForSelector('#voucher-edit')
    await finance(review()+'/corrections',edit(v,index,[delta(field,index?'1':'2026-12-19')]),409)
    v=await current()
    assert.equal(v.editVersion,index+1)
    assert.equal(v.history[0].changes[0].field,field)
    assert.deepEqual(v.documents.map(x=>x.evidence),originals)
    console.log('Saved',field,'version',v.editVersion)
  }
  step='verify recalculated totals, risks and history'
  assert.equal(v.editVersion,2)
  assert.equal(v.documents[0].date,'2026-12-18')
  assert.equal(v.invoiceTotalCents,200000)
  assert.equal(v.receiptTotalCents,200000)
  assert.equal(v.history.length,2)
  assert.ok(!v.issues.some(i=>/mismatch|missing_total/.test(i.code)))
  assert.equal(v.issues.filter(i=>i.code==='unit_price_at_or_above_limit').length,2)
  const risks=await finance('risk/center?q='+data.no+'&kind=finance')
  assert.equal(risks.rows.filter(r=>r.code==='unit_price_at_or_above_limit').length,2)
  assert.ok(!risks.rows.some(r=>/mismatch|missing_total/.test(r.code)))
  const links=p.locator('.review-issue .review-locate')
  assert.equal(await links.count(),2)
  await links.first().click()
  await visible.locator('.voucher-page[data-page="2"] [data-mark-key="line-0"][aria-pressed=true]').waitFor()
  await p.click('#review-history > summary')
  assert.equal(await p.locator('#review-history .changes section').count(),2)
  await capture('#review-history','history')
  step='download workbook'
  const dl=p.waitForEvent('download')
  await p.click('#review-export')
  await (await dl).saveAs(out+'/review.xlsx')
  assert.equal(fs.readFileSync(out+'/review.xlsx').subarray(0,2).toString(),'PK')
  await p.keyboard.press('Escape')
  await p.locator('.claim-detail').waitFor({state:'hidden'})
  await p.click('#logout')
  await p.close()
  step='archive synthetic case and check immutability'
  while(c.state!=='archived') {
    assert.ok(mode!=='verify' && c.claimNo===data.no && c.title.startsWith('图文审核联调') && c.stage>=2 && c.stage<=4)
    c=await request(['','','finance','leader','principal'][c.stage],claim(c.id)+'/decisions',
      {stage:c.stage,decision:'approved',opinion:'合成票据图文核对及修正联调，已核验原文。'})
  }
  assert.equal(c.records.length,4)
  v=await current()
  assert.equal(v.canEdit,false)
  assert.equal(v.history.length,2)
  assert.deepEqual(v.documents.map(x=>x.evidence),originals)
  await finance(review()+'/corrections',edit(v,1,[delta('totalCents','1')]),403)
  const report=await finance(review()+'/export')
  assert.equal(report.subarray(0,2).toString(),'PK')
  fs.writeFileSync(out+'/archived.xlsx',report)
  save({done:true,archive:c.archiveNo})
  console.log('PASS locate, highlight, trial, corrections, history, risks, download, archive and read-only',data.no,c.archiveNo)
}
async function start() {
  assert.ok(['run','resume','verify','prepare'].includes(mode))
  assert.equal((await request(null,'status')).mode,'local')
  browser=await chromium.launch({channel:'msedge',headless:true})
  if(mode==='verify') assert.ok(data.done)
  if(!data.id && ['prepare','run'].includes(mode)) await create()
  assert.ok(data.id && data.no,'Missing test claim. Run once in local test mode.')
  const v=await source()
  await preview(v)
  if(mode!=='prepare') await exercise(v)
}
start().catch(async e=>{
  console.error('FAILED',step,e.name,String(e.stack).split('\n').filter(s=>s.includes('voucher-check.cjs:')).slice(0,3))
  if(e.code==='ERR_ASSERTION') console.error(String(e.message).slice(0,180))
  if(p && !p.isClosed() && await p.locator('#finance-review').count()) await shot('debug').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{if(browser) await browser.close();await signOut()})
