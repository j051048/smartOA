import assert from 'node:assert/strict'
import test from 'node:test'
import { dailyFocus, deskOwner, priorityTasks, tasks, matches, mine } from '../src/workbench.ts'
import { batchHistory, loadHistory, mergeResults, sources } from '../src/pages/tasks/search.ts'
import { preset } from '../../shared/school-modules.ts'
import { prioritize, priorityChoices } from '../../shared/desk-priority.ts'

const today='2026-12-30'
const base={ today, mine:[], pending:[], tasks:[] }
const actor=(...roles)=>({id:17,unitId:1,roles,enabled:true})
const own={ id:1,title:'实验仪器',claimNo:'BX-88',state:'archived',revision:1,createdAt:'2026-12-01' }

test('今日要事优先三项，未来日程不入选，账号岗位变化不复用旧快照',()=>{
  const rows=priorityTasks({...base,tasks:[1,2,3,4,5].map(id=>({id,date:id===1?'2026-12-31':today,
    start:'09:00',state:'open',inTodo:true}))})
  assert.deepEqual(dailyFocus(rows).map(r=>r.item.id),[2,3,4])
  assert.equal(dailyFocus(rows.filter(r=>r.item.id===1)).length,0)
  assert.equal(deskOwner(actor('teacher','finance')),deskOwner(actor('finance','teacher')))
  assert.notEqual(deskOwner(actor('teacher')),deskOwner(actor('finance')))
  assert.notEqual(deskOwner(actor('teacher')),deskOwner({...actor('teacher'),unitId:2}))
})

test('批量搜索压缩请求并限定范围，旧请求结果不得污染新查询',async()=>{
  const jobs=sources(actor('vendor'),preset(1,true),today,{})
  const paths=[]
  let live=true
  const get=async path=>{paths.push(path);return {groups:{task:[{id:1}],repair:[{id:3}],claim:[own]}}}
  const results=await batchHistory(jobs,'会议','',get,()=>live)
  assert.equal(paths.length,1)
  assert.deepEqual(results.entries.map(r=>r.kind),['schedule','repair'])
  assert.equal(paths[0],'/workbench?view=search&types=task,repair&q='+encodeURIComponent('会议'))
  const delayed=await batchHistory(jobs,'','repair',async path=>{live=false;return get(path)},()=>live)
  assert.equal(delayed,undefined)
  assert.match(paths[1],/types=repair&/)
})

test('本地时间与带时区的期限统一按北京时间排序，同日定时项早于仅标截止日的事项', () => {
  const rows = [
    {kind:'announcement', item:{id:1,due:today}},
    {kind:'schedule', item:{id:2,date:today,start:'09:30'}},
    {kind:'food', item:{id:3,dueAt:'2026-12-29T18:00:00Z'}},
    {kind:'repair', item:{id:4,followup:{dueAt:today+'T09:30:00+08:00'}}},
    {kind:'booking', item:{id:5,start:today+'T08:15'}},
    {kind:'food', item:{id:6,dueAt:today+'T15:00:00'}},
    {kind:'meeting', item:{id:7,phase:'open',closes:today+'T01:50:00Z'}},
    {kind:'meeting', item:{id:8,phase:'open',closes:today+'T09:45'}},
    {kind:'announcement',item:{id:9,due:'2026-02-31',remindCount:1}},
    {kind:'repair', item:{id:10,followup:{count:1}}},
    {kind:'food', item:{id:11,dueAt:'invalid',overdue:true,reminders:2}},
    {kind:'task', item:{id:12,date:today,start:'25:00'}},
  ]
  const sorted=prioritize(rows,today)
  assert.deepEqual(sorted.map(row=>row.item.id),[11,8,7,3,5,2,4,6,1,9,10,12])
  assert.deepEqual(priorityChoices(sorted),[
    {value:'已逾期',count:1},{value:'可签到',count:2},{value:'今日',count:6},{value:'已催办',count:2}
  ])
  assert.equal(sorted.at(-1).priority,'')
  assert.deepEqual(priorityChoices([{priority:''},{}]),[])
})

test('待审报账仅用于同级先来先办，原有退回、权限与无有效时限记录保持可用',()=>{
  const created=[today+'T10:00','',today+'T01:00:00Z',today+'T09:00:00','2026-02-31','2000-01-01']
  const pending=created.map((createdAt,id)=>({id,createdAt,canDecide:id!==5}))
  const sorted=priorityTasks({...base, pending, mine:[{id:10,canResubmit:true}]})
  assert.deepEqual(sorted.map(r=>r.item.id),[10,2,3,0,1,4])
  assert.deepEqual(priorityChoices(sorted),[{value:'待补正',count:1}])
  assert.equal(prioritize([{kind:'approval',item:pending[0]}],today)[0].priority,'')
  assert.equal(prioritize([{kind:'task',item:{date:today,start:'10:00'}}],'')[0].priority,'')
})

test('待办按超时、进行中的签到、退回、今日时限排序，保留全部待办和原始数据',()=>{
  const desk={ ...base,
    pending:[{id:1,canDecide:true}],
    mine:[{id:2,canResubmit:true}],
    repairs:[{id:3,todo:true,overdue:true,followup:{dueAt:'2026-12-28T15:00:00Z'}}],
    announcements:[{id:4,due:today},{id:5,due:'2026-12-29',overdue:true}],
    meetings:[{id:6,status:'pending',phase:'open'},{id:10,status:'pending',phase:'upcoming',opens:'2027-01-09T09:00'}],
    tasks:[{id:7,state:'open',inTodo:true,date:'2026-12-31',start:'09:00'}],
    food:[{id:8,todo:true,dueAt:'2026-12-29T18:00:00Z'}],
    bookings:[{id:9,todo:true,state:'returned',start:'2027-01-03T14:00'}],
  }
  const before=structuredClone(desk), rows=priorityTasks(desk)
  assert.deepEqual(rows.map(r=>r.item.id),[3,5,6,9,2,8,4,1,7,10])
  assert.equal(rows[5].priority,'今日')
  assert.ok(matches(rows[4],'待补正'))
  assert.equal(rows.length,tasks(desk).length)
  assert.deepEqual(desk,before)
  assert.deepEqual(priorityTasks(),[])
})

test('搜索按模块与记录 ID 去重，保留归档号，正确处理已办状态及组合关键词',()=>{
  const desk={...base, mine:[own],pending:[{id:2,canDecide:true}], repairs:[{id:1,no:'WX-8',mine:true,todo:true,title:'实验仪器',state:'working'}]}
  const records=[
    {kind:'mine',item:{...own,archiveNo:'DA-88'}},
    {kind:'mine',item:{id:2,state:'in_review'}},
    {kind:'announcement',item:{id:1,title:'仪器',ackAt:'2026-12-29'}},
    {kind:'meeting',item:{id:1,title:'讲座',status:'present',signedAt:'2026-12-29'}},
    {kind:'meal',item:{id:1,state:'submitted',person:'郑老师'}},
  ]
  const results=mergeResults(priorityTasks(desk),mine(desk),records)
  assert.equal(results.length,6)
  for(const q of ['da-88','BX-88 已归档','报修 维修中','通知  已回执','会议 已签到','陪餐 已记录','待审批'])
    assert.equal(results.filter(r=>matches(r,q)).length,1,q)
  for(const q of ['待回执','待签到','待陪餐'])assert.equal(results.some(r=>matches(r,q)),false)
})

test('以用户当前角色与学校配置决定历史来源，结果摘要不带审批意见、附件或正文',async()=>{
  const requested=[]
  const jobs=sources(actor('teacher'),preset(1,false),today,{
    async listArchived(...args) {
      requested.push(args)
      return {items:[{...own,description:'保密',records:[1],attachments:[2]}]}
    },
    async listSchedules(from,to) {
      assert.deepEqual([from,to],['2026-11-30','2027-01-29'])
      return [{id:2},{id:3,leaveId:7}]
    },
  })
  const {entries,failures}=await loadHistory(jobs,()=>true)
  assert.deepEqual(requested,[[1,100,'',0,true]])
  assert.deepEqual(entries.map(r=>r.item.id),[2,1])
  for(const key of ['description','records','attachments'])assert.ok(!(key in entries[1].item))
  assert.ok(failures.includes('会议'))
  for(const label of ['陪餐','校园食安','采购','已办报账'])assert.ok(!jobs.some(j=>j.label===label))
  assert.deepEqual(sources(actor('vendor'),preset(1,true),today,{}).map(j=>j.label),['日程','报修'])
  assert.ok(sources(actor('finance','teacher'),preset(1,true),today,{}).some(j=>j.label==='已办报账'))
})

test('会话过期时不再派发新请求，放弃已加载的旧用户结果',async()=>{
  let live=true,calls=0
  const jobs=Array.from({length:9},()=>({label:'日程', read:async()=>{
    calls++;await Promise.resolve();live=false;return [{kind:'schedule',item:{id:2}}]
  }}))
  assert.equal(await loadHistory(jobs,()=>live),undefined)
  assert.equal(calls,3)
})

test('纪要任务与同号签到分开，按限期及退回排序，搜索覆盖已验收记录且只加载一次', async()=>{
  const task={id:6,meetingNo:'HY-56',meetingTitle:'采购工作例会',title:'清点库存',state:'pending',todo:true,
    assignee:'林老师',unitName:'总务处',publisher:'徐主任',due:today,createdAt:today,remindCount:1}
  const records=[task,{...task,id:7,state:'returned',due:'2027-01-01'},{...task,id:8,overdue:true,due:'2026-12-29'},
    {...task,id:9,todo:false,state:'accepted',due:'2026-12-30'}]
  const desk={...base,meetingTasks:records,meetings:[{id:6,status:'pending',phase:'open'}]}
  const todo=priorityTasks(desk)
  assert.deepEqual(todo.map(e=>[e.item.id,e.priority]),[[8,'已逾期'],[6,'可签到'],[7,'待补正'],[6,'今日']])
  assert.deepEqual(mine(desk),[])
  assert.ok(matches(todo[0],'会议纪要 采购 清点 林老师 徐主任 逾期 催办'))
  assert.ok(matches(todo[2],'待补充 2027-01 总务处'))
  for(const user of [actor('teacher'),actor('administrator'),actor('super_admin'),actor('administrator','teacher')]) {
    const jobs=sources(user,preset(1,false),today,{async listMeetingTasks(){return records}}).filter(j=>j.label==='纪要任务')
    assert.equal(jobs.length,1)
    const { entries }=await loadHistory(jobs,()=>true)
    const results=mergeResults(todo,[],entries)
    assert.equal(results.length,5)
    assert.equal(results.filter(e=>matches(e,'hy-56 已验收')).length,1)
  }
  for(const role of ['repairer','vendor']) assert.equal(sources(actor(role),preset(1,true),today,{}).some(j=>j.label==='纪要任务'),false)
})
