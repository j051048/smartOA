import test from 'node:test'
import assert from 'node:assert/strict'
import { createInvoiceFill } from '../src/invoice-fill.ts'

const empty = { title:'', amount:'', description:'' }
const invoice = {
  id:4, code:'invoice', name:'发票.pdf', taskId:6, state:'ready', version:1, pages:1,
  voucher:{ kind:'invoice', totalCents:250000 },
  scan:[
    { field:'amountCents', page:1, value:'250000', text:'价税合计 2500.00' },
    { field:'title', page:1, value:'技术服务费', text:'技术服务' },
    { field:'description', page:1, value:'设备安装', text:'设备安装' },
  ],
}
const report = { items:[invoice], ruleVersion:2, riskVersion:1 }
const files = [{ id:4, code:'invoice' }]
test('只从本次上传且逐项匹配的报告填空，手动清空和撤销后均不再回填', () => {
  const fill = createInvoiceFill()
  assert.deepEqual(fill.update(empty, files, report), {})
  fill.uploaded(4)
  assert.deepEqual(fill.update(empty, [{ id:4, code:'invoice' },{ id:5, code:'' }], report), {})
  assert.deepEqual(fill.update(empty, [{ id:4, code:'receipt' }], report), {})
  fill.touch('title')
  const patch = fill.update(empty, files, report)
  assert.deepEqual(patch, { amount:'2500.00', description:'设备安装' })
  fill.touch('amount')
  assert.deepEqual(fill.undo({ ...empty, ...patch }), { description:'' })
  assert.deepEqual(fill.update(empty, files, report), {})
  assert.equal(fill.applied.value, undefined)
})
test('换件、改类、移除和多票不保留失效自动值，保留已编辑内容', () => {
  for (const next of [[], [{ id:5, code:'invoice' }], [{ id:4, code:'receipt' }], [...files,{ id:5, code:'invoice' }]]) {
    const fill = createInvoiceFill()
    fill.uploaded(4)
    const patch = fill.update(empty, files, report)
    const form = { ...patch, title:'人工修正' }
    const newer = { ...report, items:next.map(file => ({ ...invoice, ...file })) }
    assert.deepEqual(fill.update(form, next, newer), { amount:'', description:'' })
    assert.equal(fill.applied.value, undefined)
  }
})
