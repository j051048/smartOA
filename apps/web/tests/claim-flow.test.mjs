import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { flowGroups, onAgreement, signLabel, signRequest } from '../../shared/claim-flow.ts'
import { lastOpinion } from '../../shared/approval-brief.ts'
import { approvalPath } from '../src/reimbursement.ts'

const member = (stage, state, kind = 'primary') => ({ stage, state, kind, name:'测试', reason:'' })
const atFinance = (...members) => ({
  state:'in_review', stage:2, canDecide:true,
  flow:{ version:0, ruleName:'小额报账', steps:[member(1,'approved'), member(2,'pending'), ...members] },
})

test('默认四级、跳过分管以及财务终审按该单实际节点显示', () => {
  assert.match(onAgreement({ stage:2 }, approvalPath).message, /分管领导/)
  assert.equal(onAgreement({ stage:4 }, approvalPath).archive, true)
  const skip = atFinance(member(4, 'waiting'))
  assert.match(onAgreement(skip, approvalPath).message, /校领导/)
  assert.deepEqual(flowGroups(skip,approvalPath).map(group=>group.stage), [1,2,4])
  assert.equal(onAgreement(atFinance(), approvalPath).archive, true)
})

test('最后一名同意前不提示归档，退回后未签者展示终止', () => {
  const co = member(2, 'approved', 'co')
  const extra = {...member(2, 'pending', 'added'),reason:'共同核对原件'}
  const item = atFinance(co,extra)
  const current = flowGroups(item,approvalPath)[1]
  assert.equal(current.progress,'1/3 已同意')
  assert.deepEqual(current.members.map(person=>person.role),['主审','会签','加签'])
  assert.equal(current.members[2].reason,extra.reason)
  assert.equal(onAgreement(item,approvalPath).archive,false)
  assert.equal(onAgreement(item,approvalPath).finalStage,true)
  assert.match(onAgreement(item,approvalPath).message,/另有 1 人待签。全员同意后自动归档/)
  extra.state='approved'
  assert.equal(onAgreement(item,approvalPath).archive,true)
  extra.state='rejected'
  item.flow.steps[1].state='closed'
  const closed=flowGroups(item,approvalPath)[1]
  assert.equal(closed.state,'rejected')
  assert.equal(closed.members[0].status,'已终止')
})

test('加签使用版本零，拒绝过长理由、空选项和失效节点', () => {
  const item=atFinance()
  const send=(fields, user=55, text=' 共同核验 ')=>signRequest({...item,...fields},user,text)
  assert.deepEqual(send({}), { stage:2, version:0,userId:55,reason:'共同核验' })
  for(const change of [{state:'archived'}, {canDecide:false}, {flow:null}, {stage:3}])
    assert.equal(send(change),null)
  assert.equal(send({},0),null)
  assert.equal(send({},1,'  '),null)
  assert.equal(send({},1,'签'.repeat(201)),null)
})

test('同级多人签署时，摘要取本版最后一条意见，打印区分主审与会签', () => {
  const signed = { revision:2, stage:2, kind:'co', decidedAt:'2026-12-30T00:10:05Z' }
  const records = [signed, {...signed, kind:'primary', decidedAt:'2026-12-30T00:10:04.900Z'}, {...signed,revision:1,stage:4}]
  assert.equal(lastOpinion({revision:2,records}),signed)
  assert.equal(signLabel('财务人员',signed.kind),'财务人员 · 会签')
  assert.equal(signLabel('部门负责人','added'),'部门负责人 · 加签')
  assert.equal(signLabel('校领导'),'校领导')
})
