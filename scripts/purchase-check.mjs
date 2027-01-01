// Compile both clients, start scripts/mysql.ps1 -Action start -WechatTest, then run node scripts/purchase-check.mjs --ui.
// Reuse the 13316-only pilot, synthetic attachments and loopback WeChat transport. No daily users or records.
import {strict as assert} from 'node:assert'
import {existsSync,mkdirSync,realpathSync,symlinkSync} from 'node:fs'
import {resolve} from 'node:path'
import {randomUUID as key} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'
import {validate} from './validate-samples.mjs'
import {stockJourney} from './purchase-stock-check.mjs'

let step='initialization'

// Reuse the repair pilot's isolated budget, material preview queue and four approval roles.
const route=id=>'purchases/'+id
const actions=id=>route(id)+'/actions'
const stages=['head','finance','leader','principal']
async function until(read,done,what){
  for(let i=0;i<200;i++){
    const value=await read()
    if(done(value))return value
    await wait(600)
  }
  throw Error('Timeout: '+what)
}
async function verify(pilot){
  const {origin,login,call}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  await login('root')
  const endpoint='admin/material-policies'
  const [previous]=await call('root',endpoint)
  const includesContract=r=>r.requirements.some(item=>item.code==='contract')
  const procurement=previous.rules.filter(r=>r.category==='procurement')
  if(procurement.every(includesContract))return run(pilot)
  // As in contract-check.cjs, extend only the isolated pilot default. Leave custom rules intact.
  assert.ok(!previous.formal&&procurement.length===1&&procurement.every(r=>r.requirements.length===1&&
    r.requirements[0].code==='voucher'&&r.requirements[0].min===1&&r.requirements[0].max===8),'Custom procurement policy: leave intact')
  const rules=previous.rules.map(r=>r.category!=='procurement'?r:
    {...r,requirements:[...r.requirements,{code:'contract',label:'合同',min:0,max:1}]})
  const policy=await call('root',endpoint,{baseVersion:previous.version,name:'本地采购联调 · 凭证与合同',rules})
  try{await run(pilot)}
  finally{await call('root',endpoint,{baseVersion:policy.version,name:previous.name,rules:previous.rules})}
}
async function run(pilot){
  const {call,compiledClient,origin,passes,sessions,login}=pilot
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const {sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  const {fixtures,verifyUi}=await import('./purchase-ui.mjs')
  const cases=[]
  const sample=(path,body,row)=>{cases.push([path,body,row]);return row}
  const denied=async(user,path,body,codes=[403,404])=>{
    const r=await fetch(origin+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+sessions[user]},body:body?JSON.stringify(body):undefined})
    await r.arrayBuffer()
    assert.ok(codes.includes(r.status),user+' '+path+' unexpected HTTP '+r.status)
  }
  for(const u of ['teacher','vendor','repairer','other','otherhead',...stages])await login(u)
  const files={}
  const {api}=compiledClient(name=>files[name])
  await api.login('teacher',passes.get('teacher'))
  const board=sample('purchases',null,await api.getPurchases())
  assert.ok(board.canApply && board.halls.find(h=>h.id===1))
  let options=await api.getBudgetOptions()
  if(!options.version)await call('finance','budgets',{year:options.year,baseVersion:0,limitCents:50000000,reason:'采购隔离联调',warningPercent:80,
    units:[{unitId:options.unitId,limitCents:50000000,projects:[{code:'TEST-01',name:'校园采购经费',limitCents:50000000}]}]})
  const budget=await sampleBudget(api,400000)
  assert.ok(budget.projectCode)
  const balance=async()=>(await api.getBudgetOptions()).projects.find(p=>p.code===budget.projectCode).balance
  const check=async(base,held,spent=0)=>{
    const actual=await balance()
    assert.equal(actual.heldCents,base.heldCents+held,'held once')
    assert.equal(actual.spentCents,base.spentCents+spent,'spent once')
    assert.equal(actual.availableCents,base.availableCents-held-spent,'available budget')
  }
  const submit=async(body)=>sample('purchases',body,await api.createPurchase(body))
  const get=async id=>sample('purchases/{id}',null,await api.getPurchase(id))
  const task=async (u,id)=>sample('workbench',null,await call(u,'workbench')).purchases.find(t=>t.id===id)
  const act=async(u,r,action,fields={})=>{
    const body={version:r.version,action,note:'已核对本次合成采购单与验收资料。',...fields}
    return sample('purchases/{id}/actions',body,u==='teacher'?await api.purchaseAction(r.id,body):await call(u,actions(r.id),body))
  }
  const guard=(u,r,action,fields={},codes=[400,403,409])=>denied(u,actions(r.id),{version:r.version,action,note:'检查拦截',...fields},codes)
  const approach=(title,food=true)=>({requestId:key(),supplier:'星河设备有限公司',title,reason:'分批更新保温展示设备，按实际验收数量结算。',
    amountCents:200000,...food?{hallId:1}:{},...budget})
  const ready=(r,kind)=>until(()=>api.getPurchase(r.id),p=>{
    const review=kind==='contract'?p.contractReview:p.invoices.find(i=>i.state==='pending')?.review
    if(review?.state==='failed')throw Error(kind+' OCR failed: '+review.issues.join(' '))
    return review?.state==='ready'
  },kind+' preview')
  const review=async id=>{
    const report=await until(()=>call('finance','claims/'+id+'/contracts'),r=>r.documents.length>0&&r.documents.every(d=>d.state==='ready'),'finance contract')
    const doc=report.documents[0]
    assert.equal(doc.analysis.findings.length,6)
    return doc
  }
  const approve=(claim,decision='approved',expected=200)=>call(stages[claim.stage-1],'claims/'+claim.id+'/decisions',{
    stage:claim.stage,decision,opinion:decision==='rejected'?'请补充批次核对说明，保留已验收原件。':'已核实本批验收资料及项目经费。'},expected)
  const archive=async (id,verifyFinance)=>{
    let c=await call('teacher','claims/'+id)
    assert.equal(c.budget.state,'held')
    c=await approve(c)
    const doc=await review(id)
    await approve(c,'approved',409)
    const r=await call('finance','claims/'+id+'/contracts/'+doc.id+'/review',{
      taskId:doc.taskId,attempt:doc.attempt,manual:false,summary:'已对照采购记录复核全部条款，按实际验收结算。',
      decisions:doc.analysis.findings.map(f=>({code:f.code,decision:'confirmed',note:'已逐项核对原件'}))})
    assert.ok(r.complete)
    if(verifyFinance)await verifyFinance(id)
    for(let i=2;i<=4;i++){
      assert.equal(c.stage,i)
      c=await approve(c)
    }
    assert.equal(c.state,'archived')
    assert.equal(c.budget.state,'spent')
    return c
  }
  const ledger=async claim=>{
    const data=await call('finance','budgets/ledger?year='+budget.budgetYear+'&q='+encodeURIComponent(claim.claimNo))
    assert.equal(data.monthly.reduce((sum,m)=>sum+m.entries,0),data.total)
    if(data.rows.length===data.total) for(const kind of ['hold','release','spend'])
      assert.equal(data.monthly.reduce((sum,m)=>sum+m[kind],0),data.rows.filter(e=>e.kind===kind).reduce((sum,e)=>sum+e.amountCents,0))
    assert.equal(data.rows.filter(e=>e.kind==='spend').length,1)
    return data
  }

  const context={...pilot,api,budget,balance,check,fixtures,ready,review,approve,ledger,approach,sample,board}
  const stockOnly=process.argv.includes('--stock-only'),uiOnly=process.argv.includes('--ui-only')
  const ui=process.argv.includes('--ui')||uiOnly
  if(!uiOnly&&!stockOnly){
    step='authorization and held project balance'
    const base=await balance()
    for(const user of ['root','repairer','vendor'])await denied(user,'purchases')
    await call(null,'purchases',null,401)
    const first=approach('教学楼展示台采购',false)
    await denied('teacher','purchases',{...first,amountCents:base.availableCents+1},[400,409])
    await denied('teacher','purchases',{...first,budgetVersion:budget.budgetVersion+1},[409])
    let r=await submit(first)
    assert.equal(r.state,'pending')
    assert.equal((await submit(first)).id,r.id)
    await denied('teacher','purchases',{...first,title:'更改用途'},[409])
    await check(base,200000)
    assert.equal((await task('head',r.id)).todo,true)
    assert.equal((await task('teacher',r.id)).mine,true)
    assert.ok(!(await task('other',r.id)))
    await denied('other',route(r.id))
    await guard('teacher',r,'approve')
    await guard('otherhead',r,'approve')
    r=await act('head',r,'reject',{note:'退回核对采购用途。'})
    assert.equal(r.state,'rejected')
    await check(base,0)
    r=await submit({...first,requestId:key()})
    r=await act('teacher',r,'cancel')
    assert.equal(r.state,'cancelled')
    await check(base,0)
    console.log('PASS compiled application, scoped todo, price/edition guards, idempotent reserve, rejection and cancellation release')
    let previousNo
    for(const food of [true,false]){
      const paid=food?160000:200000
      const sampleFiles=await fixtures(board.today,paid)
      const {invoiceNo,receipts}=sampleFiles
      Object.assign(files,sampleFiles.files)
      const upload=async(name)=>(await api.uploadAttachment(name)).id
      const apply=approach(food?'第一食堂保温展示台采购':'综合楼展示台补充采购',food)
      const prior=await balance()
      step='contract approval'
      r=await submit(apply)
      const pending=r
      r=await act('head',r,'approve')
      assert.equal(r.state,'contract')
      await guard('head',pending,'approve')
      const contract=await upload('contract.pdf')
      r=await act('teacher',r,'contract',{uploadId:contract})
      await denied('other','attachments/'+contract)
      await denied('head','attachments/'+contract)
      await guard('teacher',r,'pass')
      r=await ready(r,'contract')
      assert.ok(r.contractReview.lines.length)
      if(food){
        r=await act('finance',r,'return',{note:'请复核两方责任及支付期限后重新提交。'})
        assert.equal(r.state,'contract')
        r=await act('teacher',r,'contract',{uploadId:await upload('contract.pdf')})
        r=await ready(r,'contract')
      }
      r=await act('finance',r,'pass',{note:'已复核全部条款与履约条件，按实际验收金额结算。'})
      assert.equal(r.state,'active')
      await check(prior,200000)
      step='two deliveries and independent acceptance'
      const ids=[]
      for(const [i,d] of receipts.entries()){
        const batch={...d,uploadId:await upload('receipt-'+i+'.pdf')}
        if(!i){
          await guard('teacher',r,'deliver',{...batch,amountCents:200001})
          if(food) {
            r=await act('teacher',r,'deliver',{...batch,amountCents:d.amountCents+1,batchNo:'FX-'+invoiceNo.slice(-9)})
            r=await until(()=>api.getPurchase(r.id),p=>p.batches[0].review.state==='ready','receipt amount check')
            const returned=r.batches.find(b=>b.canAccept===false && b.state==='pending')
            assert.ok(returned.review.issues.some(x=>x.includes('金额')))
            await guard('head',r,'accept',{batchId:returned.id},[409])
            r=await act('head',r,'refuse',{batchId:returned.id,note:'核对供货批次后重新登记。'})
            assert.equal(r.batches.find(b=>b.id===returned.id).state,'returned')
            batch.uploadId=await upload('revised.pdf')
          }
        }else await guard('teacher',r,'deliver',{...batch,batchNo:receipts[0].batchNo})
        r=await act('teacher',r,'deliver',batch)
        const batchId=r.batches.find(b=>b.batchNo===batch.batchNo).id
        await denied('other','attachments/'+batch.uploadId)
        await guard('teacher',r,'accept',{batchId})
        await guard('otherhead',r,'accept',{batchId})
        assert.ok((await task('head',r.id)).todo)
        r=await until(()=>api.getPurchase(r.id),p=>p.batches.find(b=>b.id===batchId).review.state==='ready','receipt recognition')
        r=await act('head',r,'accept',{batchId})
        ids.push(batchId)
      }
      assert.equal(r.acceptedCents,paid)
      await guard('teacher',r,'cancel')
      await guard('teacher',r,'close')
      step='reconciliation guards'
      const receipt={invoiceNo,amountCents:paid,uploadId:await upload('invoice.pdf'),batchIds:ids}
      await guard('teacher',r,'invoice',{...receipt,amountCents:paid-1})
      await guard('teacher',r,'invoice',{...receipt,batchIds:[ids[0],ids[0]]})
      if(previousNo)await guard('teacher',r,'invoice',{...receipt,invoiceNo:previousNo})
      if(food){
        // Deliberately mistype one digit on a real synthetic OCR result. The reviewer must return it.
        const wrongNo='8'+invoiceNo.slice(1)
        r=await act('teacher',r,'invoice',{...receipt,invoiceNo:wrongNo})
        r=await ready(r,'invoice')
        const mismatch=r.invoices.find(i=>i.invoiceNo===wrongNo)
        assert.ok(mismatch.review.issues.some(x=>x.includes('号码')))
        await guard('finance',r,'verify',{invoiceId:mismatch.id},[409])
        r=await act('finance',r,'deny',{invoiceId:mismatch.id,note:'票号与原件不一致，退回重新登记。'})
        assert.ok(r.batches.filter(b=>ids.includes(b.id)).every(b=>b.state==='accepted' && !b.invoiceId))
        receipt.uploadId=await upload('invoice.pdf')
      }
      r=await act('teacher',r,'invoice',receipt)
      await denied('other','attachments/'+receipt.uploadId)
      r=await ready(r,'invoice')
      previousNo=invoiceNo
      const invoiceId=r.invoices.find(v=>v.invoiceNo===invoiceNo).id
      await guard('teacher',r,'verify',{invoiceId})
      await guard('teacher',r,'invoice',{...receipt,invoiceNo:invoiceNo.slice(0,18)+'42',uploadId:await upload('invoice.pdf')})
      r=await act('finance',r,'verify',{invoiceId})
      assert.equal(r.invoices.find(v=>v.id===invoiceId).state,'verified')
      step='turn verified invoice into protected claim'
      const {ruleVersion}=await api.precheck('procurement',paid)
      const convert={invoiceId,ruleVersion,attachmentIds:[],materialCodes:[]}
      const invoice=()=>r.invoices.find(i=>i.id===invoiceId)
      r=await act('teacher',r,'claim',convert)
      assert.equal(invoice().state,'claimed')
      await guard('teacher',r,'claim',convert)
      await check(prior,200000)
      assert.equal(r.claimingCents,paid)
      if(food){
        const claim=await call('teacher','claims/'+invoice().claimId)
        assert.deepEqual(claim.attachments.map(a=>a.code).sort(),['contract','voucher','voucher','voucher'])
        const returned=await approve(await approve(claim),'rejected')
        assert.equal(returned.budget.state,'released')
        r=await get(r.id)
        assert.equal(invoice().state,'rejected')
        await check(prior,200000)
        const bypass={...budget,ruleVersion,previousId:claim.id,requestId:key(),resubmissionNote:'绕过采购联动',
          category:'procurement',amountCents:paid,title:apply.title,description:'同批次不可在普通报账中再次提交。',
          attachmentIds:[receipt.uploadId],materialCodes:['voucher']}
        await denied('teacher','claims',bypass,[400,403,409])
        r=await act('teacher',r,'claim',{...convert,note:'已核对两张到货批次与本次合并发票，合同余额结清释放。'})
        assert.notEqual(invoice().claimId,claim.id)
        assert.equal(invoice().claimNo,claim.claimNo)
        await check(prior,200000)
        console.log('PASS contract return, independent receipt checks, merged invoice, rejected claim returned to purchase and resubmitted',r.no)
      }
      step='four-stage approval and budget settlement'
      const done=await archive(invoice().claimId)
      await ledger(done)
      r=await get(r.id)
      assert.equal(invoice().state,'settled')
      assert.equal(invoice().archiveNo,done.archiveNo)
      assert.ok(r.batches.filter(b=>ids.includes(b.id)).every(b=>b.state==='settled'))
      await check(prior,200000-paid,paid)
      if(food)r=await act('teacher',r,'close',{note:'已验收部分结算完毕，释放合同未使用额度。'})
      assert.equal(r.state,'closed')
      assert.equal(r.spentCents,paid)
      await check(prior,0,paid)
      console.log('PASS',food?'partial close':'ordinary purchase and cross-order duplicate invoice guard',r.no,invoiceNo,paid,done.claimNo,done.archiveNo)
    }
    step='two separate settlements of one contract at the second dining hall'
    const split=await fixtures(board.today,200000,true)
    Object.assign(files,split.files)
    const put=async name=>(await api.uploadAttachment(name)).id
    const prior=await balance(),archives=[]
    r=await submit({...approach('第二食堂两批分别报销'),hallId:2})
    r=await act('head',r,'approve')
    r=await act('teacher',r,'contract',{uploadId:await put('contract.pdf')})
    r=await act('finance',await ready(r,'contract'),'pass')
    for(const [i,d] of split.receipts.entries()){
      r=await act('teacher',r,'deliver',{...d,uploadId:await put('receipt-'+i+'.pdf')})
      const batchId=r.batches.at(-1).id
      r=await until(()=>api.getPurchase(r.id),p=>p.batches.at(-1).review.state==='ready','second hall receipt')
      await guard('head',r,'accept',{batchId},[403])
      r=await act('otherhead',r,'accept',{batchId})
      r=await act('teacher',r,'invoice',{uploadId:await put('part-'+i+'.pdf'),amountCents:d.amountCents,
        batchIds:[batchId],invoiceNo:split.parts[i]})
      const invoiceId=r.invoices.at(-1).id
      r=await act('finance',await ready(r,'invoice'),'verify',{invoiceId})
      const {ruleVersion}=await api.precheck('procurement',d.amountCents)
      const convert={invoiceId,ruleVersion,attachmentIds:[],materialCodes:[]}
      const attempts=await Promise.allSettled([act('teacher',r,'claim',convert),act('teacher',r,'claim',convert)])
      assert.equal(attempts.filter(t=>t.status==='fulfilled').length,1)
      r=await get(r.id)
      assert.equal(r.heldCents,i===0?100000:0)
      assert.equal(r.claimingCents,100000)
      await check(prior,i===0?200000:100000,i*100000)
      const done=await archive(r.invoices.at(-1).claimId)
      archives.push(done.archiveNo)
      r=await get(r.id)
      assert.equal(r.state,i===0?'active':'closed')
      await check(prior,i===0?100000:0,(i+1)*100000)
    }
    assert.notEqual(archives[0],archives[1])
    assert.ok(r.invoices.every(v=>v.state==='settled'))
    console.log('PASS second hall, two invoices, parallel transfer protection, shared contract, separate archives',r.no,...archives)
  }
  if(ui&&!stockOnly){
    step='built H5 and Web'
    await verifyUi(context)
  }
  if(!uiOnly||stockOnly){
    step='stock and credits'
    const source=await fixtures(board.today,200000,'stock')
    Object.assign(files,source.files)
    const run=widgets=>stockJourney({...context,source,widgets,act,guard,denied,submit,get,archive,until,task,
      step:label=>{step=label}})
    if(ui)await verifyUi(context,{source,run})
    else await run()
  }
  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    validate(cases)
    console.log('PASS',cases.length,'OpenAPI purchase, allocation, stock, payment and workbench samples')
  }
}
// Expose only the installed OCR modules and models. All DB state, temporary files and test accounts stay in the pilot.
{
  const pilot=resolve('.local/verification/wechat/pilot')
  mkdirSync(resolve(pilot,'.local/ocr-runtime'),{recursive:true})
  for(const path of ['services','.local/ocr-venv','.local/ocr-runtime/official_models']){
    const source=realpathSync(resolve(path)),dest=resolve(pilot,path)
    if(!existsSync(dest))symlinkSync(source,dest,'junction')
    assert.equal(realpathSync(dest),source)
  }
}
runWechatPilot({verify}).catch(error=>{
  console.error('Purchase step',step,error.message,error.stack?.split('\n').filter(s=>s.includes('purchase-')).slice(0,4))
  process.exitCode=1
})
