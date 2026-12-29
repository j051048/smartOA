import assert from 'node:assert/strict'
import test from 'node:test'
import { agentAccess, serviceCatalog } from '../src/desk-services.ts'
import { agentBlock, agentInput, dateIssue, stageAgentFile, takeAgentFile, usageTime } from '../src/agents.ts'

const guide = { code: 'guide', price: 3, allowed: true, enabled: true }
const upload = { id: 42, name: '发票.pdf', size: 123 }
const result = { call: { id: 3, userId: 2, agent: 'invoice', state: 'success' }, uploadId: 42 }

test('智能体与用量统计按身份显示，维修人员无入口，原有快捷服务保留', () => {
  for (const role of ['teacher', 'super_admin', 'school_leader', 'administrator', 'repairer', 'vendor']) {
    const user = { roles: [role] }
    const { sections, favorites } = serviceCatalog(user, false, '')
    const keys = sections.flatMap(s => s.entries.map(i => i.key))
    const allowed = !['repairer', 'vendor'].includes(role)
    assert.equal(agentAccess(user), allowed)
    assert.equal(keys.includes('agents'), allowed)
    assert.equal(keys.includes('usage'), allowed)
    assert.ok(favorites.length <= 8)
  }
  assert.equal(agentAccess({roles:['teacher', 'vendor']}), false)
})

test('调用前核对启用状态、岗位和余额，余额恰好足够可用', () => {
  assert.equal(agentBlock(guide, { balance: 3 }), '')
  assert.equal(agentBlock(guide, { balance: 2 }), '可用积分不足')
  assert.ok(agentBlock(guide, null))
  for (const key of ['allowed', 'enabled']) assert.ok(agentBlock({ ...guide, [key]: false }, { balance: 99 }))
})

test('按最新报价构造最小请求，材料助手与文档智能体分别只送文本和文件编号', () => {
  const id = 'mobile-test-01'
  assert.deepEqual(agentInput(guide, '  采购  ', upload, id), {requestId:id, agent:'guide', price:3, text:'采购'})
  for (const bad of ['  ', '示'.repeat(401)]) assert.equal(agentInput(guide, bad, upload, id), undefined)
  for (const code of ['invoice', 'receipt', 'contract']) {
    const info = { ...guide, code, price: 5 }
    assert.deepEqual(agentInput(info, '不应传出', upload, id), {requestId:id, agent:code, price:5, uploadId:42})
    assert.equal(agentInput(info, '不应传出', undefined, id), undefined)
    assert.equal(agentInput(info, '', { ...upload, id:-5 }, id), undefined)
  }
})

test('原件只可由本人显式带入新报账单且仅消费一次', () => {
  assert.equal(stageAgentFile(result, upload, 2), true)
  assert.deepEqual(takeAgentFile(2, 3), { ...upload, code:'invoice', label:'发票' })
  assert.equal(takeAgentFile(2, 3), undefined)
  stageAgentFile(result, upload, 2)
  assert.equal(takeAgentFile(5, 3), undefined)
  assert.equal(stageAgentFile(result, upload, 1), false)
  assert.equal(stageAgentFile({ ...result, uploadId: 1 }, upload, 2), false)
  for (const state of ['running', 'refunded']) assert.equal(stageAgentFile({ ...result, call:{ ...result.call, state } }, upload, 2), false)
})

test('统计按北京时间显示，支持闰年 366 天，拒绝倒序或超过 366 天', () => {
  assert.equal(usageTime('2028-01-31T16:10:00Z'), '2028-02-01 00:10')
  assert.equal(dateIssue('2028-01-01','2028-12-31'), '')
  assert.ok(dateIssue('2028-01-01','2029-01-01'))
  assert.ok(dateIssue('2028-01-20','2028-01-01'))
})
