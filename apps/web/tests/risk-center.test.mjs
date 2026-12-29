import test from 'node:test'
import assert from 'node:assert/strict'
import {
  centerPath, codes, currentReviewError, editPolicy, feedbackBody, initial, policyPayload,
  reviewFailureNotice, validateCenter, validateDetail,
} from '../src/risk-center.ts'

const row = { key: 'T-123', revisionId: 11, revision: 2, claimNo: 'BX-TEST', unitName: '测试部门',
  kind: 'contract', level: 'medium', status: 'open', code: 'warranty', label: '质保期限',
  message: '未找到完整质保信息。', policyVersion: 4, createdAt: '2026-01-01T00:00:00Z' }
const report = { total: 1, page: 1, size: 15, claims: 1, levels: { high: 0, medium: 1, low: 0, manual: 0 },
  kinds: { finance: 0, contract: 1 }, statuses: { open: 1, reviewed: 0, corrected: 0 }, rows: [row], top: [] }
const record = { record: row, history: [], reviewNote: null }
const policy = { version: 4, thresholdCents: 100000, paymentDays: 7, warrantyMonths: 12,
  checks: codes.map(code => ({ code, enabled: true, keywords: [], level: 'medium' })) }

test('risk center preserves exact dates, escapes keywords, strips all filters for aggregate access', () => {
  const f = { ...initial, q: ' 合同&level=high ', from: '2026-02-01', to: '2026-02-01', status: 'reviewed' }
  const params = new URLSearchParams(centerPath(f, 3, false).split('?')[1])
  assert.equal(params.get('q'), '合同&level=high')
  assert.equal(params.has('level'), false)
  assert.equal(params.get('status'), 'reviewed')
  assert.equal(params.get('page'), '3')
  assert.equal(params.get('from'), params.get('to'))
  assert.equal(centerPath(f, 3, true), 'risk/center')
  assert.throws(() => centerPath({ ...f, to: '2026-01-31' }, 1, false))
  assert.throws(() => centerPath(f, 0, false))
})

test('anonymous totals reject detail rows, invalid counters and unsafe record keys', () => {
  assert.equal(validateCenter(report, false), report)
  assert.throws(() => validateCenter(report, true))
  assert.equal(validateCenter({ ...report, rows: [] }, true).total, 1)
  assert.throws(() => validateCenter({ ...report, total: 3 }, false))
  assert.throws(() => validateCenter({ ...report, rows: [{ ...row, key: '../another' }] }, false))
})

test('a response must match the selected key, claim version and check', () => {
  assert.equal(validateDetail(record, row), record)
  for (const change of [{ key: 'T-2' }, { revision: 1 }, { revisionId: 7 }, { code: 'other' }])
    assert.throws(() => validateDetail(record, { ...row, ...change }))
})

test('written feedback always includes the latest base id and a reason, with historical safeguards', () => {
  assert.deepEqual(feedbackBody(record, 'correct', ' 确认12个月 '), { action: 'correct', note: '确认12个月', baseId: 0 })
  for (const action of ['withdraw', '', 'approve']) assert.equal(feedbackBody(record, action, '核对'), null)
  for (const note of [' ', 'a'.repeat(501)]) assert.equal(feedbackBody(record, 'dismiss', note), null)
  const original = { ...record, record: { ...row, historical: true }, history: [{ id: 3, action: 'correct', note: '核对' }] }
  assert.equal(feedbackBody(original, 'confirm', '确认'), null)
  assert.equal(feedbackBody(original, 'withdraw', '撤销').baseId, 3)
  const withdrawn = { ...original, history: [{ id: 4, action: 'withdraw', note: '撤回' }, ...original.history] }
  assert.equal(feedbackBody(withdrawn, 'withdraw', '撤销'), null)
  assert.equal(feedbackBody({ ...withdrawn, record: row }, 'dismiss', '排除').baseId, 4)
  assert.throws(() => validateDetail({ ...withdrawn, history: withdrawn.history.toReversed() }, row))
})

test('review write failures are scoped to the exact record and feedback revision', () => {
  const target = { revisionId: 4, key: 'A', baseId: 0 }
  const notice = reviewFailureNotice('请刷新', target)
  assert.equal(currentReviewError(notice, target), '请刷新')
  for (const changed of [{ key: 'B' }, { baseId: 5 }, { revisionId: 8 }])
    assert.equal(currentReviewError(notice, { ...target, ...changed }), '')
})

test('online policy edits use integer cents, fixed check order and immutable history', () => {
  const draft = editPolicy({ ...policy, checks: policy.checks.toReversed() })
  assert.equal(draft.checks[0].code, codes[0])
  assert.equal(draft.threshold, '1000.00')
  draft.threshold = '199.01'
  draft.reason = ' 测试 '
  draft.checks[4].words = ' 六个月\n保修，维护 '
  draft.checks[3].enabled = false
  const body = policyPayload(draft, policy)
  assert.equal(body.thresholdCents, 19901)
  assert.equal(body.baseVersion, 4)
  assert.equal(body.reason, '测试')
  assert.deepEqual(body.checks[4].keywords, ['六个月', '保修，维护'])
  assert.equal(policy.checks[3].enabled, true)
  assert.deepEqual(policy.checks[4].keywords, [])
  assert.throws(() => policyPayload({ ...editPolicy(policy), reason: '相同' }, policy), /相同/)
  assert.equal(policyPayload({ ...editPolicy(policy), reason: '恢复' }, { ...policy, version: 7, paymentDays: 9 }).baseVersion, 7)
})

test('切换预警口径可独立发布，旧版本缺省单价，恢复时保留历史口径', () => {
  const rowPolicy={...policy,thresholdBasis:'line_amount'}
  assert.equal(editPolicy(policy).thresholdBasis,'unit_price')
  assert.equal(policyPayload({...editPolicy(rowPolicy),reason:'按行'}, policy).thresholdBasis,'line_amount')
  assert.equal(policyPayload({...editPolicy(policy),reason:'恢复'}, rowPolicy).thresholdBasis,'unit_price')
  assert.throws(()=>policyPayload({...editPolicy(policy),thresholdBasis:'total',reason:'无效'},policy))
})

test('rejects invalid thresholds, duplicate normalized keywords and disabling every check', () => {
  const draft = { ...editPolicy(policy), days: '90', months: '120', threshold: '0.01', reason: '调整' }
  assert.equal(policyPayload(draft, policy).thresholdCents, 1)
  for (const value of [{days:'91'}, {months:'121'}, {days:'-1'}, {months:'10.1'}, {reason:' '},
    {threshold:'0'}, {threshold:'1.001'}, {threshold:'2e2'}]) assert.throws(() => policyPayload({ ...draft, ...value }, policy))
  for (const words of ['保修\n保 修', 'ＡＢ\nAB', '保', '保\t修', '修'.repeat(33),
    Array.from({length:21}, (_,i) => '条款' + i).join('\n')]) {
    draft.checks[0].words = words
    assert.throws(() => policyPayload(draft, policy), /补充词/)
  }
  draft.checks.forEach(check => { check.enabled = false; check.words = '' })
  assert.throws(() => policyPayload(draft, policy), /启用/)
})
