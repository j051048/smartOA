import test from 'node:test'
import assert from 'node:assert/strict'
import { activeAgent, availablePeople, dutyIssue, planIssue, caseLabel, scheduledLabel, orderMeals } from '../src/meal-ui.ts'
import { appGroups, shortcutsFor } from '../src/desk-apps.ts'
import { queues, deskSearch } from '../src/desk.ts'
import { applyRead } from '../src/wechat.ts'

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
