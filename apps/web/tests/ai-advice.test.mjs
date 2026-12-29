import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adviceId, guideInput, openAdvice, readAdvice, validAdvice } from '../../shared/ai-advice.ts'

const input = { scene: 'contract', attachmentId: 8, claimId: 7, revision: 3 }
const pending = { scene: input.scene, source: 'rule', state: 'pending', message: '核对中', manualReview: true,
  items: [{ title: '预付款', detail: '前置付款', action: '核对付款条件', level: 'warning', page: 2 }] }
const ready = { ...pending, source: 'llm', state: 'ready' }
const model = { ...ready, adviceId: 36, rating: null, reason: null }

test('只有带有效编号的模型建议可以评价，兼容旧版只读结果', async () => {
  for (const report of [ready, { ...pending, state: 'fallback', adviceId: null, rating: null, reason: null }]) {
    const calls = [], states = []
    const card = openAdvice(input, async path => { calls.push(path); return report }, () => true, v => states.push(v))
    await Promise.resolve()
    assert.equal(states.at(-1).feedback, undefined)
    card.rate('accurate')
    await card.save()
    assert.deepEqual(calls, ['ai/advice'])
  }
  for (const bad of [{ adviceId: 0 }, { adviceId: 1.5 }, { adviceId: '1' }, { rating: 'bad' },
    { reason: 'logic' }, { rating: 'wrong', reason: '自由文本' }, { source: 'rule', state: 'fallback' }])
    assert.equal(validAdvice({ ...model, ...bad }, input.scene), false)
})

test('以原始请求评价、修改、取消选填原因，不重跑模型或重复提交', async () => {
  const calls = [], states = []
  const card = openAdvice(input, async (path, body) => {
    calls.push([path, body])
    if (path === 'ai/advice') return { ...model, rating: 'partial', reason: 'logic' }
    return { adviceId: body.adviceId, rating: body.rating, reason: body.reason }
  }, () => true, v => states.push(v))
  await Promise.resolve()
  assert.equal(states.at(-1).feedback.rating, 'partial')
  assert.equal(states.at(-1).feedback.reason, 'logic')
  await card.save()
  card.rate('wrong')
  card.reason('material')
  const first = card.save()
  card.rate('accurate')
  await Promise.all([first, card.save()])
  assert.equal(states.at(-1).result.rating, 'wrong')
  assert.equal(states.at(-1).feedback.changed, false)
  card.rate('accurate')
  card.reason('material')
  await card.save()
  assert.equal(states.at(-1).result.reason, null)
  assert.deepEqual(calls, [['ai/advice', input],
    ['ai/advice/feedback', { input, adviceId: 36, rating: 'wrong', reason: 'material' }],
    ['ai/advice/feedback', { input, adviceId: 36, rating: 'accurate', reason: null }]])
})

test('评价失败保留可重试选项，身份失效、拒绝访问或版本冲突时清空建议', async () => {
  for (const status of [0, 401, 403, 404, 409, 500]) {
    const states = []
    const card = openAdvice(input, async path => {
      if (path === 'ai/advice') return model
      if (!status) return { adviceId: 37, rating: 'wrong', reason: null }
      throw { status }
    }, () => true, v => states.push(v))
    await Promise.resolve()
    card.rate('wrong')
    await card.save()
    const last = states.at(-1)
    if (!status || status === 500) {
      assert.ok(last.feedback.error)
      assert.equal(last.feedback.saving, false)
      assert.equal(last.feedback.changed, true)
      assert.equal(last.result.rating, null)
    } else {
      assert.ok(last.error)
      assert.equal(last.result, undefined)
      assert.equal(last.feedback, undefined)
    }
  }
})

test('收起建议或切换账号后不回填迟到的评价响应', async () => {
  for (const close of [true, false]) {
    const states = [], wait = Promise.withResolvers()
    let active = true, aborted = false
    const card = openAdvice(input, (path, _body, cancel) => {
      if (path === 'ai/advice') return Promise.resolve(model)
      cancel(() => { aborted = true })
      return wait.promise
    }, () => active, v => states.push(v))
    await Promise.resolve()
    card.rate('accurate')
    const request = card.save()
    const count = states.length
    if (close) card.stop()
    else active = false
    wait.resolve({ adviceId: 36, rating: 'accurate', reason: null })
    await request
    assert.equal(aborted, close)
    assert.equal(states.length, count)
  }
})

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
