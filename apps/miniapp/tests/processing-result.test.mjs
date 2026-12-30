import test from 'node:test'
import assert from 'node:assert/strict'
import { claimReceipt, leaveReceipt, bookingReceipt, repairReceipt, purchaseReceipt } from '../src/processing-result.ts'
import { positions, correctionItems, returnOpinion } from '../src/correction-items.ts'

const labels=['部门负责人','财务人员','分管领导','校领导']
const step=(stage,name,state='pending',kind='primary')=>({stage,name,state,kind})
const active={state:'in_review',revision:2,stage:2,budget:{state:'held'},submitterName:'刘老师',
  flow:{steps:[step(1,'主任','approved'),step(2,'王会计','approved'),step(2,'许会计','pending','co'),
    step(2,'张会计','pending','added'),step(4,'校长','waiting')]}}

test('只显示当前节点未签署的办理人，支持加签、会签、交接与跨级',()=>{
  const first=claimReceipt(active,labels,'approved')
  assert.equal(first.next,'财务人员 · 许会计（会签）、张会计（加签） 待办理')
  assert.match(first.note,/1\/3/)
  const after={...active,stage:4,flow:{steps:[step(4,'临时代理')]}}
  assert.equal(claimReceipt(after,labels).next,'校领导 · 临时代理 待办理')
  assert.equal(claimReceipt({...active,flow:undefined},labels,'submitted').title,'补件已重新提交')
  assert.equal(claimReceipt({...active,flow:undefined},labels).next,'财务人员 待办理')
})

test('退回只显示当前版本的原因，已归档无下一审批人且不暗示已付款',()=>{
  const result=claimReceipt({...active,state:'rejected',canResubmit:true,records:[
    {revision:1,opinion:'旧问题',decision:'rejected'},{revision:2,opinion:'核对发票',decision:'rejected'}]},labels)
  assert.equal(result.note,'核对发票')
  assert.match(result.next,/刘老师/)
  const done=claimReceipt({...active,state:'archived',budget:{state:'spent'}},labels)
  assert.doesNotMatch(done.next,/待办理/)
  assert.match(done.note,/预算已扣减，付款以财务登记为准/)
})

test('逐项补正定位按本版材料序号绑定，非本版、错误或缺少引用不猜位置',()=>{
  const previous={revision:2,state:'rejected',attachments:[{id:32,name:'票据.pdf',label:'凭证'},{id:11,name:'签收.pdf',label:'凭证'}]}
  const opinion=returnOpinion([{file:2,text:'核对签收金额',position:{page:1,line:3}},{file:0,text:'补发票'}],'  说明差额。  ')
  const items=(opinion)=>correctionItems({...previous,records:[{revision:1,decision:'rejected',opinion:'无效'},{revision:2,decision:'rejected',opinion}]})
  assert.deepEqual(items(opinion),[
    {index:1,text:'核对签收金额',explicit:true,attachmentId:11,page:1,line:3},
    {index:2,text:'补发票',explicit:true},{index:3,text:'说明差额',explicit:false}])
  assert.ok(items('【补正1·材料8】补正').every(i=>!i.explicit && !i.attachmentId))
  assert.deepEqual(items('请核实凭证金额 12.50 元；请核对签收.pdf').map(i=>i.attachmentId),[undefined,11])
  assert.deepEqual(correctionItems({...previous,records:[{revision:1,decision:'rejected',opinion}]}),[])
})

test('可选定位点只取选中材料的识别证据，合并同一行，不为手工行生成坐标',()=>{
  const e={page:1,line:4,box:[0,0,1,1],field:'购买方'}
  const finance={documents:[{id:11,state:'ready',evidence:[e],lines:[e,{line:0,page:1,box:[]}]}]}
  const contracts={documents:[{id:12,state:'ready',analysis:{findings:[{title:'金额',evidence:[e]}]}}]}
  assert.deepEqual(positions(11,finance,contracts),[{label:'购买方',page:1,line:4}])
  assert.equal(positions(12,finance,contracts)[0].label,'金额')
  assert.deepEqual(positions(13,finance,contracts),[])
})

test('请假、场馆、维修、采购按实际状态提示接下来要做什么',()=>{
  assert.equal(leaveReceipt({state:'closing',approver:'陈主任'}).next,'陈主任 确认返岗时间')
  assert.equal(bookingReceipt({state:'cancelled'}).next,'原时段已释放')
  assert.equal(repairReceipt({state:'pricing',approver:'周老师'}).next,'周老师 审核费用')
  assert.equal(purchaseReceipt({state:'active',batches:[{state:'pending'}],invoices:[{state:'pending'}]}).next,
    '验收人员确认到货、财务人员核对发票')
})
