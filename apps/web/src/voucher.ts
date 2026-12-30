import { ApiError } from './api.ts'
import { validEvidence, type Evidence, type levels } from './contract-review.ts'
import { lineWarning, type DocumentReview, type Issue, type Result, type Source } from './finance-review.ts'
import { basisLabel, formatAmount } from './reimbursement.ts'
import { isDigitalInvoice } from '../../shared/scan-fill.ts'
import { lineChanges, type Editable } from '../../shared/voucher-lines.ts'

export const fields = {
  number: '单据编号', invoiceCode: '发票代码', date: '日期', buyer: '购买方', seller: '销售方',
  totalCents: '合计金额', netCents: '未税金额', taxCents: '税额',
  name: '品名', quantity: '数量', unitPrice: '单价', amountCents: '行金额', taxRate: '税率',
  addLine: '新增明细', deleteLine: '删除明细',
}
export type Field = keyof typeof fields
export type Change = { field: Field; lineIndex: number | null; value: string | null }
export type Body = { baseVersion: number; sourceToken: string; attachmentId: number; reason: string; changes: Change[] }
type Spec = {
  key: string; label: string; field: Field; index: number | null
  value: string; shown: string; unit: string; original?: string
}
type Mark = { key: string; e: Evidence; finding: { code: string; title: string; level: keyof typeof levels } }
const head = ['number', 'date', 'invoiceCode', 'buyer', 'seller', 'netCents', 'taxCents', 'totalCents'] as const
const detail = ['name', 'quantity', 'unitPrice', 'amountCents', 'taxRate', 'taxCents'] as const
const invoiceOnly: Field[] = ['invoiceCode', 'buyer', 'seller', 'netCents', 'taxCents', 'taxRate']
const mapper: Record<string, Field> = {
  发票号码: 'number', 单据编号: 'number', 发票代码: 'invoiceCode', 购买方: 'buyer', 销售方: 'seller',
  开票日期: 'date', 日期: 'date', 签收日期: 'date', 验收日期: 'date', 税额: 'taxCents', 未税金额: 'netCents',
  合计金额: 'totalCents', 价税合计: 'totalCents',
}
export function formatValue(field: string, value: string | null) {
  if (value == null || value === '') return '未填写'
  if (field.endsWith('Cents')) return formatAmount(Number(value)) + ' 元'
  if (field === 'taxRate') return value + '%'
  return field === 'unitPrice' ? value + ' 元' : value
}

// The teacher or reviewer may supply the missing number while editing.
export function visibleHeader(header: Spec[], draft: Record<string, string>) {
  return isDigitalInvoice(draft.number, draft.invoiceCode) ? header.filter(i => i.field !== 'invoiceCode') : header
}

function keyOf(field: string, index: number | null) {
  return index === null ? field : 'line-' + index + '-' + field
}

// 旧提示没有独立行号。仅当附件、项次、页码、品名和阈值都匹配时提供跳转。
export function priceLocation(issue: Issue, result: Pick<Result, 'documents' | 'thresholdCents' | 'thresholdBasis'>) {
  if (issue.code !== (result.thresholdBasis ?? 'unit_price') + '_at_or_above_limit' || !issue.attachmentId) return
  const doc = result.documents.find(d => d.id === issue.attachmentId && d.state === 'ready')
  const index = Number(/^第 (\d+) 项「/.exec(issue.message)?.[1]) - 1
  const line = doc?.lines[index]
  if (line?.box?.length === 4 && issue.page === line.page && lineWarning(line, result)
    && issue.message.startsWith('第 ' + (index + 1) + ' 项「' + line.name + '」' + basisLabel(result.thresholdBasis) + ' '))
    return { id: issue.attachmentId, key: 'line-' + index }
}

export function layout(doc: DocumentReview, result: Pick<Result, 'history' | 'thresholdCents' | 'thresholdBasis' | 'claimAmountCents' | 'invoiceTotalCents' | 'receiptTotalCents'>) {
  const invoice = doc.kind === 'invoice'
  const original = new Map<string, string | null>()
  // 修正记录从新到旧排列。回溯被删的行，避免后续项目误显示前一行的初始识别值。
  let indices = doc.lines.map((_, i) => i)
  for (const edit of result.history ?? []) if (edit.attachmentId === doc.id) {
    const before = [...indices]
    const deleted = edit.changes.filter(c => c.field === 'deleteLine' && c.lineIndex !== null)
      .map(c => c.lineIndex!).sort((a,b) => a - b)
    for (const index of deleted) before.splice(index, 0, -1)
    const added = edit.changes.filter(c => c.field === 'addLine').length
    indices = before.slice(0, before.length - added)
    for (const change of edit.changes) {
      if (change.lineIndex == null) original.set(change.field, change.before)
      else {
        const index = indices[change.lineIndex]
        if (index >= 0 && doc.lines[index].page > 0) original.set(keyOf(change.field, index), change.before)
      }
    }
  }
  function spec(field: Field, index: number | null, raw: string | number | null | undefined): Spec {
    const key = keyOf(field, index)
    const initial = raw == null ? null : String(raw)
    const label = invoice && field === 'number' ? '发票号码' : invoice && field === 'totalCents' ? '价税合计' : fields[field]
    const unit = field.endsWith('Cents') || field === 'unitPrice' ? '元' : field === 'taxRate' ? '%' : ''
    return { key, label, field, index, unit,
      value: raw == null ? '' : field.endsWith('Cents') ? (Number(raw) / 100).toFixed(2) : String(raw),
      shown: formatValue(field, initial),
      original: original.has(key) ? formatValue(field, original.get(key)!) : undefined }
  }
  const digital = invoice && isDigitalInvoice(doc.number, doc.invoiceCode)
  const available = (field: Field) => invoice ? !(digital && field === 'invoiceCode') : !invoiceOnly.includes(field)
  const header = head.filter(available).map(field => spec(field, null, doc[field]))
  const lines = doc.lines.map((line, i) => detail.filter(available).map(field => spec(field, i,
    field === 'unitPrice' && line.unitPrice == null && line.unitPriceCents != null ?
      (line.unitPriceCents / 100).toFixed(2) : line[field])))
  const items = [...header, ...lines.flat()]
  const marks: Mark[] = []
  function mark(key: string, code: string, title: string, src: Source, text: string, warning = false) {
    if (!src.box) return
    const e = { ...src, text, box: src.box }
    if (validEvidence(e, doc.pages)) marks.push({ key, e,
      finding: { code, title, level: warning ? 'high' : src.confidence < .85 ? 'medium' : 'low' } })
  }
  const total = invoice ? result.invoiceTotalCents : result.receiptTotalCents
  doc.evidence.forEach((e, i) => {
    const code = mapper[e.field] ?? 'other'
    mark('field-' + i, code, e.field, e, e.text, code === 'totalCents' && total !== null && result.claimAmountCents > 0 && total !== result.claimAmountCents)
  })
  doc.lines.forEach((line, i) => mark('line-' + i, 'line-' + i, '明细 ' + (i + 1) + ' · ' + line.name,
    line, line.evidence, lineWarning(line, result)))
  return { items, header, lines, marks }
}

// 数量、单价按原始十进制字符串传输，金额只把元转为整数分，核算由服务端完成。
function parse(item: Spec, raw: string, invoice: boolean) {
  const value = raw.trim()
  const { field } = item
  function invalid(hint: string): never {
    throw new ApiError((item.index === null ? '' : '第 ' + (item.index + 1) + ' 项') + item.label + hint)
  }
  if (!value && field === 'name') invalid('不能为空。')
  if (!value) return null
  if (field.endsWith('Cents')) {
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) invalid('应为非负金额，最多 10 位整数、2 位小数。')
    const [whole, fraction = ''] = value.split('.')
    return String(Number(whole + fraction.padEnd(2, '0')))
  }
  if (field === 'quantity' && (!/^\d{1,16}(\.\d{1,12})?$/.test(value) || !/[1-9]/.test(value)))
    invalid('应为正数，最多 16 位整数、12 位小数。')
  if (field === 'unitPrice' && !/^\d{1,10}(\.\d{1,16})?$/.test(value)) invalid('应为非负数，最多 16 位小数。')
  if (field === 'taxRate' && (!/^\d{1,3}(\.\d{1,8})?$/.test(value) || Number(value) > 100))
    invalid('应为 0 到 100 的百分数，最多 8 位小数。')
  if (field === 'invoiceCode' && !/^(\d{10}|\d{12})$/.test(value)) invalid('应填 10 或 12 位数字。')
  if (field === 'number' && invoice && !/^(\d{8}|\d{20})$/.test(value)) invalid('应填 8 或 20 位数字。')
  if (field === 'date' && (!/^\d{4}-\d\d-\d\d$/.test(value) || isNaN(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value)) invalid('请按 YYYY-MM-DD 填写有效日期。')
  if ([...value].length > (field === 'number' ? 64 : 120)) invalid('字数过长。')
  return value
}

export function editBody(result: Result, doc: DocumentReview, items: Spec[], draft: Record<string, string>, reason: string,
  lines?: Editable[]): Body {
  if (result.canEdit !== true || !result.documents.includes(doc) || doc.state !== 'ready' ||
    !['invoice', 'receipt'].includes(doc.kind) || !Number.isSafeInteger(result.editVersion)
    || !result.sourceToken) throw new ApiError('当前版本不可修正，请重新读取。')
  const changes = changedFields(doc, items, draft, lines)
  if (!changes.length) throw new ApiError('请修改至少一个字段后再重新核算。')
  if ([...reason.trim()].length > 500) throw new ApiError('修正依据不能超过 500 字。')
  return { baseVersion: result.editVersion, sourceToken: result.sourceToken, attachmentId: doc.id, reason: reason.trim(), changes }
}

export function changedFields(doc: DocumentReview, items: Spec[], draft: Record<string, string>, lines?: Editable[]): Change[] {
  const changes: Change[] = []
  for (const item of items) {
    if (lines && item.index !== null) continue
    const raw = draft[item.key]
    if (raw === undefined || raw.trim() === item.value) continue
    const repeatedNumber = item.field === 'invoiceCode' && doc.kind === 'invoice' && isDigitalInvoice(draft.number ?? doc.number, raw)
    if (repeatedNumber && !item.value) continue
    const value = parse(item, repeatedNumber ? '' : raw, doc.kind === 'invoice')
    if (item.field.endsWith('Cents') && value === parse(item, item.value, false)) continue
    changes.push({ field: item.field, lineIndex: item.index, value })
  }
  if (lines) {
    try { changes.push(...lineChanges(lines)) }
    catch (err) { throw new ApiError(err instanceof Error ? err.message : '请核对明细。') }
  }
  if (changes.length > 500) throw new ApiError('每次最多修正 500 个字段。')
  return changes
}
