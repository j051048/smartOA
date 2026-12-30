import test from 'node:test'
import assert from 'node:assert/strict'
import { permissions } from '../src/office.ts'
import { applicationPayload, calendarMinutes, duration, interval, keywords, label, rangeIssue, reportIssue } from '../src/leaves.ts'
import { queues, deskSearch, preview } from '../src/desk.ts'
import { overlapping } from '../src/schedule.ts'

const row = {
  id: 5, version: 2, revision: 1, no: 'QJ-ABC5', applicant: '孙老师', unitName: '教学部', kind: '事假',
  state: 'returned', start: '2026-12-31T15:30', end: '2027-01-01T17:20', reason: '  办理个人事务  ',
  mine: true, todo: true, minutes: 1550, createdAt: '2026-12-30T16:00:00Z', approver: '林主任',
}

test('教师和三级审批岗可进入请假，行政、财务和维修身份不进入请假详情', () => {
  for (const role of ['teacher', 'department_head','supervising_leader','school_leader']) assert.equal(permissions({roles:[role]}).leaves,true)
  for (const role of ['finance','super_admin','administrator','vendor','repairer']) {
    assert.equal(permissions({roles:[role]}).leaves,false)
    if (['super_admin','administrator','vendor','repairer'].includes(role))
      assert.equal(permissions({roles:[role,'teacher','department_head']}).leaves,false)
  }
})

test('提前销假确认后才缩短有效时长，迟返不自动延长', () => {
  const item = {...row, actualEnd:'2027-01-01T12:00'}
  assert.equal(calendarMinutes({...item,state:'closing'}),1550)
  assert.equal(calendarMinutes({...item,state:'closed'}),1230)
  assert.equal(calendarMinutes({...item,state:'closed',actualEnd:'2027-01-01T18:30'}),1550)
})

test('跨年请假、分钟边界、无效日期、起止顺序和返岗时间', () => {
  assert.equal(rangeIssue(row.start,row.end),'')
  assert.equal(rangeIssue('2028-02-29T00:00','2028-02-29T00:01'),'')
  for (const start of [row.end,'2027-01-01T17:21','2026-02-29T11:00','2026-04-01T24:00','2026-06-02T10:15:00']) {
    assert.ok(rangeIssue(start,row.end))
  }
  assert.equal(interval(row.start,row.end),'2026-12-31 15:30 至 2027-01-01 17:20')
  assert.equal(interval(row.start,'2026-12-31T17:00'),'2026-12-31 15:30 至 17:00')
  assert.equal(duration(row.minutes),'1 天 1 小时 50 分钟')
  assert.ok(reportIssue(row,row.start))
  assert.equal(reportIssue(row,'2026-12-31T16:00'),'')
})

test('重提沿用版本且不发送审批字段，日程确认须显式开启', () => {
  const brief = {kind: row.kind, start: row.start, end: row.end, reason: row.reason.trim()}
  assert.deepEqual(applicationPayload(row,false,'a-request-key'),{...brief, requestId:'a-request-key'})
  assert.deepEqual(applicationPayload(row,true,'',row),{...brief, action:'resubmit',version:2, acknowledge:true})
})

test('跨类型待办保留唯一键，搜索不展示请假事由', () => {
  const data = {today:'2026-12-31', tasks:[], mine:[], pending:[], repairs:[], leaves:[row]}
  assert.equal(label(row),'已退回')
  assert.equal(keywords(row).includes('个人事务'),false)
  assert.equal(queues(data).mine.length,1)
  assert.equal(queues(data).todo.length,1)
  assert.deepEqual(deskSearch(data, 'qj-abc').map(x=>x.key),['leave-5'])
  data.leaves = [{...row,mine:false,state:'closing'}]
  assert.equal(queues(data).mine.length,0)
  assert.equal(queues(data).todo[0].label,'销假待确认')
  data.leaves = [{...row,todo:false,state:'closed'}]
  assert.equal(queues(data).todo.length,0)
  assert.equal(deskSearch(data,'林主任').length,1)
  const kinds = ['leave','leave','leave','leave','repair','application']
  assert.deepEqual(preview(kinds.map(kind=>({kind}))).map(r=>r.kind),['leave','leave','repair','application'])
})

test('跨午夜假期在个人日程提示重叠并允许首尾相接', () => {
  const items = [{ date:'2026-12-31', id:-5, leaveId:5, start:'15:30', end:'24:00', state:'open' }]
  const next = {date:'2026-12-31',start:'15:00',end:'15:30'}
  assert.equal(overlapping(items,next).length,0)
  assert.equal(overlapping(items,{...next,end:'15:31'})[0].leaveId,5)
})
