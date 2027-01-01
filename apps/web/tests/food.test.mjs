import test from 'node:test'
import assert from 'node:assert/strict'
import { queues, preview, ongoing, deskSearch } from '../src/desk.ts'
import { appGroups, shortcutsFor } from '../src/desk-apps.ts'
import { foodAccess, foodFields, foodInput, actionIssue } from '../src/food.ts'

const issue = {
  id: 21, version: 3, kind:'feedback', category:'就餐环境', title:'就餐环境反馈', no:'SA-21',
  hallId: 1, hall:'第一食堂', createdAt:'2026-12-29T10:50:00Z', actions:[], mine:true, todo:false, state:'triage',
}

test('食安入口保留教师八个快捷位置，排除超级管理员和校外协作账号', () => {
  for (const role of ['teacher','administrator','finance','department_head','school_leader','supervising_leader'])
    assert.ok(foodAccess({ roles:[role] }))
  for (const role of ['vendor','repairer','super_admin']) assert.ok(!foodAccess({ roles:[role] }))
  const food = { key:'food', label:'校园食安', group:'日常办公' }
  const apps = ['claim','scan','leaves','repairs','venues','announcements','meetings','drafts'].map(key=>({ key })).concat(food)
  assert.deepEqual(shortcutsFor({roles:['teacher']},apps).map(a=>a.key),
    ['claim','leaves','repairs','venues','announcements','meetings','food'])
  for (const q of ['校园食安', '食堂安全', '整改派单']) assert.deepEqual(appGroups([food],q)[0].entries,[food])
  assert.deepEqual(appGroups([food],'众小合')[0].entries,[food])
})

test('本人事项和经办待办各自筛选，办结和正常自查不占用进度，搜索同单去重', () => {
  const data={today:'2026-12-29',mine:[],pending:[],tasks:[],food:[
    {...issue,todo:true,overdue:true},
    {...issue,id:22,state:'rectify'},
    {...issue,id:23,state:'verify'},
    {...issue,id:24,state:'done'},
    {...issue,id:25,kind:'inspection',state:'recorded'},
    {...issue,id:26,mine:false,todo:true},
    {...issue,id:27,mine:false},
  ]}
  const {mine,todo}=queues(data)
  assert.deepEqual(mine.map(r=>r.id),[21,22,23,24,25])
  assert.deepEqual(ongoing(mine).map(r=>r.id),[21,22,23])
  assert.deepEqual(todo.map(r=>r.key),['food-21','food-26'])
  assert.deepEqual(deskSearch(data,'超时').map(r=>r.id),[21])
  for (const q of ['第一食堂', '校园食安', '食堂安全']) assert.equal(deskSearch(data,q).length,6)
  assert.equal(deskSearch(data,'食堂自查')[0].id,25)
  assert.equal(preview(['food','booking','repair','leave','application'].map(kind=>({kind}))).length,4)
})

test('派单限本食堂的有效负责人，校验时限与服务端允许的操作', () => {
  const row={...issue,actions:['assign']}
  const hall={id:1,workers:[{id:19}]}
  const form={...foodFields(),note:'  补齐巡查表  ',workerId:19,reply:'其他意见'}
  assert.ok(actionIssue(row,{...hall,id:2},'assign',form,0))
  assert.ok(actionIssue(row,hall,'remind',form,0))
  for(const hours of [0, 169, 24.5, '']) assert.ok(actionIssue(row,hall,'assign',{...form,hours},0))
  assert.equal(actionIssue(row,hall,'assign',form,0),'')
  assert.deepEqual(foodInput(row,'assign',form,[]),{action:'assign',note:'补齐巡查表',workerId:19,hours:24,version:3})
})

test('整改须附照片，验收时单独回复，催办仅发送版本和操作', () => {
  const row={...issue,actions:['fix','reject','pass','remind']}
  const form={...foodFields(),note:'检查后仍有缺漏'}
  assert.ok(actionIssue(row,undefined,'fix',form,0))
  assert.ok(actionIssue(row,undefined,'fix',form,5))
  assert.equal(actionIssue(row,undefined,'fix',form,2),'')
  assert.ok(actionIssue(row,undefined,'pass',form,0))
  assert.ok(actionIssue(row,undefined,'reject',foodFields(),0))
  form.reply='已完成，感谢反馈。'
  assert.deepEqual(foodInput(row,'fix',form,[10]),{version:3,action:'fix',note:form.note,attachmentIds:[10]})
  assert.deepEqual(foodInput(row,'pass',form,[]),{version:3,action:'pass',note:form.note,reply:form.reply})
  assert.deepEqual(foodInput(row,'reject',form,[]),{version:3,action:'reject',note:form.note})
  assert.deepEqual(foodInput(row,'remind',form,[]),{version:3,action:'remind'})
})
