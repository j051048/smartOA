import { statusText, type Claim } from './office.ts'
import { categoryLabels } from './domain.ts'
import { repairStates, type RepairRow } from './repairs.ts'
import { leaveLabel, type LeaveRow } from './leaves.ts'
import { receiptStatus, type InboxRow } from './announcements.ts'
import { attendanceLabel, type MeetingRow } from './meetings.ts'
import { taskStatus, type MeetingTask } from '../../shared/meeting-tasks.ts'
import { bookingStates, type BookingRow } from './venues.ts'
import { foodStates, type FoodRow } from '../../shared/food.ts'
import { mealPostNames, shiftStates, type MealShift } from '../../shared/meals.ts'
import type { TodoOrder } from '../../shared/desk-sync.ts'
import { prioritize } from '../../shared/desk-priority.ts'
export type { Priority } from '../../shared/desk-priority.ts'
import { purchaseStates, type PurchaseRow } from '../../shared/purchases.ts'
import { travelStates, type TravelRow } from '../../shared/travel.ts'
import type { AgentWallet } from '../../shared/agents'

export type DeskClaim = Omit<Claim, 'repair' | 'budget' | 'ruleVersion' | 'policyName' | 'submitterId' | 'description' | 'attachments' | 'records' | 'archivedAt' | 'archiveNo'>
export interface ScheduleInput {
  date: string
  start: string
  end: string
  title: string
  place: string
  note: string
  inTodo: boolean
}
export interface Schedule extends ScheduleInput {
  leaveId?: number | null
  id: number
  version: number
  state: 'open' | 'done'
  updatedAt: string
}
export interface Workbench {
  claimTotals?: import('../../shared/desk-query').ClaimTotals | null
  reviewDays?: import('../../shared/activity').ReviewDay[]
  latestDraft?: import('../../shared/teacher-entry').LatestDraft | null
  purchases?: PurchaseRow[]
  travels?: TravelRow[]
  agentWallet?: AgentWallet | null
  food?: FoodRow[]
  meals?: MealShift[]
  bookings?: BookingRow[]
  meetings?: MeetingRow[]
  meetingTasks?: MeetingTask[]
  announcements?: InboxRow[]
  leaves?: LeaveRow[]
  repairs?: RepairRow[]
  today: string
  pending: DeskClaim[]
  mine: DeskClaim[]
  tasks: Schedule[]
  todayCount: number
}
export type Entry = { kind: 'schedule'; item: Schedule } | { kind: 'repair'; item: RepairRow }
  | { kind: 'food'; item: FoodRow }
  | { kind: 'meal'; item: MealShift }
  | { kind: 'purchase'; item: PurchaseRow }
  | { kind: 'travel'; item: TravelRow }
  | { kind: 'announcement'; item: InboxRow }
  | { kind: 'meeting'; item: MeetingRow }
  | { kind: 'followup'; item: MeetingTask }
  | { kind: 'booking'; item: BookingRow }
  | { kind: 'leave'; item: LeaveRow }
  | { kind: 'pending' | 'rejected' | 'mine'; item: DeskClaim & { archiveNo?: string | null } }
export type TaskKind = Exclude<Entry['kind'], 'mine'>
export function tasks(desk?: Workbench): Entry[] {
  if (!desk) return []
  const personal = desk.tasks.filter(item => !item.leaveId && item.inTodo && item.state === 'open')
    .map(item => ({ kind: 'schedule' as const, item }))
  return [
    ...personal.filter(row => row.item.date <= desk.today),
    ...(desk.meals ?? []).filter(item => item.todo && item.mine && item.date === desk.today && item.state === 'scheduled')
      .map(item => ({ kind: 'meal' as const, item })),
    ...(desk.food ?? []).filter(item => item.todo).map(item => ({ kind: 'food' as const, item })),
    ...(desk.purchases ?? []).filter(item => item.todo).map(item => ({ kind: 'purchase' as const, item })),
    ...(desk.travels ?? []).filter(item => item.todo).map(item => ({ kind: 'travel' as const, item })),
    ...(desk.meetings ?? []).filter(item => item.status === 'pending' && item.phase !== 'closed').map(item => ({ kind: 'meeting' as const, item })),
    ...(desk.meetingTasks ?? []).filter(item => item.todo).map(item => ({ kind: 'followup' as const, item })),
    ...(desk.announcements ?? []).filter(item => !item.ackAt).map(item => ({ kind: 'announcement' as const, item })),
    ...(desk.bookings ?? []).filter(item => item.todo).map(item => ({ kind: 'booking' as const, item })),
    ...(desk.leaves ?? []).filter(item => item.todo).map(item => ({ kind: 'leave' as const, item })),
    ...(desk.repairs ?? []).filter(item => item.todo).map(item => ({ kind: 'repair' as const, item })),
    ...desk.pending.filter(item => item.canDecide).map(item => ({ kind: 'pending' as const, item })),
    ...desk.mine.filter(item => item.canResubmit).map(item => ({ kind: 'rejected' as const, item })),
    ...personal.filter(row => row.item.date > desk.today),
  ]
}
export function priorityTasks(desk?: Workbench,order?:TodoOrder) {
  return prioritize(tasks(desk), desk?.today ?? '',order)
}

// A dated appointment in the future must not masquerade as an action needed today.
export function dailyFocus(rows: ReturnType<typeof priorityTasks>) {
  return rows.filter(row=>!!row.priority && row.priority!=='已催办' &&
    !(row.kind==='meeting' && row.item.phase==='upcoming')).slice(0,3)
}

export function deskOwner(user?: { id:number; username:string; unitId:number; enabled:boolean; roles:string[] }) {
  if (!user?.enabled) return ''
  return JSON.stringify([user.id,user.username,user.unitId,[...user.roles].sort()])
}

export function mine(desk?: Workbench): Entry[] {
  if (!desk) return []
  return [
    ...desk.mine.map(item => ({ kind: 'mine' as const, item })),
    ...(desk.food ?? []).filter(item => item.mine).map(item => ({ kind: 'food' as const, item })),
    ...(desk.purchases ?? []).filter(item => item.mine).map(item => ({ kind: 'purchase' as const, item })),
    ...(desk.travels ?? []).filter(item => item.mine).map(item => ({ kind: 'travel' as const, item })),
    ...(desk.bookings ?? []).filter(item => item.mine).map(item => ({ kind: 'booking' as const, item })),
    ...(desk.leaves ?? []).filter(item => item.mine).map(item => ({ kind: 'leave' as const, item })),
    ...(desk.repairs ?? []).filter(item => item.mine).map(item => ({ kind: 'repair' as const, item })),
  ].sort((a,b) => Date.parse(b.item.createdAt) - Date.parse(a.item.createdAt))
}
// 各类申请至少显示最新一条，再按时间补满首页。
export function minePreview(desk?: Workbench): Entry[] {
  const all = mine(desk)
  const first = new Set<Entry>()
  for (const kind of ['leave', 'repair', 'mine', 'booking', 'food', 'purchase', 'travel']) {
    const item = all.find(row => row.kind === kind)
    if (item) first.add(item)
  }
  let remaining = 4 - first.size
  return all.filter(row => first.has(row) || remaining-- > 0)
}
export function matches(row: Entry, query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return true
  const fields = row.kind === 'schedule' ? ['日程', row.item.title, row.item.place, row.item.date, row.item.note, row.item.state === 'done' ? '已完成' : '']
    : row.kind === 'travel' ? ['差旅 出差 借款 冲销', row.item.no, row.item.origin, row.item.destination, row.item.reason, row.item.person,
      row.item.unit, row.item.projectName, row.item.start, row.item.end, row.item.task, row.item.claimNo, row.item.archiveNo, travelStates[row.item.state]]
    : row.kind === 'purchase' ? ['采购', '对账', row.item.title, row.item.no, row.item.person, row.item.supplier,
      row.item.hall, row.item.projectName, row.item.unit, row.item.task, purchaseStates[row.item.state]]
    : row.kind === 'meal' ? [row.item.hall, row.item.date, row.item.person, row.item.caseNo, '校园食安', '食堂安全', '陪餐', shiftStates[row.item.state], row.item.overdue ? '超时 待补录' : '',
      mealPostNames[row.item.post], row.item.conflict ? '需换班' : '', { breakfast: '早餐', lunch: '午餐', dinner: '晚餐' }[row.item.meal]]
    : row.kind === 'food' ? [row.item.title, row.item.hall, row.item.no, row.item.category, row.item.worker, '校园食安', '食堂安全', '食安',
      row.item.kind === 'inspection' ? '自查' : '反馈', row.item.overdue ? '超时' : '', foodStates[row.item.state]]
    : row.kind === 'booking' ? [row.item.venueName, row.item.location, row.item.no, row.item.unitName, row.item.applicant,
      row.item.purpose, row.item.meetingTitle, row.item.meetingNo, row.item.start, row.item.end, '场馆预约', bookingStates[row.item.state]]
    : row.kind === 'meeting' ? [row.item.title, row.item.no, row.item.place, row.item.start, row.item.publisher, row.item.unitName, '会议签到', attendanceLabel(row.item), row.item.status === 'pending' ? '待签到' : row.item.signedAt ? '已签到' : '']
    : row.kind === 'followup' ? ['会议纪要任务 督办 落实反馈', row.item.title, row.item.meetingTitle, row.item.meetingNo,
      row.item.assignee, row.item.unitName, row.item.publisher, row.item.due, taskStatus(row.item), row.item.remindCount ? '催办' : '']
    : row.kind === 'announcement' ? [row.item.title, row.item.no, row.item.publisher, row.item.unitName, row.item.due, '行政通知', receiptStatus(row.item),
      row.item.remindCount ? '催办' : '', row.item.overdue ? '逾期' : '']
    : row.kind === 'leave' ? [row.item.kind, row.item.no, row.item.applicant, row.item.approver, row.item.unitName,
      row.item.start, row.item.end, '请假', leaveLabel(row.item), ...(row.item.actualEnd || row.item.actions?.includes('report') ? ['销假'] : [])]
    : row.kind === 'repair' ? [row.item.title, row.item.place, row.item.no, row.item.unitName, row.item.applicant, row.item.worker, '报修', repairStates[row.item.state], row.item.overdue ? '超时' : '']
    : ['报账 报销', row.item.title, row.item.claimNo, row.item.archiveNo, row.item.submitterName, row.item.unitName,
        categoryLabels[row.item.category], statusText(row.item), row.kind === 'pending' ? '待审批' : row.item.canResubmit ? '退回 待补正' : '']
  if ('priority' in row && typeof row.priority === 'string') fields.push(row.priority)
  return term.split(/\s+/).every(word => fields.some(s => s?.toLowerCase().includes(word)))
}

export const minDay = '2000-01-01', maxDay = '2099-12-31'
export function chinaDay(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10)
}
export function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < minDay || day > maxDay) return false
  const d = new Date(day + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day
}
export function addDays(day: string, offset: number) {
  const next = new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
  return next < minDay ? minDay : next > maxDay ? maxDay : next
}
export function dayLabel(day: string) {
  return '日一二三四五六'[new Date(day + 'T00:00:00Z').getUTCDay()]
}
export function week(start: string) {
  const first = start < addDays(maxDay, -6) ? start : addDays(maxDay, -6)
  return Array.from({ length: 7 }, (_, i) => addDays(first, i))
}
export function suggestedTime(now = Date.now()) {
  const hour = new Date(now + 8 * 3600000).getUTCHours() + 1
  const start = hour < 7 || hour > 22 ? 9 : hour
  return { start: String(start).padStart(2, '0') + ':00', end: String(start + 1).padStart(2, '0') + ':00' }
}
export function scheduleIssue(input: ScheduleInput) {
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/
  if (!input.title.trim() || [...input.title.trim()].length > 80) return '请填写 1 至 80 字日程标题。'
  if (!validDay(input.date)) return '请选择有效的日程日期。'
  if (!hm.test(input.start) || !hm.test(input.end) || input.start >= input.end) return '结束时间须晚于开始时间。'
  if ([...input.place.trim()].length > 100 || [...input.note.trim()].length > 500) return '地点或备注超出字数限制。'
  return ''
}
