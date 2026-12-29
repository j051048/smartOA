import { toCents } from './reimbursement.ts'
import type { Followup, Reminder } from '../../shared/repair-service'

export interface Provider {
  id: number; name: string; kind: 'internal' | 'external'; company: string
  contact: string; phone: string; expiresOn: string; enabled: boolean; available: boolean
}
export type RepairFile = { id: number; name: string; size: number }
export const stateNames = {
  new: '待派单', assigned: '待接单', checking: '现场检查', pricing: '费用待批', returned: '待调价',
  working: '维修中', paused: '已挂起', accepting: '待验收', closed: '已验收',
  draft: '待报账', submitted: '已转报账', rejected: '已终止',
}
export const actionNames = {
  assign: '派单', reject: '驳回报修', pause: '挂起', resume: '恢复办理', accept: '接单', decline: '拒接',
  free: '免费维修', quote: '申报费用', approve: '批准费用', return: '退回调价', terminate: '终止维修',
  progress: '反馈进度', finish: '提交完工', rework: '要求返工', confirm: '验收通过', convert: '生成报账草稿',
}
export type Action = keyof typeof actionNames
export interface RepairRow {
  id: number; no: string; version: number; title: string; place: string; applicant: string; unitName: string
  state: keyof typeof stateNames; worker: string; amountCents: number; quoteVersion: number
  createdAt: string; updatedAt: string; mine: boolean; todo: boolean; actions: Action[]; overdue: boolean
  assignment: number; followup: Followup; approver: string
}
export interface RepairEvent {
  version: number; action: Action | 'create' | 'submit'; actor: string; note: string; amountCents: number; quoteVersion: number
  basis: string; createdAt: string; files: RepairFile[]
}
export interface Repair extends RepairRow {
  reminders: Reminder[]
  description: string; providerId: number | null; events: RepairEvent[]; budgetHint: string
  claimId: number | null; claimNo: string; claimState: string
}
export interface RepairSource {
  id: number; no: string; place: string; amountCents: number; quoteVersion: number; description: string; files: RepairFile[]
}
export function actionLabel(row: Repair, key: Action) {
  if (key === 'assign' && row.providerId) return '改派'
  if (key === 'quote' && row.quoteVersion) return row.state === 'working' ? '变更费用' : '重新报价'
  if (key === 'convert' && row.state === 'draft') return '查看报账草稿'
  return actionNames[key]
}
export function repairLabel(row: RepairRow) {
  if (row.state === 'closed' && row.actions.includes('convert')) return '待转报账'
  return stateNames[row.state]
}
export function matchesRepair(row: RepairRow, search: string) {
  const key = search.trim().toLowerCase()
  return [row.title, row.place, row.no, row.unitName, row.applicant, row.worker].some(x => x?.toLowerCase().includes(key))
}
export function invalidPhotos(files: File[]) {
  if (!files.length || files.length > 4) return '请添加 1 至 4 张照片。'
  if (files.some(f => !/\.(png|jpe?g)$/i.test(f.name) || f.size < 1 || f.size > 5 * 1024 * 1024))
    return '仅支持 JPG 和 PNG 照片，单张不超过 5 MB。'
  return ''
}

export const reasonRequired: Action[] = ['reject', 'pause', 'decline', 'return', 'terminate', 'rework']
export function newFields() {
  return { providerId: 0, amount: '', basis: '', note: '', title: '', place: '', description: '' }
}
export type RepairFields = ReturnType<typeof newFields>
export function actionInput(row: Repair, action: Action, form: RepairFields, files: RepairFile[]) {
  const note = form.note.trim()
  const base = { version: row.version, action, note }
  if (!row.actions.includes(action) || [...note].length > 500 || (reasonRequired.includes(action) && !note)) return null
  if (action === 'assign') return form.providerId > 0 ? { ...base, providerId: form.providerId } : null
  if (action === 'progress') {
    const attachmentIds = files.map(f => f.id)
    if (!note || files.length > 4 || new Set(attachmentIds).size !== files.length
      || attachmentIds.some(id => !Number.isSafeInteger(id) || id < 1)) return null
    return { ...base, attachmentIds }
  }
  if (action !== 'quote' && action !== 'finish') return base
  const attachmentIds = files.map(f => f.id)
  if (!note || !attachmentIds.length || attachmentIds.length > 4) return null
  if (action === 'finish') return { ...base, attachmentIds }
  const amountCents = toCents(form.amount)
  const basis = form.basis.trim()
  if (!amountCents || !basis || [...basis].length > 500) return null
  return { ...base, amountCents, basis, attachmentIds }
}
export function providerPayload(row: Provider) {
  return { enabled: row.enabled, company: row.company.trim(), contact: row.contact.trim(),
    phone: row.phone.trim(), expiresOn: row.expiresOn }
}
export function providerIssue(row: Provider, today: string) {
  const p = providerPayload(row)
  if (p.enabled && !p.contact) return '请填写联系人。'
  if ((p.enabled || p.phone) && (!/^[0-9 +()-]{5,32}$/.test(p.phone) || p.phone.replace(/\D/g,'').length < 5))
    return '电话至少 5 位数字，含空格、加号、括号和短横线共不超过 32 位。'
  if (p.enabled && row.kind === 'external') {
    if (!p.company) return '请填写签约公司。'
    if (!p.expiresOn || p.expiresOn < today) return '请填写有效的合约到期日。'
  }
  return ''
}
