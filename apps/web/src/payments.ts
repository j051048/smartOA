import { beijingToday } from './schedule.ts'
import { toCents } from './reimbursement.ts'

export const checkStates = {
  waiting: '待付款', pending: '待审批', ready: '待登记', paid: '待入账', posted: '已对平',
  reversing: '冲正待审', blocked: '暂停付款', mismatch: '金额异常',
}
export const itemStates = {
  pending: '待审批', ready: '待登记', rejected: '已退回', failed: '付款失败',
  paid: '已付款', posted: '已入账', reversing: '冲正待审', reversed: '已冲正',
}
export const batchStates = { pending: '待审批', approved: '已批准', rejected: '已退回' }
export interface PayClaim {
  id: number; claimNo: string; archiveNo: string; title: string; unitId: number; unitName: string
  submitterId: number; submitterName: string; archivedAt: string; projectCode: string; amountCents: number
  budgetCents: number; paidCents: number; voucherCents: number; status: keyof typeof checkStates; issue: string; selectable: boolean
}
export interface PayBatch {
  id: number; batchNo: string; unitId: number; unitName: string; creatorName: string; cashierId: number
  cashierName: string; approverName: string; decisionName: string; totalCents: number; state: keyof typeof batchStates
  version: number; note: string; opinion: string; createdAt: string; canApprove: boolean; items: PayItem[]
}
export interface PayItem {
  id: number; revisionId: number; claimNo: string; archiveNo: string; title: string; submitterName: string
  amountCents: number; state: keyof typeof itemStates; version: number; bankRef: string; paidOn: string
  receiptName: string; reverseReason: string; reverseOn: string; reverseRef: string
  canPay: boolean; canUpload: boolean; canPost: boolean; canReverse: boolean; canReview: boolean; canDownload: boolean
}
export interface PayVoucher {
  id: number; itemId: number; voucherNo: string; entryDate: string; direction: 1 | -1; amountCents: number
  debitCode: string; creditCode: string; summary: string; actorName: string; originalNo: string
}
export interface PayBoard {
  cashiers: { id: number; name: string }[]
  claims: PayClaim[]
  batches: PayBatch[]
  vouchers: PayVoucher[]
  events: { batchId: number; itemId: number | null; actorName: string; action: string; note: string; createdAt: string }[]
}

export const batchLimit = 50
export const timestamp = (value: string) => new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
export const exception = (row: PayClaim) => !!row.issue || row.status === 'blocked' || row.status === 'mismatch'
export const sumCents = (rows: PayClaim[]) => rows.reduce((n, row) => n + row.amountCents, 0)
export function cashierChoices(board: PayBoard, selected: PayClaim[], self: number) {
  const excluded = new Set([self, ...selected.map(row => row.submitterId)])
  return board.cashiers.filter(person => !excluded.has(person.id))
}
export function selectionError(row: PayClaim, self: number, chosen: PayClaim[]) {
  if (!row.selectable || row.status !== 'waiting') return row.issue || '该单据暂时无法付款'
  if (row.submitterId === self) return '请其他财务为本人申请组批'
  if (chosen.some(c => c.id === row.id)) return '已勾选此单据'
  if (chosen.length && chosen[0].unitId !== row.unitId) return '每批只可选择同一部门'
  if (chosen.length >= batchLimit) return '每批最多 50 笔'
  return ''
}
export function actionLabel(batch: PayBatch) {
  if (batch.canApprove) return '审批批次'
  const result = new Set<string>()
  for (const i of batch.items) {
    if (i.canReview) result.add('复核冲正')
    if (i.canPay) result.add('登记付款')
    if (i.canUpload) result.add('上传回单')
    if (i.canPost) result.add('生成凭证')
  }
  return [...result].join('、')
}
export function paymentActions(item: PayItem) {
  const actions: { key: 'register' | 'receipt' | 'post' | 'reverse' | 'review'; name: string }[] = []
  if (item.canPay) actions.push({ key: 'register', name: '登记付款' })
  if (item.canUpload) actions.push({ key: 'receipt', name: '上传回单' })
  if (item.canPost) actions.push({ key: 'post', name: '生成凭证' })
  if (item.canReverse) actions.push({ key: 'reverse', name: '申请冲正' })
  if (item.canReview) actions.push({ key: 'review', name: '复核冲正' })
  return actions
}
export type PayOperation = ReturnType<typeof paymentActions>[number]['key']
export function paymentForm() {
  return { date: beijingToday(), bankRef: '', bankAmount: '', success: true, reason: '', approve: true,
    opinion: '', debitCode: '', creditCode: '', summary: '', file: undefined as File | undefined }
}
export function operationBody(key: PayOperation, item: PayItem, f: ReturnType<typeof paymentForm>) {
  const { version } = item
  if (!paymentActions(item).some(action => action.key === key)) return
  switch (key) {
    case 'register':
    case 'review': {
      if (key === 'register' && !f.success) return { version, success: false, reason: f.reason.trim() }
      if (key === 'review' && !f.approve) return { version, approve: false, opinion: f.opinion.trim() }
      const bankAmountCents = toCents(f.bankAmount ?? '')
      if (!bankAmountCents || bankAmountCents !== item.amountCents) return
      return key === 'register'
        ? { version, success: true, bankAmountCents, bankRef: f.bankRef.trim(), paidOn: f.date }
        : { version, approve: true, bankAmountCents, opinion: f.opinion.trim(), reverseOn: f.date, reverseRef: f.bankRef.trim() }
    }
    case 'receipt': {
      if (!f.file || !f.file.size || f.file.size > 5 * 1024 * 1024 || !/\.(pdf|png|jpe?g)$/i.test(f.file.name)) return
      const body = new FormData()
      body.set('file', f.file)
      body.set('version', String(version))
      return body
    }
    case 'post':
      return { version, entryDate: f.date, debitCode: f.debitCode.trim(), creditCode: f.creditCode.trim(), summary: f.summary.trim() }
    case 'reverse':
      return { version, reason: f.reason.trim() }
  }
}
