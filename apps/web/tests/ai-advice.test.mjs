import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adviceId, guideInput, readAdvice, validAdvice } from '../../shared/ai-advice.ts'

const input = { scene: 'contract', attachmentId: 8, claimId: 7, revision: 3 }
const pending = { scene: input.scene, source: 'rule', state: 'pending', message: '核对中', manualReview: true,
  items: [{ title: '预付款', detail: '前置付款', action: '核对付款条件', level: 'warning', page: 2 }] }
const ready = { ...pending, source: 'llm', state: 'ready' }

test('按类别统计已选材料，保留重复份数，排除待分类项和附件详情', () => {
  const files = [{ code: 'application_a' }, { code: 'invoice', name: '原件', id: 6 }, { code: 'invoice' }, {}, { code: '票号' }]
  assert.deepEqual(guideInput('travel', 2535, files), { scene: 'guide', category: 'travel', amountCents: 2535,
    materials: ['application_a', 'invoice', 'invoice'] })
  assert.deepEqual(guideInput('travel', 2535, []).materials, [])
  assert.notEqual(adviceId(input), adviceId({ ...input, attachmentId: 9 }))
})

test('四场景建议必须与本次请求匹配、显式要求人工复核且定位页码有效', () => {
  for (const scene of ['contract', 'guide', 'supplement', 'voucher']) {
    assert.ok(validAdvice({ ...ready, scene }, scene))
    assert.ok(validAdvice({ ...pending, scene, state: 'fallback' }, scene))
  }
  for (const extra of [{ scene: 'voucher' }, { manualReview: false }, { source: 'unknown' }, { state: 'pending' },
    { source: 'rule' }, { items: [] }, { items: [{ ...pending.items[0], page: 31 }] },
    { items: [null] }, { items: [{ ...pending.items[0], page: -1 }] }, { items: [{ ...pending.items[0], action: {} }] }])
    assert.equal(validAdvice({ ...ready, ...extra }, input.scene), false)
})

test('先展示规则结果，按同一请求轮询，模型完成后停止', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = [], views = []
  readAdvice(input, async body => calls.push(body) === 1 ? pending : ready, () => true, state => views.push(state))
  await Promise.resolve()
  assert.deepEqual(views.at(-1), { busy: true, result: pending })
  t.mock.timers.tick(3000)
  await Promise.resolve()
  assert.deepEqual(views.at(-1), { busy: false, result: ready })
  t.mock.timers.tick(125000)
  assert.deepEqual(calls, [input, input])
  assert.equal(views.length, 3)
})

test('窗口关闭或身份改变不会显示之前的迟到响应', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const closed of [true, false]) {
    const views = [], wait = Promise.withResolvers()
    let active = true, aborted = false
    const stop = readAdvice(input, (_body, cancel) => { cancel(() => { aborted = true }); return wait.promise },
      () => active, state => views.push(state))
    if (closed) stop()
    else active = false
    wait.resolve(ready)
    await Promise.resolve()
    t.mock.timers.tick(130000)
    assert.equal(aborted, closed)
    assert.deepEqual(views, [{ busy: true }])
  }
})

test('超时后仅保留规则提示，收到拒绝或版本冲突时清空旧结果', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const status of [0, 401, 403, 409]) {
    const views = []
    let count = 0
    readAdvice(input, async () => {
      if (++count === 1) return pending
      if (!status) return new Promise(() => {})
      throw { status }
    }, () => true, state => views.push(state))
    await Promise.resolve()
    t.mock.timers.tick(3000)
    await Promise.resolve()
    t.mock.timers.tick(125000)
    const last = views.at(-1)
    assert.equal(last.busy, false)
    assert.ok(last.error)
    assert.equal(last.result?.state, status ? undefined : 'fallback')
    assert.equal(last.result?.source, status ? undefined : 'rule')
  }
})
