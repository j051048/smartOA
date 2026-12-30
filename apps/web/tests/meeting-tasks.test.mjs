import test from 'node:test'
import assert from 'node:assert/strict'
import { decisionIssue, minutesIssue, taskMatches } from '../src/meeting-tasks.ts'
import { priorityQueues } from '../src/desk.ts'
import { loadSearch, searchJobs, searchRecords, selectResults } from '../src/desk-search.ts'

const today = '2027-02-28'
const audience = {today,users:[{id:31},{id:33}]}
const item = {title:'更新值班表',assigneeId:31,due:today}
const row = {...item,id:12,meetingNo:'HY-9001',meetingTitle:'学期工作会',assignee:'陈老师',unitName:'教务处',
  publisher:'李主任',version:2,todo:true,available:true,actions:['feedback'],state:'pending',overdue:false,remindCount:1}
const emptyDesk = {today,tasks:[],mine:[],pending:[]}

test('首次可单独发布纪要，追加待办至少一项，每项核对负责人、字数和北京时间截止日',()=>{
  const draft = {body:'讨论结论',tasks:[]}
  assert.equal(minutesIssue(draft,false),'')
  assert.match(minutesIssue({...draft,body:' '},false),/纪要/)
  assert.match(minutesIssue(draft,true),/至少/)
  assert.equal(minutesIssue({tasks:[item]},true,audience),'')
  assert.match(minutesIssue({...draft,tasks:Array(31).fill(item)},false,audience),/30/)
  for (const change of [{title:' '},{title:'a'.repeat(201)},{assigneeId:5},{due:'2027-02-29'},{due:'2027-02-27'}]) {
    assert.match(minutesIssue({...draft,tasks:[item,{...item,...change}]},false,audience),/第 2 项/)
  }
})

test('仅使用本次可办动作与版本，反馈、退回和改派必须写明原因，改派必须更换人员',()=>{
  const feedback = {version:2,action:'feedback',note:'已完成',attachmentIds:[19]}
  assert.equal(decisionIssue(row,feedback),'')
  assert.match(decisionIssue(row,{...feedback,note:' '}),/说明/)
  assert.match(decisionIssue(row,{...feedback,action:'accept'}),/刷新/)
  assert.match(decisionIssue(row,{...feedback,version:1}),/刷新/)
  const manager = {...row,actions:['remind','reassign']}
  assert.equal(decisionIssue(manager,{action:'remind',version:2}),'')
  const input = {action:'reassign',version:2,due:today,assigneeId:33,note:'原责任人调岗'}
  assert.equal(decisionIssue(manager,input,audience),'')
  assert.match(decisionIssue(manager,{...input,assigneeId:31},audience),/其他/)
  assert.match(decisionIssue(manager,{...input,note:''},audience),/说明/)
  assert.match(decisionIssue(manager,{...input,due:'2027-02-27'},audience),/日期/)
  const reviewer = {...row,actions:['return','accept'],state:'submitted'}
  assert.match(decisionIssue(reviewer,{action:'return',version:2}),/说明/)
  assert.equal(decisionIssue(reviewer,{action:'accept',version:2}),'')
  assert.match(decisionIssue({...reviewer,state:'accepted'},{action:'accept',version:2}),/刷新/)
})

test('会议督办进入统一待办，已办不重复显示，逾期和退回优先，人员停用提示改派',()=>{
  const {todo,mine} = priorityQueues({...emptyDesk,meetingTasks:[row,
    {...row,id:13,state:'returned'}, {...row,id:14,overdue:true,due:'2027-02-27'},
    {...row,id:15,todo:false,state:'accepted'}, {...row,id:16,available:false,actions:['reassign'],due:'2027-03-03'}]})
  assert.deepEqual(todo.map(r=>[r.key,r.priority]),[
    ['followup-14','已逾期'],['followup-13','待补正'],['followup-12','今日'],['followup-16','已催办']])
  assert.equal(todo[3].label,'待改派')
  assert.deepEqual(mine,[])
  assert.ok(taskMatches(row,'hy-9001 教务 陈老师 2027-02-28 待落实'))
  assert.ok(!taskMatches(row,'已验收'))
})

test('管理员跨业务搜索仅查询本人发布范围，会议和待办同号可区分，检索历史时去重',async()=>{
  const calls = []
  const jobs = searchJobs({enabled:true,roles:['administrator']},{},today, async path => {
    calls.push(path)
    if (path==='meetings/tasks') return [row,{...row,id:13,todo:false,state:'accepted'}]
    if (path==='meetings/hosted') return [{id:12,no:row.meetingNo,total:12,present:10,late:1,opens:today+'T09:00',closes:today+'T10:00'}]
    if (path==='announcements/sent') return [{id:12,no:'TZ-1001',total:12,ackCount:11}]
    return []
  })
  const result = await loadSearch(jobs,()=>true)
  const rows = searchRecords({...emptyDesk,meetingTasks:[row]},jobs,result.rows)
  assert.deepEqual(result.failed,[])
  assert.ok(!calls.includes('meetings/mine') && !calls.includes('announcements/inbox'))
  assert.deepEqual(selectResults(rows,'HY-9001','followup').map(r=>r.id),[12,13])
  assert.equal(selectResults(rows,'已验收 陈老师','followup')[0].id,13)
  assert.equal(selectResults(rows,'HY-9001','meeting')[0].label,'签到 11/12')
  assert.equal(selectResults(rows,'TZ-1001','announcement')[0].label,'回执 11/12')
})
