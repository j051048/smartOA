import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ApiError, documentPage, errorText, request, type PageSource } from './api.ts'
import type { Claim } from './office'
import { createReadGuard } from './scoped-read.ts'

export const codes = ['imbalance', 'exemption', 'payment', 'acceptance', 'warranty', 'jurisdiction'] as const
export const levels = { high: '高风险', medium: '中风险', low: '低风险', manual: '待核对' }
export const decisions = { confirmed: '确认', corrected: '纠正', dismissed: '排除' }
type Code = typeof codes[number]
type Choice = keyof typeof decisions
export type Evidence = { page: number; line: number; text: string; confidence: number; box: number[] }
export type Finding = {
  code: Code; title: string; level: keyof typeof levels; reason: string; suggestion: string; evidence: Evidence[]
}
type Analysis = {
  partyA: string | null; partyB: string | null; schoolRole: 'A' | 'B' | 'unknown'
  amountCents: number | null; notices: string[]; findings: Finding[]
}
type Status = 'not_run' | 'running' | 'ready' | 'failed'
type Entry = { code: Code; decision: Choice | ''; note: string }
export type ReviewDraft = { manual: boolean; summary: string; decisions: Entry[] }
type Review = ReviewDraft & { reviewer: string; reviewedAt: string }
export type ContractDoc = {
  id: number; taskId: number; attempt: number; state: Status; error: string | null; cached: boolean
  engine: string | null; pages: number; analysis: Analysis | null; review: Review | null
}
type Report = {
  status: Status; canReview: boolean; complete: boolean; scope: 'preview' | 'full' | 'summary'
  documents: ContractDoc[]
}

export function newDraft(): ReviewDraft {
  return { manual: false, summary: '', decisions: codes.map(code => ({ code, decision: '', note: '' })) }
}

const positive = (v: number) => Number.isSafeInteger(v) && v > 0
const unit = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1
const validStatus = (s: string) => ['not_run', 'running', 'ready', 'failed'].includes(s)
const validText = (text: string) => typeof text === 'string' && !!text.trim()

export function validEvidence(e: Evidence, pages: number) {
  return positive(e.page) && e.page <= pages && positive(e.line) && validText(e.text)
    && unit(e.confidence) && Array.isArray(e.box) && e.box.length === 4 && e.box.every(unit)
    && e.box[2] > e.box[0] && e.box[3] > e.box[1]
}

export function boxStyle([left, top, right, bottom]: number[]) {
  return { left: left * 100 + '%', top: top * 100 + '%',
    width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%' }
}

function validEntries(entries: Entry[]) {
  return Array.isArray(entries) && entries.length === codes.length
    && codes.every(code => entries.some(e => e.code === code && Object.hasOwn(decisions, e.decision)
      && typeof e.note === 'string' && [...e.note.trim()].length <= 300
      && (e.decision === 'confirmed' || !!e.note.trim())))
}

function validDocument(doc: ContractDoc, scope: Report['scope']) {
  const { analysis: a, review: r } = doc
  if (!validStatus(doc.state) || !Number.isSafeInteger(doc.pages) || doc.pages < 0 || doc.pages > 30
    || !Number.isSafeInteger(doc.attempt) || doc.attempt < 0
    || doc.state !== 'not_run' && !positive(doc.taskId)) return false
  if (r && (scope !== 'full' || !validText(r.reviewer) || !validText(r.summary)
    || !Number.isFinite(Date.parse(r.reviewedAt)) || typeof r.manual !== 'boolean'
    || !(r.manual ? r.decisions.length === 0 : validEntries(r.decisions)))) return false
  if (doc.state !== 'ready') return !a
  return validAnalysis(a, doc.pages, scope)
}

export function validAnalysis(a: Analysis | null, pages: number, scope: Report['scope'] = 'preview') {
  return !!a && Array.isArray(a.findings) && a.findings.length === codes.length
    && (scope === 'summary' || (a.amountCents === null || positive(a.amountCents))
      && ['A', 'B', 'unknown'].includes(a.schoolRole)
      && Array.isArray(a.notices) && a.notices.every(validText))
    && a.findings.every((item, i) => item.code === codes[i] && validText(item.title) && Object.hasOwn(levels, item.level)
      && validText(item.reason) && (scope === 'summary' || validText(item.suggestion)
        && Array.isArray(item.evidence) && item.evidence.length <= 120
        && (item.evidence.length > 0 || item.level === 'manual' || item.level === 'low')
        && item.evidence.every(e => validEvidence(e, pages))))
}

// 只接受属于当前报账版本的完整合同集合。预览和摘要不使用财务处置字段。
function validate(report: Report, claim: Claim) {
  const ids = new Set(claim.attachments.filter(f => f.code === 'contract').map(f => f.id))
  if (!ids.size || !validStatus(report.status) || !['preview', 'summary', 'full'].includes(report.scope)
    || typeof report.complete !== 'boolean' || typeof report.canReview !== 'boolean'
    || !Array.isArray(report.documents) || report.documents.length !== ids.size
    || !report.documents.every(doc => doc && ids.delete(doc.id) && validDocument(doc, report.scope))
    || report.scope === 'full' && report.complete !== report.documents.every(doc => !!doc.review))
    throw new ApiError('合同报告与当前报账版本不符，请重新读取。')
  return report
}

export function reviewBody(doc: ContractDoc, draft: ReviewDraft) {
  const summary = draft.summary.trim()
  if (doc.review || !positive(doc.taskId) || !Number.isSafeInteger(doc.attempt) || doc.attempt < 0
    || !summary || [...summary].length > 500 || doc.state === 'not_run') return null
  if (doc.state === 'ready' ? draft.manual || !validEntries(draft.decisions) : !draft.manual) return null
  return {
    taskId: doc.taskId, attempt: doc.attempt, manual: draft.manual, summary,
    decisions: draft.manual ? [] : draft.decisions.map(({ code, decision, note }) => ({ code, decision, note: note.trim() })),
  }
}

// 切单、重提、关闭抽屉都释放当前作用域。轮询只执行 GET，识别和复核均需明确操作。
export function useContractReview(claim: Claim, finance: boolean, assigned: boolean) {
  const guard = createReadGuard()
  const root = 'claims/' + claim.id + '/contracts'
  const report = shallowRef<Report>()
  const failure = ref('')
  const operation = ref<'read' | 'run' | 'submit'>()
  const editable = computed(() => finance && assigned && report.value?.scope === 'full' && report.value.canReview)
  const canRun = computed(() => finance && !operation.value && report.value?.scope === 'full' && report.value.status !== 'running'
    && !!report.value?.documents.some(d => !d.review && (d.state === 'failed' || d.state === 'not_run')))
  let timer: ReturnType<typeof setTimeout> | undefined

  async function load(run = false, target?: { doc: ContractDoc; draft: ReviewDraft }) {
    if (guard.released() || operation.value || (run && !canRun.value)) return
    const body = target ? reviewBody(target.doc, target.draft) : run ? {} : undefined
    if (target && (!body || !editable.value || !report.value?.documents.includes(target.doc))) return
    clearTimeout(timer)
    operation.value = target ? 'submit' : run ? 'run' : 'read'
    const ticket = guard.begin()
    failure.value = ''
    try {
      const path = target ? root + '/' + target.doc.id + '/review' : root
      const value = await request<Report>(path, body ?? undefined, undefined, ticket.signal)
      if (!guard.accepts(ticket)) return
      report.value = validate(value, claim)
      if (target && !value.documents.some(d => d.id === target.doc.id && d.review))
        throw new ApiError('未找到本次复核记录。')
      if (value.status === 'running') timer = setTimeout(() => void load(), 3000)
    } catch (err) {
      if (guard.accepts(ticket)) {
        report.value = undefined
        failure.value = errorText(err) + (target ? ' 请先重新读取，确认复核是否已保存。' : '')
      }
    } finally {
      if (guard.accepts(ticket)) operation.value = undefined
    }
  }
  onScopeDispose(() => {
    clearTimeout(timer)
    guard.cancel()
  })
  return { report, failure, operation, editable, canRun, load }
}

// 页图只使用当前授权响应生成的临时 URL，翻页或退出立即释放。
export type PageReader = (page:number, signal:AbortSignal)=>Promise<Blob>
export function usePageImage(claimId: number, fileId: number, source: PageSource | PageReader = false) {
  const guard = createReadGuard()
  const url = ref('')
  const failure = ref('')
  function clear() {
    if (url.value) URL.revokeObjectURL(url.value)
    url.value = ''
  }
  async function show(page: number) {
    if (guard.released()) return
    const ticket = guard.begin()
    clear()
    failure.value = ''
    try {
      const image = typeof source === 'function' ? await source(page,ticket.signal)
        : await documentPage(claimId, fileId, page, ticket.signal, source)
      if (guard.accepts(ticket)) url.value = URL.createObjectURL(image)
    } catch (err) {
      if (guard.accepts(ticket)) failure.value = errorText(err)
    }
  }
  onScopeDispose(() => { guard.cancel(); clear() })
  return { url, failure, show }
}
