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

type DraftAction = { label: string; hint: string } & (
  { kind: 'focus'; selector: string } | { kind: 'upload'; code: string } |
  { kind: 'policy' | 'refresh' | 'budget' | 'submit' }
)
// The primary action and the final validation must agree. Only a clean draft
// enters the confirmation step. A pending policy can still save an incomplete draft.
export function draftAction(item: DraftFields, rule?: Precheck, funds?: Options): DraftAction {
  const focus = (label: string, hint: string, selector: string): DraftAction => ({ kind: 'focus', label, hint, selector })
  if (!item.amountCents) return focus('填写金额', '请填写报账金额，系统将按金额列出材料清单。', '#draft-amount')
  if (!rule || rule.amountCents !== item.amountCents || rule.category !== item.category || rule.ruleVersion !== item.ruleVersion)
    return { kind: 'refresh', label: '重新核对清单', hint: '请刷新材料清单后继续。' }
  if (rule.formal && !rule.confirmed)
    return { kind: 'policy', label: '保存并提醒管理员', hint: '学校尚未核定此金额档的材料制度。可先保存云草稿，待管理员核定后再提交。' }
  if (!item.title.trim()) return focus('填写标题', '请用一句话概括这笔支出。', '#draft-title')
  if (!item.description.trim()) return focus('填写事由', '请补充实际用途。', '#draft-description')
  if (rule.formal && item.previousId && !item.resubmissionNote?.trim())
    return focus('填写补正说明', '请填写补正说明，回应上次退回意见。', '#draft-resubmission-note')
  const unknown = item.attachments.find(file => !rule.requirements.some(r => r.code === file.code))
  if (unknown) return focus('选择材料类型', '请为已上传的材料选择类型。', '[data-draft-code="' + unknown.id + '"]')
  for (const r of rule.requirements) {
    const files = item.attachments.filter(file => file.code === r.code)
    if (files.length > r.max) return focus('调整材料', '「' + r.label + '」最多 ' + r.max + ' 份，请改类或移除多余材料。',
      '[data-draft-code="' + files[r.max].id + '"]')
    if (files.length < r.min) {
      const hint = '「' + r.label + '」还缺 ' + (r.min - files.length) + ' 份。'
      if (item.attachments.length >= 8) return focus('调整材料', hint + '已达 8 份上限，请改类或移除多余材料。', '[data-draft-code]')
      return { kind: 'upload', code: r.code, label: '补充' + r.label, hint }
    }
  }
  if (!funds || funds.required && !funds.projects.length)
    return { kind: 'budget', label: '刷新经费', hint: funds ? '本部门暂无可选项目，请联系财务配置后刷新。' : '请刷新项目经费后重试。' }
  if (funds.required) {
    const project = funds.projects.find(row => row.code === item.projectCode)
    if (!project || item.budgetYear !== funds.year || item.budgetVersion !== funds.version)
      return focus('确认经费项目', '请确认当前年度和经费项目。', '#draft-project')
    if (item.amountCents > project.balance.availableCents)
      return focus('查看经费', '当前项目额度不足，请改选项目或联系财务。', '#draft-project')
  }
  return { kind: 'submit', label: '下一步 · 确认提交', hint: '' }
}

export function checkSubmission(item: DraftFields, rule?: Precheck, funds?: Options) {
  return draftAction(item, rule, funds).hint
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
