import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { setToken } from '../src/api.ts'
import { atLimit, useFinanceReview } from '../src/finance-review.ts'
import { mayReview } from '../src/office.ts'

const claim = { id: 3, amountCents: 200000, attachments: [{ id: 8 }] }
const doc = {
  id: 8, state: 'ready', kind: 'receipt', cached: true, pages: 1, totalCents: 200000,
  lines: [{ name: '设备', quantity: '2', unitPriceCents: 100000, amountCents: 200000,
    page: 1, confidence: .95, evidence: '设备 2 1000 2000' }],
  evidence: [{ field: '合计金额', value: '2000', page: 1, text: '合计 2000', confidence: .92 }],
}
const warning = { code: 'unit_price_at_or_above_limit', level: 'warning', attachmentId: 8, page: 1, message: '单价达到阈值' }
const result = {
  status: 'warning', requiresManualReview: true, thresholdCents: 100000,
  claimAmountCents: 200000, invoiceTotalCents: null, receiptTotalCents: 200000, documents: [doc], issues: [warning],
}
const running = { ...result, status: 'running', documents: [], issues: [], receiptTotalCents: null }

function setup(t, fetch) {
  const scope = effectScope()
  const api = t.mock.method(globalThis, 'fetch', fetch)
  setToken('test')
  t.after(() => { scope.stop(); setToken() })
  return { api, scope, ...scope.run(() => useFinanceReview(claim)) }
}

test('只有具备财务身份的业务人员可复核，单价达到服务端阈值即高亮', () => {
  for (const roles of [['finance'], ['teacher', 'finance']]) assert.equal(mayReview({ roles }), true)
  for (const roles of [['teacher'], ['school_leader'], ['administrator', 'finance'], ['super_admin']]) {
    assert.equal(mayReview({ roles }), false)
  }
  assert.equal(atLimit(12344, 12345), false)
  assert.equal(atLimit(12345, 12345), true)
  assert.equal(atLimit(12346, 12345), true)
  assert.equal(atLimit(null, 12345), false)
})

test('先查询，手动发起一次空对象 POST，识别中每 3 秒只读查询，完成后停止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const queue = [{ ...running, status: 'not_run' }, running, running, result]
  const review = setup(t, async () => Response.json(queue.shift()))
  await review.load()
  assert.equal(review.result.value.status, 'not_run')
  await Promise.all([review.load(true), review.load(true)])
  assert.equal(review.running.value, true)
  await review.load(true)
  t.mock.timers.tick(2999)
  assert.equal(review.api.mock.callCount(), 2)
  for (const delay of [1, 3000, 3000]) {
    t.mock.timers.tick(delay)
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(review.api.mock.calls.map(({ arguments: [path, init] }) => {
    assert.equal(path, '/api/v1/claims/3/review')
    assert.equal(init.headers.get('Authorization'), 'Bearer test')
    assert.equal(init.body, init.method === 'POST' ? '{}' : undefined)
    return init.method
  }), ['GET', 'POST', 'GET', 'GET'])
  assert.equal(review.busy.value, false)
  assert.deepEqual(review.result.value, result)
})

test('打开后台处理中的单据，关闭抽屉即取消轮询', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const review = setup(t, async () => Response.json(running))
  await review.load()
  review.scope.stop()
  t.mock.timers.tick(3500)
  assert.equal(review.api.mock.callCount(), 1)
})

test('切换版本终止旧请求，迟到的复核结果不能更新状态', async t => {
  let resolveRequest
  const review = setup(t, () => new Promise(resolve => { resolveRequest = resolve }))
  const pending = review.load(true)
  review.scope.stop()
  assert.equal(review.api.mock.calls[0].arguments[1].signal.aborted, true)
  resolveRequest(Response.json(result))
  await pending
  assert.equal(review.result.value, undefined)
  assert.equal(review.failure.value, '')
})

test('拒绝错单、错金额、无效来源和非人工决策，离线不沿用旧结果', async t => {
  const responses = [
    { ...result, requiresManualReview: false }, { ...result, claimAmountCents: 1 },
    { ...result, thresholdCents: 0 }, { ...result, documents: [{ ...doc, id: 9 }] },
    { ...result, issues: [{ ...warning, attachmentId: 9 }] },
    { ...result, documents: [{ ...doc, lines: [{ ...doc.lines[0], confidence: 1.1 }] }] },
    { ...result, documents: [{ ...doc, lines: [{ ...doc.lines[0], unitPriceCents: 1.5 }] }] },
  ]
  let next = result
  const review = setup(t, async () => {
    if (!next) throw new Error('offline')
    return Response.json(next)
  })
  await review.load()
  assert.equal(review.result.value.status, 'warning')
  next = null
  await review.load(true)
  assert.equal(review.result.value, undefined)
  assert.match(review.failure.value, /无法连接/)
  for (next of responses) {
    await review.load()
    assert.equal(review.result.value, undefined)
    assert.match(review.failure.value, /不符/)
  }
})
