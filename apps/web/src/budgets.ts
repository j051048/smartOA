import { parseYuan } from './reimbursement.ts'

export const fundingStates = { held: '占用', spent: '扣减', released: '释放' }
export const actions = { hold: '占用', spend: '扣减', release: '释放' }
export const statuses = { normal: '正常', warning: '预警', exhausted: '已用尽' }
export type Balance = {
  limitCents: number; heldCents: number; spentCents: number; availableCents: number; status: keyof typeof statuses
}
type Project = { code: string; name: string; balance: Balance }
type Department = { unitId: number; unitName: string }
type Unit = Department & { balance: Balance; projects: Project[] }
type Edition = { version: number; reason: string; actor: string; createdAt: string; limitCents: number; warningPercent: number }
export type Overview = {
  year: number; currentYear: number; version: number; warningPercent: number; required: boolean
  balance: Balance; units: Unit[]; directory: Department[]; history: Edition[]; years: number[]
}
export type Options = Department & Pick<Overview, 'year' | 'version' | 'required' | 'warningPercent'> & { projects: Project[] }
export type Funding = {
  year: number; version: number; projectCode: string; projectName: string; state: keyof typeof fundingStates
  amountCents: number; availableAfterCents: number; warning: boolean; heldAt: string; settledAt: string | null
}
type Entry = Department & Pick<Funding, 'year' | 'projectCode' | 'projectName' | 'amountCents' | 'availableAfterCents' | 'warning'> & {
  id: number; claimNo: string; revision: number; kind: keyof typeof actions; actor: string; createdAt: string
}
export type Ledger = { page: number; size: number; total: number; rows: Entry[]; monthly?: {month:string; hold:number; release:number; spend:number; entries:number}[] }
export type Filters = { unitId: number | ''; projectCode: string; kind: keyof typeof actions | ''; q: string }

export function ledgerPath(year: number, filter: Filters, page: number) {
  const query = new URLSearchParams({ year: String(year), page: String(page), size: '15' })
  for (const key of ['unitId', 'projectCode', 'kind', 'q'] as const) {
    const value = String(filter[key]).trim()
    if (value) query.set(key, value)
  }
  return 'budgets/ledger?' + query
}

export function trial(balance: Balance, amount: number, warningPercent: number) {
  const after = balance.availableCents - amount
  return { after, warn: after >= 0 && (balance.heldCents + balance.spentCents + amount) * 100 >= balance.limitCents * warningPercent }
}

// 显示时向下截取两位，避免 79.999% 被四舍五入为已达 80% 预警线。
export function usageRate(item: Balance) {
  if (!item.limitCents) return '—'
  const used = item.spentCents + item.heldCents
  const value = Number(BigInt(used) * 10000n / BigInt(item.limitCents)) / 100
  return used && !value ? '<0.01%' : value + '%'
}

type Item = { code: string; name: string; limitCents: number }
type Allocation = { unitId: number; limitCents: number; projects: Item[] }
type Plan = { year: number; baseVersion: number; limitCents: number; warningPercent: number; reason: string; units: Allocation[] }
type UnitDraft = { unitId: number; limit: string; projects: { code: string; name: string; limit: string }[] }
export type Editor = { limit: string; warningPercent: string; reason: string; units: UnitDraft[] }

export function newProject() {
  return { code: '', name: '', limit: '' }
}
export function newUnit() {
  return { unitId: 0, limit: '', projects: [newProject()] }
}
const yuan = (value: number) => (value / 100).toFixed(2)

export function editBudget(data: Overview): Editor {
  return {
    limit: data.version ? yuan(data.balance.limitCents) : '', warningPercent: String(data.warningPercent), reason: '',
    units: data.version ? data.units.map(unit => ({
      unitId: unit.unitId, limit: yuan(unit.balance.limitCents),
      projects: unit.projects.map(({ code, name, balance }) => ({ code, name, limit: yuan(balance.limitCents) })),
    })) : [newUnit()],
  }
}

export function unassigned(limit: string, children: { limit: string }[]) {
  const amount = parseYuan(limit)
  if (amount === null) return null
  let remaining = amount
  for (const item of children) {
    const cents = parseYuan(item.limit)
    if (cents === null) return null
    remaining -= cents
  }
  return remaining
}

const belowUsage = (limit: number, balance?: Balance) => !!balance && limit < balance.heldCents + balance.spentCents

export function validatePlan(data: Overview, draft: Editor): { error: string; plan?: Plan } {
  if (data.year < data.currentYear || data.year > data.currentYear + 5) return { error: '仅可编制当年及未来五年的预算。' }
  const limitCents = parseYuan(draft.limit)
  if (!limitCents) return { error: '年度预算应在 0.01 至 9,999,999,999.99 元之间，最多保留两位小数。' }
  if (belowUsage(limitCents, data.balance)) return { error: '年度预算不能低于已扣减和占用之和。' }
  if (!/^(?:[1-9]\d?|100)$/.test(draft.warningPercent.trim())) return { error: '预警线须为 1 至 100 的整数。' }
  if (!draft.units.length || draft.units.length > 200) return { error: '请设置 1 至 200 个部门。' }
  const units: Plan['units'] = []
  const ids = new Set<number>(), codes = new Set<string>()
  for (const [index, row] of draft.units.entries()) {
    const { unitId } = row
    const previous = data.units.find(unit => unit.unitId === unitId)
    const department = previous ?? data.directory.find(unit => unit.unitId === unitId)
    if (!department) return { error: '请选择第 ' + (index + 1) + ' 个部门。' }
    const prefix = department.unitName + ' · '
    if (ids.has(unitId)) return { error: prefix + '重复选择了部门。' }
    ids.add(unitId)
    const amount = parseYuan(row.limit)
    if (amount === null) return { error: prefix + '请填写非负部门额度，最多两位小数。' }
    if (belowUsage(amount, previous?.balance)) return { error: prefix + '部门额度不能低于已扣减和占用之和。' }
    if (!row.projects.length || row.projects.length > 100) return { error: prefix + '请设置 1 至 100 个项目。' }
    const projects: Item[] = []
    for (const item of row.projects) {
      const code = item.code.trim().toUpperCase(), name = item.name.trim()
      if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) return { error: prefix + '项目编码限 2 至 32 位英文字母、数字、短横线或下划线，须以字母或数字开头。' }
      if (codes.has(code)) return { error: prefix + '项目编码 ' + code + ' 在本年度重复。' }
      codes.add(code)
      if (!name || [...name].length > 64) return { error: prefix + code + ' 的项目名称须为 1 至 64 字。' }
      const limit = parseYuan(item.limit)
      if (limit === null) return { error: prefix + code + ' 请填写非负项目额度，最多两位小数。' }
      const current = previous?.projects.find(project => project.code === code)
      if (belowUsage(limit, current?.balance)) return { error: prefix + code + ' 的额度不能低于已扣减和占用之和。' }
      projects.push({ code, name, limitCents: limit })
    }
    if (previous?.projects.some(item => !projects.some(project => project.code === item.code)))
      return { error: prefix + '已发布项目不能删除、更换编码或调整所属部门。' }
    if (projects.reduce((sum, item) => sum + item.limitCents, 0) > amount) return { error: prefix + '项目额度合计超过部门额度。' }
    units.push({ unitId, limitCents: amount, projects })
  }
  if (data.units.some(unit => !ids.has(unit.unitId))) return { error: '已发布的部门须保留。' }
  if (units.reduce((sum, item) => sum + item.limitCents, 0) > limitCents) return { error: '部门额度合计超过年度预算。' }
  const reason = draft.reason.trim()
  if (!reason || [...reason].length > 500) return { error: '请填写 1 至 500 字的发布说明。' }
  return { error: '', plan: { year: data.year, baseVersion: data.version, warningPercent: Number(draft.warningPercent), limitCents, reason, units } }
}
