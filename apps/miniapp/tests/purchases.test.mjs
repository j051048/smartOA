import assert from 'node:assert/strict'
import test from 'node:test'
import { eligibleBatches, batchSum, invoiceIssue, extraRules, fileSpace } from '../src/purchases.ts'
import { matches, mine, tasks } from '../src/workbench.ts'
import { isInProgress } from '../../shared/desk-progress.ts'
import { materialIssue } from '../src/office.ts'

test('合并对账只计已验收且未开票的到货，按整数分核对总价和发票号码', () => {
  const rows = [
    { id: 1, state: 'accepted', invoiceId: null, amountCents: 99999 },
    { id: 2, state: 'accepted', invoiceId: null, amountCents: 100001 },
    { id: 3, state: 'pending', invoiceId: null, amountCents: 5000 },
    { id: 4, state: 'accepted', invoiceId: 5, amountCents: 5000 },
    { id: 5, state: 'returned', invoiceId: null, amountCents: 5000 },
  ]
  const no = '00001234'
  assert.deepEqual(eligibleBatches(rows), rows.slice(0,2))
  assert.equal(batchSum(rows,[1,1,2,3,4,5]),200000)
  assert.equal(invoiceIssue(no,200000,[1,2],rows),'')
  assert.equal(invoiceIssue('0'.repeat(20),99999,[1],rows),'')
  assert.match(invoiceIssue(no,199999,[1,2],rows),/价税合计/)
  assert.match(invoiceIssue(no,99999,[1,1],rows),/重复/)
  for (const id of [3,4,5,6]) assert.match(invoiceIssue(no,99999,[1,id],rows),/不可用/)
  for (const ids of [[],[1,2,3,4,5,6,7]]) assert.match(invoiceIssue(no,99999,ids,rows),/勾选/)
  for (const wrong of ['1234567','A1234567','1'.repeat(19)]) assert.match(invoiceIssue(wrong,200000,[1,2],rows),/号码/)
})

test('转报账复用合同、发票和逐批签收单，保留制度要求的事前申请及会议纪要', () => {
  const rule = (code,min=1,max=1) => ({code,label:code,min,max})
  const invoice = { batchIds:[1,2] }
  const rules = [rule('invoice'),rule('receipt',2,5),rule('contract'),rule('approval'),rule('minutes')]
  const rest = extraRules(rules,invoice)
  assert.deepEqual(rest,[rule('receipt',0,3),rule('approval'),rule('minutes')])
  assert.equal(fileSpace(rules,invoice),4)
  assert.match(materialIssue([],rest),/approval.*minutes/)
  assert.equal(materialIssue([{code:'approval'},{code:'minutes'}],rest),'')
  const pilot = [rule('voucher',1,8)]
  assert.deepEqual(extraRules(pilot,invoice),[rule('voucher',0,5)])
  assert.equal(fileSpace(pilot,invoice),5)
  assert.equal(fileSpace([rule('invoice'),rule('contract')],invoice),6)
  assert.equal(fileSpace(rules,{batchIds:[1,2,3,4,5,6]}),0)
})

test('食堂采购进入经办人待办及本人申请，已完全转报账时不重复统计进行中', () => {
  const row = { title:'时蔬采购',no:'CG-19',person:'王老师',supplier:'兴农合作社',hall:'第一食堂',
    projectName:'食材',unit:'总务处',task:'验收',state:'active',heldCents:1000 }
  const desk = { mine:[], pending:[], tasks:[], purchases:[
    {...row,todo:true,mine:false}, {...row,todo:false,mine:true}, {...row,todo:true,mine:true,heldCents:0},
  ] }
  assert.deepEqual(tasks(desk).map(t=>t.item),[desk.purchases[0],desk.purchases[2]])
  assert.deepEqual(mine(desk).map(t=>t.item),desk.purchases.slice(1))
  for (const q of ['第一食堂','兴农','CG-19','验收','对账']) assert.ok(matches(tasks(desk)[0],q))
  assert.deepEqual(mine(desk).map(t=>isInProgress(t.kind,t.item)),[true,false])
})
