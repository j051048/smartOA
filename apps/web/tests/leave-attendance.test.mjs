import assert from 'node:assert/strict'
import test from 'node:test'
import { applicationPayload, kinds, label, workLabel } from '../src/leaves.ts'
import { attendanceCsv, attendanceTotals, ruleIssue, optionalMinutes, maxMinutes, selectAttendance } from '../src/leave-attendance.ts'
import { searchJobs } from '../src/desk-search.ts'

test('新假别可重提并传已有与新增证明编号、核算版本，不回传身份或额度',()=>{
  assert.deepEqual([...kinds], ['事假','病假','其他','年假','调休'])
  const form = {kind:'调休',start:'2026-09-30T14:30',end:'2026-10-07T10:00',reason:'  值班调休  ',ownerId:5,limitMinutes:9999}
  const payload = applicationPayload(form,false,'',{version:2},{policyVersion:5,proofs:[{id:9,name:'假条.pdf'},{id:7}]})
  assert.deepEqual(payload,{action:'resubmit',version:2,kind:'调休',start:form.start,end:form.end,reason:'值班调休',proofIds:[9,7],policyVersion:5})
  assert.deepEqual(applicationPayload(form,false,'A',undefined,{policyVersion:1,proofs:[]}).proofIds,[])
})
test('请假显示当前有效审批岗和计假工时，授权审批人能搜索，管理岗仅可使用统计',()=>{
  const jobs = role=>searchJobs({enabled:true,roles:[role]}, {},'2026-11-20',async()=>[]).some(job=>job.type==='leave')
  assert.equal(jobs('school_leader'),true)
  assert.equal(jobs('supervising_leader'),true)
  assert.equal(jobs('administrator'),false)
  assert.equal(label({state:'pending',stage:3}),'待分管领导审批')
  assert.equal(label({state:'pending',stage:4}),'待校领导审批')
  assert.equal(workLabel({minutes:4320,workMinutes:150}),'计假 2小时30分钟')
  assert.equal(workLabel({minutes:4320,workMinutes:0}),'计假 0分钟')
})
test('年度额度 0 与不限分开，门槛要求正整数且分管不晚于校领导',()=>{
  const rule = {limitMinutes:0,proofMinutes:null,leaderMinutes:480,principalMinutes:480}
  assert.equal(optionalMinutes(0),0)
  assert.equal(optionalMinutes(''),null)
  assert.equal(ruleIssue(rule),'')
  for (const field of [{limitMinutes:0.2},{limitMinutes:-1},{proofMinutes:0},{leaderMinutes:null},{principalMinutes:479},{proofMinutes:maxMinutes+1}])
    assert.ok(ruleIssue({...rule,...field}))
  assert.equal(ruleIssue({...rule,limitMinutes:null,leaderMinutes:null,principalMinutes:null}),'')
})
const entry = {userId:7,name:' 王老师',kind:'病假',unitName:'教务处',heldMinutes:60,usedMinutes:800,closedMinutes:200,
  count:2,overdue:0,closing:1,limitMinutes:null,annualHeldMinutes:120,annualUsedMinutes:900,remainingMinutes:null,custom:false}
const others = [{...entry,userId:8,unitName:'总务处',kind:'事假'}, {...entry,userId:9,name:'周老师',closing:0,kind:'病假'}]
test('统计按部门、假别、教师和待销假交集筛选，月度工时单独核算，销假不重复加计',()=>{
  const filter = {kind:'病假',unit:'教务处',query:'',followup:true}
  const selected = selectAttendance([entry,...others],filter)
  assert.deepEqual(selected,[entry])
  assert.deepEqual(attendanceTotals(selected), {count:2,usedMinutes:800,heldMinutes:60,closedMinutes:200,overdue:0,closing:1})
  assert.deepEqual(selectAttendance([entry,...others],{...filter,query:'周',followup:false}),[others[1]])
  assert.equal(selectAttendance([entry,...others],{...filter,query:'9'}).length,0)
})
test('导出 UTF-8 统计表，屏蔽 Excel 公式并保留年度零额度，不泄露事由或证明',()=>{
  const csv = attendanceCsv([{...entry,name:'  =x',unitName:'a"b',limitMinutes:0,remainingMinutes:0,reason:'私人原因',proofs:[{name:'敏感.png'}]}],'2026 年')
  assert.ok(csv.startsWith('\ufeff'))
  assert.ok(csv.includes('"\'  =x","a""b"'))
  assert.ok(csv.includes(',0,900,120,0,学校'))
  assert.doesNotMatch(csv,/私人原因|敏感/)
})
