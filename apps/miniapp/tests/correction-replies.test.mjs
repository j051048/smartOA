import assert from 'node:assert/strict'
import test from 'node:test'
import { correctionItems } from '../src/correction-items.ts'
import { correctionAnswer, correctionProgress, suggestedTitle, updateAnswer } from '../src/correction-replies.ts'

const attachments = [{ id: 61, name: '凭证.pdf', label: '发票' }, { id: 73, name: '签收.pdf', label: '签收单' }]
const opinion = '【补正1·材料1·第2页·第8行】核对单价\n【补正2·材料2】请补签名\n另请复核摘要。'
const previous = { state:'rejected', revision:1, records:[{ revision:1, decision:'rejected', opinion }], attachments }
const items = correctionItems(previous)

test('仅明确条目计入进度，换件保留旧件引用，普通意见不转为必填项', () => {
  const { rows, answered } = correctionProgress(items, '【回复2】已补签', attachments, [attachments[1], { ...attachments[0], id: 89 }])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].original.id, 61)
  assert.match(rows[0].pageLabel, /第 2 页第 8 行/)
  assert.equal(rows[0].kept, false)
  assert.equal(rows[1].kept, true)
  assert.equal(rows[1].reply, '已补签')
  assert.equal(answered, 1)
  const free = correctionItems({ ...previous, records: [{ ...previous.records[0], opinion:'请补签单；核实金额' }] })
  assert.equal(correctionProgress(free, '', attachments, attachments).rows.length, 0)
  assert.equal(correctionProgress(free, '', attachments, attachments, true).rows.length, 2)
  const resumed = correctionProgress(free, updateAnswer('原有补充', 2, '已核实金额'), attachments, attachments)
  assert.equal(resumed.answered, 1)
  assert.equal(resumed.rows[1].reply, '已核实金额')
  assert.equal(correctionProgress(items, '', attachments, attachments, true).rows.length, 2)
})

test('逐条回复可增改和撤销，保留 Web 手填说明，跨段粘贴不能生成其他条目', () => {
  const manual = 'Web已手填\n保留此行'
  const first = updateAnswer(manual, 2, '已签名\n【回复1】附注')
  assert.equal(correctionAnswer(first, 1), '')
  assert.equal(correctionAnswer(first, 2), '已签名 【回复1】附注')
  const both = updateAnswer(first, 1, ' 已核对 ')
  assert.equal(correctionProgress(items, both, attachments, attachments).answered, 2)
  assert.equal(updateAnswer(both, 1, ''), first)
  assert.equal(updateAnswer(first, 2, '新原件'), manual + '\n【回复2】新原件')
  assert.equal(updateAnswer(first, 2, ''), manual)
  assert.equal(updateAnswer('', 1, '已完成'), '【回复1】已完成')
  assert.throws(() => updateAnswer('【回复2】甲\n【回复2】乙', 2, '替换'), /合并/)
  assert.throws(() => updateAnswer('经办'.repeat(498), 2, '已核对'), /1000/)
})

test('标题截取首句，避免截断代理对', () => {
  assert.equal(suggestedTitle(' 会议费。\n市级教研。'), '会议费')
  assert.equal(suggestedTitle('A'.repeat(31) + '📚书籍'), 'A'.repeat(31) + '📚')
})
