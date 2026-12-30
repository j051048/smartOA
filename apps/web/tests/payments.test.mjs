import assert from 'node:assert/strict'
import test from 'node:test'
import { appGroups, shortcutsFor } from '../src/desk-apps.ts'
import { mayPay } from '../src/office.ts'
import { downloadBankReceipt, downloadPayments, setToken } from '../src/api.ts'
import {
  actionLabel, cashierChoices, exception, operationBody, paymentActions, paymentForm, selectionError, sumCents, timestamp,
} from '../src/payments.ts'

test('付款台账仅对财务及校领导开放，工作台入口受已启用服务约束', () => {
  const app = { key: 'payments', label: '付款与入账', group: '经费管理' }
  for (const role of ['finance', 'school_leader']) {
    const user = { roles: [role] }
    assert.equal(mayPay(user), true)
    assert.deepEqual(shortcutsFor(user, [app]), [app])
    assert.deepEqual(shortcutsFor(user, []), [])
  }
  for (const role of ['teacher', 'administrator', 'super_admin', 'supervising_leader', 'vendor'])
    assert.equal(mayPay({ roles: [role] }), false)
  assert.deepEqual(appGroups([app], '银行回单')[0].entries, [app])
  assert.deepEqual(appGroups([], '银行回单'), [])
})

test('组批按部门、金额分、单据上限和身份分离校验', () => {
  const row = { id: 29, selectable: true, submitterId: 9, status: 'waiting', unitId: 3, amountCents: 149 }
  const previous = { ...row, id: 20, submitterId: 5, amountCents: 1 }
  assert.equal(selectionError(row, 2, [previous]), '')
  assert.match(selectionError(row, 9, []), /本人/)
  assert.match(selectionError(row, 2, [row]), /已勾选/)
  assert.match(selectionError(row, 2, [{ ...previous, unitId: 5 }]), /部门/)
  assert.match(selectionError(row, 2, Array(50).fill(previous)), /50/)
  assert.equal(selectionError({ ...row, selectable: false, issue: '待核对' }, 2, []), '待核对')
  assert.equal(sumCents([row, previous]), 150)
  const board = { cashiers: [2, 5, 9, 16].map(id => ({ id })) }
  assert.deepEqual(cashierChoices(board, [row, previous], 2), [{ id: 16 }])
})

test('付款、冲正和入账逐笔校验动作，携带版本且不夹带旧表单值', () => {
  const form = { date: '2026-12-30', bankRef: ' REF-153 ', bankAmount: '128.50', success: true, reason: ' 银行退回 ',
    approve: true, opinion: ' 已核查 ', summary: ' 购用品 ', debitCode: ' A ', creditCode: ' B ' }
  const payment = { version: 4, canPay: true, amountCents: 12850 }
  assert.equal(operationBody('post', payment, form), undefined)
  assert.deepEqual(operationBody('register', payment, form), { version: 4, success: true, bankAmountCents: 12850, bankRef: 'REF-153', paidOn: form.date })
  assert.deepEqual(operationBody('register', payment, { ...form, success: false }), { version: 4, success: false, reason: '银行退回' })
  assert.deepEqual(operationBody('post', { version: 5, canPost: true }, form),
    { version: 5, summary: '购用品', debitCode: 'A', creditCode: 'B', entryDate: form.date })
  assert.deepEqual(operationBody('reverse', { version: 6, canReverse: true }, form), { version: 6, reason: '银行退回' })
  const review = { version: 7, canReview: true, amountCents: 12850 }
  assert.deepEqual(operationBody('review', review, form),
    { version: 7, approve: true, bankAmountCents: 12850, opinion: '已核查', reverseOn: form.date, reverseRef: 'REF-153' })
  assert.deepEqual(operationBody('review', review, { ...form, approve: false }), { version: 7, approve: false, opinion: '已核查' })
})

test('银行金额要求独立录入并精确到分，付款失败和冲正驳回不带金额', () => {
  const item = { version: 3, amountCents: 29, canPay: true, canReview: true }
  const form = paymentForm()
  assert.equal(form.bankAmount, '')
  for (const key of ['register','review']) {
    for (const bankAmount of ['', '0', '-0.29', '0.290', '0.28', '0.30', '2.9e-1'])
      assert.equal(operationBody(key, item, { ...form, bankAmount }), undefined)
    assert.equal(operationBody(key, item, { ...form, bankAmount: '0.29' }).bankAmountCents, 29)
    assert.ok(!('bankAmountCents' in operationBody(key, item, { ...form, success: false, approve: false })))
  }
})

test('回单只接受非空图片或 PDF，并关联明细的当前版本', () => {
  const item = { version: 16, canUpload: true }
  for (const file of [undefined, new File([], 'a.pdf'), new File(['<svg>'], 'bad.svg'), { name: 'a.jpg', size: 5242881 }])
    assert.equal(operationBody('receipt', item, { file }), undefined)
  const file = new File(['%PDF'], '回单.PDF')
  const body = operationBody('receipt', item, { file })
  assert.equal(body.get('version'), '16')
  assert.equal(body.get('file').name, '回单.PDF')
})

test('待办以服务端可执行动作去重，红冲入口不算待办，延迟风险单列需核查', () => {
  assert.equal(actionLabel({ canApprove: true }), '审批批次')
  assert.equal(actionLabel({ items: [{ canPay: true }, { canPay: true }, { canUpload: true }] }), '登记付款、上传回单')
  assert.equal(actionLabel({ items: [{ canReverse: true }] }), '')
  assert.deepEqual(paymentActions({ canReverse: true, canUpload: true }).map(x => x.key), ['receipt', 'reverse'])
  assert.equal(exception({ status: 'mismatch' }), true)
  assert.equal(exception({ status: 'posted', issue: '需财务跟进' }), true)
  assert.equal(exception({ status: 'ready' }), false)
  assert.equal(timestamp('2026-12-31T16:00:00Z'), '2027-01-01 00:00')
})

test('回单与台账下载走鉴权接口，过滤无效编号和错误响应', async t => {
  setToken('payment-test')
  t.after(() => setToken())
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('error', { headers: { 'content-type': 'text/html' } }))
  await assert.rejects(downloadBankReceipt(0, 'x.pdf'), /编号/)
  await assert.rejects(downloadBankReceipt(12, 'x.exe'), /类型/)
  assert.equal(mock.mock.callCount(), 0)
  await assert.rejects(downloadBankReceipt(12, 'x.pdf'), /文件响应/)
  await assert.rejects(downloadPayments(), /文件响应/)
  assert.deepEqual(mock.mock.calls.map(call => call.arguments[0]), ['/api/v1/payments/items/12/receipt', '/api/v1/payments/export'])
  for (const call of mock.mock.calls) {
    assert.equal(call.arguments[1].method, 'GET')
    assert.equal(call.arguments[1].headers.get('Authorization'), 'Bearer payment-test')
  }
})
