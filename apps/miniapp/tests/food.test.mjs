import assert from 'node:assert/strict'
import test from 'node:test'
import { foodFilter, inspectionHalls } from '../src/food.ts'
import { foodAccess } from '../src/desk-services.ts'
import { tasks, mine, minePreview, matches } from '../src/workbench.ts'
import { isInProgress } from '../../shared/desk-progress.ts'
import { actionIssue, foodFields, foodInput } from '../../shared/food-forms.ts'

test('校内反馈与分食堂自查授权独立，维修人员和超级管理员不可借兼岗获得入口', () => {
  for (const role of ['teacher', 'finance', 'administrator', 'department_head', 'supervising_leader', 'school_leader'])
    assert.ok(foodAccess({ roles: [role] }))
  for (const role of ['vendor', 'repairer', 'super_admin'])
    assert.equal(foodAccess({ roles: [role, 'teacher'] }), false)
  const halls = [{ id: 1, roles: ['fix'] }, { id: 2, roles: ['inspect'] }, { id: 3, roles: [] }]
  assert.deepEqual(inspectionHalls(halls), [halls[1]])
})

test('食安与其他业务共用待办和申请进度，公示数字不替代个人办理权限', () => {
  const entry = (id, state, mine, todo) => ({ id, state, mine, todo, kind: 'feedback', title: '就餐环境反馈',
    no: 'SA-000' + id, hall: '第二食堂', category: '就餐环境', createdAt: '2026-12-0' + id, overdue: id === 4 })
  const food = [entry(1, 'triage', true, false), entry(2, 'rectify', true, false), entry(3, 'done', true, false),
    entry(4, 'verify', false, true), { ...entry(5, 'recorded', true, false), kind: 'inspection' }]
  const desk = { food, mine: [], pending: [], tasks: [] }
  assert.deepEqual(tasks(desk).map(row => row.item.id), [4])
  assert.deepEqual(minePreview(desk).map(row => row.item.id), [5, 3, 2, 1])
  assert.deepEqual(mine(desk).filter(row => isInProgress(row.kind, row.item)).map(row => row.item.id), [2, 1])
  assert.deepEqual(food.filter(r => foodFilter(r, 'done')).map(r => r.id), [3, 5])
  assert.deepEqual(food.filter(r => foodFilter(r, 'mine')).map(r => r.id), [1, 2, 3, 5])
  assert.deepEqual(food.filter(r => foodFilter(r, 'overdue')).map(r => r.id), [4])
  assert.ok(['sa-0004', '校园食安', '食堂安全', '食安', '第二食堂', '超时', '反馈'].every(q => matches(tasks(desk)[0], q)))
})

test('整改提交需佐证，复核通过需给反馈人的回复，派单和催办不携带多余表单字段', () => {
  const item = { hallId: 1, version: 2, actions: ['assign', 'fix', 'pass', 'reject', 'remind'] }
  const hall = { id: 1, workers: [{ id: 3, name: '负责人' }] }
  const fields = { ...foodFields(), workerId: 3, note: '已检查现场', reply: '已处理' }
  assert.equal(actionIssue(item, hall, 'assign', fields, 0), '')
  assert.ok(actionIssue(item, { ...hall, id: 2 }, 'assign', fields, 0))
  assert.ok(actionIssue(item, hall, 'assign', { ...fields, hours: 1.5 }, 0))
  assert.ok(actionIssue(item, hall, 'fix', fields, 0))
  assert.ok(actionIssue(item, hall, 'fix', fields, 5))
  assert.equal(actionIssue(item, hall, 'fix', fields, 1), '')
  assert.ok(actionIssue(item, hall, 'pass', { ...fields, reply: ' ' }, 0))
  assert.ok(actionIssue({ ...item, actions: [] }, hall, 'remind', fields, 0))
  assert.deepEqual(foodInput(item, 'assign', fields, [42]), { version: 2, action: 'assign', workerId: 3, hours: 24, note: fields.note })
  assert.deepEqual(foodInput(item, 'fix', fields, [42]), { version: 2, action: 'fix', note: fields.note, attachmentIds: [42] })
  assert.deepEqual(foodInput(item, 'reject', fields, []), { version: 2, action: 'reject', note: fields.note })
  assert.deepEqual(foodInput(item, 'remind', fields, [42]), { version: 2, action: 'remind' })
})
