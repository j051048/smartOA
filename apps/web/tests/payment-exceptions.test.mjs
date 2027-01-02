import assert from 'node:assert/strict'
import test from 'node:test'
import { caseCounts, paymentCases } from '../src/payment-exceptions.ts'
import { operationBody, paymentForm, selectionError } from '../src/payments.ts'

const claim = { id: 41, amountCents: 19210, budgetCents: 19210, submitterId: 9, status: 'waiting', selectable: true, issue: '' }
const attempt = (id, state, actions = {}) => ({
  id, state: 'approved', cashierName: '出纳甲', approverName: '校领导乙',
  items: [{ id, revisionId: claim.id, amountCents: claim.amountCents, state, ...actions }],
})
const queue = (fields, batches = [], cashiers = [2]) => paymentCases({
  claims: [{ ...claim, ...fields }], batches, cashiers: cashiers.map(id => ({ id })),
}, 1)

test('有问题的流水、预算缺件、差旅核销和迟到的审核风险不能通过快捷操作补付', () => {
  const batch = attempt(1, 'ready', { canPay: true })
  for (const [row, kind] of [
    [{ budgetCents: 0, status: 'blocked', issue: '没有匹配的预算占用与扣减流水' }, 'budget'],
    [{ status: 'mismatch', issue: '账实不符' }, 'mismatch'],
    [{ status: 'blocked', issue: '请在差旅与借款中核销，勿重复支付' }, 'travel'],
    [{ status: 'posted', issue: '有新增识别结果，请财务先跟进' }, 'risk'],
    [{ status: 'ready', issue: '有新增识别结果，请财务先跟进' }, 'risk'],
    [{ status: 'ready', budgetCents: 19211 }, 'mismatch'],
    [{ status: 'paid' }, 'mismatch'],
    [{ status: 'waiting', issue: '待核查' }, 'risk'],
    [{ status: 'waiting', budgetCents: 0 }, 'budget'],
    [{ status: 'waiting', budgetCents: 123 }, 'mismatch'],
  ]) {
    const [entry] = queue(row, [batch])
    assert.deepEqual(entry.reasons, [kind])
    assert.equal(entry.action, undefined)
    assert.ok(selectionError({ ...claim, ...row }, 1, []))
  }
})

test('原批次已批准但付款失败，同时缺出纳时只算一笔，核对原批次而不直接重新组批', () => {
  const failed = attempt(2, 'failed')
  const cases = queue({}, [failed, attempt(1, 'reversed')], [])
  assert.equal(cases.length, 1)
  const [entry] = cases
  assert.equal(entry.attempt.batch.id, 2)
  assert.equal(entry.action, undefined)
  assert.match(entry.next, /未扣款.*出纳/)
  assert.match(entry.owner, /管理员/)
  assert.deepEqual(caseCounts(cases).filter(g => g.count).map(g => [g.key, g.count]), [['cashier', 1], ['failed', 1]])
  assert.equal(queue({}, [failed])[0].action, 'waiting')
  assert.equal(queue({}, [], [claim.submitterId])[0].action, undefined)
  assert.equal(queue({ submitterId: 1 })[0].action, undefined)
  assert.equal(queue({ dispatchReason: '原单未派单' })[0].action, 'waiting')
  assert.equal(queue({}).length, 0)
})

test('同一归档单多次付款只展示最新尝试，正常审批和入账的任务自动退出', () => {
  const earlier = attempt(1, 'failed')
  const current = attempt(3, 'paid', { canUpload: true })
  for (const batches of [[earlier, current], [current, earlier]]) {
    const [entry] = queue({ status: 'paid' }, batches)
    assert.deepEqual(entry.reasons, ['receipt'])
    assert.equal(entry.attempt.item.id, 3)
    assert.equal(entry.action, 'receipt')
  }
  for (const status of ['pending', 'posted'])
    assert.deepEqual(queue({ status }, [earlier, attempt(4, status)]), [])
})

test('待登记、回单、入账、冲正快捷入口遵循个人动作权限和当前批次状态', () => {
  for (const [status, kind, action, flag, receiptName] of [
    ['ready', 'bank', 'register', 'canPay', ''],
    ['paid', 'receipt', 'receipt', 'canUpload', ''],
    ['paid', 'post', 'post', 'canPost', '回单.pdf'],
    ['reversing', 'reversing', 'review', 'canReview', '回单.pdf'],
  ]) {
    for (const allowed of [false, true]) {
      const batch = attempt(3, status, { [flag]: allowed, receiptName })
      const [entry] = queue({ status }, [batch])
      assert.deepEqual(entry.reasons, [kind])
      assert.equal(entry.action, allowed ? action : undefined)
      assert.equal(queue({ status }, [{ ...batch, state: 'pending' }])[0].action, undefined)
    }
  }
})

test('未知银行结果或空白失败原因不能生成付款请求，即使已输入金额和流水', () => {
  const item = { canPay: true, amountCents: 19210, version: 7 }
  const form = { ...paymentForm(), reason: '待核对', bankRef: 'TEST', bankAmount: '192.10' }
  for (const success of [null, undefined, '', 'false']) assert.equal(operationBody('register', item, { ...form, success }), undefined)
  assert.equal(operationBody('register', item, { ...form, success: false, reason: '   ' }), undefined)
  assert.deepEqual(operationBody('register', item, { ...form, success: false, reason: ' 已核实未扣款 ' }),
    { version: 7, success: false, reason: '已核实未扣款' })
})
