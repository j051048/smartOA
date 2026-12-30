import { validDate } from './schedule.ts'
import { attendanceKinds, leaveStages, workingTime, type LeaveEstimate, type LeaveFile, type LeaveRoute } from '../../shared/leave-attendance.ts'

export const kinds = attendanceKinds
export const states = {
  pending: '待审批', returned: '已退回', approved: '已批准',
  closing: '销假待确认', closed: '已销假', withdrawn: '已撤回',
}
export const actions = {
  create: '提交申请', approve: '批准请假', return: '退回修改', withdraw: '撤回申请',
  resubmit: '修改重提', report: '申请销假', sendBack: '退回销假', confirm: '确认销假',
}
export type Action = Exclude<keyof typeof actions, 'create'>
type Kind = typeof kinds[number]
export interface LeaveInput { kind: Kind; start: string; end: string; reason: string }
export interface LeaveRow extends Omit<LeaveInput, 'reason'> {
  stage: number; workMinutes: number; proofCount: number
  id: number; no: string; version: number; revision: number; applicant: string; unitName: string
  approver: string; state: keyof typeof states; actualEnd: string | null; minutes: number
  mine: boolean; todo: boolean; actions: Action[]; createdAt: string; updatedAt: string
}
interface LeaveEvent extends Pick<LeaveRow,'version'|'revision'|'kind'|'start'|'end'|'actualEnd'|'createdAt'> {
  action: keyof typeof actions; actor: string; note: string
}
export interface Leave extends LeaveRow { reason: string; events: LeaveEvent[]; now: string; proofs: LeaveFile[]; route: LeaveRoute[] }
export interface LeaveCheck {
  estimate: LeaveEstimate
  minutes: number; now: string
  conflicts: Pick<LeaveRow,'id'|'no'|'kind'|'start'|'end'>[]
  schedules: {id: number; title: string; date: string; start: string; end: string}[]
}

export function label(row: LeaveRow) {
  if (row.mine && row.todo && row.state === 'approved') return '待销假'
  if (row.state === 'pending' && leaveStages[row.stage]) return '待' + leaveStages[row.stage] + '审批'
  return states[row.state]
}
export function workLabel(row: LeaveRow) {
  return row.workMinutes == null ? duration(row.minutes) : '计假 ' + workingTime(row.workMinutes)
}
export function title(row: LeaveRow) {
  return (row.mine ? '' : row.applicant + ' · ') + row.kind + '申请'
}
export function interval(start: string, end: string) {
  return start.replace('T',' ') + ' 至 ' + (start.slice(0,10) === end.slice(0,10) ? end.slice(11) : end.replace('T',' '))
}
export function duration(minutes: number) {
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes % 1440 / 60)
  const tail = minutes % 60
  return [days && days + ' 天', hours && hours + ' 小时', tail && tail + ' 分钟'].filter(Boolean).join(' ') || '0 分钟'
}
export function calendarMinutes(item: LeaveRow) {
  if (item.state !== 'closed' || !item.actualEnd || item.actualEnd >= item.end) return item.minutes
  return (Date.parse(item.actualEnd + ':00Z') - Date.parse(item.start + ':00Z')) / 60000
}
export function keywords(row: LeaveRow) {
  return [row.no, '请假', title(row), row.applicant, row.unitName, row.approver, states[row.state],
    label(row), row.start, row.end, row.actualEnd, row.actions?.includes('report') ? '销假' : ''].join(' ')
}
export function validMoment(value: string) {
  return /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && validDate(value.slice(0,10))
}
export function rangeIssue(start: string, end: string) {
  if (!validMoment(start) || !validMoment(end)) return '请填写完整的起止时间，精确到分钟。'
  return end > start ? '' : '结束时间须晚于开始时间。'
}
export function reportIssue(item: Leave, actualEnd: string) {
  if (!validMoment(actualEnd)) return '请填写实际返岗时间。'
  if (actualEnd <= item.start) return '返岗时间须晚于请假开始时间。'
  return ''
}
export function applicationPayload(fields: LeaveInput, acknowledge: boolean, requestId: string, current?: LeaveRow,
  attachments?: { proofs: LeaveFile[]; policyVersion: number }) {
  const { kind, start, end, reason } = fields
  return {
    ...(current ? { action: 'resubmit', version: current.version } : { requestId }),
    ...(attachments && { proofIds: attachments.proofs.map(file => file.id), policyVersion: attachments.policyVersion }),
    kind, start, end, reason: reason.trim(), ...(acknowledge ? { acknowledge } : {}),
  }
}
