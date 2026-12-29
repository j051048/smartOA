import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref } from 'vue'
import { documentPage, setToken } from '../src/api.ts'
import { codes } from '../src/contract-review.ts'
import { correction, previewInput, previewLayout, usePreviews, validatePreview, warningLocation } from '../src/material-previews.ts'

const file = { id: 27, code: 'invoice' }
const input = previewInput([file], 100000)
const line = { name: '投影幕', quantity: '1', unitPrice: '1000', amountCents: 100000, unitPriceCents: 100000,
  page: 2, line: 4, confidence: .93, box: [.2, .3, .8, .4], evidence: '投影幕 1 件 1000' }
const voucher = { ...file, state: 'ready', totalCents: 100000, kind: 'invoice', pages: 2, evidence: [], lines: [line] }
const item = { ...file, voucher, taskId: 901, version: 2, state: 'ready', pages: 2, history: [], contract: null }
const issue = { code: 'unit_price_at_or_above_limit', level: 'warning', attachmentId: 27, page: 2,
  message: '第 1 项「投影幕」单价 1000 元，达到或超过 1000 元。' }
const result = { thresholdCents: 100000, invoiceTotalCents: 100000, receiptTotalCents: null, issues: [issue], items: [item] }
const running = { ...result, issues: [], items: [{ ...item, voucher: null, state: 'running' }] }
const next = () => new Promise(resolve => setImmediate(resolve))

function withPreviews(t, fetch) {
  const scope = effectScope()
  const api = t.mock.method(globalThis, 'fetch', fetch)
  const query = ref(input)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  setToken('test')
  t.after(() => { scope.stop(); setToken() })
  return { scope, query, api, ...scope.run(() => usePreviews(() => query.value)) }
}

test('上传和续填自动启动，失败不空转，手动重试标记只发一次', async t => {
  const failed = { ...running, items: [{ ...running.items[0], state: 'failed' }] }
  const queue = [failed, running, result]
  const view = withPreviews(t, async () => Response.json(queue.shift()))
  t.mock.timers.tick(250)
  await next()
  t.mock.timers.tick(3000)
  assert.equal(view.api.mock.callCount(), 1)
  await view.refresh(901)
  assert.equal(view.running.value, true)
  t.mock.timers.tick(2000)
  await next()
  t.mock.timers.tick(3000)
  assert.deepEqual(view.report.value, result)
  assert.deepEqual(view.api.mock.calls.map(({ arguments: [path, init] }) => {
    assert.equal(path, '/api/v1/material-previews')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.get('Authorization'), 'Bearer test')
    return JSON.parse(init.body)
  }), [input, { ...input, retryId: 901 }, input])
})

test('修改金额立即失效，替换和分类切换忽略迟到的预审响应，卸载停止请求', async t => {
  let finish
  const view = withPreviews(t, () => new Promise(resolve => { finish = resolve }))
  const first = view.refresh()
  finish(Response.json(result))
  await first
  assert.deepEqual(view.report.value, result)
  view.query.value = previewInput([file], null)
  assert.equal(view.report.value, undefined)
  const waiting = view.refresh()
  view.query.value = previewInput([{ id: 31, code: '' }], null)
  view.query.value.materialCodes[0] = 'receipt'
  assert.equal(view.api.mock.calls[1].arguments[1].signal.aborted, true)
  finish(Response.json(running))
  await waiting
  assert.equal(view.report.value, undefined)
  t.mock.timers.tick(250)
  assert.deepEqual(JSON.parse(view.api.mock.calls[2].arguments[1].body),
    { attachmentIds: [31], materialCodes: ['receipt'], amountCents: 0 })
  view.scope.stop()
  assert.equal(view.api.mock.calls[2].arguments[1].signal.aborted, true)
  t.mock.timers.tick(2500)
  assert.equal(view.api.mock.callCount(), 3)
})

test('只接受当前材料及分类对应的原文标注和历史', () => {
  assert.equal(validatePreview(result, input), result)
  for (const change of [
    { id: 2 }, { code: 'contract' }, { voucher: { ...voucher, id: 9 } },
    { voucher: { ...voucher, lines: [{ ...line, page: 3 }] } },
    { history: [{ attachmentId: 14, changes: [] }] }, { taskId: 0 }, { pages: 1 },
  ]) assert.throws(() => validatePreview({ ...result, items: [{ ...item, ...change }] }, input))
  assert.throws(() => validatePreview({ ...result, issues: [{ ...issue, attachmentId: 4 }] }, input))
  assert.equal(warningLocation(item, result), 'line-0')
  assert.equal(warningLocation(item, { ...result, issues: [{ ...issue, page: 1 }] }), '')
})

test('修正沿用票据精度与版本，签收单不允许发票字段，依据必填', () => {
  const model = previewLayout(item, result, 100000)
  assert.deepEqual(correction(item, model, { totalCents: '919.03', 'line-0-unitPrice': '919.03000001' }, ' 第2页 '), {
    version: 2, reason: '第2页', changes: [
      { field: 'totalCents', lineIndex: null, value: '91903' },
      { field: 'unitPrice', lineIndex: 0, value: '919.03000001' },
    ],
  })
  assert.throws(() => correction(item, model, { totalCents: '1.123' }, '总额'))
  assert.throws(() => correction(item, model, { totalCents: '1' }, ' '))
  assert.throws(() => correction(running.items[0], model, {}, '补充'))
  const receipt = { ...item, voucher: { ...voucher, kind: 'receipt' } }
  const body = correction(receipt, previewLayout(receipt, result, 0), { seller: '禁止' }, '补充说明')
  assert.deepEqual(body.changes, [])
})

test('合同仅允许补充说明，风险定位沿用合同证据校验', () => {
  const contract = { amountCents: null, schoolRole: 'A', notices: [], findings: codes.map(code =>
    ({ code, title: '条款核对', level: 'manual', reason: '缺少说明', suggestion: '核对原件', evidence: [] })) }
  const sample = { ...item, contract, voucher: null, code: 'contract' }
  const report = { ...result, items: [sample] }
  const query = previewInput([sample], null)
  assert.equal(validatePreview(report, query), report)
  assert.equal(previewLayout(sample, report, 0), undefined)
  assert.deepEqual(correction(sample, undefined, { totalCents: '1' }, '附签字页'), { version: 2, reason: '附签字页', changes: [] })
  contract.findings[0].level = 'high'
  assert.throws(() => validatePreview(report, query))
})

test('预审页图走本人任务地址，校验会话和图像类型', async t => {
  const { signal } = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('jpg', { headers: { 'Content-Type': 'image/jpeg' } }))
  setToken('test')
  t.after(() => setToken())
  await documentPage(0, 27, 2, signal, { previewTask: 901 })
  assert.equal(fetch.mock.calls[0].arguments[0], '/api/v1/material-previews/901/pages/2')
  await assert.rejects(documentPage(0, 27, 2, signal, { previewTask: 0 }))
  fetch.mock.mockImplementation(async () => Response.json({}))
  await assert.rejects(documentPage(0, 27, 2, signal, { previewTask: 901 }))
})
