import { mealPeriods, type Meal } from './meals.ts'

// Restrict ordering to the timing information shared by both clients. Authorization and membership stay upstream.
type Entry = { kind: 'task' | 'schedule'; item: { date: string; start: string } }
  | { kind: 'meeting'; item: { phase: string; opens: string; closes: string } }
  | { kind: 'meal'; item: { date: string; meal: Meal } }
  | { kind: 'followup'; item: { due: string; remindCount: number; state: string } }
  | { kind: 'announcement'; item: { due: string; remindCount: number } }
  | { kind: 'booking' | 'leave' | 'travel'; item: { start: string; state: string } }
  | { kind: 'food'; item: { dueAt: string } }
  | { kind: 'repair'; item: { state: string; followup?: { dueAt: string } } }
  | { kind: 'purchase' | 'pending' | 'rejected' | 'mine' | 'return' | 'approval' | 'application'; item: { id: number } }

function due(row: Entry): string {
  if (row.kind === 'schedule' || row.kind === 'task') return row.item.date + 'T' + row.item.start
  if (row.kind === 'meeting') return row.item.phase === 'open' ? row.item.closes : row.item.opens
  if (row.kind === 'meal') return row.item.date + 'T' + mealPeriods[row.item.meal]?.slice(0,5)
  if ((row.kind === 'announcement' || row.kind === 'followup')) return row.item.due + 'T23:59'
  if (row.kind === 'booking' || row.kind === 'leave' || row.kind === 'travel') return row.item.start
  const instant = row.kind === 'food' ? row.item.dueAt : row.kind === 'repair' ? row.item.followup?.dueAt : ''
  if (!instant) return ''
  const time = Date.parse(instant)
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0,16) : ''
}
export type Priority = '已逾期' | '可签到' | '待补正' | '今日' | '已催办' | ''
function priority(row: Entry, today: string, deadline: string): Priority {
  if (('overdue' in row.item && row.item.overdue) || ((row.kind === 'schedule' || row.kind === 'task') && row.item.date < today)) return '已逾期'
  if (row.kind === 'meeting' && row.item.phase === 'open') return '可签到'
  if (row.kind === 'rejected' || row.kind === 'return' || (row.kind === 'leave' || row.kind === 'booking' || row.kind === 'travel' || row.kind === 'followup') && row.item.state === 'returned'
    || row.kind === 'repair' && row.item.state === 'returned') return '待补正'
  if (deadline.startsWith(today)) return '今日'
  if ((row.kind === 'announcement' || row.kind === 'followup') && row.item.remindCount) return '已催办'
  return ''
}
const ranks = { '已逾期':0, '可签到':1, '待补正':2, '今日':3, '已催办':4, '':5 }
export function prioritize<T extends Entry>(rows: T[], today: string): (T & { priority: Priority })[] {
  return rows.map((row, index) => {
    const deadline = due(row) || ''
    const label = priority(row, today, deadline)
    const upcoming = (row.kind === 'schedule' || row.kind === 'task') && row.item.date > today || row.kind === 'meeting' && row.item.phase === 'upcoming'
    const rank = !label && upcoming ? 6 : ranks[label]
    return { row: { ...row, priority: label }, rank, deadline: deadline || '~', index }
  }).sort((a,b) => a.rank - b.rank || (a.deadline === b.deadline ? a.index - b.index : a.deadline < b.deadline ? -1 : 1))
    .map(entry => entry.row)
}
