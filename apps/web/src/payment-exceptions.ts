import { exception, type PayBatch, type PayBoard, type PayClaim, type PayItem } from './payments.ts'

export const caseLabels = {
  budget: '缺预算流水', mismatch: '账实不符', risk: '风险跟进', travel: '差旅核销',
  cashier: '出纳缺位或回避', failed: '付款失败', manual: '待重新核对',
  bank: '待核实付款', receipt: '待补回单', post: '待入账', reversing: '冲正待审',
}
type Kind = keyof typeof caseLabels
type Attempt = { batch: PayBatch; item: PayItem }
export interface PaymentCase {
  row: PayClaim
  reasons: Kind[]
  owner: string
  next: string
  attempt?: Attempt
  action?: 'waiting' | 'register' | 'receipt' | 'post' | 'review'
}

// One worklist row per archived revision. Only the latest attempt can be actionable.
// Previous failures and reversals remain available in the original batch ledger.
export function paymentCases(board: PayBoard, self: number) {
  const attempts = new Map<number, Attempt>()
  for (const batch of board.batches) for (const item of batch.items) {
    const last = attempts.get(item.revisionId)
    if (!last || item.id > last.item.id) attempts.set(item.revisionId, { batch, item })
  }
  const cashiers = new Set(board.cashiers.filter(c => c.id !== self).map(c => c.id))
  const cases: PaymentCase[] = []
  for (const row of board.claims) {
    const attempt = attempts.get(row.id)
    const item = attempt?.item
    const batch = attempt?.batch
    const reasons: Kind[] = []
    function add(kind: Kind, owner: string, next: string, action?: PaymentCase['action']) {
      cases.push({ row, attempt, reasons: [...reasons, kind], owner, next, action })
    }
    if (row.status === 'mismatch' || (row.budgetCents !== row.amountCents && row.budgetCents !== 0)) {
      if (row.budgetCents === 0) reasons.push('budget')
      add('mismatch', '财务复核', row.issue || '预算扣减与报账金额不一致，请逐项核对原件和流水。')
    } else if (row.budgetCents === 0) {
      add('budget', '预算负责人', '核查原预算占用、扣减和线下付款记录。核清前暂停付款，不补造流水。')
    } else if (exception(row)) {
      // Only the explanation comes from issue text. Never infer a write permission from it.
      if (row.issue?.includes('差旅')) add('travel', '差旅经办财务', row.issue)
      else add('risk', '财务复核', row.issue || '付款暂停，请在原单核对审核及跟进记录。')
    } else if (row.status === 'waiting') {
      const failed = item?.state === 'failed'
      const manual = item?.state === 'rejected' || item?.state === 'reversed' || !!row.dispatchReason
      const noCashier = !cashiers.size || (cashiers.size === 1 && cashiers.has(row.submitterId))
      const verify = failed ? '查原批次的失败原因，先核实银行未扣款。'
        : item?.state === 'reversed' ? '核对冲正流水与退款结果。'
        : item?.state === 'rejected' ? '先核对原批次的退回意见。' : ''
      if (!row.selectable || (item && !['failed', 'rejected', 'reversed'].includes(item.state))) {
        add('mismatch', '财务复核', '原单与最近付款明细需核查，请刷新并核对付款记录。')
      } else if (noCashier || row.submitterId === self) {
        if (failed) reasons.push('failed')
        if (manual && !failed) reasons.push('manual')
        add('cashier', noCashier ? '学校管理员' : '其他财务人员', verify + (noCashier
          ? '请配置与制单人、申请人不同的在岗出纳，完成后刷新台账。'
          : '申请人不能为本人制单，请其他财务核对办理。'))
      } else if (failed || manual) {
        add(failed ? 'failed' : 'manual', '财务制单人', (verify || row.dispatchReason) +
          '确认仍需支付后再手动组批，须经校领导审批。', 'waiting')
      }
    } else if (row.status !== 'posted' && row.status !== 'pending') {
      if (!item || !batch || item.state !== row.status || item.amountCents !== row.amountCents || batch.state !== 'approved') {
        add('mismatch', '财务复核', '归档单与付款批次不一致，请刷新并核对明细。')
      } else if (row.status === 'ready') {
        add('bank', '出纳 · ' + batch.cashierName, '先核对银行结果。扣款情况不明时，暂不登记、不重付。',
          item.canPay ? 'register' : undefined)
      } else if (row.status === 'paid' && !item.receiptName) {
        add('receipt', '出纳 · ' + batch.cashierName, '已登记付款，请核对流水并上传对应银行回单。',
          item.canUpload ? 'receipt' : undefined)
      } else if (row.status === 'paid') {
        add('post', '独立会计', '回单已关联，由符合回避要求的财务核对回单后入账。', item.canPost ? 'post' : undefined)
      } else if (row.status === 'reversing') {
        add('reversing', batch.approverName || '校领导', '待校领导核实冲正依据和实际退款结果。', item.canReview ? 'review' : undefined)
      }
    }
  }
  return cases
}

export function caseCounts(cases: PaymentCase[]) {
  const counts = new Map<Kind, number>()
  for (const entry of cases) for (const kind of entry.reasons) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  return Object.entries(caseLabels).map(([key, label]) => ({ key, label, count: counts.get(key as Kind) ?? 0 }))
}
