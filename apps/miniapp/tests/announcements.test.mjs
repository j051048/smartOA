import assert from 'node:assert/strict'
import test from 'node:test'
import { announcementAlerts, filterAnnouncements, receiptStatus } from '../src/announcements.ts'
import { matches, mine, tasks } from '../src/workbench.ts'

const unread = {
  id: 1, no: 'TZ-001', title: '期末监考安排', publisher: '张老师', unitName: '教务处', due: '2026-12-29',
  readAt: null, ackAt: null, overdue: false, unread: true, remindCount: 0, lastRemindAt: null,
}
const read = { ...unread, id: 2, no: 'TZ-002', unread: false, readAt: '2026-12-29T02:00:00Z' }
const reminded = {
  ...read, id: 3, no: 'TZ-003', unread: true, overdue: true, remindCount: 2, lastRemindAt: '2026-12-30T03:00:00Z',
}
const acked = { ...reminded, id: 4, no: 'TZ-004', unread: false, overdue: false, ackAt: '2026-12-30T03:10:00Z' }
const rows = [unread, read, reminded, acked]

test('催办点亮提醒，保留首次已读状态，回执后仍可查询历史', () => {
  const ids = (filter, query = '') => filterAnnouncements(rows, filter, query).map(row => row.id)
  assert.equal(announcementAlerts(rows), 2)
  assert.equal(announcementAlerts(), 0)
  assert.deepEqual(ids('unread'), [1])
  assert.deepEqual(ids('read'), [2, 3, 4])
  assert.deepEqual(ids('pending'), [1, 2, 3])
  assert.deepEqual(ids('acked'), [4])
  assert.deepEqual(ids('all', ' tz-003 '), [3])
  for (const term of ['监考', '张老师', '教务处']) assert.deepEqual(ids('acked', term), [4])
  assert.deepEqual(ids('acked', 'TZ-003'), [])
  assert.deepEqual(rows.map(receiptStatus), ['待回执', '待回执', '逾期待回执', '已回执'])
})

test('行政待办排在当日日程之后和请假之前，已读仍需回执，多次催办不会增加条目', () => {
  const desk = {
    today: '2026-12-30', tasks: [{ id: 1, date: '2026-12-30', inTodo: true, state: 'open' }],
    leaves: [{ id: 1, todo: true, mine: false }], announcements: rows, pending: [], mine: [],
  }
  const entries = tasks(desk)
  assert.deepEqual(entries.map(row => row.kind), ['schedule', 'announcement', 'announcement', 'announcement', 'leave'])
  assert.deepEqual(entries.filter(row => row.kind === 'announcement').map(row => row.item.id), [1, 2, 3])
  assert.deepEqual(mine(desk), [])
  for (const term of ['催办', '回执', '逾期', '行政通知', '教务处', '张老师', '监考', ' tz-003 ']) {
    assert.ok(matches(entries[3], term))
  }
  assert.equal(matches(entries[1], '催办'), false)
})
