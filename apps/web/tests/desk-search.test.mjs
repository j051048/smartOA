import test from 'node:test'
import assert from 'node:assert/strict'
import { priorityQueues, queues } from '../src/desk.ts'
import { batchSearch, loadSearch, searchJobs, searchRecords, selectResults } from '../src/desk-search.ts'
import { expandClaims, withMissing } from '../../shared/desk-query.ts'
import { preset } from '../../shared/school-modules.ts'

const today = '2026-12-30'
const when = today+'T09:00:00Z'
const actor = (...roles) => ({ id: 85, roles, enabled:true })
const full = preset(1, true), core = preset(2, false)
const task = { id:1, title:'核对 BX-123', date:today, state:'open', inTodo:true, start:'10:00', end:'11:00' }
const claim = { id:1, title:'实验室器材', submitterName:'金老师', unitName:'教研组', claimNo:'BX-123',
  amountCents:15000, category:'procurement', createdAt:when, state:'rejected', canResubmit:true }
const desk = { today, tasks:[task], pending:[], mine:[claim] }

test('权限内一次搜索整合历史列表，补全首页未展示的报账，单类切换只查询该类',async()=>{
  const user=actor('teacher','finance')
  const jobs=searchJobs(user,full,today,()=>assert.fail('不得追加逐业务请求'))
  const requested=[]
  const read=async path=>{
    requested.push(path)
    return {groups:{claim:[claim],pending:[],mine:[{...claim,id:81}],task:[task]}}
  }
  const result=await batchSearch(jobs,user,today,'BX-123','',read,()=>true)
  assert.equal(requested.length,1)
  const records=searchRecords(expandClaims(desk,result.batch),jobs,result.rows)
  assert.deepEqual(records.map(r=>r.key),['claim-81','task-1','claim-1'])
  const scoped=await batchSearch(jobs,user,today,'待审批','claim',read,()=>true)
  assert.deepEqual(scoped.rows.map(r=>r.key),['claim-1'])
  assert.equal(requested[1],'workbench?view=search&types=claim&q='+encodeURIComponent('待审批'))
  assert.equal(withMissing(12,{missingTodo:488}),500)
  assert.equal(withMissing(12,{missingProgress:50},true),62)
})

test('过期搜索不会触发回退，权限拒绝也不会再发起旧版接口请求', async()=>{
  const user=actor('teacher')
  const jobs=searchJobs(user,full,today,()=>assert.fail('不应回退'))
  let live=true
  assert.equal(await batchSearch(jobs,user,today,'林老师','',async()=>{live=false;return {}},()=>live),undefined)
  const denied=await batchSearch(jobs,user,today,'林老师','leave',async()=>{throw {status:403}},()=>true)
  assert.deepEqual(denied,{rows:[],failed:['请假']})
})

test('首页、待办、搜索按双端统一顺序排列，保持原待办总数与来源', () => {
  const data = { ...desk, announcements:[
    {id:2,overdue:true,due:'2026-12-25'}, {id:3,overdue:false,remindCount:1,due:'2026-12-31'}],
    meetings:[{id:7,phase:'open',status:'pending',opens:today+'T11:00',closes:today+'T12:30'}],
    pending:[{...claim,id:6,canResubmit:false,canDecide:true,state:'in_review'}],
    tasks:[task,{...task,id:8,date:'2027-01-01'}] }
  const before = structuredClone(data)
  const rows = priorityQueues(data).todo
  assert.equal(rows.length, queues(data).todo.length)
  assert.deepEqual(rows.map(row=>row.priority), ['已逾期','可签到','待补正','今日','已催办','',''])
  assert.deepEqual(data,before)
  assert.equal(selectResults(rows,'金老师 待补正','claim')[0].key,'claim-1')
})

test('账号和学校模块裁剪历史来源，未加载模块时不查询扩展，离岗账号无记录', () => {
  const types = (user, config=full) => searchJobs(user,config,today,async()=>[]).map(job=>job.type)
  assert.deepEqual(types(actor('vendor')), ['task','repair'])
  assert.deepEqual(types(actor('super_admin')), ['task','repair','booking','announcement','meeting','followup'])
  assert.deepEqual(types(actor('finance'),core), ['task','booking','announcement','meeting','followup','claim','claim'])
  assert.equal(new Set(types(actor('teacher'))).size,12)
  assert.ok(types(actor('teacher')).includes('travel'))
  assert.ok(!types(actor('teacher'),core).includes('travel'))
  assert.deepEqual(types({...actor('teacher'),enabled:false}),[])
  const vendor = searchJobs(actor('vendor'), full,today,async()=>[])
  assert.deepEqual(searchRecords(desk,vendor,[]).map(row=>row.key),['task-1'])
})

test('跨业务同号分别保留，已办归档去重，摘要不含财务附件、意见和事由', async () => {
  const archived = {...claim,id:12,claimNo:'BX-999',archiveNo:'DA-999',canResubmit:false,state:'archived',
    attachments:[{id:123}],description:'原始事由',records:[{opinion:'历史意见'}]}
  const jobs = searchJobs(actor('teacher','finance'), core,today, async path => {
    if (path.startsWith('schedules')) {
      assert.equal(path,'schedules?from=2026-11-30&to=2027-01-29')
      return [task, {...task,id:5,leaveId:12}, {...task,id:9,title:'已完成的日程', state:'done'}]
    }
    if (path==='claims?scope=processedOpen') return []
    if (path==='claims/archive/page?page=1&size=100') return {items:[archived]}
    if (path==='meetings/mine') return [{id:4,phase:'closed',status:'present',opens:today+'T09:00',closes:today+'T11:00'}]
    if (path==='announcements/inbox') return [{id:4,ackAt:when,overdue:false}]
    if (path==='repairs') throw Error('测试部分失败')
    return []
  })
  const result = await loadSearch(jobs,()=>true)
  assert.deepEqual(result.failed,['报修'])
  const rows = searchRecords(desk,jobs,result.rows)
  assert.deepEqual(selectResults(rows,'BX-123','').map(row=>row.key),['claim-1','task-1'])
  assert.equal(selectResults(rows,'','claim').length,2)
  assert.equal(selectResults(rows,'DA-999 金老师','claim')[0].key,'claim-12')
  assert.deepEqual(selectResults(rows,'历史意见',''),[])
  assert.equal(selectResults(rows,'原始事由','').length,0)
  const history = rows.find(row=>row.key==='claim-12')
  assert.equal(history.kind,'approval')
  assert.equal(history.item.attachments,undefined)
  assert.equal(history.item.records,undefined)
  assert.equal(selectResults(rows,'','announcement')[0].label,'已回执')
  assert.equal(selectResults(rows,'','meeting')[0].label,'准时')
  assert.equal(selectResults(rows,'已完成','task')[0].id,9)
  assert.equal(selectResults(rows,'','task').length,2)
  assert.equal(selectResults(rows,'  ','').length,0)
})

test('关闭搜索或切换账号即停止发起新的读取，不发表先前结果',async()=>{
  let calls = 0, live = true
  const jobs = searchJobs(actor('teacher'), full, today, async () => {
    calls++
    await Promise.resolve()
    live = false
    return []
  })
  assert.equal(await loadSearch(jobs,()=>live),undefined)
  assert.equal(calls,3)
})

test('本人已归档单据从我的申请进入，保留历史接口补充的归档编号', async () => {
  const user = actor('teacher')
  const own = {...claim, state:'archived', canResubmit:false, submitterId:user.id}
  const jobs = searchJobs(user, core, today, async path => path==='claims/archive/page?page=1&size=100' ? {items:[{...own, archiveNo:'DA-ABC'}]} : [])
  const result = await loadSearch(jobs, () => true)
  const records = searchRecords({...desk, mine:[own]}, jobs, result.rows)
  assert.equal(selectResults(records, 'DA-ABC', 'claim')[0].kind, 'application')
  assert.equal(selectResults(records, 'BX-123', 'claim').length, 1)
})
