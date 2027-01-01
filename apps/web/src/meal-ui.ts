import { shiftDay, validDate } from './schedule.ts'
import { dutyNames, mealNames, shiftStates, type MealDuty, type MealRoles, type MealRoleInput, type MealPerson, type MealPost,
  type MealBoard, type MealShift, type MealPlan } from '../../shared/meals.ts'
import { foodStates } from '../../shared/food.ts'

export const dutyActions = {
  grant: '新增授权', delegate: '临时代理', restore: '撤销代理', replace: '正式换人', revoke: '撤销授权',
}

export function activeAgent(duty: MealDuty, today: string) {
  return !!duty.agentId && duty.end >= today
}

export function availablePeople(data: MealRoles, hallId: number) {
  const occupied = new Set(data.duties.filter(d => d.hallId === hallId)
    .flatMap(d => activeAgent(d, data.today) ? [d.userId,d.agentId] : [d.userId]))
  return data.people.filter(p => !occupied.has(p.id))
}

export function dutyIssue(data: MealRoles, form: MealRoleInput) {
  if (!data.halls.some(h => h.id === form.hallId)) return '请选择食堂。'
  if (data.version !== form.version) return '岗位配置已更新，请重新打开。'
  if (form.action === 'grant') {
    if (!form.duty || !dutyNames[form.duty]) return '请选择食安岗位。'
    if (!availablePeople(data, form.hallId).some(p => p.id === form.userId)) return '请选择本食堂尚未任职的教职工。'
  } else if (!data.duties.some(d => d.hallId === form.hallId && d.userId === form.userId)) {
    return '原岗位已变动，请刷新后重新选择。'
  }
  if (form.action === 'delegate' || form.action === 'replace') {
    if (!availablePeople(data, form.hallId).some(p => p.id === form.targetId)) return '请选择本食堂尚未任职的接任人或代理人。'
    if (form.action === 'delegate') {
      if (!validDate(form.start) || form.start < data.today) return '代理开始日期不能早于今天。'
      if (!validDate(form.end) || form.end < form.start || form.end > shiftDay(form.start,365)) return '代理期限含首尾，最长 366 天。'
    }
  }
  return reasonIssue(form.reason)
}

export function reasonIssue(value: string) {
  return !value.trim() || [...value.trim()].length > 200 ? '请填写原因，最多 200 字。' : ''
}

export function eligible(person:MealPerson, post?:MealPost) {
  return post==='leader' ? person.canLead : post==='teacher' ? person.canTeach : true
}

export function planIssue(board: MealBoard, plan: MealPlan, previous?: MealShift) {
  if (!board.halls.some(h => h.id === plan.hallId && h.canPlan)) return '请选择有权排班的食堂。'
  if (!validDate(plan.date) || plan.date < board.today || plan.date > shiftDay(board.today,365)) return '请选择今天至未来 365 天内的日期。'
  if (!mealNames[plan.meal]) return '请选择餐次。'
  if (!board.people.some(p => p.id === plan.userId && eligible(p,previous?.post ?? plan.post)) || previous?.userId === plan.userId)
    return '请选择符合本次岗位资格的陪餐人员。'
  if (board.shifts.some(s => s.userId === plan.userId && s.date === plan.date && s.meal === plan.meal && s.state !== 'cancelled'))
    return '该职工本餐次已有安排，请换人或调整日期、餐次。'
  return ''
}

export function caseLabel(s: MealShift) {
  if (!s.caseState) return ''
  return foodStates[s.caseState as keyof typeof foodStates] || '跟进中'
}
export function scheduledLabel(s: MealShift) {
  return s.overdue && s.state === 'scheduled' ? '待补记' : shiftStates[s.state]
}

export function orderMeals(items: MealShift[], today: string) {
  const rank = (s: MealShift) => s.state === 'cancelled' ? 5 : s.todo ? 0 : s.date === today ? 1 : s.date > today ? 2 : 3
  const slots = { breakfast: 1, lunch: 2, dinner: 3 }
  return [...items].sort((a,b) => rank(a)-rank(b) || (a.date.localeCompare(b.date)*(rank(a) >= 3 ? -1 : 1))
    || slots[a.meal]-slots[b.meal] || b.id-a.id)
}
