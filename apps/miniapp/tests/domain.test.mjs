import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCents, formatCents, isDraft, isStatus, isPrecheck } from '../src/domain.ts'

test('金额精确到分，临界值交由服务端定档', () => {
  for (const [value, cents] of Object.entries({
    '0.01': 1, '1.15': 115, '10.9': 1090, '9999.99': 999999,
    '10000': 1000000, '100000': 10000000, '999999999.99': 99999999999,
  })) assert.equal(parseCents(value), cents)
})

test('拒绝空值、非正、超范围、不完整和多余小数', () => {
  for (const value of ['', '0', '0.00', '-1', '1.234', '34.', '1e4', '1000000000', '1,000']) {
    assert.equal(parseCents(value), null)
  }
})

test('分转换为元时补零并按千分位展示', () => {
  assert.equal(formatCents(1), '0.01')
  assert.equal(formatCents(115), '1.15')
  assert.equal(formatCents(1000000), '10,000.00')
  assert.equal(formatCents(99999999999), '999,999,999.99')
})

test('只恢复五种分类和有效整数分的草稿', () => {
  assert.equal(isDraft({ category: 'repair', amountCents: 1 }), true)
  assert.equal(isDraft({ category: 'other', amountCents: 1 }), false)
  assert.equal(isDraft({ category: 'repair', amountCents: 1.1 }), false)
  assert.equal(isDraft({ category: 'repair', amountCents: 0 }), false)
  assert.equal(isDraft(null), false)
})

test('拒绝错误服务、金额不匹配、未知分档和损坏的提示列表', () => {
  assert.equal(isStatus({ status:'ok', service:'other', mode:'local', rulesReady:false }), false)
  assert.equal(isStatus({ status:'ok', service:'campus-office', mode:'school', rulesReady:false }), true)
  assert.equal(isStatus({ status:'ok', service:'campus-office', mode:'other', rulesReady:false }), false)
  const r = {
    category: 'travel', amountCents: 1000000, band: 'boundary', reviewRequired: true,
    canSubmit: false, notices: ['待确认'], approvalSteps: ['校领导'],
    ruleVersion: 1, policyName: '试点', requirements: [{ code: 'voucher', label: '凭证', min: 1, max: 8 }],
  }
  assert.equal(isPrecheck(r, 'travel', 1000000), true)
  const formal = { ...r, formal: true, confirmed: false, fromCents: 1000000, toCents: 1099999 }
  assert.equal(isPrecheck(formal, 'travel', 1000000), true)
  for (const patch of [{ confirmed: undefined }, { fromCents: 1000001 }, { toCents: 999999 }, { fromCents: 1.5 }])
    assert.equal(isPrecheck({ ...formal, ...patch }, 'travel', 1000000), false)
  assert.equal(isPrecheck(r, 'travel', 100), false)
  assert.equal(isPrecheck({ ...r, band: 'other' }, 'travel', 1000000), false)
  assert.equal(isPrecheck({ ...r, notices: [null] }, 'travel', 1000000), false)
  for (const ruleVersion of [undefined, 0, -1, 1.5, '1']) {
    assert.equal(isPrecheck({ ...r, ruleVersion }, 'travel', 1000000), false)
  }
  const [item] = r.requirements
  for (const requirements of [null, [], [item, item], [{ ...item, min: 0 }], [{ ...item, max: 0 }],
    [{ ...item, code: 'X' }], [{ ...item, max: 9 }], [{ ...item, label: '' }], [item, null]]) {
    assert.equal(isPrecheck({ ...r, requirements }, 'travel', 1000000), false)
  }
})
