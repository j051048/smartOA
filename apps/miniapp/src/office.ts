import type { Category, Requirement } from './domain'
import type { RepairSource } from './repairs'
import type { ClaimFlow, SignKind } from '../../shared/claim-flow'
import type { BudgetSelection, Funding } from './budget'

export interface User {
  id: number
  username: string
  name: string
  unitId: number
  unitName: string
  roles: string[]
  enabled: boolean
}

export interface Attachment {
  id: number
  name: string
  size: number
  code?: string
  label?: string
}

export interface Notice {
  id: number
  claimId: number
  claimNo: string
  title: string
  body: string
  kind: 'pending' | 'progress' | 'rejected' | 'archived'
  createdAt: string
  read: boolean
}

export type Scope = 'mine' | 'pending' | 'processed' | 'archive'
export type Decision = 'approved' | 'rejected'
export interface RecordItem {
  kind?: SignKind
  revision: number
  stage: number
  decision: Decision
  opinion: string
  actorName: string
  decidedAt: string
}

export interface Application {
  title: string
  category: Category
  amountCents: number
  description: string
}

export interface SubmitInput extends Application, Partial<BudgetSelection> {
  resubmissionNote?: string
  repairId?: number
  requestId: string
  previousId?: number
  attachmentIds: number[]
  ruleVersion: number
  materialCodes: string[]
}

export type Resubmission = {
  revision: number; reason: string; note: string
  before: (Application & { ruleVersion: number }) | null
  after: Application & { ruleVersion: number }
  files: { change: 'kept' | 'replaced' | 'added' | 'removed' | 'reclassified'; before: string | null; after: string | null }[]
}

export interface Claim extends Application {
  flow?: ClaimFlow | null
  repair?: RepairSource | null
  budget?: Funding | null
  id: number
  claimNo: string
  revision: number
  submitterId: number
  submitterName: string
  unitName: string
  state: 'in_review' | 'rejected' | 'archived'
  stage: number
  createdAt: string
  archivedAt: string | null
  archiveNo: string | null
  canDecide: boolean
  canResubmit: boolean
  ruleVersion: number
  policyName: string
  attachments: (Attachment & { code: string; label: string })[]
  records: RecordItem[]
}

export const roleNames: Record<string, string> = {
  teacher: '经办教师', department_head: '部门负责人', finance: '财务人员',
  supervising_leader: '分管领导', school_leader: '校领导',
  administrator: '管理员', super_admin: '超级管理员', repairer: '校内维修员', vendor: '外协维保',
}
export const stages = ['部门负责人', '财务人员', '分管领导', '校领导']

export function repairRole(user: User) {
  const has = (role: string) => user.roles.includes(role)
  if (has('vendor') || has('repairer')) return 'worker'
  if (has('administrator') || has('super_admin')) return 'dispatcher'
  if (has('teacher')) return 'reporter'
  if (has('department_head')) return 'reviewer'
  return ''
}

export function canReview(user: User) {
  return ['department_head', 'finance', 'supervising_leader', 'school_leader']
    .some(role => user.roles.includes(role))
}

export type ClearanceStatus = {
  formal: boolean; canReview: boolean; late: boolean; waiting: boolean; outstanding: number
}

// Only the API can identify the actual reviewer of an old revision and its bound policy.
export function clearanceMode(item: Claim, user?: User) {
  if (!user?.roles.includes('finance') || item.submitterId === user.id ||
    user.roles.some(r => ['administrator', 'super_admin', 'vendor', 'repairer'].includes(r))) return
  if (item.canDecide) return item.state === 'in_review' && item.stage === 2 ? 'review' : undefined
  if (item.records.some(r => r.revision === item.revision && r.stage === 2 && r.decision === 'approved'))
    return 'followup'
}

export function clearanceNotice(mode: ReturnType<typeof clearanceMode>, status: ClearanceStatus) {
  if (!mode || !status.formal || !status.canReview || !Number.isSafeInteger(status.outstanding) || status.outstanding < 1) return
  if (mode === 'followup' && !status.late) return
  return { late: mode === 'followup', count: status.outstanding }
}

export function availableScopes(user: User) {
  const tabs: { scope: Scope; label: string }[] = []
  if (user.roles.includes('teacher')) tabs.push({ scope: 'mine', label: '我发起的' })
  if (canReview(user)) {
    tabs.push({ scope: 'pending', label: '待审批' }, { scope: 'processed', label: '已处理' })
  }
  if (tabs.length) tabs.push({ scope: 'archive', label: '已归档' })
  return tabs
}

export function statusText(claim: Pick<Claim, 'stage' | 'state' | 'canResubmit'>) {
  if (claim.state === 'archived') return '已归档'
  if (claim.state === 'rejected') return claim.canResubmit ? '待补件' : '已退回'
  return '待' + (stages[claim.stage - 1] || '负责人') + '审批'
}

export function localTime(iso: string | null) {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function sizeText(bytes: number) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB'
}

// 通用凭证与合同分别有上传入口。自定义多材料规则仍由经办人选择，保留原有标注。
export function matchMaterials(files: Attachment[], rules: Requirement[]) {
  const fallback = rules.length === 1 ? rules[0]
    : rules.length === 2 && rules.some(r => r.code === 'contract') ? rules.find(r => r.code === 'voucher') : undefined
  return files.map(file => {
    const rule = file.code ? rules.find(r => r.code === file.code) : fallback
    return rule ? { ...file, code: rule.code, label: rule.label } : file
  })
}

export function materialProgress(files: Attachment[], rules: Requirement[]) {
  return rules.map(rule => {
    const count = files.filter(f => f.code === rule.code).length
    const issue = count < rule.min ? '缺 ' + (rule.min - count) + ' 份'
      : count > rule.max ? '超出 ' + (count - rule.max) + ' 份' : ''
    const range = rule.min === rule.max ? String(rule.min) : rule.min + '–' + rule.max
    const quantity = rule.min ? '必交 ' + range + ' 份' : '选交，最多 ' + rule.max + ' 份'
    return { ...rule, quantity, count, issue }
  })
}

export function materialIssue(files: Attachment[], rules: Requirement[]) {
  if (files.some(f => !rules.some(r => r.code === f.code))) return '请为每份凭证选择当前规则中的材料类别。'
  return materialProgress(files, rules).filter(r => r.issue).map(r => r.label + ' ' + r.issue).join('，')
}

export function validateApplication(input: Application, count: number) {
  if (!input.title.trim() || input.title.trim().length > 100) return '请填写报账标题，最多 100 字。'
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 1 || input.amountCents > 99_999_999_999)
    return '请输入有效金额，最多保留两位小数。'
  if (!input.description.trim() || input.description.trim().length > 1000) return '请填写报账事由，最多 1000 字。'
  if (count < 1 || count > 8) return '请提供 1 至 8 份报账凭证。'
  return ''
}

export function requestId() {
  // 仅作幂等标识，身份与权限在服务端校验。
  return 'mp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 13).padEnd(10, '0')
}

export function validatePassword(next: string) {
  const bytes = encodeURIComponent(next).replace(/%[0-9A-F]{2}/gi, 'x').length
  return next.length >= 10 && next.length <= 64 && bytes <= 72
}
