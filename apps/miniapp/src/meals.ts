import { shiftStates, type Meal, type MealShift, type MealRequirement } from '../../shared/meals.ts'
import { foodStates } from '../../shared/food.ts'

export type MealRange = 'today' | 'future' | 'history'
export type MealFilter = 'all' | 'pending' | 'done' | 'abnormal' | 'missed'

const order: Record<Meal, number> = { breakfast: 0, lunch: 1, dinner: 2 }
export function selectShifts(rows: MealShift[], today: string, range: MealRange, hall: number, personal = true) {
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
  if (!row.canSubmit || !row.mine || row.state !== 'scheduled' || row.conflict) return '当前排班不可填报，请刷新查看。'
  if (abnormal === null) return '请选择陪餐评价。'
  if (!note.trim() || [...note.trim()].length > 500) return '请填写 1 至 500 字的陪餐记录。'
  if (files.length > 4 || new Set(files).size !== files.length || files.some(id => !Number.isSafeInteger(id) || id <= 0))
    return '请核对照片，最多可附 4 张。'
  return ''
}

export const quickNotes = ['餐具清洁','就餐有序','菜品供应充足']
export function appendObservation(note: string, phrase: string) {
  const next = note.trim() ? note.trim() + '，' + phrase : phrase
  return note.includes(phrase) || next.length > 500 ? note : next
}

export function mealStatus(row: MealShift) {
  if (row.state === 'abnormal') return foodStates[row.caseState as keyof typeof foodStates] || '已报异常'
  if (row.state === 'scheduled') {
    if (row.conflict) return '需换班'
    if (row.overdue) return '超时待补录'
    if (row.canSubmit) return '待填报'
  }
  return shiftStates[row.state]
}

export function personalHighlight(rows: MealShift[], today: string, hall: number) {
  return selectShifts(rows,today,'today',hall).find(row => row.state !== 'cancelled')
    ?? selectShifts(rows,today,'future',hall).find(row => row.state === 'scheduled')
}

export function mealGaps(rows: MealRequirement[], today: string, focus = 0) {
  const rank = (row: MealRequirement) => row.id === focus ? 0 : row.date >= today ? 1 : 2
  return rows.filter(row => row.missingLeaders || row.missingTeachers)
    .sort((a,b) => rank(a) - rank(b) || a.date.localeCompare(b.date) || order[a.meal] - order[b.meal])
}
export function gapText(row: MealRequirement) {
  return [row.missingLeaders ? '学校负责人 ' + row.missingLeaders + ' 名' : '',
    row.missingTeachers ? '轮值教师 ' + row.missingTeachers + ' 名' : ''].filter(Boolean).join('、')
}

export type LedgerRange = 'today' | 'all' | 'attention' | 'abnormal'
export function ledgerRows(rows: MealShift[], today: string, range: LedgerRange) {
  const rank = (row: MealShift) => row.state === 'scheduled' && row.date === today ? 0 : row.date >= today ? 1 : 2
  return rows.filter(row => {
    if (range === 'today') return row.date === today && row.state !== 'cancelled'
    if (range === 'abnormal') return row.state === 'abnormal'
    if (range === 'attention') return row.state === 'missed' || row.state === 'scheduled' && (row.overdue || row.conflict)
    return true
  }).sort((a,b) => rank(a) - rank(b) || (a.date < today ? -1 : 1) * a.date.localeCompare(b.date)
    || order[a.meal] - order[b.meal] || a.id - b.id)
}
