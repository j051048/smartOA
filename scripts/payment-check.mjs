// Extends the isolated approval-check users and previously archived miniapp claims.
// All bank references, receipts and postings are synthetic.
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'
import {paymentUi} from './payment-ui.mjs'

const reference=()=> 'TEST-'+randomUUID()
const upload=(item,file)=>{
  const form=new FormData()
  form.append('file',new Blob([file],{type:'application/pdf'}),'测试回单.pdf')
  form.append('version',String(item.version))
  return form
}
const race=async action=>{
  const results=await Promise.all([action(0),action(1)])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  return results.find(r=>r.status===200).data
}

function verifyExport(bytes,center,ids){
  const selected=center.batches.flatMap(b=>b.items).filter(i=>ids.includes(i.revisionId))
  const vouchers=center.vouchers.filter(v=>selected.some(i=>i.id===v.itemId))
  assert.equal(vouchers.length,5)
  const code=String.raw`
import json,sys,jsonschema
from openpyxl import load_workbook
from io import BytesIO
from decimal import Decimal
center,ids,vouchers=json.loads(sys.stdin.buffer.readline())
with open('contracts/campus-api.openapi.json',encoding='utf8') as f:
    parts=json.load(f)['components']
schema={'$ref':'#/components/schemas/PaymentCenter','components':parts}
for error in jsonschema.Draft202012Validator(schema).iter_errors(center):
    raise AssertionError((error.json_path,error.validator))
book=load_workbook(BytesIO(sys.stdin.buffer.read()),read_only=True)
assert book.sheetnames==['记账凭证','四方对账','付款明细'],book.sheetnames
journal,checks,payments=book.worksheets
records={}
items={i['id']:i for b in center['batches'] for i in b['items']}
for row in journal.rows:
    assert not any(c.data_type=='f' for c in row)
    values=[c.value for c in row]
    records[values[0]]=values
for v in vouchers:
    line=records[v['voucherNo']]
    item=items[v['itemId']]
    assert (line[2] or '')==v['originalNo']
    assert line[3]==item['claimNo'] and line[12]==item['archiveNo']
    assert line[11]==item['bankRef' if v['direction']==1 else 'reverseRef']
    assert (line[5],line[6],line[8])==(v['summary'],v['debitCode'],v['creditCode'])
    for amount in [line[7],line[9]]:
        assert Decimal(str(amount))*100==v['direction']*v['amountCents'],amount
by_archive={row[0]:row for row in checks.values}
for c in center['claims']:
    if c['id'] in ids:
        row=by_archive[c['archiveNo']]
        assert row[1]==c['claimNo'] and row[12]=='已入账'
        assert [Decimal(str(v))*100 for v in row[6:12]]==[12850]*4+[0,0]
attempts=[r for r in payments.values if r[1] in {c['archiveNo'] for c in center['claims'] if c['id'] in ids}]
assert sorted(r[5] for r in attempts)==sorted(['审批退回']*2+['付款失败']+['已冲正']*2+['已入账']*3)
print('PASS PaymentCenter schema and three XLSX sheets with signed debit/credit amounts, red reference and claim numbers')
`
  const input=Buffer.concat([Buffer.from(JSON.stringify([center,ids,vouchers])+'\n'),bytes])
  execFileSync('python',['-B','-c',code],{input,windowsHide:true,stdio:['pipe','inherit','inherit']})
}

export async function payments({origin,raw,tokens,find,center,shift,unitId,financeId,schoolId,payable,d,e,own,financeRole}){
  const read=(who='finance')=>raw(who,'payments')
  const post=(path,value,status=200,who='finance')=>raw(who,'payments/'+path,value,status)
  const request=(...docs)=>({requestId:randomUUID(),revisionIds:docs.map(c=>c.id),cashierId:financeId,note:'合成付款联调'})
  const batch=(book,id)=>{
    const b=book.batches.find(b=>b.id===id)
    assert.ok(b,'missing payment batch '+id)
    return b
  }
  const claim=(book,doc,status,paid=0,posted=0)=>{
    const row=book.claims.find(c=>c.id===doc.id)
    assert.ok(row&&row.archiveNo&&row.claimNo===doc.claimNo)
    assert.deepEqual([row.status,row.selectable,row.amountCents,row.budgetCents,row.paidCents,row.voucherCents],
      [status,status==='waiting',12850,12850,paid,posted])
    return row
  }
  const decision=(b,approve,who='principal',status)=>post('batches/'+b.id+'/decision',
    {version:b.version,approve,opinion:approve?'合成账单核实':'重新核对批次'},status,who)
  const item=async(b,doc,expected)=>{
    const i=batch(await read(),b.id).items.find(i=>i.revisionId===doc.id)
    assert.equal(i?.state,expected)
    return i
  }
  const op=(i,action,payload,status=200,who='newfinance')=>post('items/'+i.id+'/'+action,
    {version:i.version,...payload},status,who)
  const proof=(i,file,status=200,who='newfinance')=>post('items/'+i.id+'/receipt',upload(i,file),status,who)
  const download=(i,who,status=200)=>raw(who,'payments/items/'+i.id+'/receipt',null,status)
  const day=(await center()).now.slice(0,10)
  const entry={entryDate:day,debitCode:'教学支出',creditCode:'银行存款',summary:'教研采购报销入账'}
  const pay=(bankRef=reference())=>({success:true,paidOn:day,bankRef,bankAmountCents:12850})
  const reason={reason:'银行退回，已确认原款项返还'}
  const confirm=(reverseRef=reference())=>({approve:true,opinion:'确认银行退回',reverseOn:day,reverseRef,bankAmountCents:12850})
  const checkBankAmount=async (i,action,body,who)=>{
    for(const bankAmountCents of [undefined,0,'12850',12850.5])
      await op(i,action,{...body,bankAmountCents},400,who)
    for(const bankAmountCents of [12849,12851])
      await op(i,action,{...body,bankAmountCents},409,who)
    // Reuse the exact version and reference in the subsequent successful request.
    // Neither should be consumed by malformed input or a one-cent mismatch.
  }
  const once=[200,409]
  const initial=await read()
  const evidence='claims/'+d.id+'/archive-evidence'
  const frozen=await raw('finance',evidence)
  assert.equal(frozen.state,'sealed')
  assert.equal(frozen.payments.length,0)
  for(const role of ['teacher','head','admin','vendor'])await raw(role,evidence+'/package',null,403)
  for(const doc of [d,e,payable])claim(initial,doc,'waiting')
  await raw(null,'payments',null,401)
  for(const who of ['teacher','admin','head','vendor'])await raw(who,'payments',null,403)
  await raw('principal','payments/export',null,403)
  await post('batches',request(d),403,'teacher')
  await post('batches',request(d,d),400)
  await post('batches',{...request(d),cashierId:find('finance').id},409)
  await post('batches',{...request(d),totalCents:1},400)
  await financeRole(true)
  try{
    assert.ok((await read('agent')).claims.some(c=>c.id===own.id))
    await post('batches',request(own),409,'agent')
    await post('batches',{...request(own),cashierId:own.submitterId},409)
  }finally{await financeRole(false)}
  const body=request(d,e)
  const [a,replay]=await Promise.all([post('batches',body),post('batches',body)])
  assert.deepEqual(a,replay)
  await post('batches',{...body,note:'同号不同内容'},409)
  await post('batches',request(d),409)
  const first=batch(await read(),a.id)
  assert.equal(first.totalCents,25700)
  assert.equal(first.items.length,2)
  assert.equal(first.state,'pending')
  assert.equal(first.canApprove,false)
  for(const id of [financeId,find('principal').id]){
    const {name,unitId,roles}=await raw(id===financeId?'newfinance':'principal','auth/me')
    await raw('root','admin/users/'+id,{name,unitId,roles,enabled:false},409,'PUT')
  }
  assert.equal((await read('newschool')).batches.some(b=>b.id===a.id),false)
  await decision(first,true,'newschool',403)
  await decision(first,true,'finance',403)
  await decision(first,false)
  const rejected=await read()
  assert.equal(batch(rejected,a.id).state,'rejected')
  for(const doc of [d,e])claim(rejected,doc,'waiting')
  console.log('PASS payment roles, leader scope, no client amount, idempotent concurrent requests and rejection release')

  const won=await race(i=>post('batches',i?request(d,e):request(e,d),once))
  const pending=batch(await read(),won.id)
  assert.equal(pending.totalCents,25700)
  const now=(await center()).now
  const proxy={unitId,stage:4,userId:find('principal').id,agentId:schoolId,
    start:shift(now,-1),end:shift(now,15),reason:'支付复核代理 '+randomUUID()}
  const active=(await center('/delegates',proxy)).delegates.find(p=>p.reason===proxy.reason)
  assert.equal(active.status,'active')
  try{
    const inbox=await read('newschool')
    assert.equal(inbox.claims.length,0)
    assert.ok(batch(inbox,pending.id).canApprove)
    await decision(pending,true,'principal',403)
    await race(()=>decision(pending,true,'newschool',once))
  }finally{await center('/delegates/'+active.id+'/revoke',{reason:'支付联调代理结束'})}
  const approved=batch(await read(),won.id)
  assert.equal(approved.state,'approved')
  assert.equal(approved.decisionName,'林校长')
  const left=await item(approved,d,'ready'),right=await item(approved,e,'ready')
  const transfer=pay(),pdf=samplePdf(transfer.bankRef)
  await op(left,'register',transfer,403,'finance')
  await op(left,'register',{...transfer,paidOn:'2000-01-01'},400)
  await op(left,'register',{...transfer,paidOn:'2099-01-01'},400)
  await checkBankAmount(left,'register',transfer,'newfinance')
  claim(await read(),d,'ready')
  await race(()=>op(left,'register',transfer,once))
  await op(right,'register',transfer,409)
  await op(right,'register',{success:false,reason:'户名不符，款项未付出'})
  const mixed=await read()
  claim(mixed,d,'paid',12850)
  claim(mixed,e,'waiting')
  await item(approved,e,'failed')
  await post('batches',request(d,e),409)
  claim(await read(),e,'waiting')
  const paid=await item(approved,d,'paid')
  await op(paid,'post',entry,409,'finance')
  await proof(paid,pdf,403,'finance')
  await proof(paid,Buffer.from('incomplete test receipt'),400)
  await proof(paid,pdf)
  for(const who of ['teacher','admin','vendor'])await download(paid,who,403)
  assert.deepEqual(await download(paid,'finance'),pdf)
  assert.deepEqual(await download(paid,'newschool'),pdf)
  const attached=await item(approved,d,'paid')
  assert.equal(attached.receiptName,'测试回单.pdf')
  await op(attached,'post',entry,403)
  await op(attached,'post',{...entry,creditCode:entry.debitCode},400,'finance')
  await race(()=>op(attached,'post',entry,once,'finance'))
  claim(await read(),d,'posted',12850,12850)
  console.log('PASS competing batches, active proxy, partial failure, unique bank reference, private receipt and single posting')

  const reissued=await post('batches',request(e))
  const retry=batch(await read(),reissued.id)
  await decision(retry,true)
  await op(await item(retry,e,'ready'),'register',pay())
  const secondPaid=await item(retry,e,'paid')
  await proof(secondPaid,pdf,409)
  await op(secondPaid,'reverse',reason)
  const open=await item(retry,e,'reversing')
  await op(open,'review',confirm(),200,'principal')
  const undone=await read()
  claim(undone,e,'waiting')
  assert.equal(undone.vouchers.filter(v=>v.itemId===open.id).length,0)

  const original=await item(approved,d,'posted')
  await op(original,'reverse',reason,403,'finance')
  await op(original,'reverse',reason)
  const review=await item(approved,d,'reversing')
  claim(await read(),d,'reversing',12850,12850)
  await op(review,'review',confirm(),403,'finance')
  await op(review,'review',{approve:false,opinion:'需要再次核对'},200,'principal')
  claim(await read(),d,'posted',12850,12850)
  await op(await item(approved,d,'posted'),'reverse',reason)
  const action=await item(approved,d,'reversing')
  await op(action,'review',confirm(transfer.bankRef),409,'principal')
  const reversal=confirm()
  await checkBankAmount(action,'review',reversal,'principal')
  claim(await read(),d,'reversing',12850,12850)
  await race(()=>op(action,'review',reversal,once,'principal'))
  console.log('PASS payment and reversal require independent integer cents, both one-cent discrepancies blocked without using the bank reference')
  const restored=await read()
  claim(restored,d,'waiting')
  const pair=restored.vouchers.filter(v=>v.itemId===action.id).sort((a,b)=>b.direction-a.direction)
  assert.deepEqual(pair.map(v=>v.direction),[1,-1])
  assert.equal(pair[1].originalNo,pair[0].voucherNo)
  assert.equal(pair[1].amountCents,pair[0].amountCents)
  assert.deepEqual(await download(action,'finance'),pdf)
  const appendix=await raw('finance',evidence)
  assert.equal(appendix.sha256,frozen.sha256)
  assert.deepEqual(appendix.reviews,frozen.reviews)
  assert.deepEqual(appendix.claim,frozen.claim)
  const reversed=appendix.payments.find(p=>p.itemId===action.id)
  assert.equal(reversed.state,'reversed')
  assert.ok(reversed.events.some(e=>e.action==='确认冲正并恢复待付'))
  assert.ok(appendix.payments.every(p=>p.events.every(e=>e.itemId===p.itemId)))
  assert.equal(reversed.receiptSha256,createHash('sha256').update(pdf).digest('hex'))
  assert.deepEqual(reversed.vouchers.map(v=>v.voucherNo).sort(),pair.map(v=>v.voucherNo).sort())
  assert.ok(appendix.payments.every(p=>p.itemId!==right.id && p.itemId!==open.id))
  const bundle='.local/verification/approvals/archive-payments.zip'
  writeFileSync(bundle,await raw('finance',evidence+'/package'))
  execFileSync('python',['-B','scripts/verify-archive.py',bundle,'--sha256',frozen.sha256],{windowsHide:true,stdio:'inherit'})
  console.log('PASS unchanged approval evidence, payee-only receipt, original and red vouchers, independent ZIP checksum')
  console.log('PASS pre-posting reversal, return for clarification, red voucher, no change to archive spend and original evidence')

  const last=await post('batches',request(d,e))
  const finalBatch=batch(await read(),last.id)
  await decision(finalBatch,true)
  for(const doc of [d,e]){
    const ready=await item(finalBatch,doc,'ready')
    await op(ready,'register',transfer,409)
    const fresh=pay()
    await op(ready,'register',fresh)
    await proof(await item(finalBatch,doc,'paid'),samplePdf(fresh.bankRef))
    await op(await item(finalBatch,doc,'paid'),'post',entry,200,'finance')
  }
  const bankRef=reference(),receipt=samplePdf(bankRef)
  const {id,workbook}=await paymentUi({origin,tokens,claim:payable,cashierId:financeId,bankRef,day,receipt,entry,read})
  assert.deepEqual(await download({id},'finance'),receipt)
  await download({id},'newschool',403)
  const final=await read()
  for(const doc of [d,e,payable]){
    claim(final,doc,'posted',12850,12850)
    const archived=await raw('teacher','claims/'+doc.id)
    assert.equal(archived.state,'archived')
    assert.equal(archived.budget.state,'spent')
    await post('batches',request(doc),409)
  }
  assert.ok(final.events.some(row=>row.itemId===action.id&&row.note===reason.reason))
  verifyExport(workbook,final,[d.id,e.id,payable.id])
  writeFileSync('.local/verification/approvals/payment-ledger.xlsx',workbook)
  console.log('PASS all three miniapp claims balanced once after failure, reversal, re-batch and Web posting')
}
