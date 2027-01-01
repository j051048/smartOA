import test from 'node:test'
import assert from 'node:assert/strict'
import { boardRows, boardUnits, boardView, nextReview, pageSummaries, pendingPath, pendingFocus } from '../src/review-board.ts'

const finance = { id: 9, roles: ['finance'], enabled: true }
const actor = { ...finance, roles: ['finance','supervising_leader','school_leader'] }
const claim = (id, patch = {}) => ({
  id, revision: 2, state: 'in_review', canDecide: true, stage: 2, submitterId: 7,
  amountCents: 11999, unitName: '教学部', createdAt: '2026-12-' + (10 + id) + 'T09:00:00+08:00', ...patch,
})
const brief = (id, patch = {}) => ({ id, revision: 2, formal: true, ...patch })
const current = (stage, kind='primary', state='pending') => ({ stage, kind, state })

test('待审翻页仅请求一次服务端列表，保留中文、符号及全部筛选', () => {
  const filter={keyword:'  办公 # &+%  ',category:'repair',start:'2026-01-01',end:'2026-01-31'}
  const query=pendingPath(2,12,filter,{department:'初一 & 教研',tag:'risk'})
  const [path,params]=query.split('?')
  assert.equal(path,'claims')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(params)),{scope:'pending',page:'2',size:'12',...filter,
    keyword:filter.keyword.trim(),department:'初一 & 教研',tag:'risk'})
})
test('当前页摘要拒绝错版、越权和页外记录，优先核对可指向其他页',()=>{
  const data={items:[claim(1),claim(2),claim(3,{submitterId:9}),claim(4,{stage:3})],
    briefs:{1:brief(1),2:brief(2,{revision:1}),3:brief(3),4:brief(4),5:brief(5,{late:true})}}
  assert.deepEqual(pageSummaries(data,finance),{1:brief(1)})
  assert.equal(pendingFocus({...claim(5),brief:data.briefs[5],tags:['risk']}).rank,0)
  assert.equal(pendingFocus({...claim(6),brief:data.briefs[5],tags:['unknown']}).reason,'待取摘要')
})

test('看板只统计本人当前可审批的节点，禁用、本人提交、越岗、已办及重复记录排除', () => {
  const rows = [claim(1),claim(2,{stage:3}),claim(3,{submitterId:9}),claim(4,{canDecide:false}),
    claim(5,{state:'archived'}),claim(1),claim(6,{state:'rejected'})]
  assert.deepEqual(boardRows(finance, rows, {}).map(row=>row.claim.id),[1])
  assert.deepEqual(boardRows(actor, rows, {}).map(row=>row.claim.id),[1,2])
  for (const user of [{...actor,enabled:false},{...actor,roles:['administrator','finance']},{...actor,roles:['vendor']}]) {
    assert.deepEqual(boardRows(user, rows, {}),[])
  }
})

test('同单多提示独立计数，材料差异、合同、签收和二审后新结果与双端摘要一致', () => {
  const rows = boardRows(actor,[claim(1),claim(2),claim(3),claim(4,{stage:3}),claim(5)], {
    1:brief(1,{contracts:1,high:1,contractsPending:1,receipts:2,pendingReceipts:2}),
    2:brief(2,{waiting:true}), 3:brief(3,{discrepancies:1}), 4:brief(4,{late:true}),
    5:brief(5,{receipts:1,incompleteReceipts:1}),
  })
  const view=boardView(rows,'','risk')
  assert.deepEqual(view.ids,[1,3,4])
  assert.equal(view.counts('contract'),1)
  assert.equal(view.counts('receipt'),2)
  assert.equal(view.counts('review'),4)
  assert.equal(view.counts('wait'),1)
  assert.equal(view.cents,35997)
  assert.equal(nextReview(view.selected).claim.id,4)
  assert.equal(nextReview(view.selected,[1,3]).claim.id,1)
  assert.equal(nextReview(view.selected,[]),undefined)
})

test('缺失、错单和旧版摘要不作为风险或低风险凭据，按部门金额排序且清空筛选返回 null', () => {
  const rows=boardRows(actor,[claim(1),claim(2),claim(3,{unitName:'实验部',amountCents:23999})],{
    2:brief(7,{late:true}), 3:brief(3,{revision:1,materialGaps:1}),
  })
  assert.deepEqual(boardUnits(rows),[
    {name:'实验部',cents:23999,count:1},{name:'教学部',cents:23998,count:2},
  ])
  assert.equal(boardView(rows,'','all').ids,null)
  assert.equal(boardView(rows,'','risk').counts('risk'),0)
  assert.deepEqual(boardView(rows,'教学部','unknown').ids,[1,2])
  assert.deepEqual(boardView(rows,'已撤销部门','all').ids,[])
})

test('终审看实际流程，跨级终审、会签及预算预警只按当前有效办理状态汇总', () => {
  const rows=boardRows(actor,[
    claim(1,{stage:3,flow:{steps:[current(3)]}}),
    claim(2,{stage:4,budget:{warning:true},flow:{steps:[current(4),current(4,'added')]}}),
    claim(3,{stage:4,flow:{steps:[current(3,'co','approved'),current(4)]}}),
    claim(4,{flow:{steps:[current(2),current(2,'co','approved'),current(4,'primary','waiting')]}}),
  ],{})
  assert.deepEqual(boardView(rows,'','joint').ids,[2,4])
  assert.deepEqual(boardView(rows,'','final').ids,[1,3])
  assert.deepEqual(boardView(rows,'','budget').ids,[2])
  assert.equal(nextReview(rows).claim.id,2)
})
