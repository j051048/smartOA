import test from 'node:test'
import assert from 'node:assert/strict'
import { editBudget, ledgerPath, newProject, newUnit, trial, unassigned, usageRate, validatePlan } from '../src/budgets.ts'
import { parseYuan, toCents } from '../src/reimbursement.ts'
import { mayReview } from '../src/office.ts'

const directory = [{ unitId: 1, unitName: '教务处' }, { unitId: 2, unitName: '后勤部' }]
const empty = {
  directory, year: 2026, currentYear: 2026, version: 0, warningPercent: 80, required: false,
  balance: { limitCents: 0, spentCents: 0, heldCents: 0, availableCents: 0, status: 'normal' },
  units: [], history: [], years: [],
}
const balance = { limitCents: 10000, spentCents: 2200, heldCents: 300, availableCents: 7500, status: 'normal' }
const active = { ...empty, version: 3, balance, required: true, years: [2026],
  units: [{ ...directory[0], balance, projects: [{ code: 'YY-02', name: '教研', balance }] }] }

function draft(data = active) {
  return { ...editBudget(data), reason: '  经费调整 ' }
}

test('预算管理与财务复核共用权限，管理员不可借由组合角色进入', () => {
  assert.equal(mayReview({ roles: ['teacher', 'finance'] }), true)
  for (const roles of [['school_leader'], ['teacher'], ['super_admin', 'finance'], ['finance', 'administrator']])
    assert.equal(mayReview({ roles }), false)
})

test('元转分沿用报账算法，年度上限与报账上限分别校验', () => {
  for (const input of ['0.000', '-1', '1e3', '1.001', '10000000000', '', '0.']) assert.equal(parseYuan(input), null)
  assert.equal(parseYuan(' 9999999999.99 '), 999_999_999_999)
  assert.equal(parseYuan('0.00'), 0)
  assert.equal(toCents('9999999999.99'), null)
  assert.equal(toCents('0000000000.01'), null)
  assert.equal(toCents('0'), null)
  assert.equal(unassigned('0.30', [{ limit: '0.1' }, { limit: '0.20' }]), 0)
  assert.equal(unassigned('100', [{ limit: '100.01' }]), -1)
  assert.equal(unassigned('100', [{ limit: '' }]), null)
})

test('首次编制使用整数分和版本 0，允许保留未分配额与零额度项目', () => {
  const item = draft(empty)
  item.limit = '9999999999.99'
  item.units[0].unitId = 2
  item.units[0].limit = '23.41'
  Object.assign(item.units[0].projects[0], { code: ' ab_2 ', name: ' 设备 ', limit: '0' })
  assert.deepEqual(validatePlan(empty, item).plan, {
    year: 2026, limitCents: 999_999_999_999, baseVersion: 0, warningPercent: 80, reason: '经费调整',
    units: [{ unitId: 2, limitCents: 2341, projects: [{ code: 'AB_2', name: '设备', limitCents: 0 }] }],
  })
  item.limit = '0'
  assert.equal(validatePlan(empty, item).plan, undefined)
})

test('调整沿用现行版本，各级金额不能低于占用与扣减合计，校验部门与项目合计', () => {
  const item = draft()
  assert.equal(validatePlan(active, item).plan.baseVersion, 3)
  const unit = item.units[0]
  const project = unit.projects[0]
  for (const target of [item, unit, project]) {
    target.limit = '24.99'
    assert.match(validatePlan(active, item).error, /不能低于/)
    target.limit = '100'
  }
  item.limit = '99.99'
  assert.match(validatePlan(active, item).error, /超过年度/)
  unit.limit = '99.99'
  assert.match(validatePlan(active, item).error, /超过部门/)
  project.limit = '25'
  assert.equal(validatePlan(active, item).error, '')
  assert.equal(active.units[0].projects[0].balance.limitCents, 10000)
})

test('拒绝重复部门、跨部门项目重名编码、变更已发布编码和非法字段', () => {
  const item = draft()
  const row = newUnit()
  row.unitId = 1
  row.limit = '0'
  row.projects[0] = { ...newProject(), name: '新项目', limit: '0', code: 'yy-02' }
  item.units.push(row)
  assert.match(validatePlan(active, item).error, /重复选择/)
  row.unitId = 2
  assert.match(validatePlan(active, item).error, /项目编码.*重复/)
  row.projects[0].code = 'DX-1'
  assert.ok(validatePlan(active, item).plan)
  item.units[0].projects[0].code = 'X2'
  assert.match(validatePlan(active, item).error, /已发布项目/)
  item.units.shift()
  assert.match(validatePlan(active, item).error, /已发布的部门/)
  for (const invalid of ['1', 'a b', '-Q3', 'x'.repeat(33), '编码']) {
    row.projects[0].code = invalid
    assert.match(validatePlan(active, item).error, /项目编码限/)
  }
  for (const warningPercent of ['0', '101', '50.5', '80%', '']) {
    assert.match(validatePlan(active, { ...draft(), warningPercent }).error, /预警线/)
  }
  for (const reason of [' ', '字'.repeat(501)]) assert.match(validatePlan(active, { ...draft(), reason }).error, /发布说明/)
  for (const year of [2025, 2032]) assert.equal(validatePlan({ ...active, year }, draft()).plan, undefined)
  assert.equal(validatePlan({ ...active, year: 2031 }, draft()).plan.year, 2031)
})

test('教师试算按占用加支出计算，刚到阈值预警，恰好用尽仍可提交，超一分显示不足', () => {
  assert.deepEqual(trial(balance, 5499, 80), { after: 2001, warn: false })
  assert.deepEqual(trial(balance, 5500, 80), { after: 2000, warn: true })
  assert.deepEqual(trial(balance, 7500, 100), { after: 0, warn: true })
  assert.deepEqual(trial(balance, 7501, 80), { after: -1, warn: false })
  assert.deepEqual(trial(empty.balance, 1, 80), { after: -1, warn: false })
  assert.equal(usageRate({ ...balance, spentCents: 79999, heldCents: 0, limitCents: 100000 }), '79.99%')
  assert.equal(usageRate({ ...balance, spentCents: 0, heldCents: 1, limitCents: 999999999999 }), '<0.01%')
  assert.equal(usageRate(empty.balance), '—')
  assert.equal(usageRate(balance), '25%')
})

test('经费流水按年度分页，省略空条件，关键词不覆盖其他筛选', () => {
  const filter = { unitId: '', projectCode: '', q: ' ', kind: '' }
  assert.equal(ledgerPath(2026, filter, 2), 'budgets/ledger?year=2026&page=2&size=15')
  const query = ledgerPath(2030, { unitId: 1, projectCode: 'X-1', kind: 'release', q: ' 教务 &kind=hold ' }, 1)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query.split('?')[1])), {
    year: '2030', page: '1', size: '15', unitId: '1', projectCode: 'X-1', kind: 'release', q: '教务 &kind=hold',
  })
})
