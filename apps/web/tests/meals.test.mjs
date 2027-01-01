import test from 'node:test'
import assert from 'node:assert/strict'
import { activeAgent, availablePeople, dutyIssue, planIssue, caseLabel, scheduledLabel, orderMeals } from '../src/meal-ui.ts'
import { appGroups, shortcutsFor } from '../src/desk-apps.ts'
import { queues, deskSearch } from '../src/desk.ts'
import { applyRead } from '../src/wechat.ts'
import { rotationDates, rotationIssue, ledgerCSV, ledgerMetrics, mealLabel } from '../src/meal-ledger.ts'

const today = '2026-12-29'
const halls = [{id:1,canPlan:true},{id:2,canPlan:false}]
const people = [1,2,3,4].map(id=>({id}))
const holder = {hallId:1,userId:1,duty:'fix',agentId:2,start:'2026-12-30',end:'2027-01-03'}
const roles = {today,version:5,halls,people,duties:[holder,{hallId:2,userId:3,duty:'lead'}]}
const delegate = {action:'delegate',version:5,hallId:1,userId:1,targetId:3,start:today,end:today,reason:'培训'}
const shift = {id:1,userId:1,hallId:1,hall:'第一食堂',date:today,meal:'lunch',state:'scheduled',mine:true,todo:true}
const board = {today,halls,people,shifts:[shift]}
const plan = {hallId:1,userId:2,meal:'lunch',date:today}

test('本食堂原岗和在任或待生效的代理人均不能兼岗，另一食堂的任职不影响选择', () => {
  assert.deepEqual(availablePeople(roles,1).map(p=>p.id),[3,4])
  assert.equal(activeAgent(holder,holder.end),true)
  assert.deepEqual(availablePeople({...roles,today:'2027-01-04'},1).map(p=>p.id),[2,3,4])
  const grant = {action:'grant',hallId:1,version:5,userId:3,duty:'fix',reason:'新增负责人'}
  assert.equal(dutyIssue(roles,grant),'')
  for(const userId of [1,2,99]) assert.ok(dutyIssue(roles,{...grant,userId}))
  assert.ok(dutyIssue(roles,{...delegate,action:'replace',targetId:1}))
  assert.equal(dutyIssue(roles,{...delegate,action:'replace'}),'')
})

test('代理含首尾两日，代理或撤回均须校验版本、原岗位、原因', () => {
  assert.equal(dutyIssue(roles,delegate),'')
  assert.equal(dutyIssue(roles,{...delegate,end:'2027-12-29'}),'')
  for(const bad of [{start:'2026-12-28'},{end:'2026-12-28'},{end:'2027-12-30'},{end:'2027-02-29'},{targetId:2}])
    assert.ok(dutyIssue(roles,{...delegate,...bad}))
  for(const action of ['delegate','restore','revoke','replace']) {
    for(const bad of [{version:4},{userId:3},{reason:'  '},{reason:'字'.repeat(201)}])
      assert.ok(dutyIssue(roles,{...delegate,action,...bad}))
  }
})

test('排班允许同餐多人，拦截跨食堂重复安排、无权限的食堂、原人调班和已过期日期', () => {
  assert.equal(planIssue(board,plan),'')
  assert.equal(planIssue(board,{...plan,date:'2027-12-29'}),'')
  for(const bad of [{hallId:2},{userId:99},{date:'2027-12-30'},{date:'2026-12-28'},{meal:'night'}])
    assert.ok(planIssue(board,{...plan,...bad}))
  assert.ok(planIssue(board,plan,{userId:2}))
  const elsewhere = {...shift,hallId:2,userId:2}
  assert.ok(planIssue({...board,shifts:[elsewhere]},plan))
  assert.equal(planIssue({...board,shifts:[elsewhere]},{...plan,meal:'dinner'}),'')
  assert.equal(planIssue({...board,shifts:[{...elsewhere,state:'cancelled'}]},plan),'')
})

test('优先展示本人待办、今日、将来和历史安排，异常展示实际整改环节', () => {
  const shifts = [shift,{...shift,id:2,todo:false,state:'cancelled'},{...shift,id:3,todo:false,date:'2027-01-02'},
    {...shift,id:4,todo:false,date:'2026-12-28',state:'missed'},{...shift,id:5,todo:false,state:'abnormal'}]
  assert.deepEqual(orderMeals(shifts,today).map(s=>s.id),[1,5,3,4,2])
  assert.equal(scheduledLabel({...shift,overdue:true}),'待补记')
  assert.equal(caseLabel({caseState:'triage'}),'待核实')
  assert.equal(caseLabel({caseState:'verify'}),'待复核')
  assert.equal(caseLabel({caseState:'done'}),'已办结')
  assert.equal(caseLabel({caseState:''}),'')
})

test('工作台仅列当天本人未填的陪餐，归入待办；管理员可以从常用服务进入岗位与排班', () => {
  const data={today,mine:[],pending:[],tasks:[],meals:[shift,{...shift,id:2,mine:false},{...shift,id:3,date:'2026-12-30'},
    {...shift,id:4,state:'submitted'},{...shift,id:5,state:'cancelled'},{...shift,id:6,todo:false}]}
  assert.deepEqual(queues(data).todo.map(r=>r.key),['meal-1'])
  assert.deepEqual(queues(data).mine,[])
  assert.deepEqual(deskSearch(data,'午餐陪餐').map(r=>r.id),[1])
  const apps = [{key:'meals',label:'食安岗位与排班',group:'组织管理'}]
  assert.deepEqual(shortcutsFor({roles:['super_admin']},apps),apps)
  assert.deepEqual(appGroups(apps,'众小合')[0].entries,apps)
})

test('消息只有在服务端再次确认可打开时才跳转到陪餐原单', () => {
  const msg={id:1,module:'meal',objectId:88,openable:true}
  const latest={...msg,readAt:'2026-12-29T10:20:00Z'}
  assert.deepEqual(applyRead({unread:1},{...msg},latest),{kind:'meal',id:88})
  assert.equal(applyRead({unread:1},{...msg},{...latest,openable:false}),null)
  assert.throws(()=>applyRead({unread:1},{...msg},{...latest,objectId:89}))
})

test('轮值发布按北京日期和工作日选择开餐，保留空岗，拦截重岗及越权候选人',()=>{
  const roster={...board,people:[{id:1,canLead:true},{id:2,canTeach:true},{id:3,canLead:true,canTeach:true}]}
  const form={hallId:1,start:today,end:'2027-01-04',weekdays:[1,3,5],meals:['lunch'],leaders:1,teachers:2,leaderIds:[1],teacherIds:[2]}
  assert.deepEqual(rotationDates(form),['2026-12-30','2027-01-01','2027-01-04'])
  assert.equal(rotationIssue(roster,form),'')
  assert.equal(rotationIssue(roster,{...form,leaderIds:[],teacherIds:[]}),'')
  assert.equal(rotationIssue(roster,{...form,end:'2027-01-28'}),'')
  for(const bad of [{hallId:2},{start:'2026-12-28'},{end:'2027-01-29'},{meals:[]},{weekdays:[]},{leaders:0},
    {teachers:0},{teachers:6},{leaderIds:[2],teacherIds:[]},{leaderIds:[3],teacherIds:[3]},{teacherIds:[2,2]}])
    assert.ok(rotationIssue(roster,{...form,...bad}))
  assert.ok(planIssue(roster,{...plan,post:'leader'}))
  assert.ok(planIssue(roster,plan,{post:'leader',userId:1}))
  assert.equal(planIssue(roster,{...plan,post:'teacher'}),'')
})

test('月度台账分开显示缺岗、冲突、逾时未交及异常工单，不导出原文或可执行公式',()=>{
  const row={...shift,hall:'=危险函数()',person:'\n+编号 "甲"',post:'leader',caseState:'done',state:'abnormal',note:'私密说明',
    files:[{name:'食堂现场.jpg'}],changes:1,reminders:0}
  const ledger={month:'2026-12',today,hallId:1,shifts:[row],requirements:[{...shift,leaders:1,assignedLeaders:1,missingLeaders:0,
    teachers:1,assignedTeachers:0,missingTeachers:1,notified:true}],summary:{services:1,covered:0,vacancies:1,planned:1,due:1,
      submitted:1,onTime:1,missed:0,overdue:0,abnormal:1,closed:1,changes:1,reminders:0}}
  assert.equal(mealLabel({...shift,overdue:true,conflict:true},today),'需换班')
  assert.equal(mealLabel({...shift,overdue:true},today),'逾时待交')
  assert.equal(mealLabel(shift,today),'待填报')
  assert.equal(mealLabel(row,today),'已报异常')
  const csv=ledgerCSV(ledger,'第一食堂')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('"\'=危险函数()"') && csv.includes('"\' +编号 ""甲"""'))
  assert.match(csv,/缺教师/)
  assert.match(csv,/已办结/)
  assert.doesNotMatch(csv,/私密说明|食堂现场/)
  assert.equal(ledgerMetrics(ledger).find(m=>m.key==='vacancies').count,1)
  const mine={...ledger,hallId:null}
  assert.doesNotMatch(ledgerCSV(mine,'本人'),/缺教师|已发布餐次|缺岗人次|未发布开餐/)
  assert.match(ledgerCSV({...ledger,requirements:[]},'第一食堂'),/暂无法判断是否缺岗/)
  const partial={...ledger,shifts:[{...row,date:'2026-12-31',submittedAt:'2026-12-31T04:02:05Z'}]}
  const exported=ledgerCSV(partial,'第一食堂')
  assert.match(exported,/另有 1 个餐次/)
  assert.match(exported,/2026-12-31 12:02:05/)
})

test('补排消息只打开对应食堂日期，拒绝过期通知、改投班次和跨食堂跳转',()=>{
  const gap={hallId:2,date:today}
  const msg={id:2,module:'meal',objectId:99,openable:true,mealGap:gap}
  const latest={...msg,readAt:'2026-12-29T10:20:00Z'}
  assert.deepEqual(applyRead({unread:1},{...msg},latest),{kind:'meal-gap',id:99,gap})
  assert.equal(applyRead({unread:1},{...msg},{...latest,openable:false,mealGap:null}),null)
  for(const mealGap of [null,{...gap,hallId:1},{...gap,date:'2026-12-30'}])
    assert.throws(()=>applyRead({unread:1},{...msg},{...latest,mealGap}))
})
