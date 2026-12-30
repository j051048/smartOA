import test from 'node:test'
import assert from 'node:assert/strict'
import { canImport, candidates, fileIssue, missingStages, proxyIssue, recipients, sameGroup, time } from '../src/approval-center.ts'
import { downloadStaffTemplate, setToken } from '../src/api.ts'
import { checkUnit } from '../src/routing.ts'

test('必经岗位对所有启用规则生效，停用规则不阻断，会签不能抵扣主审', () => {
  const rule = { stages: [1, 2], coSigners: [{ stage: 2, userId: 3 }], enabled: true }
  assert.deepEqual(missingStages(rule, [1, 2, 3, 4]), [3, 4])
  assert.deepEqual(missingStages({ ...rule, enabled: false }, [1, 2, 4]), [])
  assert.deepEqual(missingStages({ ...rule, stages: [1, 2, 4] }, [1, 2, 4]), [])
  assert.deepEqual(missingStages({ ...rule, stages: [1, 2, 4] }, [1, 2, 3]), [3])
})

test('学校四级要求逐一提示旧规则缺失的领导岗位，修复或停用后解除提示', () => {
  const standard = [1, 2, 3, 4]
  for (const category of ['*', 'procurement']) {
    const rule = { category, enabled: true, stages: [1, 2, 4] }
    assert.deepEqual(missingStages(rule, standard), [3])
    assert.deepEqual(missingStages({ ...rule, stages: [1, 2, 3] }, standard), [4])
    assert.deepEqual(missingStages({ ...rule, enabled: false }, standard), [])
    assert.deepEqual(missingStages({ ...rule, stages: standard }, standard), [])
  }
})

test('仅接受非空、5 MB 内的 xlsx，确认要求令牌和逐行预检全部通过', () => {
  const max = 5 * 1024 * 1024
  assert.equal(fileIssue({ name: '组织.XLSX', size: max }), '')
  for (const file of [{ name: '组织.xls', size: 1 }, { name: '组织.xlsx', size: 0 }, { name: '组织.xlsx', size: max + 1 }]) {
    assert.ok(fileIssue(file))
  }
  const preview = { total: 1, valid: 1, invalid: 0, digest: 'ticket', rows: [{ errors: [] }] }
  assert.equal(canImport(preview), true)
  for (const change of [{ digest: '' }, { total: 0 }, { total: 101 }, { valid: 0 }, { invalid: 1 }, { rows: [] }, { rows: [{ errors: ['重复工号'] }] }]) {
    assert.equal(canImport({ ...preview, ...change }), false)
  }
  assert.equal(canImport(), false)
})

test('模板通过登录会话下载，拒绝未登录请求和非 Excel 响应', async t => {
  setToken()
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('html'))
  await assert.rejects(downloadStaffTemplate(), /登录/)
  assert.equal(fetch.mock.callCount(), 0)
  setToken('test')
  t.after(() => setToken())
  await assert.rejects(downloadStaffTemplate(), /文件响应无效/)
  const [path, options] = fetch.mock.calls[0].arguments
  assert.equal(path, '/api/v1/admin/staff-import/template')
  assert.equal(options.method, 'GET')
  assert.equal(options.headers.get('Authorization'), 'Bearer test')
})

const user = (id, roles, unitId = 7, enabled = true) => ({ id, roles, unitId, enabled })
const local = user(2, ['department_head'])
const cross = user(3, ['department_head', 'supervising_leader'], 8)
const staff = [
  user(1, ['teacher', 'department_head']), local, cross, user(4, ['finance'], 9),
  user(5, ['school_leader'], 10), user(6, ['department_head'], 7, false),
]

test('首级只选本部门在岗负责人，跨部门分管领导须显式指定', () => {
  assert.deepEqual(candidates(staff, 7, 1).map(u => u.id), [1, 2])
  assert.deepEqual(candidates(staff, 7, 3), [cross])
  assert.match(checkUnit(7, staff)[0].issue, /第 3 级/)
  assert.deepEqual(checkUnit(7, staff, [2, null, 3, null])[0].reviewers.map(u => u.id), [2, 4, 3, 5])
})

test('已指定负责人自审、停用或调离时不能擅自改为自动匹配', () => {
  for (const id of [1, 3, 6]) {
    assert.match(checkUnit(7, staff, [id, null, 3, null])[0].issue, /第 1 级指定人/)
  }
})

const now = '2027-01-01T09:00'
const proxy = {
  unitId: 7, stage: 1, userId: 2, agentId: 11,
  start: '2027-01-01T09:00', end: '2027-01-01T11:00', status: 'active',
}

test('代理按北京时间显示，允许相接时段，拒绝反向日期和自代理', () => {
  assert.equal(time(now), '2027-01-01 09:00')
  assert.equal(proxyIssue({ ...proxy, start: proxy.end, end: '2027-01-01T12:00' }, now, [proxy]), '')
  assert.ok(proxyIssue({ ...proxy, end: now }, now, []))
  assert.ok(proxyIssue({ ...proxy, start: proxy.end }, now, []))
  assert.ok(proxyIssue({ ...proxy, agentId: 2 }, now, []))
})

test('同部门禁止代理时段重复、同人跨岗重叠和转代理，撤销后释放', () => {
  for (const change of [{ agentId: 20 }, { userId: 20 }, { userId: 11, agentId: 20 }, { userId: 20, agentId: 2 }]) {
    assert.ok(proxyIssue({ ...proxy, stage: 2, ...change }, now, [proxy]))
  }
  for (const change of [{ status: 'revoked' }, { unitId: 9 }, { userId: 20, agentId: 21 }]) {
    assert.equal(proxyIssue(proxy, now, [{ ...proxy, ...change }]), '')
  }
})

test('批量交接限 100 项同部门同级同原审批人，可跨业务，不可交给申请人和同单其他节点人员', () => {
  const first = { module: 'claim', objectId: 17, stage: 1, unitId: 7, userId: 2, effectiveId: 2, ownerId: 1 }
  const second = { ...first, module: 'leave', ownerId: 8 }
  const other = { ...first, stage: 2, userId: 9, effectiveId: 10 }
  const unrelated = { ...other, objectId: 18, userId: 11, effectiveId: 11 }
  const tasks = [first, second, other, unrelated]
  const people = [...staff, ...[8, 9, 10, 11].map(id => user(id, ['department_head']))]
  assert.deepEqual(recipients(people, tasks, [first, second]).map(u => u.id), [11])
  assert.deepEqual(recipients(people, tasks, [first]).map(u => u.id), [8, 11])
  assert.deepEqual(recipients(people, tasks, Array(101).fill(first)), [])
  for (const change of [{ unitId: 8 }, { stage: 2 }, { userId: 3 }]) {
    const mixed = { ...first, ...change }
    assert.equal(sameGroup(first, mixed), false)
    assert.deepEqual(recipients(people, tasks, [first, mixed]), [])
  }
})
