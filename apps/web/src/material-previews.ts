import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ApiError, errorText, request } from './api.ts'
import type { Material } from './claim-drafts'
import type { ThresholdBasis } from './reimbursement'
import { validAnalysis, type ContractDoc } from './contract-review.ts'
import { validVoucher, type DocumentReview, type Edit, type Issue } from './finance-review.ts'
import { pollDelay, previewProgress } from '../../shared/preview-poll.ts'
import { createReadGuard } from './scoped-read.ts'
import { changedFields, layout, priceLocation } from './voucher.ts'
import type { ScanCandidate } from '../../shared/scan-fill'
import type { Editable } from '../../shared/voucher-lines'

export type Snapshot = Pick<Material, 'id' | 'name' | 'code'> & { reused: boolean; history: Edit[] }
export type Preview = Omit<Snapshot, 'reused'> & {
  taskId: number; version: number; state: 'running' | 'ready' | 'failed' | 'skipped'
  error: string | null; pages: number; voucher: DocumentReview | null; contract: ContractDoc['analysis']
  scan?: ScanCandidate[]
}
export type Report = {
  ruleVersion: number; riskVersion: number; thresholdCents: number; thresholdBasis: ThresholdBasis
  items: Preview[]; issues: Issue[]; invoiceTotalCents: number | null; receiptTotalCents: number | null
}

export function previewInput(files: Pick<Material, 'id' | 'code'>[], amount: number | null) {
  return { attachmentIds: files.map(f => f.id), materialCodes: files.map(f => f.code), amountCents: amount ?? 0 }
}
type Input = ReturnType<typeof previewInput>
export function validatePreview(data: Report, input: Input) {
  if (!Array.isArray(data.items) || data.items.length !== input.attachmentIds.length ||
      !data.items.every((v, i) => v.id === input.attachmentIds[i] && v.code === input.materialCodes[i]
        && ['running', 'ready', 'failed', 'skipped'].includes(v.state)
        && (v.state === 'skipped' || Number.isSafeInteger(v.taskId) && v.taskId > 0)
        && Array.isArray(v.history) && v.history.every(edit => edit.attachmentId === v.id && Array.isArray(edit.changes))
        && (v.state !== 'ready' || Number.isSafeInteger(v.pages) && v.pages > 0 && v.pages <= 30
          && Number.isSafeInteger(v.version) && v.version >= 0 && !!(v.contract || v.voucher)
          && (!v.contract || validAnalysis(v.contract, v.pages))
          && (!v.voucher || v.voucher.id === v.id && v.voucher.pages === v.pages && validVoucher(v.voucher))))
      || !Array.isArray(data.issues) || data.issues.some(i => i.attachmentId !== null && !input.attachmentIds.includes(i.attachmentId)))
    throw new ApiError('预审结果与当前材料不匹配，请重新读取。')
  return data
}

export function previewLayout(item: Preview, report: Report, amount: number) {
  const doc = item.voucher
  if (!doc || !['invoice', 'receipt'].includes(doc.kind) || item.contract) return
  return layout(doc, { ...report, history: item.history, claimAmountCents: amount })
}

export function correction(item: Preview, model: ReturnType<typeof previewLayout>,
  values: Record<string, string>, note: string, lines?: Editable[]) {
  if (item.state !== 'ready') throw new ApiError('请等待预审完成。')
  const reason = note.trim()
  if (!reason || [...reason].length > 500) throw new ApiError('请填写核对说明，最多 500 字。')
  const changes = item.voucher && model ? changedFields(item.voucher, model.items, values, lines) : []
  return { version: item.version, reason, changes }
}

export function warningLocation(item: Preview, report: Report) {
  if (!item.voucher || item.contract) return ''
  for (const issue of report.issues) {
    if (issue.attachmentId !== item.id) continue
    const location = priceLocation(issue, { documents: [item.voucher], thresholdCents: report.thresholdCents, thresholdBasis: report.thresholdBasis })
    if (location) return location.key
  }
  return ''
}

// One isolated view per draft. A new amount, replacement or reclassification cancels
// both the old poll and its scheduled successor. Retry flags never carry into a poll.
export function usePreviews(source: () => Input) {
  const guard = createReadGuard()
  const report = shallowRef<Report>()
  const error = ref('')
  const busy = ref(false)
  const running = computed(() => report.value?.items.some(i => i.state === 'running'))
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    clearTimeout(timer)
    guard.cancel()
    busy.value = false
  }
  const paused = () => typeof document !== 'undefined' && document.hidden ||
    typeof navigator !== 'undefined' && navigator.onLine === false
  function schedule(unchanged = 0, failures = 0) {
    if (!paused()) timer = setTimeout(() => void refresh(undefined, unchanged, failures), pollDelay(unchanged))
  }
  async function refresh(retryId?: number, poll?: number, failures = 0) {
    clearTimeout(timer)
    const input = source()
    if (!input.attachmentIds.length) return
    const ticket = guard.begin()
    error.value = ''
    busy.value = poll === undefined
    try {
      if (poll !== undefined && report.value && running.value) {
        const progress = await previewProgress(report.value.items,
          path => request(path, undefined, undefined, ticket.signal), failures)
        if (!guard.accepts(ticket)) return
        if (progress !== 'refresh') {
          schedule(poll + 1, progress === 'retry' ? failures + 1 : 0)
          return report.value
        }
      }
      const data = await request<Report>('material-previews', { ...input, retryId }, undefined, ticket.signal)
      if (!guard.accepts(ticket)) return
      report.value = validatePreview(data, input)
      if (running.value) schedule()
      return report.value
    } catch (err) {
      if (guard.accepts(ticket)) {
        report.value = undefined
        error.value = errorText(err)
      }
    } finally {
      if (guard.accepts(ticket)) busy.value = false
    }
  }
  watch(() => JSON.stringify(source()), () => {
    cancel()
    report.value = undefined
    error.value = ''
    if (source().attachmentIds.length) timer = setTimeout(() => void refresh(), 250)
  }, { immediate: true, flush: 'sync' })
  function resume() {
    if (!paused() && !busy.value && running.value) void refresh(undefined, 0)
    else if (paused() && running.value && !busy.value) cancel()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    document.addEventListener('visibilitychange', resume)
  }
  onScopeDispose(() => {
    cancel()
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  })
  return { report, error, busy, running, refresh }
}
