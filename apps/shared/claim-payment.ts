/** Only the submitter can read the teacher-facing projection of an archived claim. */
export function canViewClaimPayment(claim: { state: string; submitterId: number },
                                   user?: { id: number; enabled: boolean; roles: readonly string[] }) {
  return !!user?.enabled && user.roles.includes('teacher') && claim.state === 'archived' && claim.submitterId === user.id
}

const states = ['waiting', 'pending', 'ready', 'paid', 'posted', 'failed', 'reversing', 'reversed', 'blocked', 'travel', 'disabled']
const date = (value: unknown): value is string => typeof value === 'string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(value)

export function paymentView(raw: unknown) {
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
  return { state, label, description, steps, tone: exception ? 'warning' : separate ? 'neutral' : paid ? 'complete' : 'pending' }
}
