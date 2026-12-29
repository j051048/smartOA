import assert from 'node:assert/strict'
import test from 'node:test'
import { actionIssue, creationIssue, repairMatches } from '../src/repairs.ts'
import { repairRole, availableScopes } from '../src/office.ts'
import { tasks, mine, minePreview, matches } from '../src/workbench.ts'

const row = { id: 1, title: '投影仪无法开机', place: '教学楼 A302', no: 'WX-0026', state: 'pricing', mine: true, todo: false, version: 4, actions: ['approve', 'return'] }
test('反馈进度必填说明，可选照片，超时本身不允许向同一人重复派单', () => {
  const work = { ...row, state:'working', actions:['progress'] }
  const input = { version:4, action:'progress', note:'已排查，等待配件' }
  assert.equal(actionIssue(work,input,[]),'')
  assert.equal(actionIssue(work,{ ...input,attachmentIds:[1,2] },[]),'')
  for (const fields of [{note:'  '},{version:3},{attachmentIds:[1,1]},{attachmentIds:[1,2,3,4,5]}])
    assert.ok(actionIssue(work,{ ...input, ...fields },[]))
  const dispatch = { ...row, actions:['assign'], providerId:3, todo:true, overdue:true }
  const assign = { version:4, action:'assign', providerId:3, note:'' }
  const providers = [{id:3,available:true}]
  assert.ok(actionIssue(dispatch,assign,providers))
  assert.equal(actionIssue({ ...dispatch, followup:{needsReassign:true} },assign,providers),'')
})
test('校内与外协只走派工入口，校方派单、报修和报价审批按角色展示', () => {
  for (const worker of ['repairer', 'vendor']) {
    const user = { roles: [worker] }
    assert.equal(repairRole(user), 'worker')
    assert.deepEqual(availableScopes(user), [])
  }
  for (const [role, expected] of [['teacher','reporter'], ['administrator','dispatcher'], ['super_admin','dispatcher'], ['department_head','reviewer'], ['finance','']])
    assert.equal(repairRole({ roles: [role] }), expected)
})
test('待办优先处理当日日程和工单，申请跨类型按创建时间排序，同号记录不混淆', () => {
  const today = '2026-12-28'
  const desk = { today, mine: [{ id: 1, createdAt:'2026-12-01' }], pending: [{ id: 2, canDecide: true }],
    tasks: [{ id: 1, date: today, inTodo: true, state: 'open' }],
    repairs: [1,2,3,4,5].map(id => ({ ...row, id, todo: id === 1, createdAt: '2026-12-1' + id })) }
  assert.deepEqual(tasks(desk).map(t=>t.kind), ['schedule','repair','pending'])
  assert.equal(matches(tasks(desk)[1], ' wx-0026 '), true)
  assert.equal(repairMatches(row, 'a302'), true)
  assert.equal(repairMatches(row, '待审'), true)
  assert.deepEqual(mine(desk).map(t=>t.item.id), [5,4,3,2,1,1])
  assert.deepEqual(minePreview(desk).map(t=>t.kind), ['repair','repair','repair','mine'])
  assert.equal(mine({ ...desk, repairs: [{ ...row, mine: false }] }).length, 1)
})
test('地点、描述、现场照片必填，拒绝重复或超额照片', () => {
  const input = { title: row.title, place: row.place, description:'按下开关无反应', attachmentIds: [1] }
  assert.equal(creationIssue(input), '')
  for (const invalid of [{ place:' ' }, { title: '' }, { description:'' }, { attachmentIds: [] }, { attachmentIds:[2,2] }, { attachmentIds:[1,2,3,4,5] }])
    assert.ok(creationIssue({ ...input, ...invalid }))
})
test('操作校验版本、原因、维修金额及材料，禁止给无效人员派单', () => {
  const check = (action, extra={}, providers=[]) => actionIssue({ ...row, actions: [action] }, { version:4, action, note:'', ...extra }, providers)
  assert.equal(check('approve'), '')
  assert.ok(check('approve', { version:3 }))
  for (const action of ['decline','pause','return','terminate','reject','rework']) assert.ok(check(action))
  const quote = { amountCents: 42000, note: '配件 320，人工 100', basis:'现场核价', attachmentIds:[2] }
  assert.equal(check('quote', quote), '')
  for (const extra of [{ amountCents:0 }, { amountCents:12.1 }, { note:' ' }, { basis:'' }, { attachmentIds:[] }])
    assert.ok(check('quote', { ...quote, ...extra }))
  assert.ok(check('finish', { note:'已完成' }))
  assert.ok(check('assign', { providerId:6 }, [{ id:6, available:false }]))
  assert.equal(check('assign', { providerId:6 }, [{ id:6, available:true }]), '')
})
