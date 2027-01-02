import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ApiError, errorText, request } from './api.ts'
import { validEvidence, type Evidence } from './contract-review.ts'
import type { Claim } from './office'
import { formatAmount } from './reimbursement.ts'
import { currentReviewError, reviewFailureNotice } from './risk-center.ts'
import { createReadGuard } from './scoped-read.ts'

export const groups = { completeness: '材料齐套', amount: '金额', date: '日期', party: '交易主体' }
export const kinds = { invoice: '发票', receipt: '签收单', contract: '合同', approval: '采购审批单', minutes: '会议纪要', unknown: '类型待核实' }
export const fields = { kind: '材料类型', amountCents: '金额（元）', date: '日期', buyer: '采购方', seller: '供应方' }
export const states = { not_run: '尚未识别', running: '识别中', ready: '已识别', failed: '识别失败' }
export type Group = keyof typeof groups
export type Field = keyof typeof fields
export type Finding = {
  group: Group; code: string; level: 'high' | 'medium' | 'manual'
  message: string; attachments: number[]; field: Field | null
}
export type JointDoc = {
  id: number; name: string; code: string; label: string; state: keyof typeof states
  kind: keyof typeof kinds; pages: number; amountCents: number | null; limit: boolean
  date: string | null; buyer: string | null; seller: string | null; evidence: (Evidence & { field: Field })[]
  notices: string[]; corrected: string[]; contractReviewed: boolean; duplicateOf: number | null
}
type Requirement = { code: string; label: string; min: number; max: number; submitted: number; verified: number }
type Note = { id: number; actor: string; createdAt: string; note: string; token: string }
export type JointResult = {
  status: 'not_run' | 'running' | 'ready'; claimAmountCents: number; ruleVersion: number; policyName: string
  editVersion: number; token: string; canConfirm: boolean; confirmed: boolean; history: Note[]
  documents: JointDoc[]; requirements: Requirement[]; findings: Finding[]; differentEngineCount?: number
}

export function jointPendingMessage(report: JointResult, archived: boolean) {
  if (report.status === 'running') return '正在核验各份材料，完成后会自动更新。'
  if (report.status !== 'not_run') return ''
  if (report.differentEngineCount) {
    const why = report.differentEngineCount + ' 份材料的核验结果来自其他版本的识别引擎，无法直接用于本次补正建议。'
    return why + (archived ? '请在电子档案中查看归档时的审核记录。' : '请点击「重新核验」，完成后再查看补正建议。')
  }
  return archived ? '当前版本缺少联合审核结果，暂时无法生成补正建议。请在电子档案中查看归档时的审核记录。'
    : '点击「开始核验」检查内容、份数和跨材料差异。'
}

export function shown(doc: JointDoc, key: Field) {
  if (key === 'kind') return doc.state === 'ready' ? kinds[doc.kind] : states[doc.state]
  if (key === 'amountCents') return doc.amountCents === null ? '—' : (doc.limit ? '上限 ' : '') + formatAmount(doc.amountCents)
  return doc[key] || '—'
}

export function shortage(r: Requirement, report: JointResult) {
  if (report.status !== 'ready') return false
  return r.submitted < r.min || r.submitted > r.max || r.verified < r.min && report.findings.some(f =>
    f.code === 'joint_missing' && report.documents.some(d => d.code === r.code && f.attachments.includes(d.id)))
}

export function countLabel(r: Requirement, report: JointResult) {
  if (report.status !== 'ready') return '待核验'
  if (r.submitted > r.max) return '超出上限'
  if (r.submitted < r.min) return '少交 ' + (r.min - r.submitted) + ' 份'
  if (shortage(r, report)) return '需补齐有效材料'
  if (r.verified < r.submitted) return '待核对'
  return r.min === 0 && !r.submitted ? '选交' : '份数满足'
}

export function marksFor(doc: JointDoc, findings: Finding[]) {
  return doc.evidence.map((e, i) => {
    const related = findings.filter(f => f.field === e.field && f.attachments.includes(doc.id))
    const level = related.some(f => f.level === 'high') ? 'high' as const
      : related.length || e.confidence < .85 ? 'medium' as const : 'low' as const
    return { key: e.field + '-' + i, e, finding: { code: e.field, title: fields[e.field], level } }
  })
}

const natural = (n: number) => Number.isSafeInteger(n) && n >= 0
const validToken = (value: string) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const text = (v: string) => typeof v === 'string' && !!v.trim()
const strings = (a: string[]) => Array.isArray(a) && a.every(text)

export function validateJoint(r: JointResult, claim: Claim) {
  const ids = new Map(claim.attachments.map(d => [d.id, d]))
  const seen = new Set(ids.keys())
  if (!['not_run', 'running', 'ready'].includes(r.status) || r.claimAmountCents !== claim.amountCents
    || r.ruleVersion !== claim.ruleVersion || r.policyName !== claim.policyName || !natural(r.editVersion)
    || !validToken(r.token) || typeof r.confirmed !== 'boolean' || typeof r.canConfirm !== 'boolean'
    || r.canConfirm && (r.status !== 'ready' || r.confirmed)
    || !Array.isArray(r.history) || !r.history.every(n => natural(n.id) && n.id > 0 && validToken(n.token)
      && text(n.actor) && text(n.note) && Number.isFinite(Date.parse(n.createdAt)))
    || r.confirmed && !r.history.some(n => n.token === r.token)
    || !Array.isArray(r.documents) || r.documents.length !== ids.size || !r.documents.every(d =>
      seen.delete(d.id) && d.code === ids.get(d.id)?.code && d.name === ids.get(d.id)?.name
      && text(d.label) && Object.hasOwn(states, d.state) && Object.hasOwn(kinds, d.kind)
      && natural(d.pages) && d.pages <= 30 && (d.state !== 'ready' || d.pages > 0)
      && (d.amountCents === null || natural(d.amountCents)) && typeof d.limit === 'boolean'
      && [d.buyer, d.seller, d.date].every(v => v === null || typeof v === 'string')
      && (d.duplicateOf === null || d.id !== d.duplicateOf && ids.has(d.duplicateOf))
      && strings(d.corrected) && strings(d.notices) && typeof d.contractReviewed === 'boolean'
      && Array.isArray(d.evidence) && d.evidence.every(e => Object.hasOwn(fields, e.field) && validEvidence(e, d.pages)))
    || r.differentEngineCount !== undefined && (!natural(r.differentEngineCount) || !r.differentEngineCount
      || r.status === 'ready' || r.differentEngineCount > r.documents.filter(d => d.state === 'not_run').length)
    || !Array.isArray(r.requirements) || !r.requirements.every(c => text(c.code) && text(c.label)
      && [c.min, c.max, c.submitted, c.verified].every(natural) && c.min <= c.max && c.verified <= c.submitted)
    || !Array.isArray(r.findings) || !r.findings.every(f => text(f.code) && Object.hasOwn(groups, f.group)
      && ['high', 'medium', 'manual'].includes(f.level) && text(f.message) && (f.field === null || Object.hasOwn(fields, f.field))
      && Array.isArray(f.attachments) && f.attachments.every(id => ids.has(id))))
    throw new ApiError('联合审核与当前报账版本不符，请重新读取。')
  return r
}

export function confirmation(report: JointResult, token: string, note: string) {
  const value = note.trim()
  if (report.status !== 'ready' || !report.canConfirm || report.confirmed || token !== report.token
    || !value || [...value].length > 500) return null
  return { token, note: value }
}

// 人工意见锁定首次输入时核对的结果。票据或合同更新后保留草稿，不自动将它带入新版本。
export function useJointReview(claim: Claim) {
  const root = 'claims/' + claim.id + '/joint-review'
  const guard = createReadGuard()
  const result = shallowRef<JointResult>()
  const failure = ref('')
  const note = ref('')
  const draftToken = ref('')
  const stale = computed(() => !!note.value.trim() && draftToken.value !== result.value?.token)
  const operation = ref<'read' | 'run' | 'confirm'>()
  const submitting = computed(() => operation.value === 'confirm' || operation.value === 'run')
  const target = computed(() => ({ key: result.value?.token ?? '', revisionId: claim.id, baseId: result.value?.editVersion ?? 0 }))
  const notice = ref<ReturnType<typeof reviewFailureNotice>>()
  const error = computed(() => currentReviewError(notice.value, target.value))
  const body = computed(() => result.value && confirmation(result.value, draftToken.value, note.value))
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false

  function draft(value: string) {
    if (!note.value.trim() || !value.trim()) draftToken.value = result.value?.token ?? ''
    note.value = value
    notice.value = undefined
  }

  async function load(action: 'read' | 'run' | 'confirm' = 'read', confirmedArchiveToken?: string) {
    if (guard.released()) return
    if (action === 'run' && claim.archiveNo && (!confirmedArchiveToken || confirmedArchiveToken !== result.value?.token)) return
    if (submitting.value) { if (action === 'read') pending = true; return }
    const confirm = action === 'confirm'
    const payload = confirm ? body.value : action === 'run'
      ? claim.archiveNo ? { archiveToken: confirmedArchiveToken } : {} : undefined
    if (action !== 'read' && (operation.value || !payload || result.value?.status === 'running')) return
    clearTimeout(timer)
    const ticket = guard.begin()
    const current = target.value
    operation.value = action
    failure.value = ''
    notice.value = undefined
    try {
      const response = await request<JointResult>(root + (confirm ? '/confirm' : ''), payload ?? undefined, undefined, ticket.signal)
      if (!guard.accepts(ticket)) return
      const next = validateJoint(response, claim)
      if (confirm && (!next.confirmed || !next.history.some(n => n.token === current.key && n.note === note.value.trim())))
        throw new ApiError('请重新读取并确认意见是否已保存。', true)
      result.value = next
      if (confirm) draft('')
      if (next.status === 'running') timer = setTimeout(() => void load(), 3000)
      return true
    } catch (err) {
      if (guard.accepts(ticket)) {
        if (confirm && err instanceof ApiError && err.status === 400)
          notice.value = reviewFailureNotice(errorText(err), current)
        else {
          result.value = undefined
          failure.value = errorText(err) + (confirm ? ' 请重新读取，核对最新结果及保存状态。' : '')
        }
      }
    } finally {
      if (guard.accepts(ticket)) {
        operation.value = undefined
        if (pending) { pending = false; void load() }
      }
    }
  }
  onScopeDispose(() => { clearTimeout(timer); guard.cancel() })
  return { result, failure, error, operation, submitting, note, stale, body, draft, load }
}
