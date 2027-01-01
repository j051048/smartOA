import { mealPeriods, type Meal } from './meals.ts'
import type { TodoOrder } from './desk-sync.ts'

// Restrict ordering to the timing information shared by both clients. Authorization and membership stay upstream.
type Entry = { kind: 'task' | 'schedule'; item: { date: string; start: string } }
  | { kind: 'meeting'; item: { phase: string; opens: string; closes: string } }
  | { kind: 'meal'; item: { date: string; meal: Meal; reminders?: number } }
  | { kind: 'followup'; item: { due: string; remindCount: number; state: string } }
  | { kind: 'announcement'; item: { due: string; remindCount: number } }
  | { kind: 'booking' | 'leave' | 'travel'; item: { start: string; state: string } }
  | { kind: 'food'; item: { dueAt: string; reminders?: number } }
  | { kind: 'repair'; item: { state: string; followup?: { dueAt: string; count?: number } } }
  | { kind: 'purchase' | 'pending' | 'rejected' | 'mine' | 'return' | 'approval' | 'application'; item: { id: number; createdAt?: string } }

// An API local time is already on the campus clock. Only convert explicitly zoned
// instants. Date-only deadlines belong after the day's timed appointments.
function campusTime(raw?: string): string {
  if (!raw) return ''
  const parts = /^(\d{4}-\d\d-\d\d)(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(raw)
  if (!parts) return ''
  const [, day, hour, minute, second, zone] = parts
  const date = new Date(day + 'T00:00:00Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return ''
  if (!hour) return day + 'T23:59:59'
  const local = day + 'T' + hour + ':' + minute + ':' + (second || '00')
  if (!zone) return local
  const time = Date.parse(local + zone)
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0,19) : ''
}

function due(row: Entry): string {
  if (row.kind === 'schedule' || row.kind === 'task') return row.item.date + 'T' + row.item.start
  if (row.kind === 'meeting') return row.item.phase === 'open' ? row.item.closes : row.item.opens
  if (row.kind === 'meal') return row.item.date + 'T' + mealPeriods[row.item.meal]?.slice(0,5)
  if (row.kind === 'announcement' || row.kind === 'followup') return row.item.due
  if (row.kind === 'booking' || row.kind === 'leave' || row.kind === 'travel') return row.item.start
  return row.kind === 'food' ? row.item.dueAt : row.kind === 'repair' ? row.item.followup?.dueAt ?? '' : ''
}
export type Priority = '已逾期' | '可签到' | '待补正' | '今日' | '已催办' | ''
function priority(row: Entry, today: string, deadline: string): Priority {
  if (('overdue' in row.item && row.item.overdue) || ((row.kind === 'schedule' || row.kind === 'task') && deadline && row.item.date < today)) return '已逾期'
  if (row.kind === 'meeting' && row.item.phase === 'open') return '可签到'
  if (row.kind === 'rejected' || row.kind === 'return' || (row.kind === 'leave' || row.kind === 'booking' || row.kind === 'travel' || row.kind === 'followup') && row.item.state === 'returned'
    || row.kind === 'repair' && row.item.state === 'returned') return '待补正'
  if (today && deadline.slice(0,10) === today) return '今日'
  if ((row.kind === 'announcement' || row.kind === 'followup') && row.item.remindCount) return '已催办'
  if ((row.kind === 'food' || row.kind === 'meal') && row.item.reminders || row.kind === 'repair' && row.item.followup?.count) return '已催办'
  return ''
}
const order = ['已逾期','可签到','待补正','今日','已催办',''] as const
export const priorityGuide = '逾期、可签到、待补正、今日、已催办依次优先。同类按时间从早到晚排列，未来日程和未开放的签到靠后。'
export function priorityChoices(rows: readonly { priority?: Priority }[]) {
  const counts = new Map<Priority, number>()
  for (const { priority } of rows) {
    if (priority) counts.set(priority, (counts.get(priority) ?? 0) + 1)
  }
  const choices: { value: Exclude<Priority,''>; count: number }[] = []
  for (const value of order) {
    const count = counts.get(value)
    if (value && count) choices.push({ value, count })
  }
  return choices
}
export function prioritize<T extends Entry>(rows: T[], today: string, mode:TodoOrder='smart'): (T & { priority: Priority })[] {
  return rows.map((row, index) => {
    const deadline = campusTime(due(row))
    const label = priority(row, today, deadline)
    const upcoming = (row.kind === 'schedule' || row.kind === 'task') && deadline && row.item.date > today || row.kind === 'meeting' && row.item.phase === 'upcoming'
    const rank = !label && upcoming ? order.length : order.indexOf(label)
    // A claim creation time is a tie-breaker, never a due date or an overdue marker.
    const submitted = row.kind === 'pending' || row.kind === 'approval' ? campusTime(row.item.createdAt) : ''
    if(mode==='time'){
      const filed = row.kind==='rejected'||row.kind==='return' ? campusTime(row.item.createdAt) : submitted
      return { row:{...row,priority:label}, rank:0, deadline:deadline||filed||'~', index }
    }
    return { row: { ...row, priority: label }, rank, deadline: deadline || '~' + (submitted || '~'), index }
  }).sort((a,b) => a.rank - b.rank || (a.deadline === b.deadline ? a.index - b.index : a.deadline < b.deadline ? -1 : 1))
    .map(entry => entry.row)
}
