import test from 'node:test'
import assert from 'node:assert/strict'
import { allocated, amountFor, batchBalance, fields, payload, quantityMilli, stockLine, stockMatches, validate, validateMaterials } from '../src/purchases.ts'
import { appGroups } from '../src/desk-apps.ts'

const batches=[
  {id:1,batchNo:'A1',amountCents:700,availableCents:180,state:'matched',invoiceId:17,canStockIn:true},
  {id:2,batchNo:'B2',amountCents:500,availableCents:0,state:'settled'},
  {id:3,batchNo:'C3',amountCents:300,availableCents:300,state:'accepted'},
]
const file={name:'电子发票.pdf',size:4567}
const bill={id:17,invoiceNo:'00008888',amountCents:420,netCents:390,state:'verified',canRed:true,canClaim:true,
  batchIds:[1,2],allocations:[{batchId:1,amountCents:90},{batchId:2,amountCents:300}],
  credits:[{id:19,canVerify:true,review:{state:'ready'},replacementReview:null}]}
const stock={id:12,name:'教学耗材',spec:'白色',batchNo:'A1',purchaseNo:'CG-ABC',unitName:'教科处',supplier:'教具厂',canManage:true,balanceMilli:1750}
const detail={batches,invoices:[bill],stocks:[stock],actions:['invoice','red','redApprove','redDeny','stockIn','issue','count','claim']}
const base={...fields(),file,note:' 核对无误 ',amount:'1.31',invoiceNo:'12345678901234567890',batchIds:[1,3],shares:{1:'0.99',3:'0.32'}}
const today='2026-12-30'
const red={...base,batchIds:[1],shares:{1:'0.60'},amount:'0.60'}

test('合票和分次开票按可用余额校验，到分汇总且仅提交勾选行',()=>{
  const check=changes=>validate(detail,'invoice',{...base,...changes},today,0)
  assert.equal(check({}),'')
  assert.equal(batchBalance(batches[0]),180)
  assert.equal(amountFor(batches,base.batchIds,base.shares),131)
  assert.equal(amountFor(batches,[2],{2:'0.01'}),0)
  assert.equal(amountFor(batches,[1,1],{1:'0.01'}),0)
  assert.match(check({shares:{1:'1.81',3:'0.32'}}),/余额/)
  assert.match(check({amount:'1.32'}),/合计/)
  assert.match(check({shares:{1:'',3:'1.31'}}),/余额/)
  const input=payload('invoice',8,{...base,shares:{...base.shares,2:'1.00'}},0,[11])
  assert.deepEqual(input,{version:8,note:'核对无误',action:'invoice',invoiceNo:base.invoiceNo,amountCents:131,uploadId:11,
    allocations:[{batchId:1,amountCents:99},{batchId:3,amountCents:32}]})
})

test('红票上限按原蓝票各批次剩余额，核销后要求等额换票证据',()=>{
  assert.equal(allocated(detail,bill.allocations),'A1 ¥ 0.90、B2 ¥ 3.00')
  assert.equal(validate(detail,'red',red,today,17),'')
  assert.match(validate(detail,'red',{...red,shares:{1:'0.91'}},today,17),/余额/)
  assert.match(validate(detail,'red',{...red,invoiceNo:bill.invoiceNo},today,17),/原票/)
  assert.match(validate(detail,'red',{...red,batchIds:[3],shares:{3:'0.60'}},today,17),/余额/)
  assert.deepEqual(payload('red',7,red,17,[90]),{action:'red',version:7,note:'核对无误',invoiceNo:red.invoiceNo,invoiceId:17,amountCents:60,
    uploadId:90,allocations:[{batchId:1,amountCents:60}]})
  const paid={...detail,invoices:[{...bill,state:'settled'}]}
  const swap={...red,replacementNo:'33334444',replacement:{...file,name:'换票.pdf'}}
  assert.match(validate(paid,'red',red,today,17),/蓝票/)
  assert.match(validate(paid,'red',{...swap,replacementNo:red.invoiceNo},today,17),/蓝票/)
  assert.equal(validate(paid,'red',swap,today,17),'')
  const submitted=payload('red',99,swap,17,[90,91])
  assert.equal(submitted.replacementNo,'33334444')
  assert.equal(submitted.replacementUploadId,91)
  assert.equal(submitted.uploadId,90)
})

test('红字核对使用冲销记录编号，原件识别中不能通过，转报账按红冲后净额',()=>{
  assert.equal(validate(detail,'redApprove',base,today,19),'')
  assert.match(validate(detail,'redApprove',base,today,17),/无权/)
  const running={...detail,invoices:[{...bill,credits:[{...bill.credits[0],replacementReview:{state:'running'}}]}]}
  assert.match(validate(running,'redApprove',base,today,19),/识别/)
  assert.equal(validate(running,'redDeny',base,today,19),'')
  assert.deepEqual(payload('redApprove',2,base,19,[]),{action:'redApprove',version:2,creditId:19,note:'核对无误'})
  const rule={category:'procurement',amountCents:390,requirements:[{code:'voucher',min:1,max:3}]}
  assert.equal(validateMaterials(rule,bill,[]),'')
  assert.match(validateMaterials({...rule,amountCents:420},bill,[]),/制度/)
})

test('入库按千分单位登记，验收金额精确对齐，无入库权或超出份数拦截',()=>{
  const first={...stockLine(200),name:' 粉笔 ',spec:'白色',unit:'盒',quantity:'5.125'}
  const second={...stockLine(500),name:'教案本',unit:'本',quantity:'25'}
  const check=(lines,id=1)=>validate(detail,'stockIn',{...base,lines},today,id)
  assert.equal(check([first,second]),'')
  assert.match(check([first]),/验收/)
  assert.match(check([first,second],2),/入库/)
  assert.match(check([first,{...first,name:'粉笔',amount:'5.00'}]),/重复/)
  assert.match(check([{...first,quantity:'0'},second]),/数量/)
  assert.match(check(new Array(31).fill(first)),/30/)
  const result=payload('stockIn',1,{...base,lines:[first,second]},1,[])
  assert.deepEqual(result.stockLines[0],{name:'粉笔',spec:'白色',unit:'盒',quantityMilli:5125,amountCents:200})
  assert.equal(result.batchId,1)
  assert.ok(!('invoiceId' in result))
})

test('领用不能超支，实盘允许零库存和盘盈，盘点请求不带领用人',()=>{
  for(const bad of ['','1.0001','-1','1e3','0.0.2','0.','1000000.001'])assert.equal(quantityMilli(bad),null)
  assert.equal(quantityMilli('1000000'),1_000_000_000)
  assert.equal(quantityMilli(' 0.001 '),1)
  const issue={...base,quantity:'1.75',recipientId:88}
  assert.equal(validate(detail,'issue',issue,today,12),'')
  assert.match(validate(detail,'issue',{...issue,quantity:'1.751'},today,12),/库存/)
  assert.match(validate(detail,'issue',{...issue,quantity:'0'},today,12),/领用/)
  assert.match(validate(detail,'issue',{...issue,recipientId:0},today,12),/领用人/)
  assert.deepEqual(payload('issue',10,issue,12,[]),{version:10,note:'核对无误',action:'issue',stockId:12,quantityMilli:1750,recipientId:88})
  for(const quantity of ['0','1.751']){
    const count={...issue,quantity}
    assert.equal(validate(detail,'count',count,today,12),'')
    assert.ok(!('recipientId' in payload('count',11,count,12,[])))
  }
  assert.match(validate({...detail,stocks:[{...stock,canManage:false}]},'count',issue,today,12),/不可办理/)
})

test('库存可按物资、批次和来源查询，应用目录沿用采购授权',()=>{
  for(const term of ['耗材','白色','a1','abc','教科处','教具厂'])assert.ok(stockMatches(stock,term))
  assert.ok(!stockMatches(stock,'没有此物资'))
  const apps=[{key:'purchases',group:'业务办理',label:'采购与对账'}]
  for(const term of ['合票','拆票','红冲','库存','盘点'])assert.equal(appGroups(apps,term).length,1)
  assert.equal(appGroups([],'库存').length,0)
})
