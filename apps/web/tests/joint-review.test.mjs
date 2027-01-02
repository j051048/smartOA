import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { setToken } from '../src/api.ts'
import { usePageImage } from '../src/contract-review.ts'
import { confirmation, countLabel, jointPendingMessage, marksFor, shown, useJointReview, validateJoint } from '../src/joint-review.ts'

const file = { id: 9, code: 'purchase_approval', name: '审批.pdf', label: '采购审批单' }
const claim = { id: 34, amountCents: 290000, ruleVersion: 7, policyName: '设备材料', attachments: [file] }
const e = { field: 'amountCents', text: '批准预算 2,800.00 元', page: 2, line: 8, box: [.12, .24, .6, .28], confidence: .95 }
const doc = { ...file, state: 'ready', kind: 'approval', amountCents: 280000, limit: true, date: '2026-12-10',
  buyer: '星河学校', seller: null, pages: 2, notices: [], corrected: [], evidence: [e], duplicateOf: null, contractReviewed: false }
const item = { code: file.code, label: file.label, min: 1, max: 2, submitted: 1, verified: 1 }
const finding = { code: 'joint_limit', group: 'amount', level: 'high', attachments: [9], message: '报账超过预算', field: 'amountCents' }
const report = { status: 'ready', claimAmountCents: 290000, ruleVersion: 7, policyName: '设备材料', editVersion: 1,
  token: '1'.repeat(64), confirmed: false, canConfirm: true, history: [], documents: [doc], requirements: [item], findings: [finding] }
const note = { note: '已核实', actor: '财务', token: report.token, id: 3, createdAt: '2026-12-15T01:00:00Z' }
const saved = { ...report, confirmed: true, canConfirm: false, history: [note] }
const next = { ...report, token: '2'.repeat(64), history: [note], editVersion: 2 }

function setup(t, fetch, source = claim) {
  const scope = effectScope()
  const api = t.mock.method(globalThis, 'fetch', fetch)
  const review = scope.run(() => useJointReview(source))
  t.after(() => { scope.stop(); setToken() })
  return { ...review, api, scope }
}

test('区分历史核验与从未核验。旧引擎的结果不算缺件，也不参与当次补正', () => {
  const initial = { ...report, status: 'not_run', canConfirm: false, findings: [],
    documents: [{ ...doc, state: 'not_run', pages: 0, evidence: [] }] }
  const different = { ...initial, differentEngineCount: 1 }
  assert.equal(validateJoint(different, claim), different)
  assert.match(jointPendingMessage(different, true), /1 份材料.*其他版本.*电子档案/)
  assert.match(jointPendingMessage(different, false), /重新核验/)
  assert.match(jointPendingMessage(initial, false), /开始核验/)
  assert.doesNotMatch(jointPendingMessage(initial, true), /其他版本/)
  assert.equal(countLabel({ ...item, verified: 0 }, different), '待核验')
  for (const count of [-1, 0, 2, '1']) assert.throws(() => validateJoint({ ...initial, differentEngineCount: count }, claim))
  assert.throws(() => validateJoint({ ...report, differentEngineCount: 1 }, claim))
})

test('归档联审缺少当前版本依据时仅可读取，重新核验必须明确确认当前结果', async t => {
  const requests = []
  const ui = setup(t, async (path, opts) => {
    requests.push(opts.method)
    return Response.json({ ...report, status: 'not_run', canConfirm: false })
  }, { ...claim, archiveNo: 'DA-TEST', state: 'archived' })
  await ui.load()
  await ui.load()
  await ui.load('run')
  await ui.load('run', next.token)
  assert.deepEqual(requests, ['GET', 'GET'])
  await ui.load('run', report.token)
  assert.deepEqual(requests, ['GET', 'GET', 'POST'])
  assert.deepEqual(JSON.parse(ui.api.mock.calls[2].arguments[1].body), { archiveToken: report.token })
})

test('联合审核限制在同一批材料和规则，拒绝重复附件、错页、错误确认和越权提示', () => {
  for (const value of [report, saved, next]) assert.equal(validateJoint(value, claim), value)
  for (const change of [
    { policyName: '旧版' }, { ruleVersion: 6 }, { claimAmountCents: 1 }, { documents: [] }, { documents: [doc, doc] },
    { documents: [{ ...doc, duplicateOf: 7 }] }, { documents: [{ ...doc, code: 'receipt' }] },
    { documents: [{ ...doc, evidence: [{ ...e, page: 3 }] }] }, { token: '0' }, { confirmed: true, canConfirm: false },
    { findings: [{ ...finding, attachments: [1] }] }, { requirements: [{ ...item, verified: 2 }] },
    { documents: [{ ...doc, evidence: [{ ...e, box: [.2, .5, .3, .4] }] }] },
  ]) assert.throws(() => validateJoint({ ...report, ...change }, claim))
})

test('未识别与实际缺件、可选未交分开，预算和原文按字段标记', () => {
  assert.equal(countLabel(item, report), '份数满足')
  const gap = { ...item, verified: 0 }
  assert.equal(countLabel(gap, report), '待核对')
  const missing = { ...report, findings: [{ ...finding, code: 'joint_missing' }] }
  assert.equal(countLabel(gap, missing), '需补齐有效材料')
  assert.equal(countLabel({ ...gap, submitted: 0 }, report), '少交 1 份')
  assert.equal(countLabel({ ...gap, submitted: 0, min: 0 }, report), '选交')
  assert.equal(countLabel(item, { status: 'running' }), '待核验')
  assert.equal(shown(doc, 'amountCents'), '上限 2,800.00')
  assert.equal(shown(doc, 'seller'), '—')
  assert.equal(marksFor(doc, report.findings)[0].finding.level, 'high')
  assert.equal(marksFor(doc, [{ ...finding, field: 'seller' }])[0].finding.level, 'low')
  assert.equal(marksFor(doc, [{ ...finding, attachments: [8] }])[0].finding.level, 'low')
})

test('联合审核意见与当前结果绑定，修正后旧草稿需重新核对，不能覆盖已完成意见', async t => {
  const queue = [report, next]
  const ui = setup(t, async () => Response.json(queue.shift()))
  await ui.load()
  ui.draft('  已核实  ')
  assert.deepEqual(ui.body.value, { token: report.token, note: '已核实' })
  await ui.load()
  assert.equal(ui.stale.value, true)
  ui.draft('旧结论不可沿用')
  assert.equal(ui.body.value, null)
  ui.draft('')
  ui.draft('已重新核对')
  assert.equal(ui.body.value.token, next.token)
  for (const v of [saved, { ...report, canConfirm: false }, { ...report, status: 'running' }])
    assert.equal(confirmation(v, report.token, '意见'), null)
  for (const content of [' ', '字'.repeat(501)]) assert.equal(confirmation(report, report.token, content), null)
})

test('仅发送 token 与意见，冲突保留草稿但不得自动重试，成功后仅接受本次记录', async t => {
  const requests = []
  const queue = [report, null, report, saved]
  const ui = setup(t, async (path, opts) => {
    requests.push([path, opts.method, opts.body && JSON.parse(opts.body)])
    const data = queue.shift()
    return data ? Response.json(data) : Response.json({ message: '数据已更新' }, { status: 409 })
  })
  await ui.load()
  ui.draft('已核实')
  await ui.load('confirm')
  assert.equal(ui.note.value, note.note)
  assert.equal(ui.result.value, undefined)
  assert.match(ui.failure.value, /重新读取/)
  await ui.load('confirm')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], ['/api/v1/claims/34/joint-review/confirm', 'POST', { token: report.token, note: note.note }])
  await ui.load()
  assert.equal(await ui.load('confirm'), true)
  assert.equal(ui.note.value, '')
  assert.equal(ui.result.value.confirmed, true)
})

test('识别时只读轮询，关单后中止并忽略旧响应', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let release
  const queue = [{ ...report, status: 'not_run', canConfirm: false }, { ...report, status: 'running', canConfirm: false }]
  const ui = setup(t, () => queue.length ? Response.json(queue.shift()) : new Promise(done => { release = done }))
  await ui.load()
  await ui.load('run')
  await ui.load('run')
  t.mock.timers.tick(3000)
  const opts = ui.api.mock.calls.map(c => c.arguments[1])
  assert.deepEqual(opts.map(v => v.method), ['GET', 'POST', 'GET'])
  assert.equal(opts[1].body, '{}')
  ui.scope.stop()
  assert.ok(opts[2].signal.aborted)
  release(Response.json(report))
  await new Promise(done => setImmediate(done))
  assert.equal(ui.result.value.status, 'running')
})

test('联合审核原件使用独立鉴权页图，关闭释放临时 URL', async t => {
  setToken('unit-test')
  const ui = setup(t, async (path, opts) => {
    assert.equal(path, '/api/v1/claims/34/joint-review/9/pages/2')
    assert.equal(opts.headers.get('Authorization'), 'Bearer unit-test')
    return new Response('test', { headers: { 'content-type': 'image/jpeg' } })
  })
  const viewer = ui.scope.run(() => usePageImage(34, 9, 'joint'))
  await viewer.show(2)
  assert.match(viewer.url.value, /^blob:/)
  ui.scope.stop()
  assert.equal(viewer.url.value, '')
})
