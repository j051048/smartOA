import { approvers, roles, type User } from './office.ts'

export interface Assignment {
  owner: User
  reviewers: User[]
  issue: string
}

// 与 Java Routing.assign 和 Account.eligible 对齐。这里仅预览，不锁定审批人。
export function checkUnit(unitId: number, staff: User[], assigned: (number | null)[] = []): Assignment[] {
  return prepareRouting(staff)(unitId, assigned)
}

// 一次名册快照共用索引，指定人员按完整名册匹配，不能被自动候选人数上限截断。
export function prepareRouting(staff: User[]) {
  const active = staff.filter(u => u.enabled).sort((a, b) => a.id - b.id)
  const byId = new Map(active.map(u => [u.id, u]))
  const byUnit = new Map<number, User[]>()
  for (const u of active) {
    if (!byUnit.has(u.unitId)) byUnit.set(u.unitId, [])
    byUnit.get(u.unitId)!.push(u)
  }
  const global = approvers.map(role => active.filter(u => u.roles.includes(role)).slice(0, 5))
  return (unitId: number, assigned: (number | null)[] = []): Assignment[] => {
    const local = byUnit.get(unitId) ?? []
    const owners = local.filter(u => u.roles.includes('teacher'))
    // 排除经办人最多移除一人，预留五个席位可取到排除后的前四人。
    const candidates = approvers.map((role, i) => {
      const id = assigned[i]
      if (id != null) {
        const user = byId.get(id)
        return user?.roles.includes(role) && (i !== 0 || user.unitId === unitId) ? [user] : []
      }
      return i === 0 || i === 2 ? local.filter(u => u.roles.includes(role)).slice(0, 5) : global[i]
    })
    return allocate(owners, candidates, assigned)
  }
}

function allocate(owners: User[], candidates: User[][], assigned: (number | null)[]) {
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
