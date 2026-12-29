import assert from 'node:assert/strict'
import test from 'node:test'
import { addDays, chinaDay, dayLabel, matches, maxDay, minDay, mine, scheduleIssue, suggestedTime, tasks, validDay, week } from '../src/workbench.ts'

test('仅待审、退回可重提和个人待办计入数量，申请列表保留已归档记录', () => {
  const desk = {
    today: '2026-12-27',
    pending: [{ id: 3, title: '待审报账', claimNo: 'BX-003', canDecide: true }],
    mine: [{ id: 2, title: '退回', canResubmit: true }, { id: 1, title: '归档', canResubmit: false }],
    tasks: [{ id: 3, date: '2026-12-28', title: '教研会', place: '教学楼 A302', note: '带材料', inTodo: true, state: 'open' }],
    todayCount: 8,
  }
  assert.deepEqual(tasks(desk).map(row => row.kind), ['pending', 'rejected', 'schedule'])
  assert.deepEqual(tasks({ ...desk, today: '2026-12-28' }).map(row => row.kind), ['schedule', 'pending', 'rejected'])
  assert.deepEqual(tasks({ ...desk, tasks: [{ ...desk.tasks[0], state: 'done' }, { ...desk.tasks[0], inTodo: false }] })
    .map(row => row.kind), ['pending', 'rejected'])
  assert.deepEqual(mine(desk).map(row => row.item.id), [2, 1])
  assert.equal(matches(tasks(desk)[0], ' bx-003 '), true)
  assert.equal(matches(tasks(desk)[2], 'a302'), true)
  assert.equal(matches(tasks(desk)[2], '带材料'), true)
  assert.equal(matches(tasks(desk)[2], '退回'), false)
})
test('北京时间午夜与跨年、闰日、月份边界', () => {
  assert.equal(chinaDay(Date.parse('2026-12-31T15:59:59Z')), '2026-12-31')
  assert.equal(chinaDay(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01')
  assert.equal(dayLabel('2026-12-28'), '一')
  assert.equal(week('2026-12-28')[6], '2027-01-03')
  assert.equal(week(maxDay)[6], maxDay)
  assert.equal(addDays(minDay, -1), minDay)
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(validDay('2027-02-29'), false)
  assert.equal(validDay('2100-01-01'), false)
})
test('同日日程时间和字段长度校验', () => {
  const valid = { title: '教研会', place: '', note: '', date: '2026-12-28', start: '09:30', end: '11:00', inTodo: true }
  assert.equal(scheduleIssue(valid), '')
  for (const change of [{ date: '2026-12-32' }, { start: '11:00' }, { end: '09:00' }, { title: ' ' }, { title: '会'.repeat(81) },
    { start: '9:00' }, { end: '24:00' }, { place: '教'.repeat(101) }, { note: '学'.repeat(501) }]) {
    assert.ok(scheduleIssue({ ...valid, ...change }))
  }
  for (let hour = 0; hour < 24; hour++) assert.equal(scheduleIssue({ ...valid, ...suggestedTime(hour * 3600000) }), '')
})
