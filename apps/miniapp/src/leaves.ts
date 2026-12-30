import { attendanceKinds, leaveStages, type LeaveEstimate, type LeaveFile, type LeaveRoute, type AttendanceEntry } from '../../shared/leave-attendance.ts'

export const leaveKinds = attendanceKinds
export { leaveStages, workingTime } from '../../shared/leave-attendance.ts'
export function leaveReviewer(roles: string[]) {
  return roles.some(role => ['department_head','supervising_leader','school_leader'].includes(role))
}
export type LeaveKind = typeof leaveKinds[number]
export const leaveStates = {
  pending: '待审批', returned: '已退回', approved: '已批准', closing: '销假待确认',
  closed: '已销假', withdrawn: '已撤回',
}
export const actionNames = {
  approve: '批准请假', return: '退回修改', resubmit: '修改重提', withdraw: '撤回申请',
  report: '申请销假', confirm: '确认销假', sendBack: '退回销假',
}
export const eventNames = {
  create: '提交申请', approve: '批准请假', return: '退回申请', resubmit: '修改后重提',
  withdraw: '撤回申请', report: '提交销假', confirm: '确认销假', sendBack: '退回销假',
}
export type LeaveAction = keyof typeof actionNames
export type LeaveState = keyof typeof leaveStates
type Period = { start: string; end: string }
export interface LeaveRow extends Period {
  id: number; no: string; version: number; revision: number; kind: LeaveKind
  applicant: string; unitName: string; approver: string; state: LeaveState; actualEnd: string | null
  minutes: number; mine: boolean; todo: boolean; actions: LeaveAction[]; createdAt: string; updatedAt: string
  stage: number; workMinutes: number; proofCount: number
}
export interface LeaveEvent extends Period {
  version: number; revision: number; action: keyof typeof eventNames; actor: string; note: string
  kind: LeaveKind; actualEnd: string | null; createdAt: string
}
export interface Leave extends LeaveRow {
  reason: string; events: LeaveEvent[]; now: string; proofs: LeaveFile[]; route: LeaveRoute[]
}
export interface LeaveCheck {
  minutes: number; now: string
  estimate: LeaveEstimate
  conflicts: { id: number; no: string; kind: LeaveKind; start: string; end: string }[]
  schedules: { id: number; title: string; date: string; start: string; end: string }[]
}
export type LeaveForm = Period & {
  kind: LeaveKind; reason: string; acknowledge?: boolean; proofIds?: number[]; policyVersion?: number
}
export type LeaveRequest = LeaveForm & { requestId: string }
export type LeaveInput = { version: number } & (
  { action: 'resubmit' } & LeaveForm |
  { action: 'report'; actualEnd: string; note?: string } |
  { action: Exclude<LeaveAction, 'resubmit' | 'report'>; note?: string }
)
export function validStamp(s: string) {
  if (!/^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)) return false
  const t = Date.parse(s + ':00Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 16) === s
}
export function periodIssue({ start, end }: Period) {
  if (!validStamp(start) || !validStamp(end)) return '请选择有效的开始和结束时间。'
  if (end <= start) return '请假结束时间须晚于开始时间。'
  return ''
}
export function leaveIssue(form: LeaveForm) {
  if (!leaveKinds.includes(form.kind)) return '请选择请假类型。'
  return periodIssue(form) || (!form.reason.trim() || [...form.reason.trim()].length > 500 ? '请填写 1 至 500 字请假事由。' : '')
}
export function proofIssue(estimate: LeaveEstimate | undefined, proofs: LeaveFile[]) {
  if (estimate?.proofRequired && !proofs.length) return '本次请假须上传证明材料。'
  if (proofs.length > 5) return '请假证明最多 5 份。'
  if (proofs.some(p => !Number.isSafeInteger(p.id) || p.id <= 0) || new Set(proofs.map(p => p.id)).size !== proofs.length)
    return '证明材料重复或无效，请移除后重试。'
  return ''
}
export function priorProofs(item: Leave | undefined) {
  if (!item || (!item.proofCount && !item.proofs)) return []
  if (!Array.isArray(item.proofs) || item.proofs.length !== item.proofCount || proofIssue(undefined,item.proofs)) return null
  return item.proofs.slice()
}
export function stageNames(stages: number[]) {
  return stages.map(stage => leaveStages[stage]).filter(Boolean).join(' → ')
}
export function nextApproval(item: Leave) {
  const i = item.route?.findIndex(step => step.stage === item.stage)
  return i >= 0 ? item.route[i + 1] : undefined
}
export function approvalHint(item: Leave) {
  const next = nextApproval(item)
  return next ? '同意后转交' + leaveStages[next.stage] + '审批，终审通过后写入个人日程。'
    : '本次为终审，批准后写入申请人的个人日程。'
}
export function attendanceSummary(rows: AttendanceEntry[]) {
  return rows.reduce((sum,row) => ({
    count: sum.count + row.count, used: sum.used + row.usedMinutes, held: sum.held + row.heldMinutes,
    closed: sum.closed + row.closedMinutes, overdue: sum.overdue + row.overdue, closing: sum.closing + row.closing,
  }), { count: 0, used: 0, held: 0, closed: 0, overdue: 0, closing: 0 })
}
export function actionIssue(item: Leave, input: LeaveInput) {
  if (item.version !== input.version || !item.actions.includes(input.action)) return '该申请已变动，请刷新后再处理。'
  if (input.action === 'resubmit') return leaveIssue(input)
  if ((input.action === 'return' || input.action === 'sendBack') && !input.note?.trim()) return '请填写退回原因。'
  if ([...(input.note?.trim() || '')].length > 500) return '请将说明控制在 500 字以内。'
  if (input.action === 'report') {
    if (!validStamp(input.actualEnd) || input.actualEnd <= item.start) return '实际返岗时间须晚于请假开始时间。'
    if (input.actualEnd > item.now) return '实际返岗时间不能晚于当前时间，请刷新后核对。'
  }
  return ''
}
export function rangeLabel({ start, end }: Period, full = false) {
  const left = start.slice(full ? 0 : 5).replace('T', ' ')
  const day = start.slice(0, 10) === end.slice(0, 10)
  return left + ' 至 ' + end.slice(day ? 11 : full ? 0 : 5).replace('T', ' ')
}
export function duration(minutes: number) {
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes % 1440 / 60)
  const rest = minutes % 60
  return [days ? days + ' 天' : '', hours ? hours + ' 小时' : '', rest ? rest + ' 分钟' : ''].filter(Boolean).join(' ') || '0 分钟'
}
export function leaveLabel(item: LeaveRow) {
  return item.mine && item.state === 'approved' && item.todo ? '待销假' : leaveStates[item.state]
}
export function calendarMinutes(item: LeaveRow) {
  if (item.state !== 'closed' || !item.actualEnd || item.actualEnd >= item.end) return item.minutes
  return (Date.parse(item.actualEnd + ':00Z') - Date.parse(item.start + ':00Z')) / 60000
}
export function leaveMatches(row: LeaveRow, query: string) {
  const q = query.trim().toLowerCase()
  return !q || [row.no, row.kind, row.applicant, row.approver, row.unitName, row.start, row.end,
    leaveLabel(row), '请假'].some(v => v?.toLowerCase().includes(q))
}
