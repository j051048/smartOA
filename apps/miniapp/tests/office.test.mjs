import assert from 'node:assert/strict'
import { clearanceMode, clearanceNotice } from '../src/office.ts'

test('财务二审与迟到待办依赖实际授权，排除本人、兼岗初审、试点与其他轮次', () => {
  const user = { id: 3, roles: ['teacher', 'finance', 'department_head'] }
  const bill = { stage: 2, state: 'in_review', canDecide: true, submitterId: 1, revision: 2, records: [] }
  const report = { formal: true, canReview: true, late: false, outstanding: 3 }
  assert.equal(clearanceMode(bill,user),'review')
  assert.equal(clearanceMode(bill,{ ...user, id: 1 }), undefined)
  assert.equal(clearanceMode(bill,{ ...user, roles: ['teacher'] }), undefined)
  assert.equal(clearanceMode({ ...bill, stage: 1 }, user), undefined)
  assert.deepEqual(clearanceNotice('review',report),{ late: false, count: 3 })
  for (const change of [{ formal: false }, { canReview: false }, { outstanding: 0 }])
    assert.equal(clearanceNotice('review',{ ...report, ...change }),undefined)
  const past = { ...bill, state: 'archived', canDecide: false, stage: 4, records: [{ stage: 2, decision: 'approved', revision: 2 }] }
  assert.equal(clearanceMode(past,user),'followup')
  assert.equal(clearanceMode({ ...past, revision: 3 },user),undefined)
  assert.equal(clearanceNotice('followup', report),undefined)
  assert.deepEqual(clearanceNotice('followup',{ ...report, late: true }),{ late: true, count: 3 })
})
import test from 'node:test'
import { availableScopes, localTime, matchMaterials, materialIssue, materialProgress, requestId, statusText, validateApplication, validatePassword } from '../src/office.ts'

test('单一材料自动分类，多类等待选择，旧版材料保持原件且需重选', () => {
  const invoice = { code: 'invoice', label: '发票', min: 2, max: 3 }
  const contract = { code: 'contract', label: '合同', min: 0, max: 1 }
  const file = { id: 1, name: 'a.pdf', size: 100 }
  const [typed] = matchMaterials([file], [invoice])
  assert.deepEqual(typed, { ...file, code: 'invoice', label: '发票' })
  assert.deepEqual(matchMaterials([file], [invoice, contract]), [file])
  assert.equal(matchMaterials([typed], [{ ...invoice, label: '电子发票' }])[0].label, '电子发票')
  assert.deepEqual(matchMaterials([typed], [contract]), [typed])
  assert.match(materialIssue([typed], [contract]), /选择/)
  assert.match(materialIssue([file], [invoice]), /选择/)
})

test('分别核验必交、选交、少交和超额材料，保留附件顺序', () => {
  const rules = [{ code: 'invoice', label: '发票', min: 2, max: 3 }, { code: 'contract', label: '合同', min: 0, max: 1 }]
  const files = [{ id: 4, code: 'contract' }, { id: 2, code: 'invoice' }]
  assert.equal(materialIssue(files, rules), '发票 缺 1 份')
  const progress = materialProgress(files, rules)
  assert.equal(progress[0].quantity, '必交 2–3 份')
  assert.equal(progress[1].quantity, '选交，最多 1 份')
  files.push({ id: 3, code: 'invoice' })
  assert.equal(materialIssue(files, rules), '')
  assert.equal(materialIssue(files.slice(1), rules), '')
  files.push({ id: 1, code: 'contract' })
  assert.equal(materialIssue(files, rules), '合同 超出 1 份')
  assert.deepEqual(matchMaterials(files, rules).map(f => f.id), [4, 2, 3, 1])
})

test('不同身份只显示适用的报账入口', () => {
  const tabs = (...roles) => availableScopes({ roles }).map(tab => tab.scope)
  assert.deepEqual(tabs('teacher'), ['mine', 'archive'])
  for (const role of ['department_head', 'finance', 'supervising_leader', 'school_leader']) {
    assert.deepEqual(tabs(role), ['pending', 'processed', 'archive'])
  }
  assert.deepEqual(tabs('teacher', 'finance'), ['mine', 'pending', 'processed', 'archive'])
  assert.deepEqual(tabs('administrator'), [])
  assert.deepEqual(tabs('super_admin'), [])
})

test('区分待补件、已退回历史版本、终审及归档', () => {
  assert.equal(statusText({ state: 'rejected', canResubmit: true }), '待补件')
  assert.equal(statusText({ state: 'rejected', canResubmit: false }), '已退回')
  assert.equal(statusText({ state: 'in_review', stage: 4 }), '待校领导审批')
  assert.equal(statusText({ state: 'archived' }), '已归档')
  assert.equal(localTime('2026-01-01T00:00:00Z'), localTime('2026-01-01T08:00:00+08:00'))
  assert.equal(localTime(null), '')
})

test('提交前校验金额、事由、说明和凭证数', () => {
  const input = { title: '测试', amountCents: 1, description: '示例' }
  for (const n of [1, 8]) assert.equal(validateApplication(input, n), '')
  for (const n of [0, 9]) assert.ok(validateApplication(input, n))
  for (const values of [{ title: '  ' }, { title: '文'.repeat(101) }, { description: '字'.repeat(1001) },
    { amountCents: 0 }, { amountCents: 0.1 }, { amountCents: 1e11 }]) {
    assert.ok(validateApplication({ ...input, ...values }, 1))
  }
})

test('请求号符合服务端约定，新单分配不同标识', () => {
  const ids = Array.from({ length: 100 }, () => requestId())
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{12,64}$/)
  assert.equal(new Set(ids).size, ids.length)
})

test('密码同时校验字符数与 UTF-8 字节数', () => {
  assert.ok(validatePassword('汉'.repeat(24)))
  assert.ok(!validatePassword('汉'.repeat(25)))
  assert.ok(!validatePassword('a'.repeat(9)))
  assert.ok(!validatePassword('a'.repeat(65)))
})
