import { strict as assert } from 'node:assert'
import test from 'node:test'
import { hoursLabel, bookingIssue, bookingMatches, slotIssue } from '../src/venues.ts'
import { tasks, mine, minePreview, matches } from '../src/workbench.ts'

const slot = {start:'2028-02-29T23:00',end:'2028-03-01T01:00',venueId:3,people:8}
const record = {...slot,id:5,no:'CG-B3',version:2,venueName:'行政楼 302',location:'行政楼三楼',
  applicant:'李老师',unitName:'教学部',purpose:'教学交流',state:'approved',mine:true,todo:false,actions:['cancel'],
  meetingId:11,meetingTitle:'研讨会',meetingNo:'HY-X4',createdAt:'2028-02-20T00:00:00Z'}
test('开放日、分段及午夜结束时间', () => {
  const hours = days => hoursLabel({days,start:'09:00',end:'24:00'})
  assert.equal(hours([2,1,3,4,5]),'周一至周五 09:00–24:00')
  assert.equal(hours([1,3,7]),'周一、三、日 09:00–24:00')
  assert.equal(hours([1,2,3,4,5,6,7]),'每天 09:00–24:00')
})
test('时段与人数边界、跨日和七天上限', () => {
  assert.equal(slotIssue(slot,8),'')
  assert.equal(slotIssue({...slot,end:'2028-03-07T23:00'},8),'')
  for(const changed of [{venueId:0},{people:0},{people:1.5},{people:9},{end:slot.start},{end:''},{end:'2028-03-07T23:01'}])
    assert.ok(slotIssue({...slot,...changed},8))
})
test('审批使用最新版本，退回及取消已关联会议时校验必填项', () => {
  const cancel = {version:2,action:'cancel',note:''}
  assert.equal(bookingIssue({...record,meetingId:null},cancel),'')
  assert.ok(bookingIssue(record,cancel))
  assert.equal(bookingIssue(record,{...cancel,replacementPlace:'线上会议'}),'')
  assert.ok(bookingIssue(record,{...cancel,version:1,replacementPlace:'线上会议'}))
  assert.ok(bookingIssue(record,{...cancel,action:'approve'}))
  const pending={...record,meetingId:null,actions:['approve','return']}
  assert.ok(bookingIssue(pending,{...cancel,action:'return',note:' '}))
  assert.equal(bookingIssue(pending,{...cancel,action:'return',note:'请调整日期'}),'')
})
test('工作台区分审批、退回与本人预约，搜索关联会议', () => {
  const other={...record,id:6,mine:false,todo:true,state:'pending'}
  const returned={...record,id:7,state:'returned',todo:true,createdAt:'2028-02-21T00:00:00Z'}
  const desk={tasks:[],mine:[],pending:[],bookings:[record,returned,other]}
  assert.deepEqual(tasks(desk).map(x=>x.item.id),[7,6])
  assert.deepEqual(mine(desk).map(x=>x.item.id),[7,5])
  assert.deepEqual(minePreview(desk).map(x=>x.item.id),[7,5])
  for(const q of ['研讨会','hy-x4','教学交流','302','教学部',' CG-B3 ']){
    assert.ok(bookingMatches(record,q));assert.ok(matches(mine(desk)[1],q))
  }
})
