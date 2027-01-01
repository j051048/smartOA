import type { ScanSource } from './scan-fill'

type Issue = { code: string; attachmentId: number | null; page: number | null; message: string }
type Position = { page: number; line: number; box: number[] | null }
type Item = {
  id: number; name: string; state: string; taskId: number; pages: number; version: number
  contract: unknown; voucher: {
    kind: string
    evidence: (Position & { field: string; text: string })[]
    lines: (Position & { name: string; evidence: string; amountCents: number | null; unitPriceCents: number | null })[]
  } | null
}
type Report = {
  items: Item[]; issues: Issue[]; thresholdCents: number; thresholdBasis: string
}
type Hint = {
  codes: string[]; action: string
  group?: 'invoice' | 'receipt' | 'both'
  anchor?: 'number' | 'total' | 'line'
}

// Only the first actionable finding gets a shortcut. All findings remain in the report.
const priorities: Hint[] = [
  { codes: ['own_duplicate'], action: '先查本人在审和归档的报账，确认这份材料是否已用过。', anchor: 'number' },
  { codes: ['duplicate_invoice', 'duplicate_invoice_copy'], action: '请比对本单票号，确认重复后移除多余发票。', anchor: 'number' },
  { codes: ['duplicate_file', 'duplicate_text'], action: '请比对本单原件，确认重复后移除多余材料。' },
  { codes: ['contract_type', 'kind_mismatch', 'unknown_kind'], action: '请对照原件核对上传类别，选错时在材料清单更改。' },
  { codes: ['mixed_documents', 'multiple_invoices'], action: '请查看是否混入多张票据，必要时分开上传。' },
  { codes: ['recognition_failed', 'contract_failed'], action: '这份材料未能识别，请重试或更换清晰原件。' },
  { codes: ['ambiguous_number', 'missing_number', 'invoice_number_format'], action: '请核对票号后再查重。数电发票只填 20 位号码。', anchor: 'number' },
  { codes: ['line_amount_mismatch', 'lines_total_mismatch'], action: '请逐项核对数量、单价和行金额，再核对合计。', anchor: 'line' },
  { codes: ['line_tax_mismatch', 'lines_tax_mismatch'], action: '请核对每项税率和税额，再核对税额合计。', anchor: 'line' },
  { codes: ['tax_sum_mismatch', 'missing_tax'], action: '请核对未税金额、税额和价税合计，缺失税额不能按零填。', anchor: 'total' },
  { codes: ['missing_total', 'ambiguous_amount'], action: '请按票面合计补齐或修正金额，再核对报账金额。', anchor: 'total' },
  { codes: ['document_amount_mismatch'], action: '请对照发票和签收单，核实是否漏传，再确认报账金额。', group: 'both', anchor: 'total' },
  { codes: ['invoice_amount_mismatch'], action: '请逐张核对价税合计，再检查填写的报账金额。', group: 'invoice', anchor: 'total' },
  { codes: ['receipt_amount_mismatch'], action: '请核对签收单合计与本次报账范围。', group: 'receipt', anchor: 'total' },
  { codes: ['quantity_mismatch', 'item_names_differ'], action: '请按品名逐项比对发票与签收单的数量和单位。', group: 'both' },
  { codes: ['unit_price_at_or_above_limit'], action: '单价达到预警线，请核对单价和小数点位置。', anchor: 'line' },
  { codes: ['line_amount_at_or_above_limit'], action: '行金额达到预警线，请核对数量、单价和行合计。', anchor: 'line' },
  { codes: ['missing_rows', 'missing_unit_price', 'missing_line_amount', 'missing_quantity', 'incomplete_row'],
    action: '请对照原件补齐漏识别的明细，保存后重新核算。', anchor: 'line' },
  { codes: ['no_text', 'low_confidence'], action: '请对照原件人工核实，模糊的照片可换成原始 PDF。' },
]

// Never invent a line for a manual entry, repeated text, or a page-only OCR warning.
function source(item: Item, issue: Issue, anchor: Hint['anchor'], report: Report): ScanSource {
  const valid = (page: number | null): page is number => page != null && Number.isInteger(page) && page > 0 && page <= item.pages
  const page = valid(issue.page) ? issue.page : null
  const result = { attachmentId: item.id, taskId: item.taskId, name: item.name, page, text: '' }
  const doc = item.voucher
  if (!doc || !anchor || (issue.page != null && !page)) return result
  const headers = doc.evidence ?? []
  const lines = doc.lines ?? []
  let mark: (Position & { text: string }) | undefined
  if (anchor === 'line') {
    const index = Number(/^第 (\d+) 项「/.exec(issue.message)?.[1]) - 1
    const line = lines[index]
    if (!line || !page || line.page !== page || !issue.message.startsWith('第 ' + (index + 1) + ' 项「' + line.name + '」')) return result
    if (issue.code.endsWith('_at_or_above_limit')) {
      const amount = report.thresholdBasis === 'line_amount' ? line.amountCents : line.unitPriceCents
      if (issue.code !== report.thresholdBasis + '_at_or_above_limit' || amount == null || amount < report.thresholdCents) return result
    }
    mark = { ...line, text: line.evidence }
  } else {
    const labels = anchor === 'number' ? ['发票号码', '单据编号'] : ['价税合计', '合计金额']
    const matches = headers.filter(e => labels.includes(e.field) && (!page || e.page === page))
    if (matches.length === 1) mark = matches[0]
  }
  if (!mark || !valid(mark.page) || !mark.text?.trim() || mark.line < 1 || mark.box?.length !== 4) return result
  const same = headers.filter(e => e.page === mark.page && e.text === mark.text).length
    + lines.filter(row => row.page === mark.page && row.evidence === mark.text).length
  return { ...result, page: mark.page, text: same === 1 ? mark.text : '' }
}

export function previewAdvice(report: Report | null | undefined) {
  if (!report?.issues?.length || report.items.some(item => item.state === 'running')) return
  for (const hint of priorities) {
    for (const issue of report.issues) {
      if (!hint.codes.includes(issue.code)) continue
      const retry = ['recognition_failed', 'contract_failed'].includes(issue.code)
      const targets: { id: number; label: string; source: ReturnType<typeof source> }[] = []
      report.items.forEach((item, index) => {
        if (item.state !== (retry ? 'failed' : 'ready') || !Number.isSafeInteger(item.taskId) || item.taskId <= 0 ||
            !retry && (!Number.isSafeInteger(item.pages) || item.pages < 1)) return
        const kind = item.voucher?.kind
        if (hint.group) {
          if (issue.attachmentId != null || (kind !== 'invoice' && kind !== 'receipt') ||
              (hint.group !== 'both' && hint.group !== kind)) return
        } else if (issue.attachmentId !== item.id) return
        const src = source(item, issue, hint.anchor, report)
        const type = item.contract ? '合同' : kind === 'invoice' ? '发票' : kind === 'receipt' ? '签收单' : '材料'
        const prefix = report.items.length > 1 ? '第 ' + (index + 1) + ' 份' : ''
        const label = retry ? '重试' + prefix + type : '核对' + prefix + type + (src.page ? ' · 第 ' + src.page + ' 页' : '原文')
        targets.push({ id: item.id, label, source: src })
      })
      if (targets.length) return { code: issue.code, action: hint.action, retry, targets }
    }
  }
}
