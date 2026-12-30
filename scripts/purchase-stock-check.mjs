// Use the same WechatTest-only sessions, synthetic PDF generator, OCR and four-stage approval path as purchase-check.
import {strict as assert} from 'node:assert'
import {randomUUID} from 'node:crypto'
import {verifySettlement} from './settlement-archive-check.mjs'

export async function stockJourney(ctx){
  const {api,call,people,source,widgets:ui,submit,get,act,guard,denied,balance,check,approach,ready,
    ledger,archive,until,sample,task,step}=ctx
  const upload=async name=>(await api.uploadAttachment(name+'.pdf')).id
  const {bills,receipts}=source
  const stock=async user=>{
    const load=api.getPurchaseStock??api.api?.getPurchaseStock
    return sample('purchases/stock',null,user==='teacher'?await load():await call(user,'purchases/stock'))
  }
  const base=await balance()
  step('stock purchase and two delivery batches')
  let r=await submit({...approach('第一食堂隔热保温垫采购'),reason:'分两批到货，按实收米数登记入库。'})
  const id=r.id,ids=[]
  const owner=()=>get(id)
  const command=async (user,action,fields,form)=>{
    r=ui&&form?await ui.step(user,r,action,form.note,form):await act(user,r,action,fields)
    return r
  }
  const race=async(user,action,fields)=>{
    const responses=await Promise.allSettled([0,1].map(()=>act(user,r,action,fields)))
    assert.equal(responses.filter(res=>res.status==='fulfilled').length,1,'exactly one '+action)
    assert.match(responses.find(res=>res.status==='rejected').reason.message,/HTTP 409/,action+' must reject the stale version')
    const version=r.version
    r=await owner()
    assert.equal(r.version,version+1)
  }
  await command('head','approve')
  await command('teacher','contract',{uploadId:await upload('contract')})
  r=await ready(r,'contract')
  await command('finance','pass')
  for(const [i,d] of receipts.entries()){
    await command('teacher','deliver',{...d,uploadId:await upload('receipt-'+i)})
    const batchId=r.batches.at(-1).id
    ids.push(batchId)
    r=await until(owner,order=>order.batches.at(-1).review.state==='ready','stock delivery recognition')
    await guard('head',r,'stockIn',{batchId,stockLines:[line()]})
    await command('head','accept',{batchId})
  }
  const [a,b]=ids
  const available=amounts=>assert.deepEqual(r.batches.map(batch=>batch.availableCents),amounts)
  available([100000,100000])
  await check(base,200000)
  step('stock receipt, fractional issue and inventory counts')
  function line(spec='标准',quantityMilli=10000,amountCents=100000){
    return {name:'隔热保温垫',unit:'米',spec,quantityMilli,amountCents}
  }
  const receive={batchId:a,stockLines:[line()]}
  await guard('teacher',r,'stockIn',receive)
  await guard('otherhead',r,'stockIn',receive)
  await guard('head',r,'stockIn',{...receive,stockLines:[line('标准',10000,99999)]})
  await guard('head',r,'stockIn',{...receive,stockLines:[line('标准',0)]})
  await command('head','stockIn',receive,{id:a,note:'验收后按米入库。',shot:'stock-in',focus:'#stock-name-0',form:async p=>{
    for(const [k,v] of Object.entries({name:'隔热保温垫',spec:'标准',unit:'米',quantity:'10',amount:'1000.00'}))
      await p.fill('#stock-'+k+'-0',v)
  }})
  await guard('head',r,'stockIn',receive)
  await race('head','stockIn',{batchId:b,stockLines:[line('窄幅',4000,40000),line('宽幅',6000,60000)]})
  assert.equal(r.stocks.length,3)
  const lot=()=>r.stocks.find(s=>s.batchId===a)
  const stockId=lot().id,recipientId=people.teacher
  const qty=()=>[lot().quantityMilli,lot().issuedMilli,lot().adjustmentMilli,lot().balanceMilli]
  assert.deepEqual(qty(),[10000,0,0,10000])
  const issue={stockId,quantityMilli:2125,recipientId}
  for(const user of ['teacher','finance','otherhead'])await guard(user,r,'issue',issue)
  await guard('head',r,'issue',{...issue,quantityMilli:10001})
  await guard('head',r,'issue',{...issue,recipientId:people.vendor})
  await race('head','issue',issue)
  assert.deepEqual(qty(),[10000,2125,0,7875])
  await guard('teacher',r,'count',{stockId,quantityMilli:1})
  await guard('head',r,'count',{stockId,quantityMilli:-1})
  await command('head','count',{stockId,quantityMilli:7800},{id:stockId,note:'现场盘点，裁切损耗 0.075 米。',shot:'stock-count',
    form:p=>p.fill('#stock-quantity','7.800')})
  assert.deepEqual(qty(),[10000,2125,-75,7800])
  const journal=await stock('head')
  assert.ok(journal.recipients.some(person=>person.id===recipientId))
  const movement=journal.movements.filter(m=>m.stockId===stockId).sort((x,y)=>x.id-y.id)
  assert.deepEqual(movement.map(m=>[m.action,m.beforeMilli,m.deltaMilli,m.afterMilli]),
    [['stockIn',0,10000,10000],['issue',10000,-2125,7875],['count',7875,-75,7800]])
  assert.equal(movement[1].recipient,(await call('teacher','auth/me')).name)
  assert.ok((await stock('teacher')).stocks.some(s=>s.id===stockId&&!s.canManage))
  assert.ok(!(await stock('other')).stocks.some(s=>s.purchaseId===id))
  await denied('vendor','purchases/stock')
  await check(base,200000)
  console.log('PASS batch-specific receipt, amount check, duplicate and simultaneous writes, fractional issue, loss and scoped stock history')

  step('invoice allocations and full reversal')
  const shares=(x,y)=>[x,y].flatMap((amountCents,i)=>amountCents?[{batchId:ids[i],amountCents}]:[])
  const bill=name=>r.invoices.find(i=>i.invoiceNo===bills[name].invoiceNo)
  const credit=name=>bill(name).credits.at(-1)
  const form=async (name,x,y)=>({...bills[name],uploadId:await upload(name),allocations:shares(x,y)})
  const verifyBill=async name=>{
    r=await ready(r,'invoice')
    await command('finance','verify',{invoiceId:bill(name).id})
    r=await owner()
    assert.ok(bill(name).canClaim && bill(name).canRed)
  }
  const redReady=async name=>{
    r=await until(owner,order=>{
      const c=order.invoices.find(i=>i.invoiceNo===bills[name].invoiceNo).credits.at(-1)
      return c.review.state!=='running'&&c.replacementReview?.state!=='running'
    },'red invoice OCR')
    assert.equal(credit(name).review.state,'ready')
    assert.equal(bill(name).canClaim,false)
    assert.ok((await task('finance',id))?.todo)
    return {creditId:credit(name).id}
  }
  const full=await form('full',100000,0)
  await guard('teacher',r,'invoice',{...full,batchIds:[a]})
  await guard('teacher',r,'invoice',{...full,allocations:shares(99999,0)})
  await guard('teacher',r,'invoice',{...full,allocations:[...shares(50000,0),...shares(50000,0)]})
  await command('teacher','invoice',full)
  await verifyBill('full')
  await command('teacher','red',{invoiceId:bill('full').id,...await form('reversed',100000,0)})
  const reverse=await redReady('full')
  await guard('teacher',r,'redApprove',reverse)
  await race('finance','redApprove',reverse)
  assert.equal(bill('full').state,'reversed')
  assert.equal(bill('full').netCents,0)
  available([100000,100000])
  await guard('teacher',r,'invoice',{...full,uploadId:await upload('full')})
  await check(base,200000)
  console.log('PASS verified invoice fully reversed, original reference retained, batch released and no budget debit')

  step('combined split invoice, negative amount and partial credit')
  await command('teacher','invoice',ui?{}:await form('first',50000,50000),{bill:ids,invoiceNo:bills.first.invoiceNo,
    name:'first.pdf',note:'两批各先开票 500 元。',shot:'allocated',form:async p=>{
      for(const batchId of ids)await p.fill('#purchase-share-'+batchId,'500.00')
    }})
  available([50000,50000])
  await verifyBill('first')
  const firstId=bill('first').id
  // A normal invoice cannot be passed off as a credit note, even when its seller and gross amount agree.
  const reversed=await form('positive',10000,0)
  await guard('teacher',r,'red',{...reversed,invoiceId:firstId,amountCents:50001,allocations:shares(50001,0)})
  await guard('teacher',r,'red',{...reversed,invoiceId:firstId,amountCents:9999})
  await command('teacher','red',{...reversed,invoiceId:firstId})
  const rejected=await redReady('first')
  await guard('finance',r,'redApprove',rejected,[409])
  await denied('head','attachments/'+reversed.uploadId)
  await command('finance','redDeny',{...rejected,note:'此票为蓝票，请重新提供红票。'})
  assert.equal(credit('first').state,'denied')
  assert.equal(bill('first').netCents,100000)
  available([50000,50000])
  const req={invoiceId:firstId}
  await command('teacher','red',ui?{}:{...req,...await form('credit',25000,0)},{id:firstId,name:'credit.pdf',
    note:'第一批开票金额多计 250 元，请冲减。',shot:'credit',focus:'#purchase-invoice-no',form:async p=>{
      await p.uncheck('#purchase-check-'+b)
      await p.fill('#purchase-share-'+a,'250.00')
      await p.fill('#purchase-invoice-no',bills.credit.invoiceNo)
    }})
  const approved=await redReady('first')
  const body=async(name,cents)=>({invoiceId:bill(name).id,ruleVersion:(await api.precheck('procurement',cents)).ruleVersion,
    attachmentIds:[],materialCodes:[]})
  await guard('teacher',r,'claim',await body('first',100000))
  await command('finance','redApprove',approved,{id:approved.creditId,note:'已核对原蓝票和本次红票，冲减第一批 250 元。',shot:'credit-review'})
  assert.equal(credit('first').state,'approved')
  assert.equal(bill('first').netCents,75000)
  available([75000,50000])
  const second=await form('second',75000,50000)
  await guard('teacher',r,'invoice',{...second,allocations:shares(75001,49999)})
  await command('teacher','invoice',second)
  await verifyBill('second')
  available([0,0])
  console.log('PASS two shared batches, partial credit declined then approved, over-allocation refused, net 750 + 1250')

  step('two net claims and two archives')
  const claims=[],seals=[]
  const evidence=async id=>sample('claims/{id}/archive-evidence',null,await call('finance','claims/'+id+'/archive-evidence'))
  for(const [name,cents] of [['first',75000],['second',125000]]){
    await command('teacher','claim',await body(name,cents))
    assert.equal(r.claimingCents,cents)
    assert.equal(bill(name).state,'claimed')
    const originals=[
      [bill(name).file.id,'invoice',bills[name].amountCents,cents],
      [r.batches[0].receipt.id,'receipt',100000,name==='first'?25000:75000],
      [r.batches[1].receipt.id,'receipt',100000,50000],
    ]
    const done=await archive(bill(name).claimId,revision=>verifyPortions(ctx,revision,cents,originals))
    assert.equal(done.amountCents,cents)
    const seal=await evidence(done.id)
    assert.equal(seal.state,'sealed')
    assert.equal(seal.reviews.purchaseAllocations.length,2)
    assert.deepEqual(seal.reviews.purchaseAllocations.map(a=>a.applied_cents),originals.slice(1).map(o=>o[3]))
    assert.deepEqual(seal.reviews.purchaseCredits.map(c=>c.amount_cents),name==='first'?[25000]:[])
    assert.equal(seal.purchase.remainingBlueCents,cents)
    assert.equal(seal.purchase.invoiceNo,bills[name].invoiceNo)
    assert.equal(seal.purchase.credits.length,name==='first'?1:0)
    seals.push(seal.sha256)
    await ledger(done)
    claims.push(done)
    r=await owner()
    assert.equal(bill(name).archiveNo,done.archiveNo)
    await check(base,200000-r.spentCents,r.spentCents)
  }
  assert.equal(r.state,'closed')
  assert.deepEqual(r.batches.map(b=>b.settledCents),[100000,100000])
  assert.equal(new Set(claims.map(c=>c.archiveNo)).size,2)
  console.log('PASS two net claims, four approvals each, two budget debits and closed batches',r.no,...claims.map(c=>c.archiveNo))
  step('payment registration, receipt and accounting')
  const checkPayment=await pay(ctx,claims)
  step('archived red invoice and equal-value replacement')
  const exchange={invoiceId:bill('second').id,...await form('exchange',75000,50000)}
  await guard('teacher',r,'red',exchange)
  await command('teacher','red',{...exchange,replacementNo:bills.replacement.invoiceNo,replacementUploadId:await upload('replacement')})
  const exchangeId=await redReady('second')
  await command('finance','redApprove',exchangeId)
  r=await owner()
  assert.equal(credit('second').replacementNo,bills.replacement.invoiceNo)
  assert.equal(credit('second').state,'approved')
  // Capture while reading as the owner. The subsequent inventory operator cannot view private invoices.
  const replacementId=credit('second').replacementFile.id
  await denied('head','attachments/'+replacementId)
  assert.equal(bill('second').archiveNo,claims[1].archiveNo)
  assert.equal(r.spentCents,200000)
  available([0,0])
  await command('head','count',{stockId,quantityMilli:8000,note:'复核发现 0.2 米未计入。'})
  assert.deepEqual(qty(),[10000,2125,125,8000])
  const empty=r.stocks.find(s=>s.batchId===b)
  await command('head','count',{stockId:empty.id,quantityMilli:0,note:'此项实盘为零，已确认。'})
  await guard('head',r,'issue',{stockId:empty.id,quantityMilli:1,recipientId})
  await check(base,0,200000)
  await checkPayment()
  for(const [i,claim] of claims.entries()){
    const verified=await evidence(claim.id)
    assert.equal(verified.sha256,seals[i])
    assert.equal(verified.payments.length,1)
    assert.equal(verified.travel,null)
    assert.equal(verified.purchase.remainingBlueCents,i?0:75000)
    assert.equal(verified.purchase.credits.length,1)
    const [c]=verified.purchase.credits
    assert.equal(c.exchange,Boolean(i))
    assert.equal(c.redNo,i?bills.exchange.invoiceNo:bills.credit.invoiceNo)
    assert.ok(c.red?.sha256)
    assert.equal(c.replacementNo,i?bills.replacement.invoiceNo:'')
    assert.equal(c.replacement?.id,i?replacementId:undefined)
    assert.equal(verified.reviews.purchaseCredits.length,i?0:1)
    await verifySettlement(ctx,claim.id,seals[i])
  }
  console.log('PASS immutable batch and credit snapshot plus linked payment after invoice exchange')
  console.log('PASS posted invoice exchanged, same archive and financial totals, post-close inventory surplus and zero balance')
  if(ui)await screenshots(ui,r,stockId,movement[1].id,exchangeId.creditId,claims[0])
}

async function verifyPortions({call,sample,until},revision,cents,originals){
  const report=async kind=>{
    const path='claims/'+revision+'/'+kind
    const read=()=>call('finance',path)
    if((await read()).status==='not_run')await call('finance',path,{})
    const result=await until(read,r=>!['running','not_run'].includes(r.status),kind+' recognition')
    assert.equal(result.claimAmountCents,cents)
    return sample('claims/{id}/'+kind,null,result)
  }
  const finance=await report('review'),joint=await report('joint-review')
  assert.equal(joint.status,'ready')
  for(const [id,kind,gross,share] of originals){
    for(const [review,amount] of [[finance,'totalCents'],[joint,'amountCents']]){
      const doc=review.documents.find(d=>d.id===id)
      assert.ok(doc,'missing '+kind+' original '+id)
      assert.deepEqual([doc.state,doc.kind,doc[amount]],['ready',kind,gross],
        'OCR original '+id+' '+amount+' expected '+gross+' got '+doc[amount]+' ('+doc.kind+'/'+doc.state+')')
    }
    if(kind==='receipt')assert.ok(!finance.issues.some(i=>i.code==='duplicate_file'&&i.attachmentId===id),
      'a receipt shared within its approved batch must not be flagged as duplicate')
    const notes=finance.issues.filter(i=>i.code==='purchase_allocation'&&i.attachmentId===id)
    const linked=joint.findings.filter(f=>f.code==='joint_allocation'&&f.attachments.includes(id))
    assert.equal(notes.length,share<gross?1:0)
    assert.deepEqual(linked.map(i=>i.message),notes.map(i=>i.message))
    if(share<gross)assert.ok(notes[0].message.includes('计入 '+(share/100).toFixed(2)+' 元'))
  }
  assert.deepEqual([finance.invoiceTotalCents,finance.receiptTotalCents],[cents,cents])
  assert.ok(finance.issues.some(i=>i.code==='purchase_quantities'&&i.level==='manual_review'))
  assert.ok(!finance.issues.some(i=>['invoice_amount_mismatch','receipt_amount_mismatch','document_amount_mismatch',
    'quantity_mismatch','incomplete_totals'].includes(i.code)))
  // The contract still covers the entire purchase. Only invoice and receipt deltas must vanish.
  assert.ok(!joint.findings.some(f=>f.code==='joint_amount'&&originals.some(([id])=>f.attachments.includes(id))))
  console.log('PASS original OCR values retained, both review reports apply invoice and receipt shares',cents/100)
}

// Provision one isolated test cashier. Never repurpose a real or existing staff identity.
async function pay({call,origin,sessions,sample,source},claims){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const auth=user=>({Authorization:'Bearer '+sessions[user]})
  const profile={unitId:(await call('finance','auth/me')).unitId,name:'采购联调出纳',roles:['finance']}
  const account={username:'pc_'+randomUUID().slice(0,16),password:'QA9!'+randomUUID()}
  const cashier=await call('root','admin/users',{...account,...profile,enabled:true})
  const book=()=>call('finance','payments')
  const post=(user,path,payload)=>call(user,'payments/'+path,payload)
  let id,postingError
  const batch=async()=> (await book()).batches.find(b=>b.id===id)
  try{
    sessions.cashier=(await call(null,'auth/login',account)).token
    const restricted=await call('cashier','claims/'+claims[0].id+'/archive-evidence')
    assert.equal(restricted.purchase.proof,false)
    assert.equal(restricted.purchase.credits[0].red,null)
    assert.equal(restricted.purchase.credits[0].redNo,'')
    await verifySettlement({origin,sessions},claims[0].id,restricted.sha256,true)
    const req={requestId:randomUUID(),cashierId:cashier.id,revisionIds:claims.map(c=>c.id),note:'两张采购报账单合并付款'}
    const created=await post('finance','batches',req)
    id=created.id
    assert.equal((await post('finance','batches',req)).id,id)
    const pending=(await call('principal','payments')).batches.find(b=>b.id===id)
    assert.ok(pending.canApprove&&pending.totalCents===200000&&pending.items.length===2)
    await post('principal','batches/'+id+'/decision',{version:pending.version,approve:true,opinion:'已核对两次发票核销'})
    const day=(await call('teacher','workbench')).today
    for(const row of (await batch()).items){
      const path='items/'+row.id+'/'
      const item=async()=>(await batch()).items.find(i=>i.id===row.id)
      const ref=source.references[row.amountCents]
      assert.ok(ref)
      const recording={version:row.version,success:true,paidOn:day,bankRef:ref,bankAmountCents:row.amountCents}
      await call('cashier','payments/'+path+'register',{...recording,bankAmountCents:row.amountCents+1},409)
      await post('cashier',path+'register',recording)
      const pdf=source.files['bank-'+row.amountCents+'.pdf'],form=new FormData()
      form.append('version',String((await item()).version))
      form.append('file',new Blob([pdf],{type:'application/pdf'}),'bank.pdf')
      const receipt=origin+'payments/'+path+'receipt'
      const upload=await fetch(receipt,{method:'POST',body:form,headers:auth('cashier'),redirect:'error'})
      assert.equal(upload.status,200)
      await upload.arrayBuffer()
      const proof=await fetch(receipt,{headers:auth('finance'),redirect:'error'})
      assert.equal(proof.status,200)
      assert.deepEqual(Buffer.from(await proof.arrayBuffer()),pdf)
      await post('finance',path+'post',{version:(await item()).version,entryDate:day,debitCode:'物资采购',
        creditCode:'银行存款',summary:'第一食堂批次采购核销'})
    }
  }catch(error){
    postingError=error
    throw error
  }finally{
    delete sessions.cashier
    const disabled=await fetch(origin+'admin/users/'+cashier.id,{method:'PUT',headers:{...auth('root'),'Content-Type':'application/json'},
      redirect:'error',body:JSON.stringify({...profile,enabled:false})})
    await disabled.arrayBuffer()
    if(postingError&&disabled.status!==200)
      console.warn('WechatTest only: synthetic cashier '+cashier.id+' has unfinished payments, deactivation HTTP '+disabled.status)
    else assert.equal(disabled.status,200,'deactivate synthetic cashier once payments are posted')
  }
  const verify=async()=>{
    const result=sample('payments',null,await book())
    const vouchers=[]
    for(const c of claims){
      const row=result.claims.find(q=>q.id===c.id)
      assert.equal(row.status,'posted')
      assert.deepEqual([row.budgetCents,row.amountCents,row.paidCents,row.voucherCents],Array(4).fill(c.amountCents))
      const receipt=result.batches.find(q=>q.id===id).items.find(q=>q.revisionId===c.id)
      const pair=result.vouchers.filter(v=>v.itemId===receipt.id)
      assert.equal(pair.length,1)
      assert.equal(pair[0].amountCents,c.amountCents)
      vouchers.push(pair[0].voucherNo)
    }
    assert.equal(new Set(vouchers).size,2)
    return vouchers
  }
  const before=await verify()
  console.log('PASS synthetic cashier, one batch, two matching bank receipts, postings and four-way reconciliation',...before)
  return async()=>assert.deepEqual(await verify(),before)
}

async function screenshots({open,photo},r,stockId,moveId,creditId,claim){
  const web=await open('head')
  await web.click('#purchase-tab-stock')
  await web.fill('#stock-search',r.no)
  await web.waitForSelector('[data-stock-id="'+stockId+'"]')
  await photo(web,'web-stock')
  await web.close()
  const phone=await open('teacher','purchases',true)
  await phone.tap('#purchase-stock')
  await phone.fill('#stock-search input',r.no)
  await phone.tap('#stock-history-'+stockId)
  await phone.waitForSelector('#stock-movement-'+moveId)
  await photo(phone,'mobile-stock','#stock-movement-'+moveId)
  await phone.close()
  const exchange=await open('teacher','purchases',true)
  await exchange.fill('#purchase-search input',r.no)
  await exchange.tap('#purchase-row-'+r.id)
  await exchange.waitForSelector('#purchase-replacement-'+creditId)
  await photo(exchange,'mobile-credit','#purchase-replacement-'+creditId)
  await exchange.close()
  const financial=await open('finance','payments')
  await financial.click('#pay-check')
  await financial.fill('#pay-search',claim.claimNo)
  const row='#pay-row-'+claim.id
  await financial.waitForSelector(row)
  assert.ok((await financial.innerText(row)).includes('已对平'))
  await photo(financial,'web-stock-posted',row)
  await financial.close()
  console.log('PASS Web stock, mobile movements, replacement evidence and posted purchase')
}
