import type { ContractDocument, Evidence, Finding } from './contracts'
import type { Attachment } from './office'
import type { ScanCandidate, ScanSource } from '../../shared/scan-fill'
import { lineChanges, lineFields, type Editable } from '../../shared/voucher-lines.ts'
export { lineEdited, type Editable } from '../../shared/voucher-lines.ts'

export type PreviewInput = { attachmentIds: number[]; materialCodes: string[]; amountCents: number; retryId?: number }
type Line = Omit<Evidence, 'text'> & {
  name: string; evidence: string; quantity: string | null; unitPrice: string | null
  amountCents: number | null; unitPriceCents: number | null; taxRate: string | null; taxCents: number | null
}
type Voucher = {
  kind: string; number: string | null; invoiceCode: string | null; date: string | null
  buyer: string | null; seller: string | null; netCents: number | null; taxCents: number | null
  totalCents: number | null; evidence: (Evidence & { field: string; value: string })[]; lines: Line[]
}
type Field = { field: string; lineIndex: number | null }
export type Adjustment = Field & { before: string | null; after: string | null }
export type PreviewCorrection = { version: number; reason: string; changes: (Field & { value: string | null })[] }
export type PreviewItem = {
  id: number; name: string; code: string; taskId: number; version: number; pages: number
  state: 'running' | 'ready' | 'failed' | 'skipped'; error: string | null
  scan?: ScanCandidate[]
  contract: ContractDocument['analysis']; voucher: Voucher | null
  history: { version: number; actor: string; createdAt: string; reason: string; changes: Adjustment[] }[]
}
export type PreviewReport = {
  ruleVersion: number; riskVersion: number; thresholdCents: number; thresholdBasis: 'unit_price' | 'line_amount'
  invoiceTotalCents: number | null; receiptTotalCents: number | null; items: PreviewItem[]
  issues: { code: string; level: 'warning' | 'manual_review'; message: string; attachmentId: number | null; page: number | null }[]
}

export function previewInput(files: Attachment[], amountCents: number): PreviewInput {
  return { amountCents, attachmentIds: files.map(f => f.id), materialCodes: files.map(f => f.code || '') }
}

export function matchingReport(report: PreviewReport, input: PreviewInput) {
  return Array.isArray(report?.items) && report.items.length === input.attachmentIds.length
    && report.items.every((item, i) => item.id === input.attachmentIds[i] && item.code === input.materialCodes[i])
}

export function kind(item: PreviewItem) {
  if (item.contract || item.code === 'contract') return '合同'
  const type = item.voucher?.kind || item.code
  return type === 'invoice' ? '发票' : type === 'receipt' ? '签收单' : '凭证'
}

// 票据与合同共用标注组件。仅使用原始证据坐标，修正后的字段不能被当作 OCR 原文。
export function original(item: Pick<PreviewItem, 'id' | 'name' | 'pages' | 'contract' | 'voucher'>, policy?: Pick<PreviewReport, 'thresholdBasis' | 'thresholdCents'>): ContractDocument {
  const findings: Finding[] = []
  function mark(title: string, evidence: Evidence, warning = false, code = String(findings.length)) {
    findings.push({
      code, level: warning ? 'high' : 'low', title, reason: '请对照原件核实识别值。',
      suggestion: '如有误，请关闭预览后修正。', evidence: [evidence],
    })
  }
  item.voucher?.evidence.forEach(e => mark(e.field, e))
  item.voucher?.lines.forEach((row, i) => {
    if (row.page === 0) return
    const sum = policy?.thresholdBasis === 'line_amount'
    const cents = sum ? row.amountCents : row.unitPriceCents
    const warn = !!policy && cents != null && cents >= policy.thresholdCents
    const hint = warn ? (sum ? ' · 行合计预警' : ' · 单价预警') : ''
    mark('明细 ' + (i + 1) + hint, { ...row, text: row.evidence }, warn, String(item.voucher!.evidence.length + i))
  })
  return {
    id: item.id, name: item.name, state: 'ready', error: null, review: null, pages: item.pages,
    analysis: item.contract || { partyA: null, partyB: null, amountCents: null, schoolRole: 'unknown', notices: [], findings },
  }
}

// 复用原件标注；只在原文和页码都一致时定位到行，否则直接打开来源页。
export function scanOriginal(report: PreviewReport, source: ScanSource) {
  const item = report.items.find(it => it.id === source.attachmentId && it.taskId === source.taskId)
  if (!item || item.state !== 'ready' || !item.pages) return
  const doc = original(item, report)
  const page = source.page ?? 1
  if (page < 1 || page > item.pages) return
  for (const finding of doc.analysis?.findings || []) {
    const mark = finding.evidence.find(e => e.page === page && e.text && e.text === source.text)
    if (mark) return { doc, taskId: item.taskId, initial: { page, code: finding.code, line: mark.line } }
  }
  return { doc, taskId: item.taskId, initial: { page } }
}

// A returned claim points to the original upload, never to a replacement with the same name.
export function correctionOriginal(report: PreviewReport, id: number, page = 1, line?: number) {
  const item = report.items.find(row => row.id === id)
  if (!item || item.state !== 'ready' || !item.taskId || !Number.isInteger(page) || page < 1 || page > item.pages) return
  const doc = original(item, report)
  const mark = line && doc.analysis?.findings.find(f => f.evidence.some(e => e.page === page && e.line === line))
  return { doc, taskId: item.taskId, initial: mark ? { page, line, code: mark.code } : { page } }
}

const labels: Record<string, string> = {
  number: '单据编号', invoiceCode: '发票代码', date: '日期', buyer: '购买方', seller: '销售方',
  netCents: '未税金额', taxCents: '税额', totalCents: '合计金额', name: '品名',
  quantity: '数量', unitPrice: '单价', amountCents: '金额', taxRate: '税率',
  addLine: '新增明细', deleteLine: '删除明细',
}
export function fieldLabel(item: Field) {
  return (item.lineIndex == null ? '' : '明细 ' + (item.lineIndex + 1) + ' · ') + (labels[item.field] || item.field)
}
export function fieldValue(field: string, value: string | null) {
  if (value == null || value === '') return ''
  if (!field.endsWith('Cents')) return value
  const digits = value.padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

export function editFields(v: Voucher | null): Editable[] {
  if (!v || !['invoice', 'receipt'].includes(v.kind)) return []
  const rows: Editable[] = []
  function add(source: Voucher | Line, keys: string[], lineIndex: number | null) {
    for (const field of keys) {
      const value = (source as Record<string, unknown>)[field]
      const text = fieldValue(field, value == null ? null : String(value))
      const unit = field.endsWith('Cents') || field === 'unitPrice' ? '（元）' : field === 'taxRate' ? '（%）' : ''
      rows.push({ field, lineIndex, id: field + (lineIndex == null ? '' : '-' + lineIndex),
        initial: text, text, label: (invoice && field === 'number' ? '发票号码'
          : invoice && field === 'totalCents' ? '价税合计' : fieldLabel({field, lineIndex})) + unit })
    }
  }
  const invoice = v.kind === 'invoice'
  add(v, ['totalCents', 'number', 'date', ...(invoice ? ['invoiceCode', 'buyer', 'seller', 'netCents', 'taxCents'] : [])], null)
  return rows.concat(lineFields(v))
}

export function correction(version: number, reason: string, rows: Editable[]): PreviewCorrection {
  if (!reason.trim()) throw new Error('请填写核对说明或修正原因。')
  const changes = rows.filter(r => r.lineIndex == null && r.text.trim() !== r.initial).map(({field, lineIndex, text}) => {
    let value: string | null = text.trim() || null
    if (value && field.endsWith('Cents')) {
      if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw new Error(fieldLabel({field,lineIndex}) + '需填写非负数，最多两位小数。')
      const [units, fraction = ''] = value.split('.')
      value = String(Number(units + fraction.padEnd(2, '0')))
    }
    return { field, lineIndex, value }
  })
  changes.push(...lineChanges(rows))
  if (changes.length > 500) throw new Error('每次最多修正 500 个字段。')
  return { version, reason: reason.trim(), changes }
}
