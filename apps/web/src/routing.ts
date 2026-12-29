import { approvers, roles, type User } from './office.ts'

export interface Assignment {
  owner: User
  reviewers: User[]
  issue: string
}

// 与 Java Routing.assign 和 Account.eligible 对齐。这里仅预览，不锁定审批人。
export function checkUnit(unitId: number, staff: User[], assigned: (number | null)[] = []): Assignment[] {
  const active = staff.filter(u => u.enabled).sort((a, b) => a.id - b.id)
  const owners = active.filter(u => u.unitId === unitId && u.roles.includes('teacher'))
  // 排除经办人最多移除一人，预留五个席位即可取到排除后的前四人。
  const candidates = approvers.map((role, i) => active.filter(u => {
    const id = assigned[i]
    if (!u.roles.includes(role) || (i === 0 && u.unitId !== unitId)) return false
    return id != null ? u.id === id : i !== 2 || u.unitId === unitId
  }).slice(0, 5))
  return owners.map(owner => {
    const options = candidates.map(group => group.filter(u => u.id !== owner.id).slice(0, 4))
    const missing = options.findIndex(group => !group.length)
    const reviewers: User[] = []
    function assign(): boolean {
      if (reviewers.length === options.length) return true
      for (const person of options[reviewers.length]) {
        if (reviewers.some(p => p.id === person.id)) continue
        reviewers.push(person)
        if (assign()) return true
        reviewers.pop()
      }
      return false
    }
    const issue = missing >= 0
      ? '第 ' + (missing + 1) + ' 级' + (assigned[missing] != null ? '指定人无资格或涉及自审' : '缺少其他在岗' + roles[approvers[missing]])
      : assign() ? '' : '岗位人员重叠，无法安排四名不同审批人'
    return { owner, reviewers, issue }
  })
}
