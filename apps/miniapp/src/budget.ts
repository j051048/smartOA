export interface Project {
  code: string
  name: string
  balance: {
    limitCents: number
    heldCents: number
    spentCents: number
    availableCents: number
    status: 'normal' | 'warning' | 'exhausted'
  }
}

export interface BudgetOptions {
  year: number
  version: number
  required: boolean
  unitId: number
  unitName: string
  warningPercent: number
  projects: Project[]
}

export interface BudgetSelection {
  budgetYear: number
  budgetVersion: number
  projectCode: string
}

export interface Funding {
  year: number
  version: number
  projectCode: string
  projectName: string
  state: 'held' | 'spent' | 'released'
  amountCents: number
  availableAfterCents: number
  warning: boolean
  heldAt: string
  settledAt: string | null
}

export const fundingLabels = { held: '占用', spent: '扣减', released: '释放' }

function isCents(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 999_999_999_999
}

// 仅接受明确的未启用标记，缺少字段、部门不符、金额失衡时要求刷新。
export function isBudgetOptions(data: unknown, unitId: number | undefined): data is BudgetOptions {
  const plan = data as BudgetOptions | null
  if (!plan || !unitId || plan.unitId !== unitId || typeof plan.unitName !== 'string'
    || !Number.isInteger(plan.year) || plan.year < 2000 || plan.year > 9999
    || !Number.isSafeInteger(plan.version) || plan.version < 0 || typeof plan.required !== 'boolean'
    || !Number.isInteger(plan.warningPercent) || plan.warningPercent < 1 || plan.warningPercent > 100
    || !Array.isArray(plan.projects) || plan.projects.length > 100) return false
  if (plan.version === 0) return !plan.projects.length
  if (!plan.required) return false
  const codes = new Set<string>()
  return plan.projects.every(p => {
    if (typeof p?.code !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(p.code) || codes.has(p.code)
      || typeof p.name !== 'string' || !p.name.trim() || !p.balance) return false
    codes.add(p.code)
    const { limitCents, spentCents, heldCents, availableCents, status } = p.balance
    return [limitCents, spentCents, heldCents, availableCents].every(isCents)
      && limitCents === spentCents + heldCents + availableCents
      && ['normal', 'warning', 'exhausted'].includes(status)
  })
}

export function selectedProject(plan?: BudgetOptions, selection?: BudgetSelection) {
  if (plan?.required && selection?.budgetYear === plan.year && selection.budgetVersion === plan.version) {
    return plan.projects.find(p => p.code === selection.projectCode)
  }
}

// 沿用 Nexus 的整数分比较，预警按占用和已用之和计算，展示时才格式化。
export function estimateBudget(project: Project, amountCents: number, warningPercent: number) {
  const { availableCents, limitCents } = project.balance
  const after = availableCents - amountCents
  const exceeded = after < 0 || availableCents === 0
  const warning = !exceeded && (limitCents - after) * 100 >= limitCents * warningPercent
  return { after, exceeded, warning }
}
