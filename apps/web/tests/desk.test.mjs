import test from 'node:test'
import assert from 'node:assert/strict'
import { deskSearch, queues, findRows, ongoing } from '../src/desk.ts'
import { appGroups, shortcutsFor } from '../src/desk-apps.ts'
const claim = { id: 2, category: 'repair', amountCents: 1234, title: '投影设备维修', claimNo: 'BX-ABC', state: 'rejected', canResubmit: true }
const task = { id: 2, title: '备课', state: 'open', date: '2026-12-28', start:'08:30', end:'09:00', place:'A301', inTodo:true }
const data = { today: task.date, mine: [claim, { ...claim, id: 3, title: '图书采购', claimNo: 'BX-DEF', state: 'archived', canResubmit: false }],
  pending: [{ ...claim, id: 8, claimNo:'BX-888', state: 'in_review', canDecide:true, canResubmit:false, submitterName:'张老师' }],
  tasks:[task,{...task,id:5,state:'done'},{...task,id:6,inTodo:false},{...task,id:7,date:'2027-01-01'}] }

test('workbench includes only actionable items and keeps schedule and revision ids distinct', () => {
  assert.deepEqual(queues(data).todo.map(r=>r.key),['task-2','claim-8','claim-2','task-7'])
  assert.deepEqual(queues(data).mine.map(r=>r.label),['待补件','已归档'])
  assert.deepEqual(deskSearch(data,'付款进度').map(r=>r.key), ['claim-3'])
  assert.equal(findRows(queues(data).todo,'','return').length,1)
  assert.deepEqual(queues(undefined),{todo:[],mine:[]})
})
test('search matches number, location and approver queue without duplicating a return', () => {
  assert.equal(deskSearch(data,'bx-abc').length,1)
  assert.equal(deskSearch(data,'A301').length,2)
  assert.equal(deskSearch(data,'张老师')[0].id,8)
  assert.equal(deskSearch(data,'图书')[0].label,'已归档')
})

test('申请进行中使用本人的最新节点，排除补正、结束、转出和本人待审批的单据', () => {
  const date={start:'2026-12-28T09:00',end:'2026-12-28T10:00',createdAt:'2026-12-23T08:01:00Z'}
  const list=queues({
    ...data,
    mine:[...data.mine,{...claim,...date,id:18,claimNo:'BX-018',state:'in_review',stage:2,canResubmit:false}],
    bookings:['approved','returned','expired','completed','cancelled','pending']
      .map((state,id)=>({...date,state,id,mine:id!==5,todo:id===5,venueName:'会议室',purpose:'集备'})),
    leaves:['closing','closed','withdrawn','returned','approved','pending']
      .map((state,id)=>({...date,state,id,mine:id!==5,todo:id===5,kind:'事假',minutes:60})),
    repairs:['returned','draft','submitted','closed','rejected','working','accepting','assigned']
      .map((state,id)=>({...date,state,id,mine:id!==7,todo:id===7,actions:[],title:'设备检修',place:'A-1'})),
  })
  const current=ongoing(list.mine)
  assert.deepEqual(current.map(row=>row.key).sort(),
    ['booking-0','claim-18','leave-0','leave-4','repair-0','repair-5','repair-6'])
  assert.equal(findRows(current,'bx-018','application')[0].id,18)
  assert.equal(findRows(current,'设备','repair').length,3)
  assert.equal(list.todo.some(row=>row.key==='claim-2'),true)
  assert.equal(ongoing(queues(undefined).mine).length,0)
})

test('按岗位精选常用入口并保留权限约束', () => {
  const apps=['claim','scan','leaves','repairs','meetings','announcements','venues','drafts','pending','processed',
    'budgets','risk','todo','archive','calendar','policies','roles','users','approvals','create','messages'].map(key=>({key}))
  const keys=(roles,granted=apps)=>shortcutsFor({roles},granted).map(a=>a.key)
  assert.deepEqual(keys(['teacher']),['claim','leaves','repairs','venues','announcements','meetings','calendar','todo'])
  assert.ok(keys(['teacher','department_head']).includes('pending'))
  assert.equal(keys(['teacher','department_head']).length,8)
  assert.ok(keys(['finance']).includes('budgets'))
  assert.ok(keys(['super_admin']).includes('policies'))
  assert.deepEqual(keys(['vendor']),['repairs','todo','messages','calendar','create'])
  assert.deepEqual(keys(['teacher'],apps.filter(a=>a.key==='claim')),['claim'])
  assert.deepEqual(keys(['supervising_leader'],apps.filter(a=>!['leaves','repairs'].includes(a.key))),
    ['pending','processed','archive','announcements','meetings','venues','calendar','create'])
})

test('全部应用和全局搜索共用分组和别名，未授权工具不会因命中别名出现', () => {
  const apps=[{key:'scan',label:'发票扫描',group:'经费管理'},
    {key:'claim',label:'经费报账',group:'经费管理'}, {key:'calendar',label:'我的日程',group:'日常办公'}]
  assert.deepEqual(appGroups(apps,' ').map(g=>g.title),['经费管理','日常办公'])
  assert.deepEqual(appGroups(apps,'经费管理')[0].entries,apps.slice(0,2))
  assert.deepEqual(appGroups(apps,' ocr ')[0].entries,[apps[0]])
  assert.deepEqual(appGroups(apps,'一句话')[0].entries,[apps[1]])
  assert.deepEqual(appGroups(apps.slice(2),'发票'),[])
})
