export const categories = [
  { code: 'procurement', label: '采购' },
  { code: 'repair', label: '维修' },
  { code: 'rental', label: '设备租赁' },
  { code: 'service', label: '服务' },
  { code: 'travel', label: '差旅' },
] as const

export type Category = typeof categories[number]['code']
export const categoryLabels = categories.reduce<Record<string, string>>((map, c) => {
  map[c.code] = c.label
  return map
}, {})
export const bands = {
  below_10000: '低于 1 万元',
  from_10000_to_100000: '1 万至 10 万元区间',
  above_100000: '高于 10 万元',
  boundary: '分档临界金额',
} as const

export interface Draft {
  category: Category
  amountCents: number
}

export function isDraft(data: unknown): data is Draft {
  const d = data as Partial<Draft> | null
  return categories.some(item => item.code === d?.category)
    && typeof d?.amountCents === 'number' && Number.isSafeInteger(d.amountCents)
    && d.amountCents > 0 && d.amountCents <= 99_999_999_999
}

export interface Requirement {
  code: string
  label: string
  min: number
  max: number
}

export interface PrecheckResult extends Draft {
  formal?: boolean
  confirmed?: boolean
  fromCents?: number
  toCents?: number
  ruleVersion: number
  policyName: string
  requirements: Requirement[]
  band: keyof typeof bands
  reviewRequired: boolean
  canSubmit: boolean
  notices: string[]
  approvalSteps: string[]
  simulation?: import('../../shared/teacher-entry').Simulation
}

export interface ServiceStatus {
  status: 'ok'
  service: 'campus-office'
  mode: string
  environment?: 'demo'
  rulesReady: boolean
}

// 分别解析元和角分，避免 1.15 * 100 等浮点计算丢分。
export function parseCents(input: string): number | null {
  const value = input.trim()
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return cents > 0 && cents <= 99_999_999_999 ? cents : null
}

// 芋道 src/utils/number.ts 的 formatDecimalText 分组逻辑，专用于非负整数分。
export function formatCents(cents: number) {
  const units = String(cents).padStart(3, '0')
  const integerPart = units.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${integerPart}.${units.slice(-2)}`
}

export function isStatus(data: unknown): data is ServiceStatus {
  const s = data as Partial<ServiceStatus> | null
  return s?.status === 'ok' && s.service === 'campus-office'
    && (s.mode === 'local' || s.mode === 'school') && typeof s.rulesReady === 'boolean'
}

function isTexts(value: unknown) {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isRequirements(items: unknown) {
  if (!Array.isArray(items) || !items.length || items.length > 8) return false
  const codes = new Set<string>()
  let required = 0
  for (const item of items) {
    if (typeof item?.code !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(item.code) || codes.has(item.code)
      || typeof item.label !== 'string' || !item.label.trim()
      || !Number.isInteger(item.min) || !Number.isInteger(item.max)
      || item.min < 0 || item.min > item.max || item.max < 1 || item.max > 8) return false
    codes.add(item.code)
    required += item.min
  }
  return required >= 1 && required <= 8
}

export function isPrecheck(data: unknown, category: Category, cents: number): data is PrecheckResult {
  const r = data as Partial<PrecheckResult> | null
  return r?.category === category && r.amountCents === cents
    && typeof r.band === 'string' && Object.prototype.hasOwnProperty.call(bands, r.band)
    && typeof r.reviewRequired === 'boolean' && typeof r.canSubmit === 'boolean'
    && (r.formal === undefined || (typeof r.formal === 'boolean' && typeof r.confirmed === 'boolean'
      && Number.isSafeInteger(r.fromCents) && Number.isSafeInteger(r.toCents)
      && r.fromCents! > 0 && r.fromCents! <= cents && cents <= r.toCents! && r.toCents! <= 99_999_999_999))
    && Number.isSafeInteger(r.ruleVersion) && (r.ruleVersion ?? 0) > 0
    && typeof r.policyName === 'string' && !!r.policyName.trim() && isRequirements(r.requirements)
    && isTexts(r.notices) && isTexts(r.approvalSteps)
}
