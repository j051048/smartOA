import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { attendanceLabel, codeIssue, filterMeetings, nextPhaseDelay, period } from '../src/meetings.ts'
import { tasks, mine, matches } from '../src/workbench.ts'

const base = { title:'集体备课', no:'HY-ABC', place:'报告厅', publisher:'刘老师', unitName:'教务处',
  start:'2026-12-29T10:30', opens:'2026-12-29T10:00', closes:'2026-12-29T11:30', signedAt:null }
const rows = [
  { ...base, id:1, status:'pending', phase:'upcoming', now:'2026-12-29T09:59:57' },
  { ...base, id:2, status:'pending', phase:'open', now:'2026-12-29T10:00:00' },
  { ...base, id:3, status:'present', phase:'open', signedAt:'2026-12-29T10:30:59' },
  { ...base, id:4, status:'late', phase:'closed', signedAt:'2026-12-29T10:31:00' },
  { ...base, id:5, status:'absent', phase:'closed' },
]
test('会议筛选区分准时、迟到、缺席与待签到，跨天显示完整日期', () => {
  assert.deepEqual(rows.map(attendanceLabel), ['待签到','可签到','准时签到','迟到签到','缺席'])
  const ids = (filter, text='') => filterMeetings(rows,filter,text).map(row=>row.id)
  assert.deepEqual(ids('pending',' hy-abc '), [1,2])
  assert.deepEqual(ids('signed','报告厅'), [3,4])
  assert.deepEqual(ids('absent','刘老师'), [5])
  assert.deepEqual(ids('all','办公室'), [])
  assert.equal(period(base.opens,base.closes), '2026-12-29 10:00 – 11:30')
  assert.equal(period(base.start,'2026-12-30T09:00'), '2026-12-29 10:30 – 2026-12-30 09:00')
  assert.deepEqual(rows.map(nextPhaseDelay), [3250,5400250,undefined,undefined,undefined])
})
test('只在当前会议内提交严格匹配的内容，不转发扫码得到的网址或其他会议内容', () => {
  const code='campus-meeting:v1:2:A-_' + '0'.repeat(40)
  assert.equal(codeIssue(2,code), '')
  assert.match(codeIssue(1,code), /其他会议/)
  for (const invalid of ['', 'https://example.org', code+'!', code.slice(1), code+'\n', code.slice(0,-1),
    code.replace(':2:',':02:'), code.replace(':v1:',':v2:')]) assert.ok(codeIssue(2,invalid))
})
test('仅待签到的会议进入统一待办，顺序在当日日程后、通知前，不混入申请', () => {
  const desk={today:'2026-12-29',tasks:[{date:'2026-12-29',state:'open',inTodo:true}],
    announcements:[{id:1,ackAt:null}],meetings:rows,pending:[],mine:[]}
  const result=tasks(desk)
  assert.deepEqual(result.map(row=>row.kind),['schedule','meeting','meeting','announcement'])
  for (const term of ['教务处','待签到','备课','2026-12-29','报告厅','hy-abc']) assert.ok(matches(result[1],term))
  assert.deepEqual(mine(desk),[])
})
