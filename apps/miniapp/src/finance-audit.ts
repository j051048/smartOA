import type { Claim, ClearanceStatus } from './office'
import type { ContractDocument, ContractReport, decisions } from './contracts'
import type { Adjustment, PreviewItem, PreviewReport, PreviewCorrection } from './material-previews'

type Policy = Pick<PreviewReport, 'thresholdBasis' | 'thresholdCents'>
type Voucher = NonNullable<PreviewItem['voucher']>
export type Bill = Voucher & {
  id: number; name: string; pages: number; declared: string
  state: 'not_run' | 'running' | 'ready' | 'failed' | 'skipped'
}
export type Finance = Pick<PreviewReport, 'thresholdBasis' | 'thresholdCents' | 'invoiceTotalCents' | 'receiptTotalCents' | 'issues'> & {
  status: 'not_run' | 'running' | 'warning' | 'manual_review'
  requiresManualReview: true; claimAmountCents: number; documents: Bill[]
  canEdit: boolean; sourceToken: string; editVersion: number
  history: { attachmentId: number; actor: string; createdAt: string; reason: string; changes: Adjustment[]; version: number }[]
}
export type Check = {
  key: string; token: string; title: string; level: 'receipt' | 'block' | 'explain' | 'info'
  messages: string[]; attachmentId: number | null
}
export const checkLabels = { verified: '已核实', manual: '已按原件核验', explained: '差异已查明',
  dismissed: '已核实排除误报', escalated: '移交后续处理', followed: '已跟进' }
export type Action = keyof typeof checkLabels
export type Clearance = ClearanceStatus & Policy & {
  items: Check[]
  history: (Policy & { item: Check; actor: string; createdAt: string; late: boolean; decision: Action; note: string })[]
}

const contractCodes = ['imbalance', 'exemption', 'payment', 'acceptance', 'warranty', 'jurisdiction']
export type Choice = keyof typeof decisions
export type ContractDraft = {
  summary: string; manual: boolean
  decisions: Record<string, { decision: Choice | ''; note: string }>
}
export type Task = ContractDocument & { taskId?: number; attempt?: number }

export function newContractDraft(): ContractDraft {
  const draft: ContractDraft = { summary: '', manual: false, decisions: {} }
  for (const code of contractCodes) draft.decisions[code] = { decision: '', note: '' }
  return draft
}

export function contractBody(report: ContractReport, doc: Task, draft: ContractDraft) {
  if (!report.canReview || report.scope !== 'full' || !report.documents.includes(doc) || doc.review ||
    !doc.taskId || !Number.isSafeInteger(doc.taskId) || doc.taskId < 1 || doc.attempt == null ||
    !Number.isSafeInteger(doc.attempt) || doc.attempt < 0 || doc.state === 'not_run') throw new Error('请先刷新并核对合同任务。')
  const summary = draft.summary.trim()
  if (!summary || summary.length > 500) throw new Error('请填写 1 至 500 字复核意见。')
  const manual = doc.state !== 'ready'
  if (manual !== draft.manual) throw new Error(manual ? '请先按原件复核后勾选确认。' : '识别结果已更新，请重新核对。')
  if (!manual && doc.analysis?.findings.length !== contractCodes.length) throw new Error('合同核查项不完整，请刷新。')
  const rows = manual ? [] : contractCodes.map(code => {
    const { decision, note } = draft.decisions[code]
    const item = doc.analysis?.findings.find(f => f.code === code)
    if (!item || !['confirmed', 'corrected', 'dismissed'].includes(decision)) throw new Error('请逐项选择全部六类条款的复核结果。')
    if ((decision !== 'confirmed' && !note.trim()) || note.trim().length > 300) throw new Error('请核对「' + item.title + '」的处置依据。')
    return { code, decision, note: note.trim() }
  })
  return { taskId: doc.taskId, attempt: doc.attempt, manual, summary, decisions: rows }
}

export function authorizedReport<T extends Finance | Clearance>(data: T, claim: Claim): T {
  const ids = new Set(claim.attachments.map(f => f.id))
  const linked = (row: { attachmentId: number | null }) => row.attachmentId === null || ids.has(row.attachmentId)
  const fail = () => { throw new Error('财务核验结果与当前单据不符，请刷新。') }
  if (!Number.isSafeInteger(data.thresholdCents) || data.thresholdCents < 1 ||
    !['line_amount','unit_price'].includes(data.thresholdBasis) || !Array.isArray(data.history)) fail()
  if ('documents' in data) {
    if (data.requiresManualReview !== true || data.claimAmountCents !== claim.amountCents ||
      !data.issues.every(linked) || !data.history.every(linked) ||
      !data.documents.every(doc => ids.delete(doc.id)) || ids.size) fail()
  } else if (typeof data.formal !== 'boolean' || typeof data.canReview !== 'boolean' ||
    !data.items.every(item => linked(item) && !!item.token) || !data.history.every(e => linked(e.item)) ||
    data.outstanding !== data.items.filter(i => i.level !== 'info' && !data.history.some(e => e.item.token === i.token)).length) fail()
  return data
}

export function checkChoices(report: Clearance, item: Check, state: Claim['state']): Action[] {
  if (!report.canReview || item.level === 'info' || !report.items.includes(item) ||
    report.history.some(e => e.item.token === item.token)) return []
  if (item.level === 'block') return report.late && state !== 'in_review' ? ['dismissed', 'escalated'] : ['dismissed']
  if (item.key === 'followup') return report.late && report.outstanding === 1 ? ['followed'] : []
  return ['verified', 'manual', 'explained']
}

export function checkRows(report: Clearance, state: Claim['state']) {
  return report.items.map(item => {
    const entry = report.history.find(e => e.item.token === item.token)
    const actions = checkChoices(report, item, state)
    const tone = entry ? 'green' : item.level === 'block' ? 'red' : item.level === 'explain' ? 'amber' : 'grey'
    const rank = entry || item.level === 'info' ? 4 : item.key === 'followup' ? 3 : item.level === 'block' ? 0 : item.level === 'explain' ? 1 : 2
    return { item, entry, actions, tone, rank }
  }).sort((a,b) => a.rank - b.rank)
}

export function thresholdState(line: Voucher['lines'][number], policy: Policy) {
  const amount = policy.thresholdBasis === 'line_amount' ? line.amountCents : line.unitPriceCents
  if (amount == null) return 'missing'
  return amount >= policy.thresholdCents ? 'alert' : 'below'
}

export function billState(doc: Bill, result: Finance) {
  const issues = result.issues.filter(i => i.attachmentId === doc.id)
  const rows = doc.lines.map(row => thresholdState(row, result))
  const alerts = rows.filter(s => s === 'alert').length
  const manual = doc.state !== 'ready' || !['receipt','invoice'].includes(doc.kind) || doc.totalCents == null ||
    !rows.length || rows.includes('missing')
  const tone = alerts ? 'red' : issues.some(i => i.level === 'warning') ? 'amber' : manual || issues.length ? 'grey' : 'green'
  const label = alerts ? alerts + ' 项达到预警线' : tone === 'amber' ? '有待查差异' : tone === 'green' ?
    '未发现超标' : doc.state === 'running' ? '识别中' : '请对照原件'
  return { tone, label, issues, alerts }
}

export function editBody(report: Finance, doc: Bill, edit: PreviewCorrection) {
  if (!report.canEdit || doc.state !== 'ready' || !report.documents.includes(doc) || !report.sourceToken ||
    report.editVersion !== edit.version || !['invoice','receipt'].includes(doc.kind)) throw new Error('请重新读取票据后再修正。')
  if (!edit.reason.trim() || edit.reason.trim().length > 500) throw new Error('请填写 1 至 500 字修正依据。')
  if (!edit.changes.length || edit.changes.length > 500) throw new Error('一次请修正 1 至 500 个字段。')
  return { attachmentId: doc.id, baseVersion: edit.version, sourceToken: report.sourceToken, reason: edit.reason.trim(), changes: edit.changes }
}
