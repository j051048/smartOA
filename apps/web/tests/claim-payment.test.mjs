import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canViewClaimPayment, paymentView } from '../../shared/claim-payment.ts'
import { testPaymentCard } from '../../shared/tests/claim-payment-card.mjs'

testPaymentCard(new URL('../src/ClaimPayment.vue', import.meta.url), false)

test('仅本人已归档的报账详情发起付款查询', () => {
  const claim = { state: 'archived', submitterId: 9 }
  const user = { id: 9, enabled: true, roles: ['teacher'] }
  assert.ok(canViewClaimPayment(claim, user))
  assert.equal(canViewClaimPayment(claim, { ...user, id: 10 }), false)
  assert.equal(canViewClaimPayment(claim, { ...user, roles: ['finance'] }), false)
  assert.equal(canViewClaimPayment(claim, { ...user, enabled: false }), false)
  assert.equal(canViewClaimPayment(claim), false)
  assert.equal(canViewClaimPayment({ ...claim, state: 'rejected' }, user), false)
  assert.equal(canViewClaimPayment({ ...claim, state: 'in_review' }, user), false)
})

test('归档、审批和待登记不代表已付款，冲正和异常隐藏原付款里程碑', () => {
  const data = { label: '状态', description: '说明', paidOn: '2027-01-01', entryDate: '2027-01-02', receiptUploaded: true }
  for (const state of ['waiting', 'pending', 'ready']) {
    const view = paymentView({ ...data, state })
    assert.deepEqual(view.steps.map(s => s.text), ['待登记', '待上传', '待入账'])
    assert.ok(view.steps.every(s => !s.done))
  }
  for (const state of ['failed', 'reversing', 'reversed', 'blocked', 'travel', 'disabled']) {
    const view = paymentView({ ...data, state })
    assert.equal(view.tone, ['travel', 'disabled'].includes(state) ? 'neutral' : 'warning')
    assert.deepEqual(view.steps, [])
  }
  assert.deepEqual(paymentView({ ...data, state: 'posted', entryDate: '', paidOn: '' }).steps.map(s => s.text), ['已登记', '已上传', '已入账'])
  assert.throws(() => paymentView({ ...data, state: 'unknown' }))
  assert.throws(() => paymentView({ ...data, state: 'paid', receiptUploaded: 'false' }))
})
