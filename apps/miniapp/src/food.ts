import type { FoodHall, FoodRow } from '../../shared/food'

export type FoodFilter = 'all' | 'todo' | 'overdue' | 'done' | 'mine'

export function foodFilter(row: FoodRow, mode: FoodFilter) {
  if (mode === 'all') return true
  if (mode === 'done') return row.state === 'done' || row.state === 'recorded'
  return row[mode]
}

export function inspectionHalls(halls: FoodHall[]) {
  return halls.filter(hall => hall.roles.includes('inspect'))
}
