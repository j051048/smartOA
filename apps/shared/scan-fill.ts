// Web 与微信端共同消费材料预审的有效值。只写入现有草稿字段，不改变材料类型或经费项目。
const fields = {
  amountCents: { label: '发票金额（元）', target: 'amount' },
  title: { label: '报账标题', target: 'title' },
  description: { label: '报账事由', target: 'description' },
  project: { label: '合同项目 → 报账标题', target: 'title' },
  partyA: { label: '合同甲方 → 追加到事由', target: 'description' },
  partyB: { label: '合同乙方 → 追加到事由', target: 'description' },
  buyer: { label: '合同采购方 → 追加到事由', target: 'description' },
  seller: { label: '合同供应方 → 追加到事由', target: 'description' },
} as const
export type ScanField = keyof typeof fields
export type ScanCandidate = { field: ScanField; value: string; page: number | null; text: string }
export type ScanSource = Pick<ScanCandidate, 'page' | 'text'> & { attachmentId: number; taskId: number; name: string }
export type ScanForm = { title: string; description: string; amount: string; repairId?: number | null }
export type ScanPatch = Partial<Pick<ScanForm, 'title' | 'description' | 'amount'>>
export type ScanRow = {
  id: string; field: ScanField; target: keyof ScanPatch; label: string; current: string; value: string
  sources: ScanSource[]; disabled: string
}
type Item = {
  id: number; name: string; code: string; taskId: number; version: number; pages: number; state: string
  voucher: { kind: string; totalCents: number | null; number?: string | null; invoiceCode?: string | null; buyer?: string | null } | null
  contract: { partyA: string | null; partyB: string | null } | null
  scan?: ScanCandidate[]
}
type Report = {
  ruleVersion: number; riskVersion: number; items: Item[]
  invoiceTotalCents?: number | null
  issues?: { code: string; attachmentId?: number | null }[]
}
type Batch = {
  tickets: { id: number; caption: string; money: string; source: ScanSource; problem: string }[]
  amount: string; comparison: string; warning: string; patch: ScanPatch; action: string
}
type Plan = { key: string; rows: ScanRow[]; notices: string[]; batch?: Batch }
const parties = { partyA: '甲方', partyB: '乙方', buyer: '采购方', seller: '供应方' }
const contractFields = ['project', ...Object.keys(parties)]
const append = (field: ScanField): field is keyof typeof parties => Object.prototype.hasOwnProperty.call(parties, field)

function suggestion(item: Item, candidate: ScanCandidate, form: ScanForm): ScanRow | undefined {
  const { field, page, text } = candidate
  if (!Object.prototype.hasOwnProperty.call(fields, field) || !!item.contract !== contractFields.includes(field)
    || typeof candidate.value !== 'string' || !candidate.value.trim() || typeof text !== 'string' || !text.trim()
    || page !== null && (!Number.isSafeInteger(page) || page < 1 || page > item.pages)
    || item.contract && page === null || (field === 'partyA' || field === 'partyB') && candidate.value !== item.contract?.[field]) return
  const { label, target } = fields[field]
  const current = form[target]
  let value = candidate.value.trim()
  let disabled = ''
  if (field === 'amountCents') {
    if (!/^[1-9]\d{0,10}$/.test(value) || Number(value) !== item.voucher?.totalCents) return
    value = (Number(value) / 100).toFixed(2)
    if (form.repairId) disabled = '已按报修批复锁定金额'
    else if (/^\d{1,9}(\.\d{1,2})?$/.test(current.trim()) && Number(current) === Number(value)) disabled = '与当前金额相同'
  } else if (append(field)) {
    if ((field === 'buyer' || field === 'seller') && (item.contract?.partyA || item.contract?.partyB)) return
    value = parties[field] + '：' + value
  } else if (value === current.trim()) disabled = '与当前内容相同'
  if (value.length > (target === 'title' ? 100 : 1000)) disabled = '内容过长，请手工填写'
  return { id: item.id + '-' + field, field, label, target, current, value, disabled,
    sources: [{ attachmentId: item.id, taskId: item.taskId, name: item.name, page, text }] }
}

const duplicates = new Set(['duplicate_invoice', 'duplicate_invoice_copy', 'duplicate_file', 'duplicate_text', 'own_duplicate'])
const ambiguous = new Set(['mixed_documents', 'multiple_invoices', 'abnormal_invoice', 'kind_mismatch', 'ambiguous_number'])
const inconsistent = new Set(['ambiguous_amount', 'tax_sum_mismatch', 'line_amount_mismatch', 'line_tax_mismatch',
  'lines_total_mismatch', 'lines_tax_mismatch'])
const money = (cents: number) => (cents / 100).toFixed(2)
const invoiceSlot = (i: Item) => !i.contract && ['invoice', 'voucher', ''].includes(i.code)

// Only adopt a whole, corroborated set. Only original invoice totals enter the sum.
function mergeInvoices(report: Report, form: ScanForm, invoices: Item[], rows: ScanRow[]): Batch {
  let total = 0
  const descriptions: string[] = []
  const tickets = invoices.map((item, index) => {
    const doc = item.voucher!
    const number = typeof doc.number === 'string' ? doc.number : ''
    const candidates = rows.filter(r => r.sources[0].attachmentId === item.id)
    const amount = candidates.find(r => r.field === 'amountCents')
    const title = candidates.find(r => r.field === 'title')?.value
    if (title?.endsWith('费用报账')) descriptions.push(title.slice(0, -4))
    const flags = (report.issues || []).filter(i => i.attachmentId === item.id || i.attachmentId == null)
    const previous = invoices.slice(0, index).findIndex(i => {
      const old = i.voucher!
      return i.id === item.id || i.taskId === item.taskId || (number && number === old.number &&
        (number.length === 20 || !old.invoiceCode || !doc.invoiceCode || old.invoiceCode === doc.invoiceCode))
    })
    const problem = previous >= 0 ? '与第 ' + (previous + 1) + ' 张疑似重复'
      : flags.some(f => duplicates.has(f.code)) ? '疑似重复，请核对'
      : flags.some(f => ambiguous.has(f.code)) ? '票面或类型异常'
      : flags.some(f => inconsistent.has(f.code)) ? '票面金额需复核'
      : !/^(?:\d{8}|\d{20})$/.test(number) ? '请补齐发票号码'
      : !amount || !invoiceSlot(item) || item.state !== 'ready' ? '请核对类别和价税合计' : ''
    if (!problem) total += doc.totalCents!
    const sameSuffix = number && invoices.some(i => i !== item && typeof i.voucher?.number === 'string' &&
      i.voucher.number.slice(-6) === number.slice(-6))
    const caption = !number ? '票号待核对' : sameSuffix ? number : '尾号 ' + number.slice(-6)
    return { id: item.id, caption: (index + 1) + ' · ' + caption,
      money: doc.totalCents == null ? '待核对' : '¥' + money(doc.totalCents), problem,
      source: amount?.sources[0] ?? { attachmentId: item.id, taskId: item.taskId, name: item.name, page: null, text: '' } }
  })
  const buyers = new Set(invoices.map(i => typeof i.voucher?.buyer === 'string' ? i.voucher.buyer.replace(/\s/g, '') : '').filter(Boolean))
  const complete = !tickets.some(t => t.problem) && !report.items.some(i => invoiceSlot(i) &&
    !['invoice', 'receipt'].includes(i.voucher?.kind || '')) && report.invoiceTotalCents === total
  const warning = tickets.some(t => t.problem) ? '请先核对标出的发票，修正或移除后会重新合计。'
    : !complete ? '还有凭证待核对，暂不合并填入。'
    : total > 99_999_999_999 ? '合计超出报账金额上限。'
    : buyers.size > 1 ? '发票购买方不一致，请先核对。' : ''
  const current = /^\d{1,9}(?:\.\d{1,2})?$/.test(form.amount.trim()) ? Math.round(Number(form.amount) * 100) : null
  const patch: ScanPatch = {}
  const comparison = !complete || current == null ? '' : current === total ? '与报账金额一致'
    : '当前报账 ¥' + money(current) + '，相差 ¥' + money(Math.abs(current - total))
  if (!warning && !form.repairId) {
    if (current !== total) patch.amount = money(total)
    if (descriptions.length === tickets.length) {
      const subjects = [...new Set(descriptions)]
      const title = subjects.slice(0, 2).join('、') + (subjects.length > 2 ? '等' : '') + '费用报账'
      const description = '报销' + subjects.join('、') + '费用，共 ' + tickets.length + ' 张发票。'
      if (!form.title.trim() && title.length <= 100) patch.title = title
      if (!form.description.trim() && description.length <= 1000) patch.description = description
    }
  }
  const action = !Object.keys(patch).length ? '' : patch.amount && current != null ? '核对无误，改用合计金额' : '核对无误，合并填入'
  return { tickets, amount: complete ? money(total) : '', comparison, patch, action,
    warning: warning || (form.repairId ? '已按报修批复锁定金额' : '') }
}

export function scanPlan(report: Report | undefined | null, form: ScanForm): Plan {
  if (!report || report.items.some(i => i.state === 'running')) return { key: '', rows: [], notices: [] }
  const rows: ScanRow[] = [], notices: string[] = []
  const invoices = report.items.filter(i => i.voucher?.kind === 'invoice' && !i.contract)
  const contracts = report.items.filter(i => i.contract)
  if (contracts.length > 1) notices.push('有多份合同。请从同一份合同选择项目与交易主体。')
  for (const item of report.items) {
    if (item.state !== 'ready' || !Array.isArray(item.scan) || item.taskId <= 0 || !Number.isSafeInteger(item.taskId)
      || !Number.isSafeInteger(item.pages) || item.pages <= 0 || !Number.isSafeInteger(item.version) || item.version < 0
      || !item.contract && (item.voucher?.kind !== 'invoice' || !['', 'invoice', 'voucher'].includes(item.code))) continue
    for (const candidate of item.scan) {
      if (!candidate || item.scan.filter(other => other?.field === candidate.field).length !== 1) continue
      const row = suggestion(item, candidate, form)
      if (row) rows.push(row)
    }
  }
  const batch = invoices.length > 1 ? mergeInvoices(report, form, invoices, rows) : undefined
  const flags = report.issues?.filter(i => (i.attachmentId == null || i.attachmentId === invoices[0]?.id))
  const conflict = flags?.some(i => (i.code !== 'own_duplicate' && duplicates.has(i.code)) || ambiguous.has(i.code))
  if (!batch && invoices.length && flags?.some(i => i.code === 'own_duplicate'))
    notices.push('本人已有相同原件或票号的报账，已暂停自动填单。请核实是否重复，确认后才可手动采纳。')
  const incomplete = invoices.length && report.items.some(i => invoiceSlot(i) && !['invoice','receipt'].includes(i.voucher?.kind || ''))
  if (batch || conflict || incomplete) {
    // Don't leave single-ticket amount buttons alongside a batch or failed invoice.
    for (let i = rows.length - 1; i >= 0; i--) if (!contractFields.includes(rows[i].field)) rows.splice(i, 1)
    if (!batch && invoices.length) notices.push(conflict ? '该发票可能重复或票面异常，请先核对原件。' : '还有凭证未识别，暂不填入单张金额。')
  }
  // 选中发票事由会替换原文，此时允许再次勾选要保留的交易主体。
  if (!rows.some(r => r.field === 'description' && !r.disabled)) {
    for (const row of rows) if (append(row.field) && contains(row.current, row.value))
      row.disabled = '事由已包含该主体'
  }
  // 包含表单原值及所有材料的顺序、分类和版本。重新读取时只接受原确认对应的内容。
  const key = JSON.stringify([form.title, form.description, form.amount, form.repairId, report.ruleVersion, report.riskVersion,
    report.items.map(i => [i.id, i.code, i.taskId, i.version, i.state, i.voucher?.number, i.voucher?.invoiceCode]), rows, notices, batch])
  return { key, rows, notices, batch }
}

// A 20-digit number is the entire identifier. A distinct code on a mixed or
// ambiguous document must remain visible for inspection.
export function isDigitalInvoice(number?: string | null, invoiceCode?: string | null): boolean {
  const value = number?.trim() ?? ''
  return /^[0-9]{20}$/.test(value) && (!invoiceCode?.trim() || invoiceCode.trim() === value)
}

// Reuse the evidence checks and limits of explicit field adoption. Don't choose
// between competing invoices, or assume that an unparsed attachment isn't one.
export function autoInvoicePatch(report: Report | null | undefined, form: ScanForm): ScanPatch {
  if (form.repairId || !report || report.items.some(i => i.state === 'running' || i.state === 'failed')) return {}
  const invoices = report.items.filter(i => !i.contract && i.voucher?.kind === 'invoice')
  if (invoices.length !== 1 || report.items.some(i => i.contract ||
    (i !== invoices[0] && ['invoice', 'voucher', ''].includes(i.code) && i.voucher?.kind !== 'receipt'))) return {}
  if (report.issues?.some(i => duplicates.has(i.code) && (i.attachmentId == null || i.attachmentId === invoices[0].id))) return {}
  // An internally inconsistent total may still be useful for comparison, but needs manual adoption.
  const conflict = report.issues?.some(issue =>
    (issue.attachmentId == null || issue.attachmentId === invoices[0].id) &&
    (inconsistent.has(issue.code) || issue.code === 'document_amount_mismatch'))
  const plan = scanPlan(report, form)
  const rows = plan.rows.filter(r => !(conflict && r.target === 'amount') &&
    r.sources.length === 1 && r.sources[0].attachmentId === invoices[0].id &&
    r.sources[0].page !== null && !r.disabled && !r.current.trim() && !contractFields.includes(r.field))
  return scanPatch(plan, rows.map(r => r.id), true)
}

// Never roll back an intervening edit. A no-op is still an intentional undo.
export function undoInvoicePatch(form: ScanForm, applied: ScanPatch): ScanPatch {
  const patch: ScanPatch = {}
  for (const key of ['title', 'description', 'amount'] as const) {
    if (applied[key] && form[key] === applied[key]) patch[key] = ''
  }
  return patch
}

function contains(description: string, party: string) {
  return description.split('\n').some(line => line.trim() === party)
}

function resolve(plan: Plan, selected: string[]): ScanPatch | string {
  const chosen = plan.rows.filter(row => selected.includes(row.id))
  if (chosen.length !== selected.length || chosen.some(row => row.disabled)) return '建议已变化，请重新核对。'
  for (const isContract of [true, false]) {
    const ids = chosen.filter(r => contractFields.includes(r.field) === isContract).map(r => r.sources[0].attachmentId)
    if (new Set(ids).size > 1) return isContract ? '请选择同一份合同的字段。' : '请选择同一张发票的字段。'
  }
  if (chosen.filter(row => row.target === 'title').length > 1) return '发票标题和合同项目只能选一项填入报账标题。'
  const patch: ScanPatch = {}
  for (const row of chosen) if (!append(row.field)) patch[row.target] = row.value
  for (const row of chosen) if (append(row.field)) {
    const base = patch.description ?? row.current
    if (!contains(base, row.value))
      patch.description = base + (base && !base.endsWith('\n') ? '\n' : '') + row.value
  }
  if (chosen.length && !Object.keys(patch).length) return '事由已包含所选主体，无需重复追加。'
  if (patch.description && patch.description.length > 1000) return '合并后的事由超过 1000 字，请缩短内容或减少勾选。'
  return patch
}

export function scanConflict(plan: Plan, selected: string[]): string {
  const result = resolve(plan, selected)
  return typeof result === 'string' ? result : ''
}

export function scanPatch(plan: Plan, selected: string[], confirmed: boolean): ScanPatch {
  if (!confirmed || !selected.length) return {}
  const result = resolve(plan, selected)
  return typeof result === 'string' ? {} : result
}
