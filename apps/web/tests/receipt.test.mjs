import test from 'node:test'
import assert from 'node:assert/strict'
import { previewReceipt } from '../src/reimbursement.ts'

const warning = { status: 'warning', requiresManualReview: true, thresholdCents: 100000, message: '请复核。' }

test('等于阈值时回显预警，只上传单价分值', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json(warning))
  assert.deepEqual(await previewReceipt(100000), warning)
  const [path, init] = send.mock.calls[0].arguments
  assert.equal(path, '/api/v1/risk/receipt-preview')
  assert.equal(init.method, 'POST')
  assert.deepEqual(JSON.parse(init.body), { unitPriceCents: 100000 })
})
test('行合计试算按当前生效口径发整数分，仅发送一列金额', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json(warning))
  assert.deepEqual(await previewReceipt(120000,'line_amount'),warning)
  assert.deepEqual(JSON.parse(send.mock.calls[0].arguments[1].body),{lineAmountCents:120000})
})

test('低于后端阈值时仍需人工确认，风控不可用时不回填默认阈值', async t => {
  const manual = { ...warning, status: 'manual_review', thresholdCents: 120000 }
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json(manual))
  assert.deepEqual(await previewReceipt(119999), manual)
  const unavailable = { ...warning, status: 'unavailable', thresholdCents: null }
  send.mock.mockImplementation(async () => Response.json(unavailable))
  assert.deepEqual(await previewReceipt(100000), unavailable)
})

test('单价须为正整数分且不得超过上限', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json(warning))
  for (const cents of [0, -1, 0.9, 100000000000, NaN, '1']) {
    await assert.rejects(previewReceipt(cents), { disconnected: false })
  }
  assert.equal(send.mock.callCount(), 0)
  assert.deepEqual(await previewReceipt(99999999999), warning)
})

test('拒绝错误分档、缺失阈值和自动通过的响应', async t => {
  const send = t.mock.method(globalThis, 'fetch')
  for (const bad of [{ status: 'manual_review' }, { thresholdCents: null }, { requiresManualReview: false }, { status: 'ok' }]) {
    send.mock.mockImplementation(async () => Response.json({ ...warning, ...bad }))
    await assert.rejects(previewReceipt(100000), { disconnected: false })
  }
  send.mock.mockImplementation(async () => { throw new TypeError('offline') })
  await assert.rejects(previewReceipt(100000), { disconnected: true })
})
