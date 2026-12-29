import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { contractPage, setToken } from '../src/api.ts'
import {
  boxStyle, codes, newDraft, reviewBody, useContractReview, usePageImage,
} from '../src/contract-review.ts'

const claim = { id: 7, revision: 2, attachments: [{ id: 18, code: 'contract' }, { id: 19, code: 'invoice' }] }
const source = { page: 2, line: 4, confidence: .72, box: [.25, .5, .75, .625], text: '原文' }
const findings = codes.map((code, i) => ({
  code, title: code, reason: '理由', suggestion: '建议', level: i ? 'manual' : 'high',
  evidence: i ? [] : [source, { ...source, page: 1 }],
}))
const doc = { id: 18, taskId: 9, attempt: 1, pages: 2, state: 'ready', review: null,
  analysis: { amountCents: 100, notices: ['请人工核对'], findings, schoolRole: 'unknown' } }
const report = { status: 'ready', canReview: true, complete: false, scope: 'full', documents: [doc] }
const pending = { ...doc, attempt: 0, state: 'running', analysis: null, pages: 0 }
const running = { ...report, status: 'running', documents: [pending] }
const failed = { ...report, status: 'failed', documents: [{ ...pending, attempt: 1, state: 'failed' }] }
const readyDraft = () => ({ summary: ' 核对完毕 ', manual: false,
  decisions: codes.map(code => ({ code, decision: 'confirmed', note: '' })) })

function setup(t, fetch, finance = true, assigned = true) {
  const scope = effectScope()
  const api = t.mock.method(globalThis, 'fetch', fetch)
  setToken('test')
  t.after(() => { scope.stop(); setToken() })
  return { scope, api, ...scope.run(() => useContractReview(claim, finance, assigned)) }
}

test('逐项明确选择，纠正或排除必须说明，六项无遗漏、无重复；识别失败和运行中允许按原件处置', () => {
  assert.equal(reviewBody(doc, { ...newDraft(), summary: '结论' }), null)
  for (const decision of ['dismissed', 'corrected']) {
    const draft = readyDraft()
    draft.decisions[0].decision = decision
    assert.equal(reviewBody(doc, draft), null)
    draft.decisions[0].note = '原件第二页'
    assert.deepEqual(reviewBody(doc, draft), { ...draft, summary: '核对完毕', taskId: 9, attempt: 1 })
    draft.decisions[0].note = '字'.repeat(301)
    assert.equal(reviewBody(doc, draft), null)
  }
  const bad = readyDraft()
  bad.decisions[0].code = bad.decisions[1].code
  assert.equal(reviewBody(doc, bad), null)
  assert.equal(reviewBody(doc, { ...readyDraft(), summary: ' ' }), null)
  assert.equal(reviewBody(doc, { ...readyDraft(), summary: '字'.repeat(501) }), null)
  assert.equal(reviewBody({ ...doc, review: {} }, readyDraft()), null)
  const manual = { ...readyDraft(), manual: true }
  assert.equal(reviewBody(doc, manual), null)
  assert.equal(reviewBody(pending, readyDraft()), null)
  assert.equal(reviewBody({ ...pending, state: 'not_run' }, manual), null)
  for (const file of [pending, failed.documents[0]]) {
    assert.deepEqual(reviewBody(file, manual), { taskId: 9, attempt: file.attempt, manual: true, decisions: [], summary: '核对完毕' })
  }
})

test('按当前附件、任务及尝试次数提交，禁止跨单、重复提交；只接收已完成服务端记录', async t => {
  const draft = readyDraft()
  const review = { ...draft, reviewer: '财务', reviewedAt: '2026-12-28T08:00:00Z' }
  const completed = { ...report, complete: true, documents: [{ ...doc, review }] }
  const r = setup(t, async (_, init) => Response.json(init.method === 'GET' ? report : completed))
  await r.load()
  await r.load(false, { doc: { ...doc, id: 90 }, draft })
  assert.equal(r.api.mock.callCount(), 1)
  const target = { doc: r.report.value.documents[0], draft }
  await Promise.all([r.load(false, target), r.load(false, target)])
  await r.load(false, target)
  assert.equal(r.api.mock.callCount(), 2)
  const [path, init] = r.api.mock.calls[1].arguments
  assert.equal(path, '/api/v1/claims/7/contracts/18/review')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.get('Authorization'), 'Bearer test')
  assert.deepEqual(JSON.parse(init.body), reviewBody(doc, draft))
  assert.deepEqual(r.report.value, completed)
})

test('预览和摘要不能处置，校领导及无二审任务的财务只能回看', async t => {
  const r = setup(t, async () => Response.json(report), false, false)
  await r.load()
  assert.equal(r.editable.value, false)
  assert.equal(r.canRun.value, false)
  r.api.mock.restore()
  let scope
  const second = setup(t, async () => Response.json({ ...report, scope, canReview: scope !== 'full' }))
  for (scope of ['preview', 'summary', 'full']) {
    await second.load()
    assert.equal(second.editable.value, false)
    await second.load(false, { doc: second.report.value.documents[0], draft: readyDraft() })
  }
  assert.equal(second.api.mock.callCount(), 3)
})

test('拒绝错附件、遗漏风险、无效坐标、页码和虚假完成状态', async t => {
  let current
  const r = setup(t, async () => Response.json(current))
  for (const mutate of [
    d => { d.documents[0].id = 19 },
    d => { d.documents = [] },
    d => { d.documents[0].analysis.findings.pop() },
    d => { d.documents[0].analysis.findings[0].evidence[0].box = [.5, 0, .3, 1] },
    d => { d.documents[0].analysis.findings[0].evidence[0].page = 3 },
    d => { d.documents[0].analysis.findings[0].evidence[0].confidence = 1.1 },
    d => { d.complete = true },
  ]) {
    current = structuredClone(report)
    mutate(current)
    await r.load()
    assert.equal(r.report.value, undefined)
    assert.match(r.failure.value, /不符/)
  }
})

test('识别失败可重试，运行期间只读轮询，切单停止接收迟到结果', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let resolve
  const queue = [failed, running]
  const r = setup(t, async () => queue.length ? Response.json(queue.shift()) : new Promise(done => { resolve = done }))
  await r.load()
  assert.equal(r.canRun.value, true)
  await r.load(true)
  await r.load(true)
  t.mock.timers.tick(3000)
  const calls = r.api.mock.calls.map(c => c.arguments[1])
  assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'GET'])
  assert.equal(calls[1].body, '{}')
  r.scope.stop()
  assert.equal(calls[2].signal.aborted, true)
  resolve(Response.json(report))
  await new Promise(done => setImmediate(done))
  assert.equal(r.report.value.status, 'running')
})

test('图片仅走当前单据的鉴权路径，快速翻页丢弃旧响应，关闭释放临时 URL', async t => {
  const image = () => new Response('mock', { headers: { 'content-type': 'image/jpeg' } })
  let resolve
  const r = setup(t, async path => path.endsWith('/1') ? new Promise(done => { resolve = done }) : image())
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  const viewer = r.scope.run(() => usePageImage(7, 18))
  const first = viewer.show(1)
  await viewer.show(2)
  assert.equal(r.api.mock.calls[0].arguments[1].signal.aborted, true)
  const [path, init] = r.api.mock.calls[1].arguments
  assert.equal(path, '/api/v1/claims/7/contracts/18/pages/2')
  assert.equal(init.headers.get('Authorization'), 'Bearer test')
  assert.equal(init.cache, 'no-store')
  const current = viewer.url.value
  assert.match(current, /^blob:/)
  resolve(image())
  await first
  assert.equal(viewer.url.value, current)
  r.scope.stop()
  assert.equal(revoke.mock.calls[0].arguments[0], current)
  assert.equal(viewer.url.value, '')
  assert.deepEqual(boxStyle(source.box), { left: '25%', top: '50%', width: '50%', height: '12.5%' })
})

test('无效页码、非 JPEG、未登录均无法生成页图', async t => {
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const signal = new AbortController().signal
  setToken('test')
  await assert.rejects(contractPage(7, 18, 0, signal))
  await assert.rejects(contractPage(7, 18, 1, signal))
  setToken()
  await assert.rejects(contractPage(7, 18, 1, signal))
  assert.equal(api.mock.callCount(), 1)
})
