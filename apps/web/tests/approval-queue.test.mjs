import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api.ts'
import { batchProblem, loadSummaries, processQueue } from '../src/approval-queue.ts'

const make = id => ({id,claimNo:'C'+id,stage:3,canDecide:true,submitterId:1,state:'in_review',revision:1,
  flow:{version:12,steps:[{stage:3,state:'pending',kind:'primary'}]}})
const rows=[1,2,3].map(make)
const brief=id=>({id,revision:1,waiting:false,formal:true,late:false,pendingChecks:0,materialGaps:0,discrepancies:0,
  needsVerification:false,contracts:0,high:0,medium:0,manual:0,contractsPending:0,receipts:0,pendingReceipts:0,incompleteReceipts:0,overLimit:0})
const data={1:brief(1),2:brief(2),3:brief(3)}

test('批量同意限当前主审、正式制度、对应版本且无待核项，退回也不能代签',()=>{
  const c=make(1)
  assert.equal(batchProblem(c,2,data[1],'approved'),'')
  for(const b of [undefined,data[2],{...data[1],revision:2},{...data[1],formal:false},
    ...['waiting','late','needsVerification','pendingChecks','manual','incompleteReceipts','overLimit','discrepancies','high']
      .map(k=>({...brief(1),[k]:1}))]){
    assert.ok(batchProblem(c,2,b,'approved'))
    assert.equal(batchProblem(c,2,b,'rejected'),'')
  }
  assert.ok(batchProblem(c,1,brief(1),'rejected'))
  assert.ok(batchProblem({...c,budget:{state:'held',warning:true}},2,brief(1),'approved'))
  const multi={...c,flow:{...c.flow,steps:[...c.flow.steps,{stage:3,state:'approved',kind:'added'}]}}
  assert.ok(batchProblem(multi,2,data[1],'rejected'))
  assert.ok(batchProblem(multi,2,data[1],'approved'))
})
test('批次逐笔提交版本号，409 不重复发送且保留后续处理结果',async()=>{
  const outcomes=[],requests=[]
  await processQueue([...rows,rows[1]],2,data,'approved','已核实',async(id,body)=>{
    assert.deepEqual(body,{opinion:'已核实',stage:3,decision:'approved',version:12,batch:true})
    requests.push(id)
    if(id===2) throw new ApiError('已变化',false,409)
    return {...make(id),stage:4}
  },()=>true,row=>outcomes.push(row.state))
  assert.deepEqual(requests,[1,2,3])
  assert.deepEqual(outcomes,['done','failed','done'])
})
test('网络中断停止发送，停止操作或切换会话不处理剩余单据',async()=>{
  for (const stop of [true,false]){
    const results=[]
    await processQueue(rows,2,data,'rejected','请核对原件',async(id)=>{
      assert.equal(id,1)
      if(!stop) throw new ApiError('timeout',true)
      return {...make(id),state:'rejected'}
    },()=>!results.length || !stop,r=>results.push(r.state))
    assert.deepEqual(results,[stop?'done':'uncertain','skipped','skipped'])
  }
})
test('摘要加载最多三路，错误、错版和取消不会污染后续审核',async()=>{
  const output=[]
  let live=true, pending=0, max=0
  await loadSummaries([1,2,3,4,5,6].map(make),async id=>{
    max=Math.max(++pending,max)
    await new Promise(resolve=>setTimeout(resolve,id))
    pending--
    if(id===2) throw new Error()
    if(id===4) live=false
    return brief(id===3?2:id)
  },()=>live,(id,b)=>output.push([id,b?.id]))
  assert.equal(max,3)
  assert.deepEqual(output,[[1,1],[2,undefined],[3,undefined]])
})
