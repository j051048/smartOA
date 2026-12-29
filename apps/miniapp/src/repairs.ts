import type { Attachment } from './office'
import type { Followup, Reminder } from '../../shared/repair-service'

export const repairStates = {
  new: '待派单', assigned: '待接单', checking: '检查中', pricing: '费用待审', returned: '待调价',
  working: '维修中', paused: '已挂起', accepting: '待验收', closed: '已验收', draft: '待报账',
  submitted: '已转报账', rejected: '已终止',
}
export const actionLabels = {
  assign: '派单', reject: '驳回', pause: '挂起', resume: '恢复', accept: '接单', decline: '拒接',
  free: '免费维修', quote: '申报费用', approve: '批准费用', return: '退回调价', terminate: '终止维修',
  progress: '反馈进度', finish: '完工回填', rework: '要求返工', confirm: '确认验收', convert: '转报账草稿',
}
export type RepairAction = keyof typeof actionLabels
export interface Provider {
  id: number; name: string; kind: 'internal' | 'external'; company: string; contact: string
  phone: string; expiresOn: string; enabled: boolean; available: boolean
}
export interface RepairRow {
  id: number; no: string; version: number; title: string; place: string; applicant: string; unitName: string
  state: keyof typeof repairStates; worker: string; amountCents: number; quoteVersion: number
  createdAt: string; updatedAt: string; mine: boolean; todo: boolean; actions: RepairAction[]; overdue: boolean
  assignment: number; followup: Followup; approver: string
}
export interface RepairEvent {
  version: number; action: RepairAction | 'create' | 'submit'; actor: string; note: string; amountCents: number
  quoteVersion: number; basis: string; createdAt: string; files: Attachment[]
}
export interface Repair extends RepairRow {
  reminders: Reminder[]
  description: string; providerId: number | null; events: RepairEvent[]; budgetHint: string
  claimId: number | null; claimNo: string; claimState: string
}
export interface RepairSource {
  id: number; no: string; place: string; amountCents: number; quoteVersion: number; description: string; files: Attachment[]
}
export interface RepairDraft {
  repairId: number; category: 'repair'; amountCents: number; title: string; description: string; source: RepairSource
}
export interface RepairCreate {
  requestId: string; title: string; place: string; description: string; attachmentIds: number[]
}
export interface RepairInput {
  version: number; action: RepairAction; note: string
  providerId?: number; amountCents?: number; basis?: string; attachmentIds?: number[]
}

export function actionLabel(action: RepairAction, row: Repair) {
  if (action === 'assign' && row.providerId) return '改派'
  if (action === 'quote' && row.quoteVersion) return '调整报价'
  return actionLabels[action]
}

export const reasonRequired = ['reject', 'decline', 'pause', 'return', 'terminate', 'rework']
export function repairMatches(row: RepairRow, query: string) {
  const words = query.trim().toLowerCase()
  return !words || [row.no, row.place, row.title, row.unitName, row.applicant, row.worker, repairStates[row.state]]
    .some(text => text?.toLowerCase().includes(words))
}

function photoIssue(ids?: number[]) {
  return !ids?.length || ids.length > 4 || new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1)
    ? '请上传 1 至 4 张现场照片。' : ''
}

export function creationIssue(input: RepairCreate) {
  if (!input.place.trim() || input.place.trim().length > 120) return '请填写具体报修地点，最多 120 字。'
  if (!input.title.trim() || input.title.trim().length > 80) return '请填写报修事项，最多 80 字。'
  if (!input.description.trim() || input.description.trim().length > 1000) return '请描述故障现象，最多 1000 字。'
  return photoIssue(input.attachmentIds)
}

export function actionIssue(row: Repair, input: RepairInput, providers: Provider[]) {
  const { action, amountCents, note } = input
  if (!row.actions.includes(action) || input.version !== row.version) return '当前工单状态已变化，请刷新后重试。'
  if (note.length > 500) return '说明不得超过 500 字。'
  if (reasonRequired.includes(action) && !note.trim()) return '请填写' + actionLabel(action, row) + '原因。'
  if (action === 'assign' && !providers.some(p => p.available && p.id === input.providerId && (p.id !== row.providerId || row.followup?.needsReassign)))
    return '请选择一名可派单的维修人员。'
  if (action === 'quote') {
    if (!amountCents || !Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 99_999_999_999)
      return '请输入正数报价，最多保留两位小数。'
    if (!note.trim()) return '请填写费用明细。'
    if (!input.basis?.trim() || input.basis.length > 500) return '请填写费用依据，最多 500 字。'
  }
  if (action === 'finish' && !note.trim()) return '请填写维修记录。'
  if (action === 'progress') {
    if (!note.trim()) return '请填写当前进度。'
    return input.attachmentIds?.length ? photoIssue(input.attachmentIds) : ''
  }
  if (action === 'quote' || action === 'finish') return photoIssue(input.attachmentIds)
  return ''
}

// 本机只保存来源编号。草稿和退回重提一律以服务端批复为准。
export function verifyRepairSource(id: number, data: { category: string; amountCents: number }, source?: RepairSource | null) {
  if (!Number.isSafeInteger(id) || id < 1 || source?.id !== id || data.category !== 'repair' ||
      !Number.isSafeInteger(data.amountCents) || data.amountCents < 1 || source.amountCents !== data.amountCents)
    throw new Error('报账信息与维修批复不符，请返回原工单核对。')
  return source
}
