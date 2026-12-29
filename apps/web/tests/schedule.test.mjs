import test from 'node:test'
import assert from 'node:assert/strict'
import { beijingToday, calendarRange, firstDay, inputIssue, lastDay, overlapping, scheduleFields, shiftDay, shiftMonth, validDate, weekday } from '../src/schedule.ts'

const sample = { title: '课题研讨', date: '2026-12-28', start: '13:00', end: '14:00', place: '科技楼', note: '', inTodo: false }

test('北京时间跨年与浏览器所在时区无关', () => {
  assert.equal(beijingToday(Date.parse('2026-12-31T15:59:59Z')), '2026-12-31')
  assert.equal(beijingToday(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01')
  assert.equal(shiftDay('2028-03-01', -1), '2028-02-29')
  assert.equal(weekday('2026-12-28'), 0)
})

test('月末切换按目标月天数截断，周视图从周一开始，工作台显示选定日起七天', () => {
  assert.equal(shiftMonth('2028-01-31', 1), '2028-02-29')
  assert.equal(shiftMonth('2027-03-31', -1), '2027-02-28')
  assert.equal(shiftMonth('2027-01-15', -1), '2026-12-15')
  const { from, to } = calendarRange('2027-01-01', 'week')
  assert.equal(from, '2026-12-28')
  assert.equal(to, '2027-01-03')
  assert.equal(calendarRange('2027-01-01', 'mini').to, '2027-01-07')
})

test('月视图覆盖当月整周并在服务端可选区间内查询', () => {
  const may = calendarRange('2027-05-11', 'month')
  assert.equal(may.dates.length, 42)
  assert.equal(may.from, '2027-04-26')
  assert.equal(may.to, '2027-06-06')
  for (const mode of ['week', 'month', 'mini']) {
    assert.equal(calendarRange(firstDay, mode).from, firstDay)
    assert.equal(calendarRange(lastDay, mode).to, lastDay)
  }
})

test('只提交可编辑字段，拒绝无效时段、日期和空白内容', () => {
  const raw = { ...sample, id: 1, version: 3, state: 'done', title: ' 课题研讨 ', place: '科技楼 ' }
  assert.deepEqual(scheduleFields(raw), sample)
  assert.equal(inputIssue(raw), '')
  for (const date of ['2026-02-29', '2026-13-01', '2026-5-02', '1999-12-31', '2100-01-01', '']) assert.equal(validDate(date), false)
  for (const wrong of [{ title: '  ' }, { title: '甲'.repeat(81) }, { date: '2026-02-29' }, { start: '14:00' },
    { start: '14:01' }, { end: '24:00' }, { end: '14:60' }, { note: '乙'.repeat(501) }, { place: '丙'.repeat(101) }])
    assert.ok(inputIssue({ ...sample, ...wrong }))
})

test('相邻时段、已完成、其他日期及自身不计入重叠提醒', () => {
  const event = { ...sample, state: 'open', id: 1 }
  const others = [event, { ...event, id: 2, start: '12:30', end: '13:00' },
    { ...event, id: 3, start: '14:00', end: '15:00' }, { ...event, id: 4, state: 'done' },
    { ...event, id: 5, date: '2026-12-29' }, { ...event, id: 6, start: '13:30', end: '15:00' }]
  assert.deepEqual(overlapping(others, sample, 1).map(s => s.id), [6])
  assert.deepEqual(overlapping(others, sample).map(s => s.id), [1, 6])
  assert.deepEqual(overlapping(others, { ...sample, end: '' }), [])
})
