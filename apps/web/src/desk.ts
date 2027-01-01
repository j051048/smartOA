import type { Claim } from './office'
import { states as bookingStates, keywords as bookingKeywords, type BookingRow } from './venues.ts'
import type { Schedule } from './schedule'
import type { InboxRow, SentRow } from './announcements'
import { statuses as attendance, type MeetingRow, type HostedRow } from './meetings.ts'
import { taskStates, type MeetingTask } from '../../shared/meeting-tasks.ts'
import { taskKeywords } from './meeting-tasks.ts'
import type { TodoOrder } from '../../shared/desk-sync.ts'
import { prioritize, type Priority } from '../../shared/desk-priority.ts'
import { repairLabel, type RepairRow } from './repairs.ts'
import { workLabel, interval, keywords, label, title, type LeaveRow } from './leaves.ts'
import { approvalPath, categories, formatAmount } from './reimbursement.ts'
import { isInProgress } from '../../shared/desk-progress.ts'
import { foodStates, type FoodRow } from '../../shared/food.ts'
import { foodKeywords } from './food.ts'
import { mealNames, mealPeriods, shiftStates, type MealShift } from '../../shared/meals.ts'
import type { AgentWallet } from '../../shared/agents'
import { travelStates, type TravelRow } from '../../shared/travel.ts'
import { purchaseStates, type PurchaseRow } from '../../shared/purchases.ts'

export type DeskClaim = Pick<Claim, 'id' | 'claimNo' | 'revision' | 'submitterName' | 'unitName' |
  'category' | 'amountCents' | 'title' | 'state' | 'stage' | 'createdAt' | 'canDecide' | 'canResubmit'> & { archiveNo?: string | null }
export type QuickResult = {id:number; no:string; result:import('../../shared/claim-receipt').Receipt}
export interface Workbench {
  claimTotals?: import('../../shared/desk-query').ClaimTotals | null
  reviewDays?: import('../../shared/activity').ReviewDay[]
  latestDraft?: import('../../shared/teacher-entry').LatestDraft | null
  today: string
  todayCount: number
  pending: DeskClaim[]
  mine: DeskClaim[]
  tasks: Schedule[]
  repairs?: RepairRow[]
  leaves?: LeaveRow[]
  announcements?: InboxRow[]
  meetings?: MeetingRow[]
  meetingTasks?: MeetingTask[]
  bookings?: BookingRow[]
  food?: FoodRow[]
  meals?: MealShift[]
  travels?: TravelRow[]
  purchases?: PurchaseRow[]
  agentWallet?: AgentWallet | null
}
export type DeskRow = {
  id: number; key: string; title: string; subtitle: string; label: string; keywords: string; priority?: Priority
} & ({ kind: 'task'; item: Schedule } | { kind: 'repair'; item: RepairRow } | { kind: 'leave'; item: LeaveRow }
   | { kind: 'announcement'; item: InboxRow | SentRow }
   | { kind: 'meeting'; item: MeetingRow | HostedRow }
   | { kind: 'followup'; item: MeetingTask }
   | { kind: 'booking'; item: BookingRow }
   | { kind: 'food'; item: FoodRow }
   | { kind: 'meal'; item: MealShift }
   | { kind: 'travel'; item: TravelRow }
   | { kind: 'purchase'; item: PurchaseRow }
   | { kind: 'return' | 'approval' | 'application'; item: DeskClaim })

function claimRow(c: DeskClaim, application = false): DeskRow {
  const label = c.canResubmit ? '待补件' : c.canDecide ? '待审批'
    : c.state === 'archived' ? '已归档' : c.state === 'rejected' ? '已退回' : '待' + approvalPath[c.stage - 1] + '审批'
  const subtitle = [application && c.state === 'archived' ? '查看付款进度' : '', !application && !c.canResubmit ? c.submitterName : '', categories[c.category] + '报账', '¥ ' + formatAmount(c.amountCents), c.claimNo, c.archiveNo]
    .filter(Boolean).join(' · ')
  return { id: c.id, key: 'claim-' + c.id, item: c, kind: application ? 'application' : c.canResubmit ? 'return' : 'approval',
    title: c.title, label, subtitle, keywords: ['报账 报销', c.title, subtitle, c.submitterName, c.unitName, label, c.canResubmit ? '退回 待补正' : ''].join(' ') }
}

function taskRow(item: Schedule, today: string): DeskRow {
  const subtitle = [item.date === today ? '今天' : item.date, item.start + '–' + item.end, item.place].filter(Boolean).join(' · ')
  return { id: item.id, key: 'task-' + item.id, item, kind: 'task', title: item.title,
    label: item.state === 'done' ? '已完成' : item.date < today ? '已过期' : item.date === today ? '今日日程' : '个人日程',
    subtitle, keywords: [item.title, subtitle, item.date, item.note, '个人日程'].join(' ') }
}

function repairRow(item: RepairRow): DeskRow {
  const label = repairLabel(item)
  const subtitle = ['报修', item.place, item.no].join(' · ')
  return { id: item.id, key: 'repair-' + item.id, item, kind: 'repair', title: item.title,
    label, subtitle, keywords: [item.title, subtitle, item.applicant, item.worker, item.unitName, label].join(' ') }
}

function leaveRow(item: LeaveRow): DeskRow {
  const subtitle = interval(item.start,item.end) + ' · ' + workLabel(item)
  return { id: item.id, key: 'leave-' + item.id, kind: 'leave', item, title: title(item), label: label(item),
    subtitle, keywords: keywords(item) + ' ' + subtitle }
}

function bookingRow(item: BookingRow): DeskRow {
  const subtitle = [item.mine ? '场馆预约' : item.applicant, interval(item.start,item.end), item.people + ' 人'].join(' · ')
  return { id: item.id, key: 'booking-' + item.id, kind: 'booking', item, title: item.venueName + ' · ' + item.purpose,
    label: bookingStates[item.state], subtitle, keywords: '场馆预约 ' + bookingKeywords(item) }
}

function meetingRow(item: MeetingRow | HostedRow): DeskRow {
  const label = 'total' in item ? '签到 '+(item.present+item.late)+'/'+item.total : item.status !== 'pending' ? attendance[item.status]
    : item.phase === 'closed' ? '已截止' : item.phase === 'open' ? '签到中' : '待签到'
  const subtitle = [item.place, '签到 ' + interval(item.opens, item.closes)].join(' · ')
  return { id: item.id, key: 'meeting-' + item.id, kind: 'meeting', item, title: item.title,
    label, subtitle, keywords: ['会议签到', item.title, item.no, item.publisher, item.unitName, label, subtitle].join(' ') }
}

function followupRow(item: MeetingTask): DeskRow {
  const label = !item.available && item.actions.includes('reassign') ? '待改派' : taskStates[item.state]
  const subtitle = [item.meetingTitle,item.assignee,item.due+' 截止'].join(' · ')
  return { id:item.id, key:'followup-'+item.id, kind:'followup', item, title:item.title, label, subtitle,
    keywords:'会议督办 会议待办 纪要事项 落实反馈 '+taskKeywords(item) }
}

function announcementRow(item: InboxRow | SentRow): DeskRow {
  const label = 'total' in item ? '回执 '+item.ackCount+'/'+item.total : item.ackAt ? '已回执' : item.overdue ? '回执逾期' : '待回执'
  const subtitle = [item.unitName, item.publisher, item.due + ' 截止', 'total' in item ? '我发布的' : item.unread ? item.remindCount ? '催办提醒' : '未读' : '已读'].join(' · ')
  return { id: item.id, key: 'announcement-' + item.id, kind: 'announcement', item, title: item.title,
    label, subtitle, keywords: ['行政通知', item.title, item.no, label, subtitle].join(' ') }
}

function foodRow(item: FoodRow): DeskRow {
  const label = (item.overdue ? '超时 · ' : '') + foodStates[item.state]
  return { id: item.id, key: 'food-' + item.id, kind: 'food', item, title: item.title,
    subtitle: ['校园食安', item.hall, item.no].join(' · '), label, keywords: foodKeywords(item) }
}

function mealRow(item: MealShift): DeskRow {
  const title = item.hall + ' · ' + mealNames[item.meal] + '陪餐'
  const subtitle = item.date + ' · ' + mealPeriods[item.meal] + (item.reminders ? ' · 已提醒 ' + item.reminders + ' 次' : '')
  const label = item.overdue && item.state === 'scheduled' ? '待补记' : shiftStates[item.state]
  return { id: item.id, key: 'meal-' + item.id, kind: 'meal', item, title, subtitle, label,
    keywords: ['校园食安', '食堂安全', '陪餐记录', item.person, title, subtitle, label].join(' ') }
}

function travelRow(item: TravelRow): DeskRow {
  const label = item.task || travelStates[item.state]
  const title = item.person + ' · ' + item.origin + ' → ' + item.destination
  const subtitle = ['差旅',item.no,item.start + ' 至 ' + item.end, '¥ ' + formatAmount(item.amountCents)].join(' · ')
  return { id:item.id, key:'travel-'+item.id, kind:'travel', item, title, subtitle, label,
    keywords:['差旅 出差 借款 冲销',title,subtitle,item.unit,item.projectName,item.claimNo,item.archiveNo,label].join(' ') }
}

function purchaseRow(item: PurchaseRow): DeskRow {
  const label = item.task || purchaseStates[item.state]
  const subtitle = [item.hall || '采购申请', item.no, '¥ ' + formatAmount(item.amountCents)].join(' · ')
  return { id:item.id, key:'purchase-'+item.id, kind:'purchase', item, title:item.title, subtitle, label,
    keywords:['采购',item.title,subtitle,item.person,item.unit,item.supplier,item.projectName,label].join(' ') }
}

// History rows use the same keys, links and display labels as today's tasks.
export const deskRows = { claimRow, taskRow, bookingRow, announcementRow, meetingRow, followupRow, mealRow, travelRow, purchaseRow, foodRow, leaveRow, repairRow }

// Include the most recent application of each kind, up to the four-row limit.
export function preview(rows: DeskRow[]) {
  const required = new Set([...new Set(rows.map(row => row.kind))].slice(0,4).map(k => rows.findIndex(r => r.kind === k)))
  let rest = 4 - required.size
  return rows.filter((_, index) => required.has(index) || rest-- > 0)
}

export function queues(data?: Workbench) {
  if (!data) return { todo: [], mine: [] }
  const tasks = data.tasks.filter(t => !t.leaveId && t.inTodo && t.state === 'open').map(t => taskRow(t, data.today))
  const repairRows = data.repairs ?? []
  const bookings = data.bookings ?? []
  const leaveRows = data.leaves ?? []
  const food = data.food ?? []
  const travels = data.travels ?? []
  const purchases = data.purchases ?? []
  const mine = [...data.mine.map(c => claimRow(c, true)), ...repairRows.filter(r => r.mine).map(repairRow),
    ...food.filter(r => r.mine).map(foodRow),
    ...travels.filter(r => r.mine).map(travelRow),
    ...purchases.filter(r => r.mine).map(purchaseRow),
    ...leaveRows.filter(r => r.mine).map(leaveRow), ...bookings.filter(r => r.mine).map(bookingRow)]
  const created = (row: DeskRow) => 'createdAt' in row.item ? Date.parse(row.item.createdAt) : 0
  mine.sort((a, b) => created(b) - created(a))
  return {
    todo: [
      ...tasks.filter(t => t.kind === 'task' && t.item.date <= data.today),
      ...(data.meals ?? []).filter(m => m.todo && m.mine && m.date === data.today && m.state === 'scheduled').map(mealRow),
      ...(data.meetings ?? []).filter(m => m.status === 'pending' && m.phase !== 'closed').map(meetingRow),
      ...(data.meetingTasks ?? []).filter(m => m.todo).map(followupRow),
      ...(data.announcements ?? []).filter(a => !a.ackAt).map(announcementRow),
      ...food.filter(r => r.todo).map(foodRow),
      ...travels.filter(r => r.todo).map(travelRow),
      ...purchases.filter(r => r.todo).map(purchaseRow),
      ...bookings.filter(r => r.todo).map(bookingRow),
      ...leaveRows.filter(r => r.todo).map(leaveRow),
      ...repairRows.filter(r => r.todo).map(repairRow),
      ...data.pending.filter(c => c.canDecide).map(c => claimRow(c)),
      ...data.mine.filter(c => c.canResubmit).map(c => claimRow(c)),
      ...tasks.filter(t => t.kind === 'task' && t.item.date > data.today),
    ],
    mine,
  }
}

export function priorityQueues(data?: Workbench,order?:TodoOrder) {
  const { todo, mine } = queues(data)
  return { todo: prioritize(todo, data?.today ?? '',order), mine }
}

// A status badge or the time line may already communicate the reason for priority.
export function priorityNote(row: DeskRow) {
  const value = row.priority
  if (!value || row.label.includes(value) || (value === '已逾期' && /逾期|超时/.test(row.label))) return ''
  if (value === '今日' && row.kind === 'task') return ''
  if (value === '今日' && (row.kind === 'announcement' || row.kind === 'followup')) return '今日截止'
  if (value === '可签到' && row.label === '签到中') return ''
  return value
}

export function findRows(rows: DeskRow[], text: string, kind = '') {
  const words = text.trim().toLowerCase().split(/\s+/)
  return rows.filter(r => {
    if (kind && r.kind !== kind) return false
    const subject = [r.keywords,r.label,r.priority].join(' ').toLowerCase()
    return words.every(word => subject.includes(word))
  })
}

// 和“我的申请”共用归属过滤、排序及原单链接。已退给本人补正的报账仍在待办中。
export function ongoing(rows: DeskRow[]) {
  return rows.filter(row => isInProgress(row.kind, row.item))
}

export function deskSearch(data: Workbench | undefined, keyword: string) {
  if (!keyword.trim()) return []
  const { todo, mine } = queues(data)
  const active = new Set(todo.map(r => r.key))
  return findRows([...todo, ...mine.filter(r => !active.has(r.key))], keyword)
}
