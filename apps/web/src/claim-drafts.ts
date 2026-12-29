import type { Claim } from './office'
import type { Options } from './budgets'
import type { RepairSource } from './repairs'
import { toCents, type Expense, type Precheck } from './reimbursement.ts'

type Budget = { budgetYear: number; budgetVersion: number; projectCode: string }
export type StartDraft = (Expense & Partial<Budget> & { scan?: boolean }) | { previousId: number } | { repairId: number }
export type Material = { id: number; name: string; size: number; code: string }
export type RepairDraft = Expense & { repairId: number; title: string; description: string; source: RepairSource }
export type DraftFields = Expense & Partial<Budget> & {
  title: string; description: string; previousId?: number; repairId?: number; ruleVersion?: number
  resubmissionNote?: string
  attachments: Material[]
}
export type CloudDraft = DraftFields & { id: number; version: number; updatedAt: string; createdAt: string }

export function fromClaim(item: Claim): DraftFields {
  if (!item.canResubmit || item.state !== 'rejected') throw new Error('仅最新退回版本可补件，请刷新我的申请。')
  const { category, amountCents, title, description, attachments, budget, repair } = item
  return {
    category, amountCents, title, description, previousId: item.id, repairId: repair?.id,
    attachments: attachments.map(({ id, name, size, code }) => ({ id, name, size, code })),
    ...(budget && { budgetYear: budget.year, budgetVersion: budget.version, projectCode: budget.projectCode }),
  }
}

export function checkSource(item: DraftFields, repair?: RepairSource) {
  if (item.repairId !== repair?.id || (repair && (item.category !== 'repair' || item.amountCents !== repair.amountCents)))
    return '维修报账须与原工单编号、类型和已批准金额一致，请重新打开。'
  return ''
}

export function checkAmount(value: string) {
  return value.trim() && !toCents(value) ? '请输入 0.01 至 999,999,999.99 元的金额，最多两位小数。' : ''
}

export function checkUpload(files: File[], count: number) {
  if (files.length + count > 8) return '每笔报账最多 8 份材料。'
  if (files.some(f => !/\.(png|jpe?g|pdf)$/i.test(f.name) || f.size < 1 || f.size > 5 * 1024 * 1024))
    return '请上传 JPG、PNG 或 PDF，单份不超过 5 MB。'
  return ''
}

export function selection(options: Options, projectCode: string): Budget | undefined {
  if (options.required && options.projects.some(item => item.code === projectCode))
    return { budgetYear: options.year, budgetVersion: options.version, projectCode }
}

export function checkSubmission(item: DraftFields, rule?: Precheck, funds?: Options) {
  if (!item.title.trim() || !item.description.trim() || !item.amountCents) return '请填写标题、金额和报账事由。'
  if (!rule || rule.amountCents !== item.amountCents || rule.category !== item.category || rule.ruleVersion !== item.ruleVersion)
    return '请重新预检，确认当前材料清单。'
  if (rule.formal && !rule.confirmed) return '本金额档尚未确认，请先保存云草稿并联系财务。'
  if (rule.formal && item.previousId && !item.resubmissionNote?.trim()) return '请填写补正说明，回应上次退回意见。'
  if (item.attachments.some(file => !rule.requirements.some(r => r.code === file.code)))
    return '请按本次预检清单为每份材料选择类型。'
  for (const r of rule.requirements) {
    const count = item.attachments.filter(file => file.code === r.code).length
    if (count < r.min) return '请补充「' + r.label + '」，还缺 ' + (r.min - count) + ' 份。'
    if (count > r.max) return '「' + r.label + '」最多 ' + r.max + ' 份。'
  }
  if (!funds) return '请刷新项目经费后重试。'
  if (funds.required) {
    const project = funds.projects.find(row => row.code === item.projectCode)
    if (!project || item.budgetYear !== funds.year || item.budgetVersion !== funds.version)
      return '请确认当前年度和经费项目。'
    if (item.amountCents > project.balance.availableCents) return '当前项目可用额度不足。'
  }
  return ''
}

// Only submit identifiers and form fields. Filenames, labels and approval history come from the server.
export function draftPayload(item: DraftFields, version?: number) {
  const { category, amountCents, title, description, previousId, repairId, ruleVersion, attachments,
    budgetYear, budgetVersion, projectCode } = item
  return {
    category, amountCents, title: title.trim(), description: description.trim(), previousId, repairId, ruleVersion,
    ...(previousId && item.resubmissionNote?.trim() ? { resubmissionNote: item.resubmissionNote.trim() } : {}),
    budgetYear, budgetVersion, projectCode, version,
    attachmentIds: attachments.map(a => a.id), materialCodes: attachments.map(a => a.code),
  }
}

export function sameContent(a: DraftFields, b: DraftFields) {
  return JSON.stringify(draftPayload(a)) === JSON.stringify(draftPayload(b))
}

// A lost save response is retried with the same id. Changing any field starts a new operation.
export function createDraftRequest() {
  let previous = '', requestId = ''
  return (item: DraftFields, version?: number) => {
    const body = draftPayload(item, version)
    const next = JSON.stringify(body)
    if (next !== previous) {
      requestId = crypto.randomUUID()
      previous = next
    }
    return { ...body, requestId }
  }
}
