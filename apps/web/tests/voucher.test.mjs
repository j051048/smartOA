import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { setToken, downloadReview } from '../src/api.ts'
import { usePageImage } from '../src/contract-review.ts'
import { validate } from '../src/finance-review.ts'
import { layout, editBody, formatValue, priceLocation, visibleHeader } from '../src/voucher.ts'
import { appendLine, editCell, lineChanges, lineFields, lineSummary, toggleLine } from '../../shared/voucher-lines.ts'

const anchor = { page: 2, line: 6, box: [.2, .3, .65, .46], confidence: .95 }
const doc = { id: 18, state: 'ready', kind: 'invoice', pages: 2, totalCents: 124422, number: '01234567',
  lines: [{ ...anchor, name: '展示台', quantity: '2', unitPrice: '622.11001234', unitPriceCents: 62211,
    amountCents: 124422, evidence: '展示台 2 622.11001234 1244.22' }],
  evidence: [{ ...anchor, line: 8, field: '价税合计', value: '1244.22', text: '价税合计 1244.22' }] }
const claim = { id: 7, amountCents: 124422, attachments: [{ id: 18 }] }
const review = { status: 'warning', canEdit: true, requiresManualReview: true, sourceToken: 'example', editVersion: 0,
  claimAmountCents: claim.amountCents, thresholdCents: 62211, invoiceTotalCents: 124422, receiptTotalCents: null,
  documents: [doc], history: [], issues: [] }
const values = layout(doc, review)
const form = (fields, version = review) => editBody(version, doc, values.items, fields, ' 核对第 2 页印刷内容 ')
const enter = (fields, id, text) => editCell(fields, fields.find(f => f.id === id), text)

test('无识别行时补录发票，按高精度单价重算，独立核对票面并保留原值', () => {
  const empty = { ...doc, lines: [] }
  const result = { ...review, documents:[empty] }
  const body = rows => editBody(result, empty, layout(empty, result).items, {}, '核对纸质原件', rows)
  let rows = appendLine([], true)
  assert.throws(() => body(rows), /品名/)
  rows = enter(rows, 'name-0','服务费')
  assert.throws(() => body(rows), /金额/)
  rows = enter(enter(enter(rows, 'quantity-0','1'), 'unitPrice-0','2475.2475247524752475'), 'taxRate-0','1')
  assert.deepEqual(body(rows).changes, [
    {field:'addLine',lineIndex:0,value:'服务费'}, {field:'quantity',lineIndex:0,value:'1'},
    {field:'unitPrice',lineIndex:0,value:'2475.2475247524752475'}, {field:'amountCents',lineIndex:0,value:'247525'},
    {field:'taxRate',lineIndex:0,value:'1'}, {field:'taxCents',lineIndex:0,value:'2475'},
  ])
  assert.equal(lineSummary(rows,true,'2475.25','24.75').warning, false)
  assert.match(lineSummary(rows,true,'2475.26','24.75').label, /少 ¥0.01/)
  assert.equal(empty.totalCents, doc.totalCents)
  assert.deepEqual(empty.lines, [])
  rows = enter(enter(rows, 'unitPrice-0', '0.505'), 'taxRate-0', '50')
  assert.equal(rows.find(f => f.field === 'amountCents').text, '0.51')
  assert.equal(rows.find(f => f.field === 'taxCents').text, '0.26')
})

test('删除沿用原始索引并可恢复，取消新增后自动整理新增行索引，签收单不含税', () => {
  const receipt = { ...doc, kind:'receipt', lines:[doc.lines[0],doc.lines[0]] }
  let rows = lineFields(receipt)
  assert.ok(rows.every(f => !f.field.includes('tax')))
  rows = enter(rows,'name-0','待删除')
  rows = toggleLine(rows,0)
  assert.deepEqual(lineChanges(rows),[{field:'deleteLine',lineIndex:0,value:null}])
  assert.equal(lineChanges(toggleLine(rows,0))[0].value, '待删除')
  rows = enter(rows,'name-1','第二行')
  rows = appendLine(appendLine(rows,false),false)
  rows = enter(enter(rows,'name-3','最后一行'),'amountCents-3','0.01')
  assert.deepEqual(lineChanges(toggleLine(rows,2)),[
    {field:'deleteLine',lineIndex:0,value:null}, {field:'name',lineIndex:1,value:'第二行'},
    {field:'addLine',lineIndex:2,value:'最后一行'}, {field:'amountCents',lineIndex:2,value:'1'},
  ])
})

test('重算后允许按原件把行金额指定回初始值和清空税额', () => {
  const rows = lineFields({ kind:'invoice',lines:[{ ...doc.lines[0], taxRate:'1', taxCents:null }] })
  const changed = enter(rows,'quantity-0','3')
  const override = enter(enter(changed,'amountCents-0','1244.22'),'taxCents-0','')
  assert.deepEqual(lineChanges(override), [
    {field:'quantity',lineIndex:0,value:'3'}, {field:'amountCents',lineIndex:0,value:'124422'},
    {field:'taxCents',lineIndex:0,value:null},
  ])
})

test('票面缺单价及税率时，手填行金额和税额不受数量输入先后影响', () => {
  let rows = appendLine([],true)
  for (const [id,text] of [['name-0','复印费'],['taxCents-0','0.50'],['amountCents-0','10'],['quantity-0','2']])
    rows = enter(rows,id,text)
  assert.deepEqual(lineChanges(rows).map(change => change.value),['复印费','2','1000','50'])
})

test('人工行无原文定位，删除历史不把旧行识别值误贴给后续行', () => {
  const manual={ ...doc.lines[0], page:0, line:0, box:[], evidence:'人工补录（无原文定位）', confidence:0 }
  const mixed={ ...doc, lines:[doc.lines[0], manual] }
  const next={ ...review, documents:[mixed], editVersion:2, history:[
    {version:2,attachmentId:18,reason:'核对原件',changes:[
      {field:'deleteLine',lineIndex:0,before:'旧行',after:null},
      {field:'addLine',lineIndex:2,before:null,after:'手工行'}]},
    {version:1,attachmentId:18,reason:'核对原件',changes:[
      {field:'name',lineIndex:0,before:'不应出现',after:'旧行'},
      {field:'name',lineIndex:1,before:'展示台初值',after:'展示台'}]},
  ] }
  assert.equal(validate(next,claim),next)
  const model=layout(mixed,next)
  assert.equal(model.lines[0][0].original,'展示台初值')
  assert.equal(model.lines[1][0].original,undefined)
  assert.ok(!model.marks.some(m => m.key === 'line-1'))
  assert.throws(()=>validate({...next,documents:[{...mixed,lines:[{...manual,box:anchor.box}]}]},claim))
})

test('数电票只显示完整号码，旧票及冲突代码仍能复核，长小数单价修正不丢精度', () => {
  const number = '26123456789012345678'
  const showsCode = invoice => layout({ ...doc, ...invoice }, review).header.some(f => f.key === 'invoiceCode')
  assert.ok(showsCode({}))
  assert.ok(showsCode({ number, invoiceCode:'0000123456' }))
  assert.ok(!showsCode({ number }))
  assert.ok(!showsCode({ number, invoiceCode:number }))
  assert.ok(!visibleHeader(values.header, { number }).some(f => f.key === 'invoiceCode'))
  assert.deepEqual(form({ number, invoiceCode:number }).changes, [{ field:'number', lineIndex:null, value:number }])
  const unit = '2475.2475247524752475'
  assert.equal(form({ 'line-0-unitPrice':unit }).changes[0].value, unit)
  assert.throws(() => form({ 'line-0-unitPrice':unit + '0' }))
  assert.throws(() => form({ 'line-0-taxRate':'1.123456789' }))
})

test('双向定位保留原始证据、页码和行号，阈值边界为红框', () => {
  assert.equal(validate(review, claim), review)
  assert.equal(values.marks[0].finding.code, 'totalCents')
  assert.equal(values.marks[0].finding.level, 'low')
  assert.equal(values.marks[1].finding.level, 'high')
  assert.equal(values.marks[1].key, 'line-0')
  assert.equal(values.marks[1].e.line, 6)
  assert.equal(values.marks[1].e.text, doc.lines[0].evidence)
  const changed = layout(doc, { ...review, invoiceTotalCents: 999 })
  assert.equal(changed.marks[0].finding.level, 'high')
  for (const data of [{ line: 0 }, { page: 3 }, { box: [0, 0, 0, 0] }, { box: [.2, .3, 1.1, .5] }]) {
    const bad = structuredClone(review)
    Object.assign(bad.documents[0].lines[0], data)
    assert.throws(() => validate(bad, claim))
  }
})
test('行合计按历史版本标红和跳转，不使用票面总额或单价替代', () => {
  const old={...review,thresholdCents:100000,thresholdBasis:'unit_price'}
  const next={...old,thresholdBasis:'line_amount'}
  const issue={code:'line_amount_at_or_above_limit',attachmentId:18,page:2,message:'第 1 项「展示台」行合计 1244.22 元'}
  assert.equal(layout(doc,old).marks[1].finding.level,'low')
  assert.equal(layout(doc,next).marks[1].finding.level,'high')
  assert.equal(priceLocation(issue,old),undefined)
  assert.deepEqual(priceLocation(issue,next),{id:18,key:'line-0'})
})
test('单价预警仅在附件和明细对应且具有位置时允许直接跳转', () => {
  const issue = {code:'unit_price_at_or_above_limit', attachmentId:18, page:2, message:'第 1 项「展示台」单价 622.11 元'}
  assert.deepEqual(priceLocation(issue, review), { id: 18, key: 'line-0' })
  for (const change of [{ attachmentId: 19 }, {page:1}, {message:'第 1 项「课桌」单价 622.11 元'}, {message:'无项次'}])
    assert.equal(priceLocation({...issue, ...change}, review), undefined)
  assert.equal(priceLocation(issue, {...review, thresholdCents:62212}), undefined)
})
test('修正只发送改动字段，金额精确转分，原始单位单价和数量不作浮点运算', () => {
  const payload = form({ totalCents: '101.01', number: '', 'line-0-unitPrice': '1.12345678',
    'line-0-quantity': '9007199254740993.000000000001', 'line-0-taxRate': '13.00000001' })
  assert.deepEqual(payload, { baseVersion: 0, attachmentId: 18, sourceToken: 'example', reason: '核对第 2 页印刷内容',
    changes: [
      { field: 'number', value: null, lineIndex: null },
      { field: 'totalCents', value: '10101', lineIndex: null },
      { field: 'quantity', value: '9007199254740993.000000000001', lineIndex: 0 },
      { field: 'unitPrice', value: '1.12345678', lineIndex: 0 },
      { field: 'taxRate', value: '13.00000001', lineIndex: 0 },
    ] })
  assert.equal(form({ taxCents: '9999999999.99' }).changes[0].value, '999999999999')
  assert.equal(form({ taxCents: '0' }).changes[0].value, '0')
  assert.equal(form({ number: '00001234' }).changes[0].value, '00001234')
  assert.equal(doc.number, '01234567')
})
test('不上传隐藏、越权、未识别以及非法字段', () => {
  assert.throws(() => form({ actor: 'user' }))
  assert.throws(() => form({ totalCents: '110' }, { ...review, canEdit: false }))
  assert.throws(() => form({ totalCents: '110' }, { ...review, documents: [{ ...doc }] }))
  for (const [key, value] of Object.entries({ 'line-0-taxRate': '100.000001', totalCents: '12.003',
    'line-0-name': ' ', 'line-0-quantity': '0', 'line-0-unitPrice': '1e2', number: '123', date: '2026-02-29', taxCents: '-1' })) {
    assert.throws(() => form({ [key]: value }))
  }
  const receipt = { ...doc, kind: 'receipt' }
  const result = { ...review, documents: [receipt] }
  const model = layout(receipt, result)
  assert.throws(() => editBody(result, receipt, model.items, { buyer: '学校', 'line-0-taxRate': '4' }, ''))
})
test('倒序修正链找回初始金额，原文保持原样', () => {
  const history = [110000, 100000].map(value => ({ attachmentId: 18, changes: [
    { field: 'totalCents', lineIndex: null, before: String(value), after: '124422' }] }))
  const latest = layout(doc, { ...review, history })
  assert.equal(latest.header.find(item => item.key === 'totalCents').original, '1,000.00 元')
  assert.equal(latest.marks[0].e.text, doc.evidence[0].text)
  assert.equal(formatValue('quantity', null), '未填写')
})
test('票据页与合同页分离，报告拒绝非工作簿响应', async t => {
  const scope = effectScope()
  setToken('demo')
  t.after(() => { scope.stop(); setToken() })
  const api = t.mock.method(globalThis, 'fetch', async () => new Response('test', {headers: {'Content-Type':'image/jpeg'}}))
  const viewer = scope.run(() => usePageImage(7, 18, true))
  await viewer.show(2)
  assert.ok(viewer.url.value)
  assert.equal(api.mock.calls[0].arguments[0], '/api/v1/claims/7/review/18/pages/2')
  await assert.rejects(downloadReview(7,'BX',1))
  assert.equal(api.mock.calls[1].arguments[0], '/api/v1/claims/7/review/export')
})
