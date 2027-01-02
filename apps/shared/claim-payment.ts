/** Only the submitter can read the teacher-facing projection of an archived claim. */
export function canViewClaimPayment(claim: { state: string; submitterId: number },
                                   user?: { id: number; enabled: boolean; roles: readonly string[] }) {
  return !!user?.enabled && user.roles.includes('teacher') && claim.state === 'archived' && claim.submitterId === user.id
}

const states = ['waiting', 'pending', 'ready', 'paid', 'posted', 'failed', 'reversing', 'reversed', 'blocked', 'travel', 'disabled']
const date = (value: unknown): value is string => typeof value === 'string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(value)

function nextStep(state: string, receiptUploaded: boolean) {
  switch (state) {
    case 'waiting': return '下一步由财务安排付款'
    case 'pending': return '下一步由校领导审批付款批次'
    case 'ready': return '下一步由出纳登记付款结果'
    case 'paid': return receiptUploaded ? '下一步由会计入账' : '下一步由出纳补充银行回单'
    case 'posted': return '会计已入账'
    case 'failed': return '财务将重新核对付款'
    case 'reversing': return '原付款正在复核'
    case 'reversed': return '财务将重新安排付款'
    case 'blocked': return '财务正在核对付款条件'
    case 'travel': return '请到「差旅与借款」查看结算'
    default: return '请联系学校财务核实'
  }
}

export function paymentView(raw: unknown, amountCents?: number) {
  const { state, label, description, paidOn, entryDate, receiptUploaded } = (raw ?? {}) as Record<string, unknown>
  if (typeof state !== 'string' || !states.includes(state) || typeof label !== 'string' || !label.trim()
    || typeof description !== 'string' || !date(paidOn) || !date(entryDate) || typeof receiptUploaded !== 'boolean') {
    throw new Error('付款进度数据无效')
  }
  // A previous payment's dates and receipt must not look current after a reversal.
  const exception = ['failed', 'reversing', 'reversed', 'blocked'].includes(state)
  const separate = state === 'disabled' || state === 'travel'
  const posted = state === 'posted'
  const paid = posted || state === 'paid'
  const steps = exception || separate ? [] : [
    { name: '付款登记', done: paid, text: paid ? paidOn || '已登记' : '待登记' },
    { name: '银行回单', done: paid && receiptUploaded, text: paid && receiptUploaded ? '已上传' : '待上传' },
    { name: '会计入账', done: posted, text: posted ? entryDate || '已入账' : '待入账' },
  ]
  const amount = typeof amountCents === 'number' && Number.isSafeInteger(amountCents) && amountCents > 0
    ? (amountCents / 100).toFixed(2) : ''
  const note = state === 'failed' ? '这次付款未成功，原审批仍然有效。请等待财务处理，无需重复报账。'
    : state === 'reversing' ? '请等待复核结果，期间无需重新提交报账。'
    : state === 'reversed' ? '原付款已冲正，不代表收款成功。无需重复报账。'
    : state === 'blocked' ? '原审批仍然有效。如需补充信息，财务会联系你，无需重复报账。'
    : state === 'travel' ? '打开原差旅申请，核对抵扣、补付或还款金额。'
    : state === 'disabled' ? '学校未启用线上付款管理。'
    : state === 'ready' ? '已分配出纳，暂未登记付款结果。'
    : state === 'pending' ? '报账审批已经完成，付款批次仍需单独审批。'
    : description
  return { state, label, description: note, steps, amount, next: nextStep(state, receiptUploaded),
    tone: exception ? 'warning' : separate ? 'neutral' : posted ? 'complete' : 'pending' }
}
