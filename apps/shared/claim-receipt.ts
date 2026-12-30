import type { ClaimFlow } from './claim-flow'

type ReceiptClaim = {
  state: string; stage: number; revision: number; flow?: ClaimFlow | null
  submitterName: string; canResubmit: boolean; budget?: {state:string} | null
  records: {revision:number; decision:string; opinion:string}[]
}

export type Receipt = { title: string; next: string; note?: string; warn?: boolean }
export type ClaimAction = 'submitted' | 'approved' | 'rejected' | 'added'

// Determine the current queue from the server response, including joint signatures and reassigned slots.
export function claimReceipt(c: ReceiptClaim, labels: readonly string[], action?: ClaimAction): Receipt {
  const held = c.budget?.state === 'held' ? '经费已预占' : ''
  if (c.state === 'archived') return {
    title:'审批完成，已归档', next:'本次审批已结束', note:c.budget?.state === 'spent' ? '预算已扣减，付款以财务登记为准' : '付款以财务登记为准',
  }
  if (c.state === 'rejected') {
    const r=c.records.filter(r=>r.revision===c.revision && r.decision==='rejected').pop()
    const latest = c.canResubmit || action === 'rejected'
    return {title:latest ? '已退回补件' : '本版已退回', warn:true, next:latest ? '经办人 · '+c.submitterName+' 补正后重提' : '请查看最新版本的办理进度',
      note:[r?.opinion,c.budget?.state==='released'?'本版预算占用已释放':''].filter(Boolean).join(' · ')}
  }
  const pending=c.flow?.steps.filter(s=>s.stage===c.stage && s.state==='pending') ?? []
  const group=c.flow?.steps.filter(s=>s.stage===c.stage) ?? []
  const role=labels[c.stage-1] || '审批岗位'
  const names=pending.filter(s=>s.name).map(s=>s.name+(s.kind==='co'?'（会签）':s.kind==='added'?'（加签）':''))
  const signed=group.filter(s=>s.state==='approved').length
  const heading=action==='submitted' ? (c.revision>1?'补件已重新提交':'报账已提交') :
    action==='added' ? '已加签，本人仍需审批' : action==='approved' ? '你的审批已通过' : '正在审批'
  return {title:heading, next:role+(names.length?' · '+names.join('、'):'')+' 待办理',
    note:[group.length>1 ? '本环节已签 '+signed+'/'+group.length : '',held].filter(Boolean).join(' · ')}
}
