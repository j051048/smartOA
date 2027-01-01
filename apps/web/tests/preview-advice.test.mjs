import test from 'node:test'
import assert from 'node:assert/strict'
import { previewAdvice } from '../../shared/preview-advice.ts'
import { autoInvoicePatch, scanPlan, scanPatch } from '../../shared/scan-fill.ts'

const point = { page: 2, line: 7, box: [0.1, 0.3, 0.7, 0.4] }
const amount = { ...point, field: '价税合计', text: '价税合计 120.00' }
const row = { ...point, line: 6, name: '耗材', unitPriceCents: 6000, amountCents: 12000, evidence: '耗材 2 × 60' }
const invoice = {
  id: 27, name: '材料.pdf', taskId: 105, code: 'invoice', version: 1, pages: 2, state: 'ready',
  voucher: { kind: 'invoice', totalCents: 12000, evidence: [amount], lines: [row] },
  scan: [{ ...amount, field: 'amountCents', value: '12000' }, { ...row, page: 2, field: 'title', value: '耗材报账', text: row.evidence }],
}
const receipt = {
  ...invoice, id: 11, code: 'receipt', taskId: 106, scan: [],
  voucher: { kind: 'receipt', totalCents: 10000, evidence: [{ ...amount, field: '合计金额', text: '合计 100.00' }], lines: [] },
}
const issue = (code, attachmentId = 27, page = null, message = '') => ({ code, attachmentId, page, message })
const report = (issues, items = [invoice]) => ({ items, issues, thresholdCents: 12000, thresholdBasis: 'line_amount' })

test('仅选首要操作，同名文件按任务编号定位，不替教师删除重复材料', () => {
  const input = report([issue('low_confidence'), issue('missing_rows'), issue('duplicate_file', 11)], [invoice, receipt])
  const original = structuredClone(input)
  const advice = previewAdvice(input)
  assert.equal(advice.code, 'duplicate_file')
  assert.equal(advice.retry, false)
  assert.deepEqual(advice.targets.map(t => [t.id, t.source.taskId]), [[11, 106]])
  assert.deepEqual(input, original)
})

test('跨材料合计有差异时按上传顺序打开各自合计，金额仅可手动核对采纳', () => {
  const input = report([issue('invoice_amount_mismatch', null), issue('document_amount_mismatch', null)], [receipt, invoice])
  const advice = previewAdvice(input)
  assert.equal(advice.code, 'document_amount_mismatch')
  assert.deepEqual(advice.targets.map(t => [t.id, t.source.page, t.source.text]), [[11, 2, '合计 100.00'], [27, 2, amount.text]])
  const form = { title: '', description: '', amount: '' }
  assert.deepEqual(autoInvoicePatch(input, form), { title: '耗材报账' })
  const plan = scanPlan(input, form)
  assert.deepEqual(scanPatch(plan, ['27-amountCents'], false), {})
  assert.deepEqual(scanPatch(plan, ['27-amountCents'], true), { amount: '120.00' })
  const singleGroup = previewAdvice(report([issue('receipt_amount_mismatch', null)], [invoice, receipt]))
  assert.deepEqual(singleGroup.targets.map(t => t.id), [11])
})

test('预警须匹配同一行、同一页和阈值，坐标歧义或人工补录只定位到材料或页面', () => {
  const warning = issue('line_amount_at_or_above_limit', 27, 2, '第 1 项「耗材」行合计 120 元')
  const input = report([warning])
  const src = data => previewAdvice(data).targets[0].source
  assert.equal(src(input).text, row.evidence)
  for (const other of [
    { ...input, thresholdBasis: 'unit_price' }, { ...input, thresholdCents: 12001 },
    report([{ ...warning, message: '第 1 项「纸张」' }]),
    report([warning], [{ ...invoice, voucher: { ...invoice.voucher, lines: [row, row] } }]),
    report([warning], [{ ...invoice, voucher: { ...invoice.voucher, lines: [{ ...row, page: 0, box: null }] } }]),
  ]) assert.deepEqual([src(other).page, src(other).text], [2, ''])
  assert.equal(src(report([{ ...warning, page: 3 }])).page, null)
  assert.equal(src(report([issue('incomplete_row', 27, 1)])).page, 1)
})

test('未完成、已换件、无关提示均不操作，失败只重试当前预审任务', () => {
  assert.equal(previewAdvice(null), undefined)
  assert.equal(previewAdvice(report([issue('missing_rows', 99)])), undefined)
  assert.equal(previewAdvice(report([issue('missing_rows')], [invoice, { ...receipt, state: 'running' }])), undefined)
  assert.equal(previewAdvice(report([issue('unrecognized_code')])), undefined)
  assert.equal(previewAdvice(report([issue('low_confidence')], [{ ...invoice, state: 'skipped', taskId: 0 }])), undefined)
  const retry = previewAdvice(report([issue('recognition_failed')], [{ ...invoice, state: 'failed', pages: 0, voucher: null }]))
  assert.equal(retry.retry, true)
  assert.equal(retry.targets[0].source.taskId, 105)
})
