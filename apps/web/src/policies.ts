import { categories, requirementError, toCents, type Category, type Requirement } from './reimbursement.ts'

export type PolicyReminder = Pick<Rule, 'category' | 'fromCents' | 'toCents'> & { requesters: number, ruleVersion: number }
export interface Rule {
  category: Category
  fromCents: number
  toCents: number
  requirements: Requirement[]
  confirmed?: boolean
}
export interface Policy {
  version: number
  name: string
  publishedAt: string
  publisher: string
  formal?: boolean
  basis?: string
  rules: Rule[]
}
export const presets: Record<string, string> = {
  voucher: '报账凭证', invoice: '发票', contract: '合同', receipt: '签收单',
  application_a: '事前申请单 A', application_b: '事前申请单 B', application_c: '事前申请单 C',
  purchase_approval: '采购审批单',
  minutes: '会议纪要', itinerary: '行程单', acceptance: '验收单',
  repair_detail: '维修明细', completion: '完工凭据', equipment_list: '设备清单', travel_approval: '出差审批单',
}
export const categoryKeys = Object.keys(categories) as Category[]
const maxCents = 99_999_999_999
const yuan = (amount: number) => (amount / 100).toFixed(2)
export interface Material extends Requirement { custom: boolean }
export interface Band { upper: string; materials: Material[]; confirmed: boolean }
export interface Editor { name: string; formal: boolean; basis: string; bands: Record<Category, Band[]> }

// The offline demo lists the base evidence. These brackets are editable examples only.
const baseEvidence: Record<Category, string[]> = {
  procurement: ['invoice', 'receipt', 'contract'],
  repair: ['invoice', 'repair_detail', 'completion'],
  rental: ['invoice', 'contract', 'equipment_list'],
  service: ['invoice', 'contract', 'acceptance'],
  travel: ['invoice', 'travel_approval', 'itinerary'],
}
export const applications = ['application_a', 'application_b', 'application_c']
const preset = (code: string): Material => ({ code, label: presets[code], min: 1, max: 1, custom: false })

export function formalTemplate(): Editor {
  const bands = {} as Editor['bands']
  for (const key of categoryKeys) {
    bands[key] = ['9999.99', '29999.99', '49999.99', '100000.00', yuan(maxCents)].map((upper, i) => {
      const materials = baseEvidence[key].map(preset)
      materials[0].max = 8
      if (i >= 1 && i <= 3) materials.push(preset(applications[i - 1]))
      if (i === 3) materials.push(preset('minutes'))
      return { upper, materials, confirmed: false }
    })
  }
  return { name: '五类报账材料制度', formal: true, basis: '', bands }
}

export function setCondition(band: Band, field: 'application' | 'minutes', code: string) {
  const keep = band.materials.filter(item => field === 'minutes' ? item.code !== 'minutes' : !applications.includes(item.code))
  if (code) keep.push(field === 'minutes' && code === 'optional' ? { ...preset('minutes'), min: 0 } : preset(code))
  band.materials = keep
  band.confirmed = false
}

// 只编辑相邻两档的分界。第一档从一分起，末档上限固定。
export function editPolicy(policy: Policy): Editor {
  const bands = {} as Editor['bands']
  for (const category of categoryKeys) {
    bands[category] = policy.rules.filter(rule => rule.category === category)
      .sort((a, b) => a.fromCents - b.fromCents)
      .map(rule => ({
        upper: yuan(rule.toCents),
        confirmed: !!rule.confirmed,
        materials: rule.requirements.map(item => ({ ...item, custom: presets[item.code] !== item.label })),
      }))
  }
  return { name: policy.name, formal: !!policy.formal, basis: policy.basis || '', bands }
}

export function startCents(bands: Band[], index: number) {
  if (!index) return 1
  const previous = toCents(bands[index - 1].upper)
  return previous && previous < maxCents ? previous + 1 : null
}

export function splitLast(bands: Band[]) {
  const index = bands.length - 1
  const from = startCents(bands, index)
  if (!from || from >= maxCents) return false
  const last = bands[index]
  const boundary = from <= 1_000_000 ? 1_000_000 : from <= 10_000_000 ? 10_000_000 : from + 10_000_000 - 1
  last.upper = yuan(Math.min(boundary, maxCents - 1))
  last.confirmed = false
  bands.push({ upper: yuan(maxCents), materials: last.materials.map(item => ({ ...item })), confirmed: false })
  return true
}

export function removeBand(bands: Band[], index: number) {
  if (bands.length <= 1) return
  bands.splice(index, 1)
  bands[Math.min(index, bands.length - 1)].confirmed = false
  bands[bands.length - 1].upper = yuan(maxCents)
}

export function addMaterial(band: Band) {
  const code = Object.keys(presets).find(code => !band.materials.some(item => item.code === code))
  if (!code || band.materials.length >= 8) return
  band.confirmed = false
  band.materials.push({ code, label: presets[code], min: 1, max: 1, custom: false })
}

// 仅生成草稿材料行。同一编码优先保留本档名称，其余沿用当前编辑器各档的名称。
export function purchaseTemplate(editor: Editor, target: Band): Material[] {
  const candidates = [target, ...categoryKeys.flatMap(key => editor.bands[key])].flatMap(b => b.materials)
  return ['invoice', 'receipt', 'contract', 'purchase_approval', 'minutes'].map(code => {
    const label = candidates.find(m => m.code.trim() === code && m.label.trim())?.label.trim() || presets[code]
    return { code, label, min: 1, max: 1, custom: label !== presets[code] }
  })
}

export function pickMaterial(item: Material, code: string) {
  item.custom = !code
  item.code = code
  item.label = presets[code] ?? ''
}

type Check = { error: string; category?: Category; rules?: never }
  | { rules: Rule[]; category?: never; error?: never }

export function validatePolicy(editor: Editor): Check {
  if (!editor.name.trim() || [...editor.name.trim()].length > 48) return { error: '版本名称需为 1 至 48 字。' }
  if (editor.formal && (!editor.basis.trim() || [...editor.basis.trim()].length > 200))
    return { error: '请填写校方制度名称或确认依据，最多 200 字。' }
  return validateBands(editor)
}

function validateBands(editor: Editor): Check {
  const rules: Rule[] = []
  const names = new Map<string, string>()
  for (const category of categoryKeys) {
    const bands = editor.bands[category]
    if (!bands.length) return { category, error: categories[category] + '至少需要一档。' }
    for (const [index, band] of bands.entries()) {
      const prefix = categories[category] + '第 ' + (index + 1) + ' 档 · '
      const fromCents = startCents(bands, index)
      const to = toCents(band.upper)
      if (!fromCents || !to || to < fromCents || (index === bands.length - 1) !== (to === maxCents))
        return { category, error: prefix + '金额上限须逐档递增，最多两位小数。末档须覆盖到 999,999,999.99 元。' }
      const requirements = band.materials.map(({ code, label, min, max }) =>
        ({ code: code.trim(), label: label.trim(), min, max }))
      const error = requirementError(requirements)
      if (error) return { category, error: prefix + error }
      if (editor.formal) {
        if (band.confirmed && !requirements.some(r => r.code !== 'voucher' && r.min > 0))
          return { category, error: prefix + '已确认档位须有明确的必交材料，不能只要求通用凭证。' }
        const forms = requirements.filter(r => applications.includes(r.code))
        if (forms.length > 1 || forms.some(r => r.min !== 1 || r.max !== 1))
          return { category, error: prefix + '事前申请单请选择一种版本，必交 1 份，或不要求申请单。' }
      }
      for (const { code, label } of requirements) {
        if (names.has(code) && names.get(code) !== label)
          return { category, error: prefix + '编码 ' + code + ' 已用于「' + names.get(code) + '」，各档同一编码应使用相同名称。' }
        names.set(code, label)
      }
      rules.push({ category, fromCents, toCents: to, requirements, ...(editor.formal && { confirmed: band.confirmed }) })
    }
  }
  if (rules.length > 50) return { error: '五类金额分档合计最多 50 档。' }
  return { rules }
}

export type BatchOperation = 'confirm' | 'pending' | 'set' | 'remove'
export type BatchEdit = { operation: BatchOperation; code: string; min: number; max: number }
export type BatchFilter = 'all' | 'pending' | 'confirmed'
export function batchRows(editor: Editor, category: Category | 'all', status: BatchFilter) {
  return categoryKeys.filter(key => category === 'all' || category === key).flatMap(key =>
    editor.bands[key].map((band, index) => ({
      id: key + '-' + index, category: key, index, from: startCents(editor.bands[key], index), band,
    })).filter(({ band }) => status === 'all' || band.confirmed === (status === 'confirmed')))
}

// Work on a candidate copy. A single invalid band rejects the whole selection.
export function policyBatch(editor: Editor, ids: string[], edit: BatchEdit) {
  if (!ids.length) return { error: '请先选择需要调整的档位。' }
  const rows = batchRows(editor, 'all', 'all')
  const chosen = rows.filter(row => ids.includes(row.id))
  if (chosen.length !== ids.length) return { error: '分档已变化，请重新选择。' }
  const { operation, code, min, max } = edit
  const confirm = operation === 'confirm' || operation === 'pending'
  if (confirm && !editor.formal) return { error: '试点规则无需核定。' }
  const known = rows.flatMap(row => row.band.materials).find(item => item.code.trim() === code)
  if (!confirm && !Object.hasOwn(presets, code) && !known) return { error: '请选择材料。' }
  const draft: Editor = JSON.parse(JSON.stringify(editor))
  const changed: string[] = []
  for (const { category, index, id } of chosen) {
    const band = draft.bands[category][index]
    if (confirm) {
      if (band.confirmed === (operation === 'confirm')) continue
      band.confirmed = operation === 'confirm'
    } else {
      const item = band.materials.find(m => m.code.trim() === code)
      if (operation === 'remove') {
        if (!item) continue
        band.materials = band.materials.filter(m => m !== item)
      } else if (item) {
        if (item.min === min && item.max === max) continue
        Object.assign(item, { min, max })
      } else {
        if (editor.formal && applications.includes(code))
          band.materials = band.materials.filter(m => !applications.includes(m.code.trim()))
        // Retain the school's label for a shared code, including custom requirements.
        band.materials.push({ ...(known ?? preset(code)), min, max })
      }
      band.confirmed = false
    }
    changed.push(id)
  }
  if (!changed.length) return { error: '所选档位无需调整。' }
  const checked = validateBands(draft)
  if (checked.error) return { error: checked.error }
  return { draft, changed }
}

export interface ImpactCounts {
  total: number; changed: number; unknown: number; unconfirmed: number; needsFiles: number
}
export interface PolicyImpact {
  baseVersion: number; nextVersion: number; previousFormal: boolean; formal: boolean
  drafts: ImpactCounts; returned: ImpactCounts; inReview: ImpactCounts
  changes: Array<{
    category: Category; fromCents: number; toCents: number; before: Rule; after: Rule
    drafts: number; returned: number; inReview: number
  }>
}

// Never allow publication from an incomplete preview or a different version.
export function validImpact(impact: PolicyImpact, base: Policy, formal: boolean) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0
  const groups = ['drafts', 'returned', 'inReview'] as const
  return impact?.baseVersion === base.version && impact.nextVersion === base.version + 1 &&
    impact.previousFormal === !!base.formal && impact.formal === formal &&
    Array.isArray(impact.changes) && impact.changes.every(c => c && categoryKeys.includes(c.category) &&
      count(c.fromCents) && c.fromCents > 0 && count(c.toCents) && c.toCents >= c.fromCents &&
      [c.before, c.after].every(r => r?.category === c.category && r.fromCents <= c.fromCents &&
        r.toCents >= c.toCents && !requirementError(r.requirements)) && groups.every(key => count(c[key]))) &&
    groups.every(key => {
      const stats = impact[key]
      return stats && [stats.total, stats.changed, stats.unknown, stats.unconfirmed, stats.needsFiles].every(count)
        && stats.changed + stats.unknown <= stats.total && stats.needsFiles <= stats.changed &&
        stats.unconfirmed <= stats.changed &&
        (key === 'inReview' || stats.changed === impact.changes.reduce((sum, c) => sum + c[key], 0))
    })
}
