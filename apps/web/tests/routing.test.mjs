import test from 'node:test'
import assert from 'node:assert/strict'
import { checkUnit } from '../src/routing.ts'

function account(id, roles, unitId = 1, enabled = true) {
  return { id, roles, unitId, enabled }
}
const owner = account(1, ['teacher'])
const head = account(2, ['department_head'])
const finance = account(3, ['finance'], 2)
const leader = account(4, ['supervising_leader'])
const principal = account(5, ['school_leader'], 2)
const staff = [owner, head, finance, leader, principal]

test('审批配置检查限制一三审在本部门，二四审可跨部门', () => {
  assert.deepEqual(checkUnit(1, staff)[0].reviewers, [head, finance, leader, principal])
  const wrong = staff.map(u => u.id === leader.id ? {...u, unitId: 2} : u)
  assert.match(checkUnit(1, wrong)[0].issue, /第 3 级/)
  assert.deepEqual(checkUnit(2, staff), [])
})

test('同一部门按不同经办人分别排除自审和停用人员', () => {
  const headTeacher = account(2, ['teacher', 'department_head'])
  const disabled = account(6, ['teacher', 'department_head'], 1, false)
  const rows = checkUnit(1, [owner, headTeacher, disabled, finance, leader, principal])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].issue, '')
  assert.match(rows[1].issue, /第 1 级/)
})

test('遇到兼岗时回溯选人，无法满足四人时报告冲突', () => {
  const combined = account(9, ['department_head', 'finance'])
  const shared = [owner, combined, leader, principal]
  assert.match(checkUnit(1, shared)[0].issue, /四名不同审批人/)
  assert.deepEqual(checkUnit(1, [...shared, head])[0].reviewers, [head, combined, leader, principal])
})
