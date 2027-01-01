import test from 'node:test'
import assert from 'node:assert/strict'
import { selectShifts, matchShift, mealIssue, personalHighlight, mealStatus, mealGaps, gapText, ledgerRows, appendObservation, quickNotes } from '../src/meals.ts'
import { tasks, mine, matches } from '../src/workbench.ts'
import { serviceCatalog, searchServices } from '../src/desk-services.ts'

const today = '2026-12-30'
const shift = (id, extra = {}) => ({
  id, version: 1, mine: true, date: today, hallId: 1, hall: '第一食堂', meal: 'lunch',
  state: 'scheduled', todo: true, canSubmit: true, ...extra,
})

test('普通职工可查陪餐安排，配置账号和外协人员无移动陪餐入口', () => {
  for (const role of ['teacher','department_head','administrator','school_leader','super_admin','repairer','vendor']) {
    const {sections} = serviceCatalog({ roles: [role] }, false, undefined)
    const services = searchServices(sections,'陪餐').flatMap(group => group.entries)
    if (['super_admin','repairer','vendor'].includes(role)) assert.equal(services.length,0)
    else assert.equal(services[0].target.url, '/pages/meals/index')
  }
})

test('待办只收当日本人未提交排班，与转入整改的原工单分别筛选', () => {
  const meals = [shift(1),shift(2,{mine:false}),shift(3,{date:'2027-01-02'}),shift(4,{state:'abnormal'}),
    shift(5,{state:'cancelled'}),shift(6,{state:'submitted'}),shift(7,{todo:false}),shift(8,{state:'missed'})]
  const desk = {today, meals, mine:[], tasks:[], pending:[], food:[{id:4, mine:true, todo:false}]}
  assert.deepEqual(tasks(desk).map(r=>r.item.id), [1])
  assert.deepEqual(mine(desk).map(r=>r.kind), ['food'])
  for (const word of ['第一食堂','陪餐','午餐',today]) assert.ok(matches(tasks(desk)[0],word))
})

test('列表可按日期、食堂与本人筛选，已提交含异常记录，未填报和已取消单列', () => {
  const rows = [shift(1,{meal:'breakfast',state:'submitted',canSubmit:false}),
    shift(2,{hallId:2,meal:'dinner',mine:false,canSubmit:false}),shift(3),
    shift(4,{date:'2027-01-01'}),shift(5,{date:'2026-12-29',state:'abnormal'}),
    shift(6,{date:'2026-12-28',state:'missed'}),shift(7,{date:'2026-12-27',state:'cancelled'})]
  const ids = rows => rows.map(i=>i.id)
  assert.deepEqual(ids(selectShifts(rows,today,'today',0,true)), [3,1])
  assert.deepEqual(ids(selectShifts(rows,today,'today',2,false)), [2])
  assert.deepEqual(ids(selectShifts(rows,today,'future',0,false)), [4])
  const past = selectShifts(rows,today,'history',0,false)
  assert.deepEqual(ids(past), [5,6,7])
  assert.deepEqual(ids(past.filter(i=>matchShift(i,'missed'))),[6])
  assert.deepEqual(ids(rows.filter(i=>matchShift(i,'done'))),[1,5])
  assert.deepEqual(ids(rows.filter(i=>matchShift(i,'abnormal'))),[5])
})

test('填报按当日实际授权限制，必选评价、必填说明、最多四张本人照片', () => {
  const row = shift(1,{overdue:true})
  assert.equal(mealIssue(row,false,'现场情况良好',[]),'')
  assert.equal(mealIssue(row,true,'消毒柜电源损坏',[1,2,3,4]),'')
  for (const extra of [{conflict:true},{canSubmit:false},{mine:false},{state:'submitted'},{state:'cancelled'}]) {
    assert.ok(mealIssue({...row,...extra},false,'现场情况良好',[]))
  }
  assert.ok(mealIssue(row,null,'餐厅秩序良好',[]))
  assert.ok(mealIssue(row,true,'   ',[]))
  assert.ok(mealIssue(row,true,'很'.repeat(501),[]))
  for (const photos of [[1,1], [1,2,3,4,5], [-1],[null]]) assert.ok(mealIssue(row,true,'现场异常',photos))
})

test('首屏限定本人，待填优先，跳过取消及他人班次，展示下次轮值', () => {
  const rows = [shift(1,{mine:false}),shift(2,{state:'cancelled',canSubmit:false}),shift(3,{date:'2027-01-03'}),shift(4,{date:'2027-01-01'})]
  assert.equal(personalHighlight(rows,today,0).id,4)
  assert.equal(personalHighlight(rows,today,2),undefined)
  rows.push(shift(5,{state:'submitted',canSubmit:false}),shift(6))
  assert.equal(personalHighlight(rows,today,0).id,6)
  assert.equal(mealStatus(shift(7,{state:'abnormal',caseState:'done'})),'已办结')
  assert.equal(mealStatus(shift(8,{conflict:true,overdue:true})),'需换班')
})

test('督办单独筛查缺岗，消息对应缺口置顶，过期随后显示', () => {
  const rows = [shift(1,{date:'2026-12-03',missingLeaders:1}),shift(2,{missingTeachers:1}),
    shift(3,{date:'2026-12-31',missingLeaders:1,missingTeachers:2}),shift(4)]
  assert.deepEqual(mealGaps(rows,today,3).map(r=>r.id),[3,2,1])
  assert.equal(gapText(rows[2]),'学校负责人 1 名、轮值教师 2 名')
  assert.equal(gapText(rows[1]),'轮值教师 1 名')
  assert.equal(gapText(rows[3]),'')
})

test('月度履职筛选区分超时、换班、异常和未填报', () => {
  const rows = [shift(1,{date:'2026-12-03',state:'missed'}),shift(2,{overdue:true}),
    shift(3,{date:'2026-12-31',conflict:true}),shift(4,{state:'abnormal'}),shift(5,{state:'cancelled'})]
  const ids = range => ledgerRows(rows,today,range).map(r=>r.id)
  assert.deepEqual(ids('attention'),[2,3,1])
  assert.deepEqual(ids('today'),[2,4])
  assert.deepEqual(ids('abnormal'),[4])
  assert.equal(ids('all').length,5)
})

test('快捷观察仅按用户选择追加，不重复也不截断原文', () => {
  const note = appendObservation('',quickNotes[0])
  assert.equal(note,'餐具清洁')
  assert.equal(appendObservation(note, quickNotes[0]),note)
  assert.equal(appendObservation(note, quickNotes[1]),'餐具清洁，就餐有序')
  assert.equal(appendObservation('好'.repeat(500),quickNotes[2]),'好'.repeat(500))
})
