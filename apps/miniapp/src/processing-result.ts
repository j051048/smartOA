import type { Receipt } from '../../shared/claim-receipt'
export { claimReceipt, type ClaimAction, type Receipt } from '../../shared/claim-receipt.ts'
import { leaveStages, type Leave, type LeaveRow } from './leaves.ts'
import type { BookingRow } from './venues'
import type { RepairRow } from './repairs'
import type { PurchaseDetail } from '../../shared/purchases'

export function leaveReceipt(row:LeaveRow & Partial<Pick<Leave,'events'>>):Receipt {
  const manager=row.approver || '部门负责人'
  const latest = row.events?.[row.events.length - 1]
  if (row.state === 'approved' && latest?.action === 'sendBack') {
    return {title:'销假已退回', next:row.applicant+' 核对返岗时间后重新申请销假',warn:true}
  }
  switch (row.state) {
    case 'pending': return {title:row.mine ? '请假申请已提交' : '本级审批通过',
      next:(leaveStages[row.stage] ? leaveStages[row.stage] + ' · ' : '') + manager + ' 审批'}
    case 'closing': return {title:'销假申请已提交', next:manager+' 确认返岗时间'}
    case 'returned': return {title:'请假已退回', next:row.applicant+' 修改后重提',warn:true}
    case 'approved': return {title:'请假已批准', next:row.applicant+' 返岗后申请销假'}
    case 'closed': return {title:'销假已确认', next:'请假流程已结束'}
    case 'withdrawn': return {title:'申请已撤回', next:'如有需要可重新申请'}
  }
}

export function bookingReceipt(row:BookingRow):Receipt {
  switch(row.state) {
    case 'pending': return {title:'预约已提交', next:'行政管理员审批，批准后方可使用'}
    case 'returned': return {title:'预约已退回', next:row.applicant+' 调整后重提',warn:true}
    case 'approved': return {title:'场馆已预约', next:row.venueName+' · 请按预约时间使用'}
    case 'cancelled': return {title:'预约已取消', next:'原时段已释放'}
    case 'completed': return {title:'使用已结束', next:'本次预约已办结'}
    case 'expired': return {title:'申请已过期', next:'如有需要请重新预约',warn:true}
  }
}

export function repairReceipt(row:RepairRow):Receipt {
  const worker=row.worker || '维修人员'
  const names: Record<RepairRow['state'],string>={
    new:'行政管理员派单', assigned:worker+' 接单', checking:worker+' 检查并反馈',
    returned:worker+' 调整报价', working:worker+' 维修并反馈', paused:'行政管理员处理挂起事项',
    pricing:(row.approver || '报价审批人')+' 审核费用', accepting:row.applicant+' 验收维修结果',
    closed:'维修验收完成', draft:row.applicant+' 继续填写报账单', submitted:'请到报账详情查看审批进度', rejected:'维修流程已终止',
  }
  return {title:'工单已更新',next:names[row.state],warn:['returned','rejected','paused'].includes(row.state)}
}

export function purchaseReceipt(row:PurchaseDetail):Receipt {
  const steps:Record<PurchaseDetail['state'],string>={
    pending:'部门负责人审批',contract:row.person+' 提交采购合同',review:'财务人员复核采购合同',
    active:'按批次办理到货验收、对账和报账',closed:'采购已结清',cancelled:'申请已撤销',rejected:'本次采购申请已退回',
  }
  const tasks:string[]=[]
  if(row.invoices.some(i=>i.credits?.some(c=>c.state==='pending'))) tasks.push('财务人员核对红冲材料')
  if(row.state==='active'){
    if(row.batches.some(b=>b.state==='pending')) tasks.push('验收人员确认到货')
    if(row.invoices.some(i=>i.state==='pending')) tasks.push('财务人员核对发票')
    if(row.invoices.some(i=>i.state==='verified' && !i.credits?.some(c=>c.state==='pending'))) tasks.push(row.person+' 转报账')
    if(row.invoices.some(i=>i.state==='claimed')) tasks.push('查看关联报账进度')
  }
  return {title:'采购单已更新',next:tasks.join('、') || steps[row.state],warn:row.state==='rejected'}
}
