import test from 'node:test'
import assert from 'node:assert/strict'
import { canRemind, matches, pending, targets, validate } from '../src/announcements.ts'
import { deskSearch, queues } from '../src/desk.ts'
import { downloadReceipts, setToken } from '../src/api.ts'

const users = [{ id: 11, unitId: 1 }, { id: 12, unitId: 1 }, { id: 13, unitId: 2 }, { id: 14, unitId: 2 }]
const draft = { title: '校务会', body: '请查阅', due: '2026-12-28', unitIds: [1], userIds: [11, 13] }

test('按直属部门加个人去重，名单为空或截止日已过时不可预览', () => {
  assert.deepEqual(targets(users, draft).map(x => x.id), [11, 12, 13])
  assert.deepEqual(targets(users, { ...draft, unitIds: [] }).map(x => x.id), [11, 13])
  assert.deepEqual(targets(users, { ...draft, userIds: [] }).map(x => x.id), [11, 12])
  assert.equal(validate(draft, draft.due, 3), '')
  assert.match(validate(draft, draft.due, 0), /收件人/)
  assert.match(validate(draft, '2026-12-29', 3), /截止日期/)
  for (const key of ['title', 'body', 'due']) assert.ok(validate({ ...draft, [key]: ' ' }, draft.due, 3))
})

test('催办后再次提示不会把曾阅读的人算作未读，不催已回执与不可送达者', () => {
  const unread = { readAt: null, ackAt: null, available: true }
  const read = { ...unread, readAt: '2026-12-28T02:00:00Z', unread: true, remindCount: 1 }
  const ack = { ...read, ackAt: '2026-12-28T02:30:00Z' }
  const recipients = [unread, read, ack]
  assert.deepEqual(recipients.filter(x => matches(x, 'read')), [read, ack])
  assert.deepEqual(recipients.filter(x => matches(x, 'unread')), [unread])
  assert.deepEqual(recipients.filter(x => matches(x, 'pending')), [unread, read])
  assert.deepEqual(recipients.filter(x => matches(x, 'acknowledged')), [ack])
  assert.deepEqual(recipients.filter(canRemind), [unread, read])
  assert.equal(canRemind({ ...read, available: false }), false)
  assert.equal(pending({ total: 3, ackCount: 1 }), true)
  assert.equal(pending({ total: 3, ackCount: 3 }), false)
  assert.equal(pending(ack), false)
})

test('通知排在今日日程后，待办搜索能找到催办，确认后移出且不进我的申请', () => {
  const row = { id: 1, title: draft.title, due: draft.due, publisher: '校办', unread: true, remindCount: 2 }
  const data = { mine: [], pending: [], today: draft.due, announcements: [row],
    tasks: [{ id: 1, state: 'open', inTodo: true, date: draft.due }, { id: 2, state: 'open', inTodo: true, date: '2026-12-29' }] }
  assert.deepEqual(queues(data).todo.map(r => r.key), ['task-1', 'announcement-1', 'task-2'])
  assert.deepEqual(queues(data).mine, [])
  assert.equal(deskSearch(data, '催办提醒')[0].item, row)
  row.ackAt = '2026-12-28T02:30:00Z'
  assert.deepEqual(deskSearch(data, '行政通知'), [])
})

test('两种 Excel 导出使用认证 POST，拒绝无效编号与非 Excel 响应', async t => {
  setToken('mock')
  t.after(() => setToken())
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('bad', { headers: { 'content-type': 'text/html' } }))
  await assert.rejects(downloadReceipts(0, 'T', 'all'), /编号/)
  assert.equal(mock.mock.callCount(), 0)
  for (const scope of ['all', 'pending']) {
    await assert.rejects(downloadReceipts(9, 'T', scope), /文件响应/)
    const [path, init] = mock.mock.calls.at(-1).arguments
    assert.equal(path, '/api/v1/announcements/9/export')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.get('Authorization'), 'Bearer mock')
    assert.deepEqual(JSON.parse(init.body), { scope })
  }
})
