import type { Meal, MealShift } from '../../shared/meals'

export type MealRange = 'today' | 'future' | 'history'
export type MealFilter = 'all' | 'pending' | 'done' | 'abnormal' | 'missed'

const order: Record<Meal, number> = { breakfast: 0, lunch: 1, dinner: 2 }
export function selectShifts(rows: MealShift[], today: string, range: MealRange, hall: number, personal: boolean) {
  return rows.filter(r => (!personal || r.mine) && (!hall || r.hallId === hall) &&
    (range === 'today' ? r.date === today : range === 'future' ? r.date > today : r.date < today))
    .sort((a,b) => {
      if (a.date !== b.date) return (range === 'history' ? -1 : 1) * a.date.localeCompare(b.date)
      if (range === 'today' && a.canSubmit !== b.canSubmit) return a.canSubmit ? -1 : 1
      return order[a.meal] - order[b.meal] || a.hallId - b.hallId || a.id - b.id
    })
}
export function matchShift(row: MealShift, filter: MealFilter) {
  if (filter === 'all') return true
  if (filter === 'done') return row.state === 'submitted' || row.state === 'abnormal'
  if (filter === 'pending') return row.state === 'scheduled'
  return row.state === filter
}
export function mealIssue(row: MealShift, abnormal: boolean | null, note: string, files: number[]) {
  if (!row.canSubmit || !row.mine || row.state !== 'scheduled') return '当前排班不可填报，请刷新查看。'
  if (abnormal === null) return '请选择陪餐评价。'
  if (!note.trim() || [...note.trim()].length > 500) return '请填写 1 至 500 字的陪餐记录。'
  if (files.length > 4 || new Set(files).size !== files.length || files.some(id => !Number.isSafeInteger(id) || id <= 0))
    return '请核对照片，最多可附 4 张。'
  return ''
}
