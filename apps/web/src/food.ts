import { foodKinds, foodStates, type FoodRow } from '../../shared/food.ts'
import type { User } from './office'
export { foodFields, actionIssue, foodInput, foodRoles } from '../../shared/food-forms.ts'

export function foodAccess(user: User) {
  return user.roles.length > 0 && !user.roles.some(role => ['super_admin', 'repairer', 'vendor'].includes(role))
}

export function foodKeywords(row: FoodRow) {
  return ['校园食安', '食堂安全', '食安', row.title, row.hall, row.no, row.category, row.worker,
    foodKinds[row.kind], foodStates[row.state], row.overdue ? '已超时' : ''].join(' ')
}
