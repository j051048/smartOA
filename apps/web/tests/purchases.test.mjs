import test from 'node:test'
import assert from 'node:assert/strict'
import { amountFor, batchRefs, fields, matches, materials, payload, validate, validateMaterials } from '../src/purchases.ts'
import { deskSearch, ongoing, queues } from '../src/desk.ts'
import { appGroups } from '../src/desk-apps.ts'

const today = '2026-12-28'
const file = { name:'附件.pdf', size:1200 }
const invoice = { id:21, batchIds:[1,2], amountCents:303, canClaim:true }
const purchase = {
  id:12,no:'CG-0012', title:'冬季蔬菜', state:'active', hall:'第二食堂', task:'待对账', supplier:'青禾',
  mine:true,todo:true,amountCents:800, acceptedCents:503, actions:['deliver','accept','invoice','claim'],
  batches:[
    {id:1,batchNo:'A1',state:'accepted',amountCents:101},
    {id:2,batchNo:'A2',state:'accepted',amountCents:202},
    {id:3,batchNo:'A3',state:'pending',amountCents:100,canAccept:true},
    {id:4,batchNo:'A4',state:'matched',amountCents:200,invoiceId:22},
  ], invoices:[invoice],
}
const form = { ...fields(), note:' 已核实 ', file }

test('采购的待办、进行中、归档状态和应用目录搜索相互独立',()=>{
  const data = {mine:[],tasks:[],pending:[],purchases:[purchase,{...purchase,id:13,state:'closed',todo:false}]}
  const {todo,mine} = queues(data)
  assert.deepEqual(todo.map(i=>i.key),['purchase-12'])
  assert.equal(mine.length,2)
  assert.deepEqual(ongoing(mine).map(r=>r.id),[12])
  assert.equal(deskSearch(data,'青禾').length,2)
  assert.ok(matches(purchase,'cg-0012'))
  assert.ok(matches(purchase,'第二食堂'))
  assert.equal(appGroups([{key:'purchases',group:'业务办理',label:'采购与对账'}],'发票核销').length,1)
})

test('到货金额应扣除待验收批次，办理节点和验收权限必须匹配',()=>{
  const arrival = { ...form,batchNo:'A5',items:'白菜 1 斤',date:today,amount:'1.97' }
  const deliver = changed=>validate(purchase,'deliver',{...arrival,...changed},today,0)
  assert.equal(deliver({}),'')
  assert.match(deliver({amount:'1.98'}),/1.97/)
  assert.match(deliver({date:'2026-12-29'}),/日期/)
  assert.match(deliver({file:{...file,name:'a.zip'}}),/PDF/)
  assert.equal(validate(purchase,'accept',form,today,3),'')
  assert.match(validate(purchase,'accept',form,today,2),/不可验收/)
  assert.match(validate(purchase,'verify',form,today,21),/节点/)
  assert.deepEqual(payload('accept',6,arrival,3,[100]),{action:'accept',version:6,batchId:3,note:'已核实'})
})

test('合并批次按分核对，拒绝重复选择、未验收或已占用的批次',()=>{
  const entry = { ...form,batchIds:[1,2],amount:'3.03',invoiceNo:'00112233' }
  const register = changed=>validate(purchase,'invoice',{...entry,...changed},today,0)
  assert.equal(amountFor(purchase.batches,entry.batchIds),303)
  assert.equal(batchRefs(purchase,invoice),'A1、A2')
  for (const ids of [[1,1],[3],[4],[9],[]]) assert.equal(amountFor(purchase.batches,ids),0)
  assert.equal(register({}),'')
  assert.equal(register({invoiceNo:'12345678901234567890'}),'')
  assert.match(register({invoiceNo:'123'}),/发票号码/)
  assert.match(register({amount:'3.04'}),/合计/)
  assert.deepEqual(payload('invoice',7,entry,0,[90]),{action:'invoice',version:7,note:'已核实',batchIds:[1,2],amountCents:303,invoiceNo:'00112233',uploadId:90})
})

test('转报账按制度计算自动带入份数，补件只提交新增材料及其对应的编号',()=>{
  const policy = { category:'procurement',amountCents:303,formal:true,confirmed:true,ruleVersion:8,
    requirements:['invoice','receipt','contract','approval'].map(code=>({code,label:code,min:1,max:code==='receipt'?6:1})) }
  assert.deepEqual(materials(policy,2).map(i=>i.carried),[1,2,1,0])
  const extras=[{code:'approval',file}]
  assert.match(validateMaterials(policy,invoice,[]),/approval/)
  assert.match(validateMaterials(policy,invoice,[{code:'invoice',file}]),/无需再上传/)
  assert.match(validateMaterials({...policy,confirmed:false},invoice,extras),/尚未确认/)
  assert.match(validateMaterials(policy,{...invoice,batchIds:[1,2,3,4,5,6]},extras),/8 份/)
  assert.equal(validate(purchase,'claim',{...form,extras},today,21,policy),'')
  assert.deepEqual(payload('claim',9,{...form,extras},21,[52],8),{action:'claim',version:9,note:'已核实',invoiceId:21,ruleVersion:8,attachmentIds:[52],materialCodes:['approval']})
  const pilot={...policy,formal:false,requirements:[{code:'voucher',label:'凭证',min:1,max:3}]}
  assert.equal(materials(pilot,2)[0].carried,3)
  assert.equal(validateMaterials(pilot,invoice,[]),'')
})
