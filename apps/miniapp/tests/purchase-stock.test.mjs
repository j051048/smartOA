import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as domain from '../src/domain.ts'
import * as office from '../src/office.ts'
import * as workbench from '../src/workbench.ts'
import * as purchase from '../src/purchases.ts'
import * as stock from '../src/stock.ts'
import { preset } from '../../shared/school-modules.ts'
import { serviceCatalog, searchServices } from '../src/desk-services.ts'

const batches=[
  {id:1,batchNo:'B1',state:'accepted',amountCents:40000,availableCents:10001},
  {id:2,batchNo:'B2',state:'matched',amountCents:50000,availableCents:49999},
  {id:3,batchNo:'B3',state:'claimed',amountCents:30000,availableCents:0},
]
const no='00000123'
const invoice={id:8,invoiceNo:'00000088',canRed:true,state:'verified',amountCents:50000,netCents:30000,
  allocations:[{batchId:1,amountCents:10000},{batchId:3,amountCents:20000}],batchIds:[1,3],credits:[]}

test('合票、分次开票和部分红冲分别检查已验收剩余金额和原票可冲分摊',()=>{
  assert.deepEqual(purchase.eligibleBatches(batches),batches.slice(0,2))
  assert.equal(purchase.batchSum(batches,[1,2,3]),60000)
  assert.equal(purchase.invoiceIssue(no,25000,[1,2],batches,{1:'100.01',2:'149.99'}),'')
  assert.match(purchase.invoiceIssue(no,25000,[1,2],batches,{1:'100.02',2:'149.98'}),/B1.*不超过/)
  assert.match(purchase.invoiceIssue(no,25000,[1,2],batches,{1:'100',2:'149.99'}),/合计/)
  assert.match(purchase.invoiceIssue(no,25000,[1,2],batches,{1:'0',2:'250'}),/大于/)
  assert.equal(purchase.invoiceIssue(no,25000,[1,3],batches,{1:'50',3:'200'},invoice),'')
  assert.match(purchase.invoiceIssue(no,25000,[1,2],batches,{1:'50',2:'200'},invoice),/不可用/)
  assert.match(purchase.invoiceIssue(no,10001,[1],batches,{1:'100.01'},invoice),/不超过/)
  assert.match(purchase.invoiceIssue(invoice.invoiceNo,10000,[1],batches,{1:'100'},invoice),/不能与/)
})

test('入库支持毫单位，拒绝负数、超精度、金额差异和空行',()=>{
  assert.equal(stock.milli('0.001'),1)
  assert.equal(stock.milli('1000000'),1e9)
  assert.equal(stock.quantity(-1234,true),'-1.234')
  for(const invalid of ['','-1','0.0000','1000000.001','1e3','0','1.','0.0001']) assert.equal(stock.milli(invalid),null)
  const lines=[
    {name:' 饮用水 ',spec:'大瓶',unit:'箱',quantity:'10',amount:'90.01'},
    {name:'果蔬',spec:'',unit:'千克',quantity:'1.153',amount:'9.99'},
  ]
  assert.deepEqual(stock.inbound(lines,10000),[
    {name:'饮用水',spec:'大瓶',unit:'箱',quantityMilli:10000,amountCents:9001},
    {name:'果蔬',spec:'',unit:'千克',quantityMilli:1153,amountCents:999},
  ])
  assert.throws(()=>stock.inbound(lines,10001),/金额/)
  assert.throws(()=>stock.inbound([lines[1],lines[1]],1998),/合并录入/)
  assert.throws(()=>stock.inbound([stock.newLine()],10001),/物资名称/)
  assert.throws(()=>stock.inbound([],0),/30/)
})

const row={id:6,canManage:true,purchaseId:30,purchaseVersion:9,balanceMilli:1010,name:'文具',unit:'套',purchaseNo:'CG-20',batchNo:'PC-2'}
test('出库检查权限、余额和领用人，盘点传实数，可为零且不传领用人',()=>{
  assert.deepEqual(stock.stockChange(row,'issue','1.01',5,'教学'),{
    stockId:6,version:9,action:'issue',recipientId:5,note:'教学',quantityMilli:1010})
  assert.throws(()=>stock.stockChange(row,'issue','1.011',5,'教学'),/不能超过/)
  assert.throws(()=>stock.stockChange(row,'issue','0',5,'教学'),/数量/)
  assert.throws(()=>stock.stockChange(row,'issue','1',0,'教学'),/领用人/)
  assert.throws(()=>stock.stockChange({...row,canManage:false},'count','1',0,'核对'),/账号/)
  assert.deepEqual(stock.stockChange(row,'count','0',5,'盘亏'),{
    stockId:6,version:9,action:'count',note:'盘亏',quantityMilli:0})
})

test('库存台账按单号、批次和领用人查询，流水不混入其他批次，岗位和学校开关过滤入口',()=>{
  const stocks=[row,{...row,id:8,purchaseNo:'CG-1',batchNo:'PC-1'}]
  const events=[{id:1,stockId:6},{id:2,stockId:6,recipient:'张老师'},{id:3,stockId:8}]
  for(const key of ['张老师','cg-20','pc-2']){
    const found=stock.stockEntries(stocks,events,key)
    assert.equal(found.length,1)
    assert.deepEqual(found[0].events.map(e=>e.id),[2,1])
  }
  const visible=(role,enabled=true)=>searchServices(serviceCatalog({roles:[role]},false,null,preset(1,enabled)).sections,'盘点')
    .flatMap(g=>g.entries.map(e=>e.key))
  assert.deepEqual(visible('department_head'),['stock'])
  assert.deepEqual(visible('teacher',false),[])
  for(const role of ['vendor','repairer','super_admin'])assert.deepEqual(visible(role),[])
})

// 直接执行表单脚本，使用模拟微信弹窗和请求，验证输入转换、重复点击及当前采购版本。
function form(name,props,exports) {
  const source=readFileSync(new URL('../src/components/'+name+'.vue',import.meta.url),'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const {outputText}=ts.transpileModule(source+'\nexport { '+exports+' }',{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}})
  const p={sent:[]}
  const api={errorText:e=>e.message, purchaseAction:async(id,body)=>p.sent.push([id,JSON.parse(JSON.stringify(body))]),
    precheck:async(category,amount)=>{p.precheck=amount;return {ruleVersion:2,requirements:[]}}}
  const modules={vue:{...vue,onMounted:f=>{p.mount=f}},'@/stock':stock,'@/api':api,'@/domain':domain,
    '@/workbench':workbench,'@/purchases':purchase,'@/office':office,'@/routing':{confirmAction:async()=>true}}
  runInNewContext(outputText,{exports:p,defineProps:()=>props,defineEmits:()=>()=>{},require:k=>modules[k]})
  return p
}
const detail={id:4,no:'CG-1',version:7,batches,invoices:[invoice]}
test('手机按分摊登记发票，原票部分红冲后按净额读取制度分档',async()=>{
  const p=form('PurchaseActionForm',{action:'invoice',detail,target:0},'select,amounts,amount,invoiceNo,files,note,submit')
  p.files.value=[{id:1}]
  p.invoiceNo.value=no
  p.note.value='分次开票'
  p.select(1);p.select(2)
  assert.equal(p.amounts.value[1],'100.01')
  p.amounts.value[1]='10.01';p.amount.value='510.00'
  await Promise.all([p.submit(),p.submit()])
  assert.deepEqual(p.sent,[[4,{action:'invoice',version:7,note:'分次开票',invoiceNo:no,amountCents:51000,uploadId:1,
    allocations:[{batchId:1,amountCents:1001},{batchId:2,amountCents:49999}]}]])
  const claim=form('PurchaseActionForm',{action:'claim',detail,target:8},'getRules')
  await claim.getRules()
  assert.equal(claim.precheck,30000)
})

test('归档后等额换票需独立红蓝原件，原票、红票、换开票号码不能重用',async()=>{
  const p=form('PurchaseActionForm',{detail:{...detail,invoices:[{...invoice,state:'settled'}]},action:'red',target:8},
    'select,amounts,useSum,invoiceNo,files,note,submit,build,replacementNo,replacements')
  p.files.value=[{id:1}];p.invoiceNo.value=no;p.note.value='换票'
  p.select(1);p.amounts.value[1]='0.01';p.useSum()
  p.replacementNo.value=no
  assert.throws(()=>p.build(),/不同/)
  p.replacementNo.value='00001111'
  p.replacements.value=[{id:1}]
  assert.throws(()=>p.build(),/单独上传/)
  p.replacements.value=[{id:2}]
  await p.submit()
  assert.deepEqual(p.sent,[[4,{action:'red',version:7,note:'换票',invoiceId:8,invoiceNo:no,uploadId:1,
    amountCents:1,allocations:[{batchId:1,amountCents:1}],replacementNo:'00001111',replacementUploadId:2}]])
})

test('盘点页面两次点击只登记一次，以最新库存所属采购版本为准',async()=>{
  const p=form('StockForm',{stock:row,action:'count'},'note,entered,delta,submit')
  p.note.value='盘点实数';p.entered.value='0'
  assert.equal(p.delta.value,-1010)
  await Promise.all([p.submit(),p.submit()])
  assert.deepEqual(p.sent,[[30,{action:'count',version:9,note:'盘点实数',stockId:6,quantityMilli:0}]])
})
