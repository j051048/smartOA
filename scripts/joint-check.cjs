// All requests go to the local-only pilot. The typed checklist is restored in finally.
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path')
const {execFileSync}=require('node:child_process')
const {request,claim,route,signOut,localUsers}=require('./pilot-client.cjs')
process.chdir(path.resolve(__dirname,'..'))
const runtime=path.join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=require(fs.existsSync(runtime)?runtime:'playwright')
const out='.local/verification/joint',web='http://127.0.0.1:5173/',mode=process.argv[2]||'verify'
const state=out+'/test.json',data=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{}
const save=value=>{Object.assign(data,value);fs.writeFileSync(state,JSON.stringify(data))}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const root='admin/material-policies',active=async()=> (await request('root',root))[0]
const finance=(url,body,status)=>request('finance',url,body,status)
const joint=id=>claim(id)+'/joint-review',read=id=>finance(joint(id))
const types=['invoice','receipt','contract','purchase_approval','minutes']
const labels=['发票','签收单','合同','采购审批单','会议纪要']
const typed=types.map((code,i)=>({code,label:labels[i],min:1,max:1}))
const marker='本机联合审核 · 五项材料联调'
const name=(i,second)=>out+'/'+types[i]+(!second && [1,3,4].includes(i)?'-first':'')+'.pdf'
const has=(r,code)=>r.findings.some(f=>f.code===code)
let browser,p,step='launch'
async function fixtures() {
  fs.mkdirSync(out,{recursive:true})
  if(data.id) return
  const key=data.key||'2583000000'+Math.floor(Date.now()/1000)
  save({key})
  const page=await browser.newPage()
  await page.route('**/*',r=>r.abort())
  const style='<meta charset="utf-8"><style>@page{size:1090px 840px;margin:0}body{margin:0;color:#163d43;font:30px/1.7 "Microsoft YaHei"}section{box-sizing:border-box;height:840px;padding:42px 60px;position:relative;break-after:page}section:last-child{break-after:auto}h1{text-align:center;color:#136d72;margin:0 0 24px;font-size:43px;border-bottom:3px solid #418486}footer{position:absolute;bottom:44px;border-top:2px solid #89adae;font-size:21px;padding-top:16px;color:#587278;width:970px}</style>'
  const block=(title,lines)=>'<section><h1>'+title+'</h1>'+lines.map(l=>'<div>'+l+'</div>').join('')+'<footer>合成样张　/　仅供本地联合审核联调　　　　　　　　　　　　编号 '+key.slice(-9)+'</footer></section>'
  const pdf=async(i,second,html)=>{
    await page.setContent(style+html)
    await page.pdf({path:name(i,second),preferCSSPageSize:true})
  }
  const school='星河实验学校',vendor='星河设备有限公司',item='科学实验桌'
  await pdf(0,true,block('电子发票（普通发票）',['发票号码：'+key,'开票日期：2026-12-18','购买方：'+school,
    '销售方：'+vendor,'项目名称　  数量　 单价　　　 金额　　　税率　　 税额',item+'　 　 4　　 500.00　　 2000.00　　 0%　　 0.00',
    '合计 ￥2000.00   ￥0.00','价税合计（小写）￥2000.00']))
  await pdf(2,true,block('科学实验桌采购合同',['甲方（采购方）：'+school,'乙方（供应商）：'+vendor,
    '签订日期：2026-12-15','合同总金额：人民币2000.00元','采购科学实验桌四张。','双方按各自过错承担违约责任。','乙方对设备故障造成的损失承担责任。',
    '甲方在验收合格后30日内支付全部合同款。','质保期为24个月。争议由甲方所在地人民法院管辖。']))
  for(const good of [false,true]) {
    await pdf(1,good,block('物资签收单',['签收日期：2026-12-19','收货单位：'+school,'供货单位：'+vendor,
      item+' 数量：4 单价：'+(good?'500.00 金额：2000.00':'450.00 金额：1800.00'),
      good?'本次实收：人民币贰仟元整（￥2000.00）':'合计金额：1800.00元','签收人：测试经办人']))
    await pdf(3,good,block('采购审批单',['审批日期：2026-12-'+(good?'12':'20'),'采购单位：'+school,'供应商：'+vendor,
      '预算金额：'+(good?'2500':'1500')+'.00元','采购内容：科学实验桌四张','审批意见：同意采购。']))
    await pdf(4,good,good?block('校务会议纪要',['会议日期：2026-12-10','议题：教学设施采购','经讨论同意本次采购，项目决议见次页。'])+
      block('实验桌采购决议',['采购单位：'+school,'供应商：'+vendor,'议定金额：2000.00元','科学实验桌共四张。']):
      block('物资签收单',['签收日期：2026-12-19','收货单位：'+school,'供货单位：远桥商贸有限公司','合计金额：100.00元']))
  }
  await page.close()
}
function inspect() {
  for(const [i,second] of [[0,true],[1,true],[2,true],[3,true],[4,true],[1,false],[3,false],[4,false]]) {
    const {fields:f}=JSON.parse(execFileSync('.local/ocr-venv/Scripts/python.exe',['-B','-m','services.risk.joint_worker','read'],
      {input:fs.readFileSync(name(i,second)),timeout:40000}))
    console.log(i,second,f.kind,f.amountCents,f.limit,f.date,f.buyer,f.seller,f.notices)
    assert.equal(f.kind,!second&&i===4?'receipt':i===3?'approval':types[i])
    assert.ok(f.date && f.buyer && f.seller && (i===1 && second || f.amountCents))
  }
}
async function publish() {
  const base=await active()
  if(data.policy===base.version && base.name===marker) return
  assert.ok(base.name!==marker)
  const rules=base.rules.map(r=>r.category==='procurement' && r.fromCents<=200000 && r.toCents>=200000?
    {...r,requirements:typed}:r)
  save({base,policy:base.version+1})
  const saved=await request('root',root,{baseVersion:base.version,name:marker,rules})
  assert.equal(saved.version,data.policy)
}
async function restore() {
  if(!data.base) return
  const current=await active()
  if(current.version===data.policy && current.name===marker) {
    const restored=await request('root',root,{baseVersion:current.version,name:data.base.name,rules:data.base.rules})
    assert.deepEqual(restored.rules,data.base.rules)
    console.log('Restored previous material rules V'+restored.version)
  }
}
async function submit(previous) {
  step='miniapp '+(previous?'resubmit':'submit')
  const {compiledClient,sampleBudget,teacherAccount}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const {api,office}=compiledClient(file=>fs.readFileSync(file),()=>{})
  await api.login(...teacherAccount())
  try {
    const policy=await api.precheck('procurement',200000)
    assert.equal(policy.ruleVersion,data.policy)
    assert.ok(office.materialIssue(types.slice(0,-1).map(code=>({code})),policy.requirements))
    assert.equal(office.materialIssue(types.map(code=>({code})),policy.requirements),'')
    const budget=await sampleBudget(api,200000)
    const attachmentIds=[]
    for(const [i] of types.entries()) attachmentIds.push((await api.uploadAttachment(name(i,!!previous))).id)
    const form={...budget,category:'procurement',amountCents:200000,title:'联合审核联调 · 实验桌 '+data.key.slice(-6),
      description:'合成测试，四张实验桌，发票和签收单分别核对。',ruleVersion:data.policy,materialCodes:types,
      attachmentIds,requestId:office.requestId(),...(previous?{previousId:previous.id}:{})}
    if(!previous) await request('teacher','claims',{...form,materialCodes:types.slice(0,-1),attachmentIds:attachmentIds.slice(0,-1)},400)
    const c=await api.submitClaim(form)
    assert.equal(c.revision,previous?2:1)
    save(previous?{second:c.id,secondRule:c.ruleVersion}:{id:c.id,no:c.claimNo,firstRule:c.ruleVersion})
    console.log('PASS compiled WeChat submission',c.id,c.claimNo,c.revision,c.ruleVersion)
    return c
  } finally {await api.logout()}
}
async function current(id) {
  for(let i=0;i<165;i++) {
    const r=await read(id)
    if(r.status!=='running') return r
    await wait(2000)
  }
  throw Error('recognition timeout')
}
function decide(c,user,note,refuse=false,status=200) {
  assert.ok(c.claimNo===data.no && c.title.startsWith('联合审核联调') && mode!=='verify')
  return request(user,claim(c.id)+'/decisions',{stage:c.stage,decision:refuse?'rejected':'approved',opinion:note},status)
}
async function approval(id) {
  let c=await request('teacher',claim(id))
  if(c.state==='in_review' && c.stage===1) {
    await finance(joint(id),null,403)
    c=await decide(c,'head','合成材料联调，请财务核对五份原件。')
  }
  return c
}

async function confirmContract(c,r) {
  const file=(await finance(route(c.id))).documents[0]
  assert.equal(file.state,'ready')
  if(!file.review) {
    assert.equal(mode==='verify',false)
    assert.ok(has(r,'joint_contract'))
    await decide(c,'finance','测试合同专审必须独立完成',false,409)
    await finance(route(c.id)+'/'+file.id+'/review',{taskId:file.taskId,attempt:file.attempt,manual:false,
      summary:'已对照合成采购合同复核交易双方、合同金额及六类条款。',
      decisions:file.analysis.findings.map(f=>({code:f.code,decision:'confirmed',note:''}))})
    await finance(joint(c.id)+'/confirm',{token:r.token,note:'过期合同版本'},409)
  }
  const result=await read(c.id)
  assert.ok(!has(result,'joint_contract') && result.documents.find(d=>d.kind==='contract').contractReviewed)
  return result
}
const shot=async(name,selector)=>{
  if(selector) await p.locator(selector).evaluate(el=>el.scrollIntoView({block:'center'}))
  await wait(420)
  await p.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
}
async function login(user) {
  p=await browser.newPage({viewport:{width:1540,height:1180}})
  p.setDefaultTimeout(12000)
  await p.route('**/*',r=>r.request().url().startsWith(web) &&
    !(r.request().method()==='POST' && r.request().url().endsWith('/'+root)) ?r.continue():r.abort())
  await p.goto(web)
  await p.fill('#username',user)
  await p.fill('#password',localUsers().get(user))
  await p.click('#login')
  await p.waitForSelector('#logout')
}
async function template() {
  step='procurement example draft'
  const initial=await active()
  await login('root')
  await p.click('#nav-policies')
  await p.click('#policy-category-procurement')
  const band=p.locator('.policy-band').first()
  const codes=()=>band.locator('.material-code').evaluateAll(els=>els.map(el=>el.value))
  const before=await codes()
  for(const button of ['保留原清单','替换本档材料']) {
    await band.locator('.purchase-template').click()
    await p.locator('.el-message-box').getByRole('button',{name:button,exact:true}).click()
    await wait(300)
    assert.deepEqual(await codes(),button==='保留原清单'?before:types)
  }
  await shot('template','.policy-band:first-of-type')
  await p.reload()
  await p.click('#logout')
  await p.close()
  assert.deepEqual(await active(),initial)
  console.log('PASS template preview and cancel, no published changes V'+initial.version)
}
async function open(id) {
  step='web drawer '+id
  await login('finance')
  await p.click((await finance(claim(id))).canDecide?'#nav-pending':'#nav-processed')
  await p.fill('#claim-search',data.no)
  await p.locator('tr[data-claim-id="'+id+'"] .claim-open').click()
  await p.waitForSelector('#joint-review[data-status=ready]')
  if(await p.getAttribute('#joint-toggle','aria-expanded')!=='true') await p.click('#joint-toggle')
  await p.waitForSelector('#joint-requirements')
  assert.equal(await p.locator('.joint-document').count(),5)
}
async function record(c,r,note) {
  step='save note '+c.id
  if(r.confirmed) return r
  assert.ok(mode!=='verify' && r.canConfirm)
  const url=joint(c.id)+'/confirm'
  await finance(url,{token:r.token,note:' '},400)
  await finance(url,{token:r.token,note,actor:1},400)
  await finance(url,{token:'a'.repeat(64),note},409)
  await p.fill('#joint-note',note)
  const pending=p.waitForResponse(x=>x.url().endsWith('/'+url))
  await p.click('#joint-confirm')
  await p.locator('.el-message-box').getByRole('button',{name:'确认保存',exact:true}).click()
  assert.equal((await pending).status(),200)
  await p.waitForSelector('#joint-review[data-confirmed=true]')
  await finance(url,{token:r.token,note},409)
  const saved=await read(c.id)
  assert.ok(saved.confirmed && !saved.canConfirm && saved.history[0].note===note)
  assert.equal(saved.token,r.token)
  return saved
}
async function correct(c,r) {
  const receipt=r.documents.find(d=>d.code==='receipt')
  if(r.editVersion>0) return r
  step='pending receipt amount'
  assert.ok(has(r,'joint_incomplete') && receipt.amountCents===null && !r.documents.some(d=>d.state!=='ready'))
  r=await record(c,r,'五件已收，签收单合计需按原件本次实收补录，暂缓通过。')
  step='financial correction and automatic invalidation'
  await p.click('.voucher-tab[data-id="'+receipt.id+'"]')
  await p.click('#voucher-edit')
  await p.fill('#voucher-totalCents','2000.00')
  await p.fill('#voucher-reason','按签收单第 1 页本次实收贰仟元整补录，四张实验桌各 500 元。')
  await p.click('#voucher-preview')
  await p.waitForSelector('#voucher-result')
  await p.click('#voucher-save')
  const updated=p.waitForResponse(x=>x.url().endsWith('/'+joint(c.id)) && x.request().method()==='GET')
  await p.locator('.el-message-box').getByRole('button',{name:'确认保存',exact:true}).click()
  assert.equal((await updated).status(),200)
  await p.waitForSelector('#joint-review[data-confirmed=false] #joint-note')
  const after=await read(c.id)
  assert.equal(after.editVersion,1)
  assert.ok(after.canConfirm && !after.confirmed && after.token!==r.token && after.history.length===1)
  assert.equal(after.documents.find(d=>d.id===receipt.id).amountCents,200000)
  await finance(joint(c.id)+'/confirm',{token:r.token,note:'旧票据版本'},409)
  console.log('PASS Web voucher save invalidated previous opinion and recomputed joint findings')
  return after
}
async function locate(r,good) {
  step='original source '+(good?'meeting':'approval')
  const doc=r.documents.find(d=>d.code===(good?'minutes':'purchase_approval'))
  if(good) await p.click('.joint-document[data-id="'+doc.id+'"] [data-field=amountCents]')
  else {
    await p.click('.joint-group[data-group=amount]')
    await p.locator('.joint-finding[data-code=joint_limit] [data-id="'+doc.id+'"]').first().click()
  }
  const page=p.locator('.joint-page[data-page="'+(good?2:1)+'"]')
  await page.locator('img').evaluate(img=>img.decode())
  const mark=page.locator('.joint-highlight[data-code=amountCents][aria-pressed=true]')
  await mark.waitFor()
  assert.ok(await mark.evaluate(el=>{
    const s=getComputedStyle(el)
    return s.outlineStyle==='solid' && parseFloat(s.outlineWidth)>=2 && s.backgroundColor!=='rgba(0, 0, 0, 0)'
  }))
  const a=await page.boundingBox(),b=await mark.boundingBox()
  const box=doc.evidence.find(e=>e.field==='amountCents').box
  assert.ok(Math.abs((b.y-a.y)/a.height-box[1])<0.015 && Math.abs((b.x-a.x)/a.width-box[0])<0.015)
  await shot(good?'minutes':'approval','.source-view')
  await page.locator('.joint-highlight[data-code=seller]').click()
  await p.locator('[data-joint-source^=seller][aria-pressed=true]').waitFor()
  await p.getByRole('button',{name:'关闭原文',exact:true}).click()
  await p.click('.joint-group[data-group=""]')
}
async function review(id,good) {
  const c=await approval(id)
  assert.ok(c.claimNo===data.no && c.revision===(good?2:1))
  let r=await current(id)
  assert.equal(r.status,'ready')
  assert.equal(r.ruleVersion,good?data.secondRule:data.firstRule)
  assert.equal(r.documents.length,5)
  console.log('Revision',c.revision,'fields',r.documents.map(d=>[d.kind,d.amountCents,d.evidence.length]),r.findings.map(f=>f.code))
  step='permissions '+id
  await request(null,joint(id),null,401)
  for(const role of ['teacher','head','root','leader','principal','admin','other']) {
    await request(role,joint(id),null,403)
    await request(role,joint(id)+'/confirm',{},403)
    await request(role,joint(id)+'/'+r.documents[0].id+'/pages/1',null,403)
  }
  await finance(joint(id)+'/999999/pages/1',null,403)
  await finance(joint(id)+'/'+r.documents[0].id+'/pages/31',null,400)
  if(good) {
    const other=(await read(data.id)).documents[0].id
    await finance(joint(id)+'/'+other+'/pages/1',null,403)
    const old=await finance(claim(id)+'/review')
    assert.ok(old.documents[0].cached)
  }
  r=await confirmContract(c,r)
  await open(id)
  if(!good) {
    step='check wrong kinds and risk dashboard'
    for(const code of ['joint_missing','joint_kind','joint_amount','joint_limit','joint_date','joint_party'])
      assert.ok(has(r,code),code)
    const missing=r.requirements.find(req=>req.code==='minutes')
    assert.ok(missing.submitted===1 && missing.verified===0)
    await shot('exceptions','#joint-requirements')
    await locate(r,false)
    r=await record(c,r,'会议纪要栏误传签收单，另有超预算、日期倒序及供应商不一致。建议退回核实补件。')
  } else {
    r=await correct(c,r)
    step='recomputed report'
    if(r.findings.length) console.log('unexpected findings',r.findings.map(f=>f.message),r.documents.map(d=>d.notices))
    assert.deepEqual(r.findings,[])
    assert.ok(r.requirements.every(a=>a.verified===1 && a.submitted===1))
    assert.ok(r.documents.some(d=>d.kind==='approval' && d.limit && d.amountCents===250000))
    assert.ok(r.documents.some(d=>d.code==='receipt' && d.corrected.includes('amountCents')))
    await locate(r,true)
    r=await record(c,r,'对照五份原件核实，采购预算 2,500 元，实际 2,000 元。签收合计已补录，日期顺序及购销双方一致。')
    assert.ok(r.history.length===2 && r.history[1].token!==r.token)
    await shot('complete','#joint-review')
  }
  step='download and risk list'
  const dl=p.waitForEvent('download')
  await p.click('#review-export')
  await (await dl).saveAs(out+'/'+(good?'revised':'first')+'.xlsx')
  await p.keyboard.press('Escape')
  await p.locator('.claim-detail').waitFor({state:'hidden'})
  await p.click('#logout')
  await p.close()
  const card=await finance('risk/center?q='+data.no+'&kind=finance&size=50')
  const rows=card.rows.filter(row=>row.revisionId===id && row.code.startsWith('joint_'))
  if(good) assert.equal(rows.length,0)
  else assert.ok(rows.length>4 && rows.every(row=>row.status==='reviewed'))
  let next=c
  if(!good && c.state==='in_review') next=await decide(c,'finance','请补交会议纪要并核实预算、交易方及签收金额。',true)
  if(good) {
    while(next.state==='in_review') {
      assert.ok(next.stage>=2 && next.stage<=4)
      next=await decide(next,['','','finance','leader','principal'][next.stage],'合成材料已核对，按正常审批节点办理。')
    }
    fs.writeFileSync(out+'/archived.xlsx',await finance(claim(id)+'/review/export'))
  }
  await finance(joint(id)+'/confirm',{token:r.token,note:'只读测试'},403)
  assert.equal((await read(id)).canConfirm,false)
  console.log('PASS joint review',id,r.findings.length,'findings and',r.history.length,'notes',next.state)
  return next
}
async function main() {
  assert.ok(['sample','run','resume','verify','template'].includes(mode))
  browser=await chromium.launch({channel:'msedge',headless:true})
  if(mode==='sample') {await fixtures();return inspect()}
  assert.equal((await request(null,'status')).mode,'local')
  if(mode==='template') return template()
  if(mode==='verify') assert.ok(data.done)
  try {
    if(!data.id || !data.second) {
      assert.notEqual(mode,'verify')
      if(!data.id) await fixtures()
      await publish()
      if(!data.id) await submit()
    }
    const c=await review(data.id,false)
    assert.equal(c.state,'rejected')
    if(!data.second) await submit(c)
  } finally {if(mode!=='verify') await restore()}
  const archived=await review(data.second,true)
  assert.equal(archived.state,'archived')
  assert.equal(archived.records.length,6)
  assert.equal(archived.claimNo,data.no)
  assert.ok((await read(data.id)).confirmed && (await read(data.second)).confirmed)
  if(mode==='verify') {
    const material=(await read(data.second)).documents
    const pages=await Promise.all(material.map(d=>finance(joint(data.second)+'/'+d.id+'/pages/'+d.pages)))
    assert.ok(pages.every(b=>b[0]===255 && b[1]===216))
    console.log('PASS five simultaneous finance previews')
    await template()
  }
  save({done:true,archive:archived.archiveNo})
  console.log('PASS joint review return, revision, confirmation and archive',data.no,data.archive)
}
main().catch(async e=>{
  console.error('FAILED',step,e.name,String(e.stack).split('\n').filter(l=>l.includes('joint-check.cjs:')).slice(0,4))
  if(e.code==='ERR_ASSERTION') console.error(String(e.message).slice(0,180))
  if(p && !p.isClosed() && await p.locator('#joint-review').count()) await shot('debug').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{if(browser) await browser.close();await signOut()})
