import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarMinutes, validStamp, duration, leaveIssue, leaveMatches, leaveLabel, actionIssue, rangeLabel } from '../src/leaves.ts'
import { tasks, mine, minePreview, matches } from '../src/workbench.ts'

const row = { id: 1, no:'QJ-AB123', kind:'事假', applicant:'陈老师', approver:'李主任', unitName:'教学部',
  version: 4, start:'2026-12-29T09:00', end:'2026-12-30T09:30', reason:'家中有事，已交接', state:'approved',
  mine:true, todo:true, actions:['report'], now:'2026-12-30T11:00', createdAt:'2026-12-29T08:00:00Z' }
test('按北京时间输入跨天请假，拒绝错误日期、空事由和首尾相同的时段', () => {
  assert.equal(leaveIssue(row), '')
  assert.equal(rangeLabel(row), '12-29 09:00 至 12-30 09:30')
  assert.equal(rangeLabel({...row,end:'2026-12-29T18:00'},true), '2026-12-29 09:00 至 18:00')
  assert.equal(duration(1530), '1 天 1 小时 30 分钟')
  assert.equal(duration(60), '1 小时')
  assert.ok(validStamp('2028-02-29T23:59'))
  for(const time of ['1999-01-01T00:00','2100-01-01T00:00','2026-02-29T10:30','2028-02-29T24:00','2028-02-29T10:60','2026-12-29'])
    assert.ok(!validStamp(time))
  for(const bad of [{start:row.end},{end:'2026-12-29T08:59'},{kind:'其他假'},{reason:'  '},{reason:'假'.repeat(501)}])
    assert.ok(leaveIssue({...row,...bad}))
})
test('申请和销假退回都必须填写原因，销假时间允许早返但不能在未来或申请开始前', () => {
  const check = (action, patch={}, rev=4) => actionIssue({ ...row, actions:[action] }, { action, version:rev, ...patch })
  assert.equal(check('report',{actualEnd:'2026-12-29T14:00'}), '')
  assert.equal(check('report',{actualEnd:row.now}), '')
  for (const actualEnd of [row.start,'2026-12-30T11:01','2026-12-28T11:00','']) assert.ok(check('report',{actualEnd}))
  for (const action of ['return','sendBack']) {
    assert.ok(check(action,{note:' '}))
    assert.equal(check(action,{note:'请补充说明。'}), '')
  }
  assert.ok(check('approve', {},3))
  assert.ok(actionIssue(row,{action:'approve',version:4}))
  assert.equal(check('resubmit',row), '')
  assert.ok(check('resubmit',{...row,reason:' '}))
  assert.equal(leaveLabel(row), '待销假')
  assert.ok(leaveMatches(row,' qj-ab123 '))
  assert.ok(leaveMatches(row,'销假'))
  assert.ok(!leaveMatches(row,'家中'))
})
test('提前返岗由部门确认后才缩短日历有效时长，晚返不延长', () => {
  const item = { ...row, minutes: 1470, actualEnd: '2026-12-29T11:30' }
  assert.equal(calendarMinutes({ ...item, state:'closing' }), 1470)
  assert.equal(calendarMinutes({ ...item, state:'closed' }), 150)
  assert.equal(calendarMinutes({ ...item, state:'closed', actualEnd:row.now }), 1470)
})
test('只读请假日程不重复统计待办。首页给报账、维修、请假申请各保留入口', () => {
  const other = {...row,id:9,mine:false,todo:false}
  const desk = { today:'2026-12-29', pending:[], tasks:[{ id:-5,leaveId:1,state:'open',inTodo:true,date:'2026-12-29' }],
    mine:[{ id:1, createdAt:'2026-12-28T07:00:00Z' }], repairs:[{ id:1,mine:true,todo:true,createdAt:'2026-12-27T06:00:00Z' }],
    leaves:[row,other,...[2,3,4,5].map(id=>({...row,id,todo:false}))] }
  assert.deepEqual(tasks(desk).map(x=>x.kind),['leave','repair'])
  assert.equal(mine(desk).length,7)
  assert.deepEqual(minePreview(desk).map(x=>x.kind),['leave','leave','mine','repair'])
  assert.ok(matches(tasks(desk)[0],'请假'))
  assert.ok(matches(tasks(desk)[0],'李主任'))
  assert.ok(matches(tasks(desk)[0],'销假'))
  assert.ok(!matches(tasks(desk)[0],'家中'))
})
