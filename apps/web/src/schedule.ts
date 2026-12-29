export interface ScheduleInput {
  title: string
  date: string
  start: string
  end: string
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

// Only the clock uses the Beijing offset. A schedule date is a calendar key,
// so all date arithmetic below stays independent of the browser's timezone.
const dayMs = 86400000
export const firstDay = '2000-01-01', lastDay = '2099-12-31'
export const weekdays = ['一', '二', '三', '四', '五', '六', '日']

export function beijingToday(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10)
}

export function validDate(date?: string): date is string {
  return !!date && /^\d{4}-\d\d-\d\d$/.test(date) && date >= firstDay && date <= lastDay
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
}

export function weekday(date: string) {
  return (new Date(date).getUTCDay() + 6) % 7
}

export function shiftDay(date: string, days: number) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10)
}

export function shiftMonth(date: string, months: number) {
  const d = new Date(date)
  const target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate()
  return new Date(target + (Math.min(last, d.getUTCDate()) - 1) * dayMs).toISOString().slice(0, 10)
}

export function calendarRange(anchor: string, mode: 'mini' | 'week' | 'month') {
  const first = mode === 'month' ? anchor.slice(0, 7) + '-01' : anchor
  const start = mode === 'mini' ? first : shiftDay(first, -weekday(first))
  const days = mode === 'month' ? (Date.parse(shiftMonth(first, 1)) - Date.parse(start)) / dayMs : 7
  const dates = Array.from({ length: Math.ceil(days / 7) * 7 }, (_, i) => shiftDay(start, i))
  const from = dates[0] < firstDay ? firstDay : dates[0]
  const to = dates.at(-1)! > lastDay ? lastDay : dates.at(-1)!
  return { dates, from, to }
}

export function scheduleFields(item: ScheduleInput): ScheduleInput {
  const { date, start, end, title, place, note, inTodo } = item
  return { date, start, end, title: title.trim(), place: place.trim(), note: note.trim(), inTodo }
}

export function inputIssue(input: ScheduleInput) {
  const value = scheduleFields(input)
  if (!value.title || [...value.title].length > 80) return '请填写 1 至 80 字的日程主题。'
  if (!validDate(value.date)) return '请选择 2000 至 2099 年内的有效日期。'
  if (![value.start, value.end].every(t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) return '请填写完整的开始和结束时间。'
  if (value.end <= value.start) return '结束时间须晚于开始时间，跨天日程请分开添加。'
  if ([...value.place].length > 100 || [...value.note].length > 500) return '地点最多 100 字，备注最多 500 字。'
  return ''
}

export function overlapping(items: Schedule[], value: ScheduleInput, exceptId?: number) {
  if (!value.start || !value.end || value.end <= value.start) return []
  return items.filter(row => row.id !== exceptId && row.state === 'open' && row.date === value.date
    && row.start < value.end && value.start < row.end)
}
