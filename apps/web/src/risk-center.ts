import { ApiError } from './api.ts'
import { codes, levels } from './contract-review.ts'
import { toCents, type ThresholdBasis } from './reimbursement.ts'

export { codes, levels }
export const kinds = { finance: '财务', contract: '合同' }
export const statuses = { open: '待复核', reviewed: '已复核', corrected: '已纠错' }
export const feedback = { correct: '纠正', dismiss: '排除', confirm: '确认', withdraw: '撤回' }
export const labels = {
  imbalance: '权责不对等', exemption: '免责与责任限制', payment: '付款期限与滞纳金',
  acceptance: '付款与验收衔接', warranty: '质保期限', jurisdiction: '争议管辖',
}
export type Kind = keyof typeof kinds
export type Level = keyof typeof levels
export type Status = keyof typeof statuses
export type Action = keyof typeof feedback
export type RiskRow = {
  key: string; revisionId: number; claimNo: string; revision: number; title: string; unitName: string
  createdAt: string; kind: Kind; code: string; label: string; level: Level; status: Status
  message: string; policyVersion: number; attachmentId: number | null; page: number | null; historical?: boolean
}
export type Center = {
  total: number; page: number; size: number; claims: number
  levels: Record<Level, number>; kinds: Record<Kind, number>; statuses: Record<Status, number>
  top: { kind: Kind; code: string; label: string; count: number }[]
  rows: RiskRow[]
}
export type Feedback = { id: number; action: Action; note: string; actor: string; createdAt: string }
export type Detail = { record: RiskRow; history: Feedback[]; reviewNote: string | null }
export type Check = { code: typeof codes[number]; enabled: boolean; keywords: string[]; level: 'high' | 'medium' }
export type Policy = { version: number; reason: string; thresholdCents: number; paymentDays: number; warrantyMonths: number
  checks: Check[]; publishedBy: string; publishedAt: string; thresholdBasis: ThresholdBasis }
export type Filters = { q: string; kind: '' | Kind; level: '' | Level; status: '' | Status; from: string; to: string }
export const initial: Filters = { q: '', kind: '', level: '', status: '', from: '', to: '' }

export function centerPath(query: Filters, page: number, root: boolean) {
  if (root) return 'risk/center'
  if (query.from && query.to && query.from > query.to) throw new ApiError('开始日期不能晚于结束日期。')
  if ([...query.q.trim()].length > 60) throw new ApiError('查询关键词限 60 字。')
  if (!Number.isSafeInteger(page) || page < 1) throw new ApiError('页码无效，请重新查询。')
  const params = new URLSearchParams({ page: String(page), size: '15' })
  for (const key of Object.keys(initial) as (keyof Filters)[]) {
    const value = query[key].trim()
    if (value) params.set(key, value)
  }
  return 'risk/center?' + params
}

const integer = (x: number) => Number.isSafeInteger(x) && x >= 0
const positive = (x: number) => integer(x) && x > 0
const text = (s: string) => typeof s === 'string' && !!s.trim()
function validRow(row: RiskRow) {
  return row && text(row.key) && /^[a-zA-Z0-9-]+$/.test(row.key) && positive(row.revisionId) && positive(row.revision)
    && text(row.claimNo) && text(row.label) && text(row.message) && positive(row.policyVersion)
    && Object.hasOwn(kinds, row.kind) && Object.hasOwn(levels, row.level) && Object.hasOwn(statuses, row.status)
    && Number.isFinite(Date.parse(row.createdAt))
}

export function validateCenter(data: Center, root: boolean) {
  function sum<T extends string>(counts: Record<T, number>, names: Record<T, string>) {
    const keys = Object.keys(names) as T[]
    return counts && keys.every(k => integer(counts[k])) && keys.reduce((n, k) => n + counts[k], 0) === data.total
  }
  if (!data || !integer(data.total) || !integer(data.claims) || !Array.isArray(data.rows)
    || !sum(data.levels, levels) || !sum(data.kinds, kinds) || !sum(data.statuses, statuses)
    || !Array.isArray(data.top) || !data.top.every(v => v && positive(v.count) && text(v.label) && Object.hasOwn(kinds, v.kind))
    || (root ? data.rows.length !== 0 : !positive(data.size) || !positive(data.page)
      || data.rows.length > data.size || !data.rows.every(validRow)))
    throw new ApiError('风险统计不完整，请刷新后重试。')
  return data
}

export function validateDetail(data: Detail, source: RiskRow) {
  const row = data?.record
  if (!validRow(row) || row.key !== source.key || row.revisionId !== source.revisionId
    || row.revision !== source.revision || row.code !== source.code || row.kind !== source.kind
    || !Array.isArray(data.history) || !data.history.every((v, i) => v && positive(v.id)
      && (!i || v.id < data.history[i - 1].id) && Object.hasOwn(feedback, v.action) && text(v.note)))
    throw new ApiError('风险记录发生变化，请刷新列表。')
  return data
}

export function feedbackBody(detail: Detail, action: Action | '', note: string) {
  const latest = detail.history[0]
  if (!action || !Object.hasOwn(feedback, action) || !note.trim() || [...note.trim()].length > 500
    || (action === 'withdraw' ? !latest || latest.action === 'withdraw' : detail.record.historical)) return null
  return { baseId: latest?.id ?? 0, action, note: note.trim() }
}

// nexus-ai-kuaiji/src/review-operation-feedback.ts (8c4a13f9db95)
// Match the scope, record and feedback revision before showing a failed write.
type ReviewTarget = { key: string; revisionId: number; baseId: number }
export function reviewFailureNotice(message: string, target: ReviewTarget) {
  return { message, target: { ...target } }
}
export function currentReviewError(notice: ReturnType<typeof reviewFailureNotice> | undefined, target: ReviewTarget) {
  if (!notice) return ''
  return (['key', 'revisionId', 'baseId'] as const).every(key => notice.target[key] === target[key]) ? notice.message : ''
}

// nexus-ai-command/src/components/agent-ops/AgentOpsOverview.tsx (6b8d4e8aac42)
export function percent(value?: number) {
  return Math.round((value ?? 0) * 100) + '%'
}

export function editPolicy(policy: Policy) {
  const checks = codes.map(code => {
    const check = policy.checks.find(c => c.code === code)
    if (!check || !Array.isArray(check.keywords) || typeof check.enabled !== 'boolean'
      || !['high', 'medium'].includes(check.level)) throw new ApiError('合同规则不完整，请重新读取。')
    return { code, enabled: check.enabled, level: check.level, words: check.keywords.join('\n') }
  })
  return { threshold: (policy.thresholdCents / 100).toFixed(2), thresholdBasis: policy.thresholdBasis ?? 'unit_price', days: String(policy.paymentDays),
    months: String(policy.warrantyMonths), checks, reason: '' }
}
type Editor = ReturnType<typeof editPolicy>
export function policyPayload(editor: Editor, policy: Policy) {
  const thresholdCents = toCents(editor.threshold)
  const thresholdBasis = editor.thresholdBasis
  if (!['unit_price', 'line_amount'].includes(thresholdBasis)) throw new ApiError('请选择单价或行合计预警。')
  if (!thresholdCents) throw new ApiError('预警阈值应为 0.01 至 999,999,999.99 元，最多两位小数。')
  if (!/^[1-9]\d?$/.test(editor.days) || +editor.days > 90) throw new ApiError('付款期限应为 1 至 90 天的整数。')
  if (!/^[1-9]\d{0,2}$/.test(editor.months) || +editor.months > 120) throw new ApiError('质保期限应为 1 至 120 个月的整数。')
  if (!editor.checks.some(c => c.enabled)) throw new ApiError('至少启用一项合同检查。')
  const checks = editor.checks.map(({ code, enabled, level, words }) => {
    const keywords = words.split(/\r?\n/).map(k => k.trim()).filter(Boolean)
    const keys = keywords.map(k => k.normalize('NFKC').replace(/\s/g, ''))
    if (keywords.length > 20 || keywords.some((k, i) => [...k].length < 2 || [...k].length > 32
      || !keys[i] || /[\p{Cc}\p{Cs}]/u.test(k)))
      throw new ApiError(labels[code] + '最多 20 个补充词，每个 2 至 32 个有效字符，不能含控制字符。')
    if (keys.length !== new Set(keys).size) throw new ApiError(labels[code] + '的补充词中有重复内容。')
    return { code, enabled, level, keywords }
  })
  const paymentDays = +editor.days
  const warrantyMonths = +editor.months
  if (thresholdCents === policy.thresholdCents && thresholdBasis === (policy.thresholdBasis ?? 'unit_price')
    && paymentDays === policy.paymentDays && warrantyMonths === policy.warrantyMonths
    && checks.every(c => policy.checks.some(o => o.code === c.code && o.enabled === c.enabled && o.level === c.level
      && JSON.stringify(o.keywords) === JSON.stringify(c.keywords)))) throw new ApiError('当前参数与生效版本相同。')
  const reason = editor.reason.trim()
  if (!reason || [...reason].length > 200) throw new ApiError('请填写 1 至 200 字的变更原因。')
  return { baseVersion: policy.version, thresholdCents, thresholdBasis, paymentDays, warrantyMonths, checks, reason }
}
