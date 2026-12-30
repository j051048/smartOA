import type { Category } from './reimbursement'
import type { Funding } from './budgets'
import type { RepairSource } from './repairs'
import type { ClaimFlow, SignKind } from '../../shared/claim-flow'

export const roles = {
  teacher: '经办教师',
  department_head: '部门负责人',
  finance: '财务人员',
  supervising_leader: '分管领导',
  school_leader: '校领导',
  repairer: '校内维修员',
  vendor: '外协维保',
  administrator: '行政管理员',
  super_admin: '超级管理员',
}
export type Role = keyof typeof roles
export interface User {
  id: number
  username: string
  name: string
  unitId: number
  unitName: string
  roles: Role[]
  enabled: boolean
}
export interface Unit {
  id: number
  code: string
  name: string
  parentId: number | null
}
export interface Directory {
  users: User[]
  units: Unit[]
}
export type Scope = 'mine' | 'pending' | 'processed' | 'archive'
export type Decision = 'approved' | 'rejected'
export interface Attachment { id: number; name: string; size: number; code: string; label: string }
export interface RecordItem {
  kind?: SignKind
  revision: number
  stage: number
  decision: Decision
  opinion: string
  actorName: string
  decidedAt: string
}
export interface Claim {
  flow?: ClaimFlow | null
  repair?: RepairSource | null
  budget?: Funding | null
  id: number
  ruleVersion: number
  policyName: string
  claimNo: string
  revision: number
  submitterId: number
  submitterName: string
  unitName: string
  category: Category
  amountCents: number
  title: string
  description: string
  state: 'in_review' | 'rejected' | 'archived'
  stage: number
  createdAt: string
  archivedAt: string | null
  archiveNo: string | null
  canDecide: boolean
  canResubmit: boolean
  attachments: Attachment[]
  records: RecordItem[]
}

export const approvers: Role[] = ['department_head', 'finance', 'supervising_leader', 'school_leader']
export function permissions(user: User) {
  const technician = user.roles.includes('repairer') || user.roles.includes('vendor')
  const root = user.roles.length === 1 && user.roles[0] === 'super_admin'
  const admin = !technician && (user.roles.includes('super_admin') || user.roles.includes('administrator'))
  const teacher = !admin && !technician && user.roles.includes('teacher')
  const reviewer = !admin && !technician && approvers.some(r => user.roles.includes(r))
  const repairs = admin || technician || teacher || user.roles.includes('department_head')
  const leaves = teacher || (reviewer && user.roles.some(role => role === 'department_head' || role === 'supervising_leader' || role === 'school_leader'))
  return { root, teacher, reviewer, admin, technician, repairs, leaves, business: teacher || reviewer }
}
export function mayReview(user: User) {
  return permissions(user).business && user.roles.includes('finance')
}
export function mayPay(user: User) {
  return permissions(user).business && (user.roles.includes('finance') || user.roles.includes('school_leader'))
}
export function mayExport(user: User, scope: Scope) {
  return scope === 'archive' && mayReview(user)
}

export function notificationScope(user: User, claim: Claim): Scope | null {
  const access = permissions(user)
  if (!access.business) return null
  if (claim.state === 'archived') return 'archive'
  if (claim.submitterId === user.id) return access.teacher ? 'mine' : null
  if (!access.reviewer) return null
  return claim.state === 'in_review' && claim.canDecide ? 'pending' : 'processed'
}

export function editable(viewer: User, target: User) {
  return permissions(viewer).root && viewer.id !== target.id && !target.roles.includes('super_admin')
}
export function assignableRoles(user: User): Role[] {
  return permissions(user).root ? (Object.keys(roles) as Role[]).filter(role => role !== 'super_admin') : []
}
export function validRoles(user: User, selection: Role[]) {
  return selection.length > 0 && new Set(selection).size === selection.length
    && selection.every(r => assignableRoles(user).includes(r))
    && (selection.length === 1 || !selection.some(r => ['administrator', 'repairer', 'vendor'].includes(r)))
}
export function validPassword(password: string) {
  const length = [...password].length
  return length >= 10 && length <= 64 && new TextEncoder().encode(password).length <= 72
}
export const passwordHint = '密码需为 10 至 64 个字符，最多 72 字节。'
export const validCode = (code: string) => /^[a-zA-Z0-9_-]{3,32}$/.test(code)
export const codeHint = '限 3 至 32 位英文字母、数字、下划线或短横线。'
export function unitTree(units: Unit[], excluded?: number) {
  const rows: Array<Unit & { depth: number }> = []
  const seen = new Set<number>()
  function addChildren(parent: number | null, depth: number) {
    for (const unit of units) {
      if (unit.parentId !== parent || unit.id === excluded || seen.has(unit.id)) continue
      seen.add(unit.id)
      rows.push({ ...unit, depth })
      addChildren(unit.id, depth + 1)
    }
  }
  addChildren(null, 0)
  return rows
}

export function decisionBody(stage: number, decision: Decision, text: string) {
  const opinion = text.trim()
  if (!Number.isInteger(stage) || stage < 1 || stage > 4
    || (decision !== 'approved' && decision !== 'rejected')
    || (decision === 'rejected' && !opinion) || [...opinion].length > 500) return null
  return { stage, decision, opinion }
}

export function localDay(value: string) {
  const d = new Date(value)
  const n = (v: number) => String(v).padStart(2, '0')
  return d.getFullYear() + '-' + n(d.getMonth() + 1) + '-' + n(d.getDate())
}
export function localTime(value: string) {
  return localDay(value) + ' ' + new Date(value).toLocaleTimeString('zh-CN', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  })
}
export function matchesClaim(item: Claim, scope: Scope, filters: {
  keyword: string; category: string; state: string; start: string; end: string
}) {
  const day = localDay(scope === 'archive' && item.archivedAt ? item.archivedAt : item.createdAt)
  return (!filters.category || item.category === filters.category)
    && (!filters.state || item.state === filters.state)
    && (!filters.start || day >= filters.start) && (!filters.end || day <= filters.end)
    && [item.title, item.claimNo, item.archiveNo, item.submitterName, item.unitName]
      .some(field => field?.toLowerCase().includes(filters.keyword.trim().toLowerCase()))
}
