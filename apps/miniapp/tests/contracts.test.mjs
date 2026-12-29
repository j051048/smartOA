import assert from 'node:assert/strict'
import test from 'node:test'
import { boxStyle, canSeeOriginal, needsReview, pageMarks } from '../src/contracts.ts'
import { matchMaterials, materialIssue } from '../src/office.ts'

const rules = [{ code: 'contract', label: '合同', min: 0, max: 2 }, { code: 'voucher', label: '报账凭证', min: 1, max: 8 }]
const contract = { id: 1, name: '采购合同.pdf', code: 'contract', size: 100 }
const voucher = { id: 2, name: '票据.png', size: 90 }

test('合同与凭证分别计数，通用凭证默认归类，合同不可替代必交凭证', () => {
  assert.equal(materialIssue([contract], rules), '报账凭证 缺 1 份')
  const files = matchMaterials([contract, voucher], rules)
  assert.deepEqual(files.map(f => f.code), ['contract', 'voucher'])
  assert.equal(materialIssue(files, rules), '')
  assert.equal(materialIssue([...files, contract, contract], rules), '合同 超出 1 份')
  assert.equal(matchMaterials(files, [rules[1]])[0].code, 'contract')
  assert.match(materialIssue(files, [rules[1]]), /重选|选择/)
})

test('页面归一化坐标对应框的位置及尺寸，过滤其他页和无效标注', () => {
  const box = [.15, .533, .93, .56]
  assert.deepEqual(boxStyle(box), { left: '15%', top: '53.3%', width: '78%', height: '2.7%' })
  for (const bad of [null, [], [0, 1], [0, 0, 1.1, 1], [-1, 0, 1, 1], [1, 0, 1, 1], [0, 0, 1, NaN]]) {
    assert.equal(boxStyle(bad), undefined)
  }
  const evidence = [{ page: 1, box }, { page: 2, box }, { page: 2, box: [] }]
  const doc = { analysis: { findings: [{ code: 'payment', evidence }, { code: 'warranty', evidence: [evidence[1]] }] } }
  assert.deepEqual(pageMarks(doc, 2).map(m => m.finding.code), ['payment', 'warranty'])
  assert.equal(pageMarks(doc, 3).length, 0)
  assert.equal(pageMarks({ analysis: null }, 1).length, 0)
})

test('仅完整视图和标注视图可看原件，只有带合同的待二审申请需先完成人工复核', () => {
  assert.equal(canSeeOriginal(), false)
  for (const scope of ['full', 'preview', 'summary']) assert.equal(canSeeOriginal({ scope }), scope !== 'summary')
  const pending = { attachments: [voucher, contract], stage: 2, canDecide: true }
  assert.equal(needsReview(pending), true)
  assert.equal(needsReview(pending, { scope: 'full', complete: false }), true)
  assert.equal(needsReview(pending, { scope: 'full', complete: true }), false)
  assert.equal(needsReview({ ...pending, canDecide: false }), false)
  assert.equal(needsReview({ ...pending, attachments: [voucher] }), false)
  for (const stage of [1, 3, 4]) assert.equal(needsReview({ ...pending, stage }), false)
})
