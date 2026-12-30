import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ApiError, errorText, request } from './api.ts'
import type { Claim } from './office'
import { createReadGuard } from './scoped-read.ts'
import { validEvidence } from './contract-review.ts'
import type { ThresholdBasis } from './reimbursement'

export interface Source { page: number; confidence: number; line: number; box: number[] | null }
export interface Line extends Source {
  name: string
  quantity: string | null
  unitPriceCents: number | null
  unitPrice: string | null
  taxCents: number | null
  taxRate: string | null
  amountCents: number | null
  evidence: string
}
export interface DocumentReview {
  id: number
  state: 'not_run' | 'running' | 'ready' | 'failed' | 'skipped'
  kind: 'invoice' | 'receipt' | 'unknown'
  engine: string | null
  pages: number
  cached: boolean
  number: string | null
  invoiceCode: string | null
  totalCents: number | null
  netCents: number | null
  taxCents: number | null
  date: string | null
  buyer: string | null
  seller: string | null
  lines: Line[]
  evidence: (Source & { field: string; value: string; text: string })[]
}
export interface Issue {
  code: string
  level: 'warning' | 'manual_review'
  message: string
  attachmentId: number | null
  page: number | null
}
export type Delta = { field: string; lineIndex: number | null; before: string | null; after: string | null }
export type Edit = {
  version: number; attachmentId: number; actor: string; createdAt: string; reason: string; changes: Delta[]
}
export interface Result {
  status: 'not_run' | 'running' | 'warning' | 'manual_review'
  requiresManualReview: true
  thresholdCents: number
  thresholdBasis: ThresholdBasis
  updatedAt: string | null
  claimAmountCents: number
  invoiceTotalCents: number | null
  receiptTotalCents: number | null
  documents: DocumentReview[]
  issues: Issue[]
  editVersion: number
  canEdit: boolean
  sourceToken: string
  history: Edit[]
}

export function atLimit(price: number | null, threshold: number) {
  return price !== null && price >= threshold
}
export function lineWarning(line: Line, policy: Pick<Result, 'thresholdBasis' | 'thresholdCents'>) {
  return atLimit(policy.thresholdBasis === 'line_amount' ? line.amountCents : line.unitPriceCents, policy.thresholdCents)
}

const validAmount = (amount: number | null) => amount === null || Number.isSafeInteger(amount)
function validSource(source: Source, text: string, pages: number) {
  if (!source.line && source.box == null)
    return Number.isInteger(source.page) && source.page > 0 && source.page <= pages &&
      Number.isFinite(source.confidence) && source.confidence >= 0 && source.confidence <= 1
  return !!source.box && validEvidence({ ...source, text, box: source.box }, pages)
}

export function validVoucher(doc: DocumentReview) {
  return validAmount(doc.totalCents)
    && Number.isSafeInteger(doc.pages) && doc.pages >= 0 && doc.pages <= 6
    && (doc.state !== 'ready' || doc.pages > 0)
    && Array.isArray(doc.evidence) && doc.evidence.every(e => validSource(e, e.text, doc.pages))
    && Array.isArray(doc.lines) && doc.lines.every(line =>
      (validSource(line, line.evidence, doc.pages) || (line.page === 0 && line.line === 0 && line.confidence === 0
        && Array.isArray(line.box) && !line.box.length && line.evidence === '人工补录（无原文定位）'))
      && validAmount(line.unitPriceCents) && validAmount(line.amountCents))
}

// 只展示与当前报账版本相符的凭证，下载也只使用详情中已获授权的附件。
export function validate(result: Result, claim: Claim) {
  const ids = new Set(claim.attachments.map(file => file.id))
  if (result.requiresManualReview !== true || result.claimAmountCents !== claim.amountCents
    || !['not_run', 'running', 'warning', 'manual_review'].includes(result.status)
    || !Number.isSafeInteger(result.thresholdCents) || result.thresholdCents <= 0
    || !['unit_price', 'line_amount'].includes(result.thresholdBasis ?? 'unit_price')
    || !validAmount(result.invoiceTotalCents) || !validAmount(result.receiptTotalCents)
    || !Array.isArray(result.issues) || !result.issues.every(issue =>
      ['warning', 'manual_review'].includes(issue.level) && typeof issue.message === 'string'
      && (issue.attachmentId === null || ids.has(issue.attachmentId)))
    || result.history !== undefined && (!Array.isArray(result.history) || !Number.isSafeInteger(result.editVersion)
      || result.editVersion < 0 || !result.history.every(edit => ids.has(edit.attachmentId)
        && Number.isSafeInteger(edit.version) && edit.version > 0 && edit.version <= result.editVersion
        && Array.isArray(edit.changes) && typeof edit.reason === 'string'))
    || !Array.isArray(result.documents) || !result.documents.every(doc => ids.delete(doc.id) && validVoucher(doc))
    || ids.size && ['warning', 'manual_review'].includes(result.status)) {
    throw new ApiError('复核结果与报账详情不符，请重新打开单据。')
  }
  return result
}

// 每个抽屉、用户及单据版本独立创建。轮询只读，失败后也不自动重发 POST。
export function useFinanceReview(claim: Claim) {
  const guard = createReadGuard()
  const result = shallowRef<Result>()
  const failure = ref('')
  const operation = ref<'read' | 'run' | null>(null)
  const running = computed(() => operation.value === 'run' || result.value?.status === 'running')
  const busy = computed(() => !!operation.value || running.value)
  let timer: ReturnType<typeof setTimeout> | undefined

  async function load(run = false) {
    if (operation.value || (run && running.value) || guard.released()) return
    clearTimeout(timer)
    const ticket = guard.begin()
    operation.value = run ? 'run' : 'read'
    failure.value = ''
    try {
      const value = await request<Result>('claims/' + claim.id + '/review', run ? {} : undefined, undefined, ticket.signal)
      if (!guard.accepts(ticket)) return
      result.value = validate(value, claim)
      if (value.status === 'running') timer = setTimeout(() => void load(), 3000)
    } catch (err) {
      if (guard.accepts(ticket)) {
        result.value = undefined
        failure.value = errorText(err)
      }
    } finally {
      if (guard.accepts(ticket)) operation.value = null
    }
  }
  onScopeDispose(() => {
    clearTimeout(timer)
    guard.cancel()
  })
  return { result, failure, running, busy, load }
}
