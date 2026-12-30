import test from 'node:test'
import assert from 'node:assert/strict'
import { coCandidates, recipients, ruleConflict, ruleRange } from '../src/approval-center.ts'

test('金额以分为单位，允许无上限，拒绝无可报金额、倒置区间及超出精度的输入', () => {
  assert.deepEqual(ruleRange('0', ''), { minCents: 0, maxCents: null })
  assert.deepEqual(ruleRange('0.29', '0.30'), { minCents: 29, maxCents: 30 })
  assert.deepEqual(ruleRange('999999999.99', '1000000000'), { minCents: 99999999999, maxCents: 100000000000 })
  for (const pair of [['', '10'], ['-1', ''], ['0', '0.01'], ['0', '0.022'], ['0', '1000000000.01'],
    ['10', '10'], ['11', '10'], ['1e4', ''], ['1', '2.3.4']]) assert.equal(ruleRange(...pair), undefined)
})

const existing = { id: 8, unitId: 2, category: 'repair', minCents: 100, maxCents: 200, enabled: true }
const other = { ...existing, id: 0, minCents: 120, maxCents: null }
test('同部门同类别金额范围左闭右开，保存前排除自身版本、未启用规则及其他类别', () => {
  assert.equal(ruleConflict(other, [existing]), existing)
  assert.equal(ruleConflict(existing, [other]), other)
  for (const change of [{ minCents: 200 }, { minCents: 0, maxCents: 100 }, { unitId: 9 },
    { enabled: false }, { id: 8 }, { category: '*' }, { category: 'service' }]) {
    const next = { ...other, ...change }
    assert.equal(ruleConflict(next, [existing]), undefined)
    assert.equal(ruleConflict(existing, [next]), undefined)
  }
})

const people = Array.from({ length: 8 }, (_, i) => ({
  id: i + 1, unitId: i === 6 ? 8 : 2, enabled: i !== 7, roles: ['department_head', 'finance'],
}))
test('会签只显示本岗合格人选，排除其他会签人和启用岗主审人', () => {
  const route = { unitId: 2, approvers: [1, 2, 3, 4] }
  const rule = { stages: [1, 2, 4], coSigners: [{ stage: 2, userId: 5 }] }
  assert.deepEqual(coCandidates(people, route, rule, 1).map(u => u.id), [3, 6])
  assert.deepEqual(coCandidates(people, route, rule, 2).map(u => u.id), [3, 6, 7])
})

test('在途交接排除同级会签和加签的名义人与代理人，可交接给本人的现任代理人', () => {
  const main = { module: 'claim', kind: 'primary', objectId: 23, unitId: 2, stage: 2, ownerId: 1, userId: 2, effectiveId: 3 }
  const co = { ...main, kind: 'co', userId: 4, effectiveId: 5 }
  const added = { ...main, kind: 'added', userId: 6, effectiveId: 7 }
  const tasks = [main, co, added]
  for (const slot of tasks) assert.deepEqual(recipients(people, tasks, [{ ...slot }]).map(u => u.id), [slot.effectiveId])
})
