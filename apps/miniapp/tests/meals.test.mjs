import test from 'node:test'
import assert from 'node:assert/strict'
import { selectShifts, matchShift, mealIssue } from '../src/meals.ts'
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
  for (const extra of [{canSubmit:false},{mine:false},{state:'submitted'},{state:'cancelled'}]) {
    assert.ok(mealIssue({...row,...extra},false,'现场情况良好',[]))
  }
  assert.ok(mealIssue(row,null,'餐厅秩序良好',[]))
  assert.ok(mealIssue(row,true,'   ',[]))
  assert.ok(mealIssue(row,true,'很'.repeat(501),[]))
  for (const photos of [[1,1], [1,2,3,4,5], [-1],[null]]) assert.ok(mealIssue(row,true,'现场异常',photos))
})
