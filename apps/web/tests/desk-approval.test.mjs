import assert from 'node:assert/strict'
import test from 'node:test'
import { currentApproval } from '../src/desk-approval.ts'

const row = {id:14, claimNo:'BX-14', revision:2, canDecide:true, state:'in_review', stage:2, amountCents:45000}
const finance = {id:3, roles:['finance'], enabled:true}
const pending = {stage:2, state:'pending', kind:'primary'}
const detail = {...row, submitterId:8, flow:{version:0, steps:[pending]}}

test('工作台快捷办理使用本版实时待审明细，会签与加签仍按逐笔办理', () => {
  for (const kind of ['primary', 'co', 'added']) {
    const flow = {version:3, steps:[{...pending, kind}, {...pending,state:'approved'}]}
    assert.equal(currentApproval(row,{...detail,flow},finance),true)
  }
  assert.equal(currentApproval(row,detail,finance),true)
})

test('待办已变化或流程快照失效时不能沿用工作台卡片签署', () => {
  for (const delta of [
    {id:15}, {claimNo:'BX-15'}, {revision:3}, {stage:3}, {amountCents:45100},
    {state:'rejected'}, {state:'archived'}, {canDecide:false}, {flow:null},
    {flow:{version:-1,steps:[pending]}}, {flow:{version:1,steps:[{...pending,stage:1}]}},
    {flow:{version:1,steps:[{...pending,state:'approved'}]}},
  ]) assert.equal(currentApproval(row,{...detail,...delta},finance),false)
  assert.equal(currentApproval({...row,canDecide:false},detail,finance),false)
})

test('不能通过工作台处理本人、交接后、停用或已变更岗位的单据', () => {
  for (const delta of [
    {id:8}, {enabled:false}, {roles:['school_leader']}, {roles:['teacher']},
    {roles:['finance','vendor']}, {roles:['administrator','finance']},
  ]) assert.equal(currentApproval(row,detail,{...finance,...delta}),false)
})
