import { ApiError, request } from './api.ts'
export { ApiError }

export const categories = {
  procurement: '采购',
  repair: '维修',
  rental: '设备租赁',
  service: '服务',
  travel: '差旅',
}
export type Category = keyof typeof categories
export const approvalPath = ['部门负责人', '财务人员', '分管领导', '校领导']
export const bands = {
  below_10000: '低于 1 万元',
  from_10000_to_100000: '1 万至 10 万元之间',
  above_100000: '高于 10 万元',
  boundary: '金额位于制度分界点',
}
export interface Expense {
  category: Category
  amountCents: number
}

export interface Requirement {
  code: string
  label: string
  min: number
  max: number
}

export function requirementError(list: Requirement[]): string {
  if (!Array.isArray(list) || !list.length || list.length > 8) return '每档需要 1 至 8 种材料。'
  const codes = new Set<string>()
  const labels = new Set<string>()
  let total = 0
  for (const item of list) {
    if (!item || typeof item.code !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(item.code))
      return '材料编码需以小写字母开头，限 2 至 32 位小写字母、数字和下划线。'
    if (typeof item.label !== 'string' || !item.label.trim() || [...item.label].length > 24)
      return '材料名称需为 1 至 24 字。'
    if (codes.has(item.code) || labels.has(item.label)) return '同一档材料的编码和名称均不可重复。'
    if (!Number.isInteger(item.min) || !Number.isInteger(item.max)
      || item.min < 0 || item.min > item.max || item.max < 1 || item.max > 8)
      return '请检查「' + item.label + '」的份数。最少 0 至 8 份，最多 1 至 8 份，最少不能超过最多。'
    codes.add(item.code)
    labels.add(item.label)
    total += item.min
  }
  return total < 1 || total > 8 ? '每档必交份数合计需为 1 至 8 份。' : ''
}

export function quantityText({ min, max }: Requirement) {
  return min === 0 ? '选交，最多 ' + max + ' 份' : '必交 ' + (min === max ? min : min + '–' + max) + ' 份'
}

export interface Precheck extends Expense {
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

export interface Draft extends Expense {
  id: string
  updatedAt: number
}

function validCents(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= 99_999_999_999
}

// 以字符串拆分元、角、分，避免用浮点乘法计算提交金额。
export function parseYuan(input: string, digits: 9 | 10 = 10): number | null {
  const value = input.trim()
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) return null
  const [yuan, fraction = ''] = value.split('.')
  if (yuan.length > digits) return null
  return Number(yuan + fraction.padEnd(2, '0'))
}

export function toCents(input: string): number | null {
  const cents = parseYuan(input, 9)
  return cents !== null && validCents(cents) ? cents : null
}

export function formatAmount(cents: number): string {
  return (cents / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })
}

export function storageKey(userId: number) {
  return 'campus-office.v2.reimbursement-drafts.' + userId
}

export function readDrafts(userId: number): Draft[] {
  const items = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]')
  if (!Array.isArray(items) || !items.every(item =>
    item && typeof item.id === 'string' && Object.hasOwn(categories, item.category)
    && validCents(item.amountCents) && Number.isSafeInteger(item.updatedAt)
  )) throw new Error('本地草稿格式异常，已停止写入。')
  return items
}

export function saveDrafts(userId: number, items: Draft[]) {
  localStorage.setItem(storageKey(userId), JSON.stringify(items))
}

export async function getStatus(): Promise<{ rulesReady: boolean; mode: 'local' | 'school'; environment?: 'demo' }> {
  const value = await request<{ status: string; service: string; mode: string; rulesReady: boolean; environment?: string }>('status')
  if (value.status !== 'ok' || value.service !== 'campus-office'
    || (value.mode !== 'local' && value.mode !== 'school') || typeof value.rulesReady !== 'boolean') {
    throw new ApiError('服务信息与校园接口不匹配。', true)
  }
  return { rulesReady: value.rulesReady, mode: value.mode, ...(value.environment==='demo'?{environment:'demo' as const}:{}) }
}

function isList(value: unknown) {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

export async function precheck(body: Expense): Promise<Precheck> {
  const value = await request<Precheck>('reimbursements/precheck', body)
  if (value.amountCents !== body.amountCents || value.category !== body.category
    || (value.formal !== undefined && (typeof value.formal !== 'boolean' || typeof value.confirmed !== 'boolean'
       || !validCents(value.fromCents!) || !validCents(value.toCents!) || body.amountCents < value.fromCents!
       || body.amountCents > value.toCents!))
    || !Object.hasOwn(bands, value.band) || !isList(value.approvalSteps)
    || value.approvalSteps.length !== approvalPath.length
    || approvalPath.some((role, i) => role !== value.approvalSteps[i])
    || !isList(value.notices) || typeof value.reviewRequired !== 'boolean'
    || typeof value.canSubmit !== 'boolean' || !Number.isSafeInteger(value.ruleVersion) || value.ruleVersion < 1
    || typeof value.policyName !== 'string' || !value.policyName.trim() || requirementError(value.requirements)) {
    throw new ApiError('预检结果与请求不一致，请重试。', false)
  }
  return value
}

export interface ReceiptPreview {
  status: 'warning' | 'manual_review' | 'unavailable'
  requiresManualReview: true
  thresholdCents: number | null
  message: string
}

export type ThresholdBasis = 'unit_price' | 'line_amount'
export function basisLabel(basis: ThresholdBasis = 'unit_price') {
  return basis === 'line_amount' ? '行合计' : '单价'
}
export async function previewReceipt(cents: number, basis: ThresholdBasis = 'unit_price'): Promise<ReceiptPreview> {
  if (!validCents(cents)) throw new ApiError('请确认示例金额和精度。', false)
  const body = basis === 'line_amount' ? { lineAmountCents: cents } : { unitPriceCents: cents }
  const value = await request<ReceiptPreview>('risk/receipt-preview', body)
  const limit = value.thresholdCents
  const validResponse = value.status === 'unavailable'
    ? limit === null
    : limit !== null && Number.isSafeInteger(limit) && limit > 0
      && value.status === (cents >= limit ? 'warning' : 'manual_review')
  if (!validResponse || value.requiresManualReview !== true
    || typeof value.message !== 'string' || !value.message.trim()) {
    throw new ApiError('试算结果无效，请人工核对。', false)
  }
  return value
}
